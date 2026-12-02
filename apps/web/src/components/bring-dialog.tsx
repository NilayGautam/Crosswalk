"use client";

import {
  type CardColumn,
  DEFAULT_NAME_MATCH,
  DEFAULT_NORMALIZE,
  liveColumns,
  type MatchKind,
  type MatchRule,
  type NameMatch,
  type Normalize,
  orientedPairing,
  type Pairing,
  type SeveralPartners,
} from "@crosswalk/contract";
import type { RunModel } from "@crosswalk/contract/models";
import { useEffect, useMemo, useRef, useState } from "react";
import { plural, readWhole } from "@/lib/format";
import { unmatchedNames, withMatcher } from "@/lib/matcher";
import { useMeasure } from "@/lib/measure";
import { OFFLINE } from "@/lib/mode";
import {
  addBringOver,
  type BringChoice,
  bringOverOntoFile,
  linkRunsHere,
  setLinkSeveral,
} from "@/lib/plan-edit";
import {
  columnName,
  useCanvasUi,
  usePlan,
  usePlanChange,
  useReader,
  useWorkspace,
} from "@/lib/workspace";
import { JoinCheckWarning, useJoinCheck, withJoinCheck } from "./join-check";
import { MatchEvidence } from "./match-evidence";
import { MatcherChoice } from "./matcher";
import { NameMatchSettings } from "./name-match";
import { Check, Choice, Counts, Input, MeasuredNote, Pick, Question, ToolPanel } from "./panel";
import { Chip } from "./plan-ui";
import { SamplePairs } from "./sample-pairs";
import { Button } from "./ui";

type Way = MatchKind | "link";

const WAYS: { way: Way; label: string; hint: string }[] = [
  {
    way: "exact",
    label: "Exactly",
    hint: "The two key columns hold the same values, written the same way.",
  },
  {
    way: "normalized_id",
    label: "By a cleaned identifier",
    hint: "The same identifier written differently: trimmed, without punctuation, one case, padded with zeros.",
  },
  {
    way: "name_match",
    label: "By the built-in name match",
    hint: "Company, person, or organization names written differently, cleaned by rules you choose.",
  },
  {
    way: "time_aware",
    label: "Within a date window",
    hint: "The keys agree, and a date on the other card falls within a window around a date on this one.",
  },
  { way: "link", label: "Through a link already drawn", hint: "Use a link's kind and settings." },
];

const SEVERAL: { value: SeveralPartners; label: string; hint: string }[] = [
  {
    value: "first",
    label: "Take the first",
    hint: "The first partner, in the other card's order. Rows stay as they are.",
  },
  {
    value: "all",
    label: "Keep them all as extra rows",
    hint: "One row per pair. This changes what one row is.",
  },
  {
    value: "count",
    label: "Count them",
    hint: "One column with the number of partners, instead of their cells.",
  },
  {
    value: "list",
    label: "List them in one cell",
    hint: "Every partner's value in one cell, one per line.",
  },
];

/**
 * The Bring over dialog. It asks how the rows of the two cards pair, with a
 * single accepted link already chosen, and what to do when several rows match,
 * and recommends neither. When
 * every partner is kept it asks where the extra rows go, with a picture and
 * the measured counts for each answer.
 */
export function BringDialog({
  near,
  far,
  columns: initial,
  fileId,
}: {
  near: string;
  far: string;
  columns: string[];
  fileId: string | null;
}) {
  const reader = useReader();
  const { sessionId, planDatasets } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const change = usePlanChange();
  const close = () => useCanvasUi.getState().openPanel(null);
  const nearColumns = liveColumns(reader.final(near));
  const farColumns = liveColumns(reader.final(far));
  const nearName = reader.name(near);
  const farName = reader.name(far);
  const links = plan.links.filter(
    (link) =>
      (link.left.cardId === near && link.right.cardId === far) ||
      (link.left.cardId === far && link.right.cardId === near),
  );

  const [columns, setColumns] = useState<string[]>(initial);
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  // A link whose name match ends with an online-only step cannot run here, so a Bring over
  // from it is not offered: the page keeps such steps already saved, and makes no new one.
  const runsHere = (link: (typeof links)[number]) => linkRunsHere(link, OFFLINE);
  // A single accepted link between the two cards is the way already drawn for them, so it is
  // chosen when it runs on this page; a proposed link is a suggestion and is never chosen for them. With two or more
  // links the link choice is listed first too, and the user picks.
  const only = links.length === 1 ? links[0] : undefined;
  const drawn = only?.status === "confirmed" && runsHere(only) ? only : undefined;
  const [way, setWay] = useState<Way | null>(drawn === undefined ? null : "link");
  const [chosenLink, setLinkId] = useState(drawn?.id ?? links.find(runsHere)?.id ?? "");
  // Offline, the plan can change while the dialog is open (a pushed plan), so the chosen link
  // must still be there and run here. The hosted dialog keeps its choice as it always has.
  const linkId =
    !OFFLINE || links.some((link) => link.id === chosenLink && runsHere(link)) ? chosenLink : "";
  const [normalize, setNormalize] = useState<Normalize>(DEFAULT_NORMALIZE);
  const [nameMatch, setNameMatch] = useState<NameMatch>(DEFAULT_NAME_MATCH);
  const [dates, setDates] = useState({
    left: "",
    right: "",
    before: "0",
    after: "365",
    ends: true,
  });
  const offered = WAYS.filter((item) => item.way !== "link" || links.length > 0);
  const ways =
    drawn === undefined && links.length < 2
      ? offered
      : [
          ...offered.filter((item) => item.way === "link"),
          ...offered.filter((item) => item.way !== "link"),
        ];
  // A link's answer to several partners is what a Bring over through it starts with, when the
  // near card is the link's left card; choosing first or list here becomes the link's answer.
  const linkAnswer =
    way === "link"
      ? (links.find((link) => link.id === linkId && link.left.cardId === near)?.several ?? null)
      : null;
  const [chosenSeveral, setSeveral] = useState<SeveralPartners | null>(null);
  const several = chosenSeveral ?? linkAnswer;
  // The link a first or list pick here answers for: the chosen link, with the near card its left.
  const answeredLink =
    way === "link"
      ? links.find((link) => link.id === linkId && link.left.cardId === near)
      : undefined;
  const [allRows, setAllRows] = useState<"new_card" | "in_place" | null>(null);
  // The AI step's matcher, kept for the Bring over this dialog makes.
  const [matcher, setMatcher] = useState<RunModel | null>(null);
  const warning = useRef<HTMLParagraphElement>(null);
  // Growing in place warns at the foot of its choice, so the warning is brought fully into view.
  useEffect(() => {
    if (allRows === "in_place") {
      warning.current?.scrollIntoView({ block: "nearest" });
    }
  }, [allRows]);

  const rule = (kind: MatchKind): MatchRule | null => {
    switch (kind) {
      case "exact":
        return { kind, normalize: null, confirmWith: null, nameMatch: null, window: null };
      case "normalized_id":
        return { kind, normalize, confirmWith: null, nameMatch: null, window: null };
      case "name_match":
        return { kind, normalize: null, confirmWith: null, nameMatch, window: null };
      case "time_aware": {
        const before = readWhole(dates.before);
        const after = readWhole(dates.after);
        if (
          dates.left === "" ||
          dates.right === "" ||
          before === null ||
          after === null ||
          before < 0 ||
          after < 0
        ) {
          return null;
        }
        return {
          kind,
          normalize: null,
          confirmWith: null,
          nameMatch: null,
          window: {
            leftDate: dates.left,
            rightDate: dates.right,
            daysBefore: before,
            daysAfter: after,
            includeEnds: dates.ends,
          },
        };
      }
    }
  };
  const idRule: MatchRule = {
    kind: "normalized_id",
    normalize,
    confirmWith: null,
    nameMatch: null,
    window: null,
  };
  const pairingFor = (made: MatchRule | null): Pairing | null =>
    made === null || left === "" || right === ""
      ? null
      : { kind: "columns", left, right, rule: made };
  const pairing: Pairing | null =
    way === null
      ? null
      : way === "link"
        ? links.every((link) => link.id !== linkId)
          ? null
          : { kind: "link", linkId }
        : pairingFor(rule(way));
  const joinCheck = useJoinCheck(near, far, pairing);
  const measured = useMeasure(
    sessionId,
    plan,
    near,
    far,
    pairing === null ? null : withJoinCheck(pairing, joinCheck),
  );
  // A name match that ends with an AI step, its own or its link's, chooses its matcher here.
  const paired = pairing === null ? null : orientedPairing(plan, pairing, near, far);
  const aiMatch = paired?.rule.kind === "name_match" ? paired.rule.nameMatch : null;
  const matchesByAi = !OFFLINE && aiMatch?.depth?.ai != null && aiMatch.depth.fuzzy !== null;
  const matcherProps = {
    chosen: matcher === null ? null : { provider: matcher.provider, model: matcher.id },
    onChoose: setMatcher,
  };
  const ready =
    pairing !== null &&
    several !== null &&
    (several === "count" || columns.length > 0) &&
    (several !== "all" || allRows !== null);

  const confirm = () => {
    if (!ready || pairing === null || several === null) {
      return;
    }
    const choice: BringChoice = {
      near,
      far,
      columns,
      pairing,
      multiple: several,
      allRows: allRows ?? "in_place",
    };
    const made =
      fileId === null
        ? addBringOver(plan, choice, nearName, farName)
        : bringOverOntoFile(plan, planDatasets, fileId, choice, nearName, farName);
    const chosen =
      matcher === null || !matchesByAi
        ? made.plan
        : withMatcher(made.plan, planDatasets, [made.stepId ?? made.cardId], matcher);
    // A first or list Bring over through a link, onto its left card, is the link's answer too,
    // so the link and the columns it brought never disagree.
    const through = links.find(
      (link) => pairing.kind === "link" && link.id === pairing.linkId && link.left.cardId === near,
    );
    const answered =
      through !== undefined && (several === "first" || several === "list")
        ? setLinkSeveral(chosen, through.id, several)
        : chosen;
    change(() => answered);
    const ui = useCanvasUi.getState();
    ui.openPanel(null);
    ui.announce(
      made.stepId === null
        ? `Made a new card with one row per pair of ${nearName} and ${farName}.`
        : `Brought ${several === "count" ? "a count" : plural(columns.length, "column")} over from ${farName} onto ${nearName}.`,
    );
  };

  const keyOptions = (list: CardColumn[]) => [
    { value: "", label: "Choose a column" },
    ...list.map((column) => ({ value: column.id, label: columnName(column.name) })),
  ];
  const keys = (
    <div className="grid grid-cols-2 gap-2">
      <Pick
        label={`Key in ${nearName}`}
        mono
        value={left}
        options={keyOptions(nearColumns)}
        onChange={setLeft}
      />
      <Pick
        label={`Key in ${farName}`}
        mono
        value={right}
        options={keyOptions(farColumns)}
        onChange={setRight}
      />
    </div>
  );
  const nameFor = (id: string) =>
    columnName(farColumns.find((column) => column.id === id)?.name ?? "");

  return (
    <ToolPanel
      placement="center"
      label={`Bring over from ${farName} onto ${nearName}`}
      title={
        <>
          Bring over from <span className="font-mono">{farName}</span> onto{" "}
          <span className="font-mono">{nearName}</span>
        </>
      }
      subtitle={
        drawn !== undefined && way === "link" && linkId === drawn.id
          ? `Link ${drawn.number} already says how the rows pair; choose another way if you want one. Then choose what to do when several match.`
          : "Choose how the rows of the two cards pair, and what to do when several match. Crosswalk recommends neither."
      }
      onClose={close}
      foot={
        <>
          {!ready && (
            <p className="mr-auto text-xs text-mute">
              Answer each question to bring the columns over.
            </p>
          )}
          <Button onClick={close}>Cancel</Button>
          <Button kind="primary" disabled={!ready} onClick={confirm}>
            Bring over
          </Button>
        </>
      }
    >
      <Question title="Which columns come over?">
        <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
          {farColumns.map((column) => (
            <Check
              key={column.id}
              label={<span className="font-mono">{columnName(column.name)}</span>}
              checked={columns.includes(column.id)}
              disabled={several === "count"}
              onChange={(checked) =>
                setColumns((list) =>
                  checked ? [...list, column.id] : list.filter((id) => id !== column.id),
                )
              }
            />
          ))}
        </div>
        {columns.length > 0 && several !== "count" && (
          <p className="text-xs text-mute">
            Coming over:{" "}
            <span className="font-mono text-ink">{columns.map(nameFor).join(", ")}</span>
          </p>
        )}
      </Question>

      <Question title="How do the rows pair?">
        {ways.map((item) => (
          <Choice
            key={item.way}
            name="pairing"
            label={item.label}
            hint={item.hint}
            checked={way === item.way}
            onChange={() => setWay(item.way)}
          >
            {way === item.way &&
              (item.way === "link" ? (
                <div className="flex flex-col gap-2">
                  {links.map((link) => (
                    <label key={link.id} className="flex items-center gap-2 text-sm">
                      <input
                        type="radio"
                        className="choice"
                        name="bring-link"
                        checked={linkId === link.id}
                        disabled={!runsHere(link)}
                        onChange={() => setLinkId(link.id)}
                      />
                      <Chip
                        chip={{
                          kind: "match",
                          number: link.number,
                          color: link.color,
                          proposed: link.status === "proposed",
                        }}
                        label={`Link ${link.number}`}
                      />
                      <span>
                        Link {link.number}, {kindWords(link.rule.kind)}
                        {!runsHere(link) &&
                          " (runs only online, so it cannot be brought over here)"}
                      </span>
                    </label>
                  ))}
                  {matchesByAi && aiMatch !== null && aiMatch.depth?.fuzzy != null && (
                    <MatcherChoice
                      names={unmatchedNames(
                        measured.status === "done" ? measured.counts[0] : undefined,
                      )}
                      shape={{
                        candidates: aiMatch.depth.fuzzy.candidates,
                        identifiers: aiMatch.identifiers.length,
                      }}
                      {...matcherProps}
                    />
                  )}
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {keys}
                  {item.way === "normalized_id" && (
                    <>
                      <NormalizeFields value={normalize} onChange={setNormalize} />
                      <MatchEvidence
                        near={near}
                        far={far}
                        pairing={pairingFor(idRule)}
                        rule={idRule}
                        onApply={(made) => made.normalize !== null && setNormalize(made.normalize)}
                      />
                    </>
                  )}
                  {item.way === "time_aware" && (
                    <div className="grid grid-cols-2 gap-2">
                      <Pick
                        label={`Date in ${nearName}`}
                        mono
                        value={dates.left}
                        options={keyOptions(nearColumns)}
                        onChange={(value) => setDates({ ...dates, left: value })}
                      />
                      <Pick
                        label={`Date in ${farName}`}
                        mono
                        value={dates.right}
                        options={keyOptions(farColumns)}
                        onChange={(value) => setDates({ ...dates, right: value })}
                      />
                      <Input
                        label="Days before"
                        type="number"
                        min={0}
                        value={dates.before}
                        onChange={(value) => setDates({ ...dates, before: value })}
                      />
                      <Input
                        label="Days after"
                        type="number"
                        min={0}
                        value={dates.after}
                        onChange={(value) => setDates({ ...dates, after: value })}
                      />
                      <div className="col-span-2">
                        <Check
                          label="A date on either end of the window is inside it"
                          checked={dates.ends}
                          onChange={(ends) => setDates({ ...dates, ends })}
                        />
                      </div>
                    </div>
                  )}
                  {item.way === "name_match" && (
                    <NameMatchSettings
                      settings={nameMatch}
                      onChange={setNameMatch}
                      left={{ name: nearName, columns: nearColumns }}
                      right={{ name: farName, columns: farColumns }}
                      near={near}
                      far={far}
                      keyNames={[
                        columnName(nearColumns.find((column) => column.id === left)?.name ?? ""),
                        nameFor(right),
                      ]}
                      pairing={pairingFor}
                      matcher={matcherProps}
                    />
                  )}
                </div>
              ))}
          </Choice>
        ))}
        {pairing !== null && way !== "name_match" && (
          <div className="border border-hair px-3 py-2">
            <Counts
              measured={measured}
              rows={["pairs", "matchedRows", "multipleRows", "unmatchedRows"]}
            />
            <JoinCheckWarning
              found={joinCheck}
              measured={measured}
              settled={linkAnswer !== null || (several !== null && several !== "first")}
            />
            <MeasuredNote />
          </div>
        )}
        {pairing !== null && <SamplePairs near={near} far={far} pairing={pairing} />}
      </Question>

      <Question
        title="When several rows match, what then?"
        hint={
          answeredLink === undefined
            ? undefined
            : `Taking the first or listing them becomes link ${answeredLink.number}'s answer, and its other Bring overs that take the first or list them follow it.`
        }
      >
        {SEVERAL.map((item) => (
          <Choice
            key={item.value}
            name="several"
            label={item.label}
            hint={item.hint}
            checked={several === item.value}
            onChange={() => setSeveral(item.value)}
          />
        ))}
      </Question>

      {several === "all" && (
        <Question
          title="Where do the extra rows go?"
          hint="Keeping every partner changes what one row is, so choose each time."
        >
          <Choice
            name="all-rows"
            label={`A new card beside ${nearName}, with one row per pair`}
            hint={
              fileId === null
                ? `${nearName} stays as it is.`
                : "A file is made from one card, so this file's rows can only grow in place."
            }
            checked={allRows === "new_card"}
            disabled={fileId !== null}
            onChange={() => setAllRows("new_card")}
          >
            <RowsPicture growsInPlace={false} />
            <Counts
              measured={measured}
              rows={["nearRows", "rowsWithAll", "multipleRows", "unmatchedRows"]}
            />
          </Choice>
          <Choice
            name="all-rows"
            label={`Grow ${nearName} in place to one row per pair`}
            checked={allRows === "in_place"}
            onChange={() => setAllRows("in_place")}
          >
            <RowsPicture growsInPlace />
            <Counts
              measured={measured}
              rows={["nearRows", "rowsWithAll", "multipleRows", "unmatchedRows"]}
            />
            {allRows === "in_place" && (
              <p
                ref={warning}
                role="note"
                className="mt-2 border border-rubric bg-rubric-wash px-3 py-2 text-xs font-medium text-ink"
              >
                Later steps and output files built on <span className="font-mono">{nearName}</span>{" "}
                will count one row per pair, not one row per row it has now.
              </p>
            )}
          </Choice>
        </Question>
      )}
    </ToolPanel>
  );
}

function kindWords(kind: MatchKind): string {
  return {
    exact: "exact",
    normalized_id: "cleaned identifier",
    name_match: "name match",
    time_aware: "within a date window",
  }[kind];
}

/** How a cleaned identifier is cleaned, in the order it is cleaned. */
export function NormalizeFields({
  value,
  onChange,
}: {
  value: Normalize;
  onChange: (value: Normalize) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Check
        label="Trim spaces"
        checked={value.trim}
        onChange={(trim) => onChange({ ...value, trim })}
      />
      <Check
        label="Strip punctuation"
        checked={value.stripPunctuation}
        onChange={(stripPunctuation) => onChange({ ...value, stripPunctuation })}
      />
      <div className="grid grid-cols-2 gap-2">
        <Pick
          label="Case"
          value={value.case}
          options={[
            { value: "upper", label: "Upper case" },
            { value: "lower", label: "Lower case" },
            { value: "keep", label: "As written" },
          ]}
          onChange={(next) => onChange({ ...value, case: next })}
        />
        <Input
          label="Pad with zeros to"
          type="number"
          min={1}
          max={64}
          placeholder="No padding"
          value={value.padZerosTo === null ? "" : String(value.padZerosTo)}
          onChange={(text) => {
            const number = Number(text);
            onChange({
              ...value,
              padZerosTo:
                text === "" || !Number.isInteger(number) || number < 1
                  ? null
                  : Math.min(number, 64),
            });
          }}
        />
      </div>
    </div>
  );
}

/**
 * A small picture of the rows before and after keeping every partner: three
 * rows of the card, the first with two partners and the last with none. A
 * new card is drawn beside the card, which stays as it was; growing in place
 * draws the card itself longer.
 */
export function RowsPicture({ growsInPlace }: { growsInPlace: boolean }) {
  const rows = useMemo(
    () => [
      { label: "A", partner: "1" },
      { label: "A", partner: "2", extra: true },
      { label: "B", partner: "3" },
      { label: "C", partner: "" },
    ],
    [],
  );
  const cell = 12;
  const card = (
    x: number,
    title: string,
    items: { label: string; partner?: string; extra?: boolean }[],
    partners: boolean,
  ) => (
    <g transform={`translate(${x} 0)`}>
      <text x="0" y="9" className="fill-mute text-[9px]">
        {title}
      </text>
      <rect
        x="0.5"
        y="14.5"
        width={partners ? 66 : 32}
        height={items.length * cell + 4}
        className="fill-leaf stroke-ink"
      />
      {items.map((item, index) => {
        const y = 18 + index * cell;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing
          <g key={index}>
            {item.extra && (
              <rect
                x="1"
                y={y - 1}
                width={partners ? 65 : 31}
                height={cell}
                className="fill-wash"
              />
            )}
            <text x="7" y={y + 8} className="fill-ink font-mono text-[9px]">
              {item.label}
            </text>
            {partners && (
              <text
                x="34"
                y={y + 8}
                className={`font-mono text-[9px] ${item.partner === "" ? "fill-mute" : "fill-ink"}`}
              >
                {item.partner === "" ? "blank" : item.partner}
              </text>
            )}
            {partners && (
              <line x1="28.5" x2="28.5" y1={y - 1} y2={y + cell - 1} className="stroke-hair" />
            )}
          </g>
        );
      })}
    </g>
  );
  const before = [{ label: "A" }, { label: "B" }, { label: "C" }];
  return (
    <figure className="my-2">
      <svg
        viewBox="0 0 220 72"
        width="220"
        height="72"
        role="img"
        aria-label={
          growsInPlace
            ? "Before, the card has 3 rows. After, the same card has 4: one row per pair, and one for the row with no partner."
            : "Before, the card has 3 rows. After, it still has 3, and a new card beside it has 4: one row per pair, and one for the row with no partner."
        }
      >
        {card(0, "Now", before, false)}
        <path d="M44 38h18m-4 -4l4 4-4 4" className="fill-none stroke-ink" />
        {growsInPlace ? (
          card(72, "After, the same card", rows, true)
        ) : (
          <>
            {card(72, "After", before, false)}
            {card(124, "New card", rows, true)}
          </>
        )}
      </svg>
      <figcaption className="text-xs text-mute">
        {growsInPlace
          ? "The card itself becomes one row per pair. A row with two partners appears twice."
          : "The card stays as it is. The new card has one row per pair."}
      </figcaption>
    </figure>
  );
}
