"use client";

import {
  bringOvers,
  DEFAULT_NAME_MATCH,
  DEFAULT_NORMALIZE,
  defaultRule,
  type Link,
  liveColumns,
  type MatchKind,
  type MatchRule,
  resolveColumn,
} from "@crosswalk/contract";
import { useState } from "react";
import { readDays } from "@/lib/format";
import { chosenMatcher, withMatcher } from "@/lib/matcher";
import { useMeasure } from "@/lib/measure";
import { OFFLINE } from "@/lib/mode";
import { acceptPart, rejectPart, removeLink, setLinkSeveral, updateLink } from "@/lib/plan-edit";
import {
  columnName,
  useCanvasUi,
  usePlan,
  usePlanChange,
  useReader,
  useWorkspace,
} from "@/lib/workspace";
import { NormalizeFields } from "./bring-dialog";
import { JoinCheckWarning, useJoinCheck, withJoinCheck } from "./join-check";
import { MatchEvidence } from "./match-evidence";
import { MatchInstructions } from "./match-instructions";
import { NameMatchSettings } from "./name-match";
import { Check, Choice, Counts, Input, MeasuredNote, Pick, Question, ToolPanel } from "./panel";
import { Chip, ProposedControls } from "./plan-ui";
import { SamplePairs } from "./sample-pairs";
import { Button } from "./ui";

const KINDS: { kind: MatchKind; label: string; hint: string }[] = [
  {
    kind: "exact",
    label: "Exact",
    hint: "The two columns hold the same values in the same format.",
  },
  {
    kind: "normalized_id",
    label: "Normalized ID",
    hint: "The same identifier in different formats, checked against a second field to catch collisions.",
  },
  {
    kind: "name_match",
    label: "Name match",
    hint: "Company, person, or organization names that are written differently.",
  },
  {
    kind: "time_aware",
    label: "Time-aware",
    hint: "The link only holds within a window around a date.",
  },
];

const LINK_SEVERAL_CHOICES: { value: "first" | "list"; label: string; hint: string }[] = [
  {
    value: "first",
    label: "The first partner's value",
    hint: "The first, in the other card's order. Rows stay as they are.",
  },
  {
    value: "list",
    label: "Every partner's value, listed in one cell",
    hint: "Every partner's value in one cell, one per line.",
  },
];

/**
 * A link's panel, opened by clicking its line or its number: its kind, the
 * settings that kind needs, and the note. A name match opens the same name
 * match settings the Bring over dialog asks, with measured counts.
 */
export function LinkPanel({ linkId }: { linkId: string }) {
  const link = usePlan((state) => state.plan.links.find((item) => item.id === linkId));
  if (link === undefined) {
    return null;
  }
  return <LinkForm key={link.id} link={link} />;
}

function LinkForm({ link }: { link: Link }) {
  const reader = useReader();
  const { sessionId, planDatasets } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const writable = usePlan((state) => state.writable);
  const change = usePlanChange();
  const [deleting, setDeleting] = useState(false);
  const close = () => {
    useCanvasUi.getState().openPanel(null);
    document.querySelector<HTMLElement>(`[data-link-id="${link.id}"]`)?.focus();
  };
  const leftState = reader.final(link.left.cardId);
  const rightState = reader.final(link.right.cardId);
  const leftColumns = liveColumns(leftState);
  const rightColumns = liveColumns(rightState);
  const leftName = reader.name(link.left.cardId);
  const rightName = reader.name(link.right.cardId);
  const nameOf = (state: typeof leftState, id: string) =>
    columnName(resolveColumn(state, id)?.name ?? "a removed column");
  const { rule } = link;
  // The Bring overs that pair through this link, each an AI step when its name match has one.
  const using = bringOvers(plan)
    .filter((bring) => bring.pairing.kind === "link" && bring.pairing.linkId === link.id)
    .map((bring) => bring.id);
  const setRule = (next: MatchRule) =>
    change((current) => updateLink(current, link.id, { rule: next }));
  const pairingFor = (made: MatchRule) => ({
    kind: "columns" as const,
    left: link.left.columnId,
    right: link.right.columnId,
    rule: made,
  });
  const own = pairingFor(rule);
  const joinCheck = useJoinCheck(link.left.cardId, link.right.cardId, own);
  const measured = useMeasure(
    sessionId,
    plan,
    link.left.cardId,
    link.right.cardId,
    rule.kind === "name_match" || (rule.kind === "time_aware" && rule.window === null)
      ? null
      : withJoinCheck(own, joinCheck),
  );
  const options = (columns: typeof leftColumns) =>
    columns.map((column) => ({ value: column.id, label: columnName(column.name) }));
  const chooseKind = (kind: MatchKind) => {
    const base = defaultRule(kind, {
      left: leftColumns[0]?.id ?? "",
      right: rightColumns[0]?.id ?? "",
    });
    setRule(
      kind === "name_match" ? { ...base, nameMatch: rule.nameMatch ?? DEFAULT_NAME_MATCH } : base,
    );
  };

  return (
    <ToolPanel
      label={`Link ${link.number}`}
      title={
        <span className="flex items-center gap-2">
          <Chip
            chip={{
              kind: "match",
              number: link.number,
              color: link.color,
              proposed: link.status === "proposed",
            }}
            label={`Link ${link.number}`}
          />
          Link {link.number}
        </span>
      }
      subtitle={
        <>
          <span className="font-mono text-ink">{nameOf(leftState, link.left.columnId)}</span> of{" "}
          {leftName} and{" "}
          <span className="font-mono text-ink">{nameOf(rightState, link.right.columnId)}</span> of{" "}
          {rightName} identify the same thing.
        </>
      }
      onClose={close}
      foot={
        !writable ? (
          <Button kind="primary" className="ml-auto" onClick={close}>
            Done
          </Button>
        ) : deleting ? (
          <div className="flex w-full items-center gap-2 bg-rubric-wash px-2 py-1.5">
            <span className="mr-auto text-sm font-semibold">Delete link {link.number}?</span>
            <Button
              kind="danger"
              onClick={() => {
                change((current) => removeLink(current, link.id));
                useCanvasUi.getState().openPanel(null);
              }}
            >
              Delete
            </Button>
            <Button onClick={() => setDeleting(false)}>Keep</Button>
          </div>
        ) : (
          <>
            <Button kind="quiet" className="mr-auto" onClick={() => setDeleting(true)}>
              Delete the link
            </Button>
            <Button kind="primary" onClick={close}>
              Done
            </Button>
          </>
        )
      }
    >
      {!writable && (
        <p className="mb-4 text-sm text-mute" role="status">
          The folder's command is not connected, so this link cannot be changed now.
        </p>
      )}
      <fieldset disabled={!writable} className="contents">
        {writable && link.status === "proposed" && (
          <div className="mb-4 border border-dashed border-ink px-3 py-2">
            <ProposedControls
              what={`link ${link.number}`}
              onAccept={() => change((current) => acceptPart(current, link.id))}
              onReject={() => {
                change((current) => rejectPart(current, link.id));
                useCanvasUi.getState().openPanel(null);
              }}
            />
          </div>
        )}
        <Question title="What kind of link is it?">
          {KINDS.map((item) => (
            <Choice
              key={item.kind}
              name={`kind-${link.id}`}
              label={item.label}
              hint={item.hint}
              checked={rule.kind === item.kind}
              onChange={() => chooseKind(item.kind)}
            />
          ))}
        </Question>

        {rule.kind === "normalized_id" && (
          <Question title="How are the keys cleaned?">
            <NormalizeFields
              value={rule.normalize ?? DEFAULT_NORMALIZE}
              onChange={(normalize) => setRule({ ...rule, normalize })}
            />
            <Check
              label="Also check a second pair of columns, to catch keys shared by different things"
              checked={rule.confirmWith !== null}
              onChange={(on) =>
                setRule({
                  ...rule,
                  confirmWith: on
                    ? { left: leftColumns[0]?.id ?? "", right: rightColumns[0]?.id ?? "" }
                    : null,
                })
              }
            />
            {rule.confirmWith !== null && (
              <div className="grid grid-cols-2 gap-2">
                <Pick
                  label={`In ${leftName}`}
                  mono
                  value={rule.confirmWith.left}
                  options={options(leftColumns)}
                  onChange={(left) =>
                    setRule({
                      ...rule,
                      confirmWith: { left, right: rule.confirmWith?.right ?? "" },
                    })
                  }
                />
                <Pick
                  label={`In ${rightName}`}
                  mono
                  value={rule.confirmWith.right}
                  options={options(rightColumns)}
                  onChange={(right) =>
                    setRule({ ...rule, confirmWith: { left: rule.confirmWith?.left ?? "", right } })
                  }
                />
              </div>
            )}
          </Question>
        )}

        {rule.kind === "normalized_id" && (
          <MatchEvidence
            near={link.left.cardId}
            far={link.right.cardId}
            pairing={pairingFor(rule)}
            rule={rule}
            onApply={setRule}
          />
        )}

        {rule.kind === "name_match" && (
          <div className="mt-4">
            <NameMatchSettings
              settings={rule.nameMatch ?? DEFAULT_NAME_MATCH}
              onChange={(nameMatch) => setRule({ ...rule, nameMatch })}
              left={{ name: leftName, columns: leftColumns }}
              right={{ name: rightName, columns: rightColumns }}
              near={link.left.cardId}
              far={link.right.cardId}
              keyNames={[
                nameOf(leftState, link.left.columnId),
                nameOf(rightState, link.right.columnId),
              ]}
              pairing={pairingFor}
              matcher={
                OFFLINE
                  ? { chosen: null }
                  : using.length === 0
                    ? {
                        chosen: null,
                        unavailable:
                          "No Bring over uses this link yet. Choose the matcher when one does, in the Bring over or on the estimate screen.",
                      }
                    : {
                        chosen: chosenMatcher(plan, using[0] ?? null),
                        onChoose: (model) =>
                          change((current) => withMatcher(current, planDatasets, using, model)),
                      }
              }
            />
          </div>
        )}

        {rule.kind === "time_aware" && rule.window !== null && (
          <Question
            title="Within which window?"
            hint={`The date in ${rightName} falls within a window around the date in ${leftName}.`}
          >
            <div className="grid grid-cols-2 gap-2">
              <Pick
                label={`Date in ${leftName}`}
                mono
                value={rule.window.leftDate}
                options={options(leftColumns)}
                onChange={(leftDate) =>
                  rule.window && setRule({ ...rule, window: { ...rule.window, leftDate } })
                }
              />
              <Pick
                label={`Date in ${rightName}`}
                mono
                value={rule.window.rightDate}
                options={options(rightColumns)}
                onChange={(rightDate) =>
                  rule.window && setRule({ ...rule, window: { ...rule.window, rightDate } })
                }
              />
              <DaysInput
                label="Days before"
                days={rule.window.daysBefore}
                onChange={(daysBefore) =>
                  rule.window && setRule({ ...rule, window: { ...rule.window, daysBefore } })
                }
              />
              <DaysInput
                label="Days after"
                days={rule.window.daysAfter}
                onChange={(daysAfter) =>
                  rule.window && setRule({ ...rule, window: { ...rule.window, daysAfter } })
                }
              />
            </div>
            <Check
              label="A date on either end of the window is inside it"
              checked={rule.window.includeEnds}
              onChange={(includeEnds) =>
                rule.window && setRule({ ...rule, window: { ...rule.window, includeEnds } })
              }
            />
          </Question>
        )}

        {rule.kind !== "name_match" && (
          <Question title="How many keys find a partner">
            <div className="border border-hair px-3 py-2">
              <Counts
                measured={measured}
                rows={["nearRows", "matchedRows", "multipleRows", "unmatchedRows"]}
              />
              <JoinCheckWarning
                found={joinCheck}
                measured={measured}
                settled={link.several != null}
              />
              <MeasuredNote />
            </div>
          </Question>
        )}

        <Question
          title={`When a row of ${leftName} has more than one partner, what comes over?`}
          hint="To count partners or keep each as its own row, use Bring over."
        >
          {LINK_SEVERAL_CHOICES.map((item) => (
            <Choice
              key={item.value}
              name={`several-${link.id}`}
              label={item.label}
              hint={item.hint}
              checked={link.several === item.value}
              onChange={() => change((current) => setLinkSeveral(current, link.id, item.value))}
            />
          ))}
        </Question>

        <SamplePairs
          near={link.left.cardId}
          far={link.right.cardId}
          pairing={{ kind: "link", linkId: link.id }}
        />

        <div className="mt-4 flex flex-col gap-1">
          <label htmlFor={`note-${link.id}`} className="text-xs font-semibold">
            {rule.kind === "name_match" ? "What counts as a match" : "Note"}
          </label>
          <textarea
            id={`note-${link.id}`}
            value={link.note}
            rows={2}
            placeholder={
              rule.kind === "name_match"
                ? "For example: the same active ingredient, whatever the brand."
                : "What makes this link tricky, in your words."
            }
            onChange={(event) =>
              change((current) =>
                updateLink(current, link.id, { note: event.target.value.slice(0, 2000) }),
              )
            }
            className="border border-ink bg-leaf px-2 py-1.5 text-sm"
          />
          {!OFFLINE && rule.kind === "name_match" && rule.nameMatch?.depth?.ai != null && (
            <MatchInstructions link={link} matcher={chosenMatcher(plan, using[0] ?? null)} />
          )}
        </div>
      </fieldset>
    </ToolPanel>
  );
}

/**
 * A count of days the user can clear while typing: the field shows what is typed,
 * and only a whole number of 0 or more is saved, so a cleared field neither saves
 * 0 nor snaps back. Anything else is named as wrong, and leaving the field shows
 * the saved count again.
 */
function DaysInput({
  label,
  days,
  onChange,
}: {
  label: string;
  days: number;
  onChange: (days: number) => void;
}) {
  const [text, setText] = useState(String(days));
  const [shown, setShown] = useState(days);
  if (days !== shown) {
    setShown(days);
    setText(String(days));
  }
  return (
    <Input
      label={label}
      type="number"
      min={0}
      value={text}
      error={
        text.trim() !== "" && readDays(text) === null
          ? "Type a whole number of days, 0 or more."
          : null
      }
      onChange={(next) => {
        setText(next);
        const value = readDays(next);
        if (value !== null && value !== days) {
          setShown(value);
          onChange(value);
        }
      }}
      onBlur={() => setText(String(days))}
    />
  );
}
