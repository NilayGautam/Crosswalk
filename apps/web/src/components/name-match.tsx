"use client";

import {
  type CardColumn,
  IDENTIFIER_MODES,
  type IdentifierMode,
  keptDecisions,
  type MatchRule,
  type NameMatch,
  type Pairing,
  RULES_ONLY,
} from "@crosswalk/contract";
import type { RunModel } from "@crosswalk/contract/models";
import { useEffect, useId, useState } from "react";
import {
  DEPTH_CHOICES,
  DEPTH_WORDS,
  depthChoice,
  fuzzyLine,
  readSimilarity,
  similarityText,
  withCandidates,
  withDepthChoice,
  withFuzzyFirst,
  withFuzzyOn,
  withMatchAt,
} from "@/lib/depth";
import { unmatchedNames } from "@/lib/matcher";
import { type Measured, useMeasure } from "@/lib/measure";
import { moveReviewed, pairsCards, startReviewed } from "@/lib/reviewed";
import { columnName, usePlan, useReader, useWorkspace } from "@/lib/workspace";
import { MatchEvidence } from "./match-evidence";
import { MatcherChoice } from "./matcher";
import { Check, Choice, Counts, MeasuredNote, Pick, Question } from "./panel";
import { SmallButton } from "./plan-ui";

/** The AI step's matcher, as the place that holds the name match chooses and keeps it. */
export interface MatcherProps {
  chosen: { provider: string; model: string } | null;
  /** Left out where no matcher can be chosen yet. */
  onChoose?: (model: RunModel) => void;
  /** Why no matcher can be chosen here, when it cannot. */
  unavailable?: string;
}

export const MODE_WORDS: Record<IdentifierMode, { label: string; hint: string }> = {
  name_no_conflict: {
    label: "The name agrees and no identifier disagrees",
    hint: "When several rows qualify, those agreeing on the most identifiers win. A blank identifier never disagrees.",
  },
  all_agree: {
    label: "The name and every identifier agree",
    hint: "The strictest. A blank identifier does not agree.",
  },
  any_agrees: {
    label: "The name or any identifier agrees",
    hint: "The loosest: one agreeing identifier is enough, even when the names differ.",
  },
  identifiers_only: {
    label: "The identifiers alone, with no name match",
    hint: "Every identifier must agree, and the names are not compared.",
  },
};

/**
 * The name match settings, as the Bring over dialog and a link's panel ask
 * them, in plain words. Each way of combining the name and the identifiers
 * shows the counts the folder's command measured, so they can be compared
 * before one is chosen, and none is recommended. The cleaning is suggested
 * from match evidence, measured under each cleaning.
 *
 * `left` and `right` are the two cards: the near and far cards of a Bring
 * over, or a link's two ends. `pairing` makes the option measured for a
 * given rule. `matcher` is the AI step's matcher, chosen on the deeper panel
 * that an AI step opens.
 */
export function NameMatchSettings({
  settings,
  onChange,
  left,
  right,
  near,
  far,
  pairing,
  matcher,
}: {
  settings: NameMatch;
  onChange: (settings: NameMatch) => void;
  left: { name: string; columns: CardColumn[] };
  right: { name: string; columns: CardColumn[] };
  near: string;
  far: string;
  pairing: (rule: MatchRule) => Pairing | null;
  matcher: MatcherProps;
}) {
  const { sessionId } = useWorkspace();
  const plan = usePlan((state) => state.plan);
  const reader = useReader();
  // Where the decisions are kept changes no count, so it is left out of what is measured.
  const { keepDecisions: _kept, ...measuredSettings } = settings;
  const ruleFor = (mode: IdentifierMode): MatchRule => ({
    kind: "name_match",
    normalize: null,
    confirmWith: null,
    nameMatch: { ...measuredSettings, identifierMode: mode },
    window: null,
  });
  const modes =
    settings.identifiers.length === 0 ? (["name_no_conflict"] as const) : IDENTIFIER_MODES;
  const options = modes.map((mode) => pairing(ruleFor(mode)));
  const ready = options.every((option) => option !== null);
  const measured = useMeasure(sessionId, plan, near, far, ready ? (options as Pairing[]) : null);
  const set = (change: Partial<NameMatch>) => onChange({ ...settings, ...change });
  const current: MatchRule = {
    kind: "name_match",
    normalize: null,
    confirmWith: null,
    nameMatch: settings,
    window: null,
  };
  const columnOptions = (columns: CardColumn[]) =>
    columns.map((column) => ({ value: column.id, label: columnName(column.name) }));
  const cards = pairsCards(reader);
  const reviewed = settings.reviewed ?? null;
  const reviewedCard =
    reviewed === null ? undefined : cards.find((card) => card.id === reviewed.cardId);
  const started = startReviewed(cards, [near, far]);

  return (
    <div className="flex flex-col">
      <Question title="Do you expect exact matches?">
        <Choice
          name="expect-exact"
          label="Yes, the names are written the same way"
          hint="Names are compared as written, only trimmed."
          checked={settings.expectExact}
          onChange={() => set({ expectExact: true })}
        />
        <Choice
          name="expect-exact"
          label="No, clean them first"
          checked={!settings.expectExact}
          onChange={() => set({ expectExact: false })}
        />
      </Question>

      <Question
        title="Clean the names first?"
        hint="Both names are cleaned the same way, in this order."
      >
        {(
          [
            ["case", "Ignore upper and lower case"],
            ["punctuation", "Strip punctuation"],
            ["legalSuffixes", "Strip legal suffixes such as Inc, Corp, and LLC"],
            ["spaces", "Collapse extra spaces"],
          ] as const
        ).map(([key, label]) => (
          <Check
            key={key}
            label={label}
            disabled={settings.expectExact}
            checked={!settings.expectExact && settings.clean[key]}
            onChange={(checked) => set({ clean: { ...settings.clean, [key]: checked } })}
          />
        ))}
      </Question>

      <MatchEvidence
        near={near}
        far={far}
        pairing={pairing(current)}
        rule={current}
        onApply={(made) =>
          made.nameMatch !== null &&
          set({ expectExact: made.nameMatch.expectExact, clean: made.nameMatch.clean })
        }
      />

      <Question
        title="Are there other identifiers in both datasets that can confirm a match?"
        hint="For example state, ticker, or CUSIP. Pick the column on each side."
      >
        {settings.identifiers.map((pair, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a pair has no id of its own and the list is short
          <div key={index} className="flex items-end gap-2">
            <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
              <Pick
                label={`In ${left.name}`}
                mono
                value={pair.left}
                options={columnOptions(left.columns)}
                onChange={(value) =>
                  set({
                    identifiers: settings.identifiers.map((item, at) =>
                      at === index ? { ...item, left: value } : item,
                    ),
                  })
                }
              />
              <Pick
                label={`In ${right.name}`}
                mono
                value={pair.right}
                options={columnOptions(right.columns)}
                onChange={(value) =>
                  set({
                    identifiers: settings.identifiers.map((item, at) =>
                      at === index ? { ...item, right: value } : item,
                    ),
                  })
                }
              />
            </div>
            <SmallButton
              className="mb-1"
              onClick={() => {
                const identifiers = settings.identifiers.filter((_, at) => at !== index);
                set(
                  identifiers.length === 0
                    ? { identifiers, identifierMode: "name_no_conflict" }
                    : { identifiers },
                );
              }}
              aria-label={`Remove identifier ${index + 1}`}
            >
              Remove
            </SmallButton>
          </div>
        ))}
        {left.columns[0] !== undefined &&
          right.columns[0] !== undefined &&
          settings.identifiers.length < 10 && (
            <div>
              <SmallButton
                onClick={() =>
                  set({
                    identifiers: [
                      ...settings.identifiers,
                      { left: left.columns[0]?.id ?? "", right: right.columns[0]?.id ?? "" },
                    ],
                  })
                }
              >
                Add an identifier
              </SmallButton>
            </div>
          )}
      </Question>

      <Question
        title={
          settings.identifiers.length === 0
            ? "What the name match finds"
            : "How should the name and the identifiers combine?"
        }
        hint="Compare the counts before you choose. Crosswalk does not recommend a way of combining."
      >
        {modes.map((mode, index) =>
          settings.identifiers.length === 0 ? (
            <div key={mode} className="border border-hair px-3 py-2">
              <Counts
                measured={measured}
                index={index}
                rows={["pairs", "multipleRows", "unmatchedRows"]}
              />
            </div>
          ) : (
            <Choice
              key={mode}
              name="identifier-mode"
              label={MODE_WORDS[mode].label}
              hint={MODE_WORDS[mode].hint}
              checked={settings.identifierMode === mode}
              onChange={() =>
                // Names are not compared by identifiers alone, so neither are close ones.
                set(
                  mode === "identifiers_only"
                    ? { identifierMode: mode, depth: RULES_ONLY }
                    : { identifierMode: mode },
                )
              }
            >
              <Counts
                measured={measured}
                index={index}
                rows={["pairs", "multipleRows", "unmatchedRows"]}
              />
            </Choice>
          ),
        )}
        <MeasuredNote />
      </Question>

      <Question
        title="Pairs you have already checked"
        hint="Optional. A card of name pairs you trust is applied first, before any rule: a pair marked same makes a match, and a pair marked never stops a match whatever the rules find."
      >
        <Check
          label="Use a card of pairs I have checked"
          hint={
            started === null
              ? "No card on the canvas has two columns for the two names."
              : "Its names are cleaned the same way as the names above."
          }
          disabled={started === null && reviewed === null}
          checked={reviewed !== null}
          onChange={(checked) => set({ reviewed: checked ? started : null })}
        />
        {reviewed !== null && (
          <div className="flex flex-col gap-2">
            <Pick
              label="The card"
              value={reviewed.cardId}
              options={[
                ...(reviewedCard === undefined
                  ? [{ value: reviewed.cardId, label: "A removed card" }]
                  : []),
                ...cards.map((card) => ({ value: card.id, label: card.name })),
              ]}
              onChange={(cardId) => {
                const card = cards.find((item) => item.id === cardId);
                if (card !== undefined) {
                  set({ reviewed: moveReviewed(reviewed, card) });
                }
              }}
            />
            {reviewedCard !== undefined && (
              <div className="grid grid-cols-2 gap-2">
                <Pick
                  label={`Names like ${left.name}`}
                  mono
                  value={reviewed.nearColumn}
                  options={columnOptions(reviewedCard.columns)}
                  onChange={(nearColumn) => set({ reviewed: { ...reviewed, nearColumn } })}
                />
                <Pick
                  label={`Names like ${right.name}`}
                  mono
                  value={reviewed.farColumn}
                  options={columnOptions(reviewedCard.columns)}
                  onChange={(farColumn) => set({ reviewed: { ...reviewed, farColumn } })}
                />
                <div className="col-span-2">
                  <Pick
                    label="Verdict"
                    mono
                    value={reviewed.verdictColumn ?? ""}
                    options={[
                      { value: "", label: "None: every pair is the same" },
                      ...columnOptions(reviewedCard.columns),
                    ]}
                    onChange={(value) =>
                      set({ reviewed: { ...reviewed, verdictColumn: value === "" ? null : value } })
                    }
                  />
                  <p className="mt-1 text-xs text-mute">
                    A verdict reads same, yes, true, or 1, or never, no, false, or 0. A blank
                    verdict means same.
                  </p>
                </div>
              </div>
            )}
          </div>
        )}
      </Question>

      <MatchDepth
        settings={settings}
        onChange={onChange}
        measured={measured}
        index={Math.max(0, (modes as readonly IdentifierMode[]).indexOf(settings.identifierMode))}
        matcher={matcher}
      />

      <Question
        title="Where should each row's match decision be kept?"
        hint="Every row ends as a match or no match, with where it came from and why."
      >
        <Choice
          name="keep-decisions"
          label="Keep each row's match decision in the run's folder"
          checked={keptDecisions(settings) === "run_folder"}
          onChange={() => set({ keepDecisions: "run_folder" })}
        />
        <Choice
          name="keep-decisions"
          label="Also add the match source and reason as columns"
          hint="They can then go into an output file like any other column."
          checked={keptDecisions(settings) === "output"}
          onChange={() => set({ keepDecisions: "output" })}
        />
      </Question>
    </div>
  );
}

/**
 * How far matching goes after the rules: no further, fuzzy matching on raw
 * or cleaned names stopping at a similarity, or an AI step, which opens the
 * deeper panel of its own settings and its matcher. The count fuzzy matching
 * would add is measured with the other counts, for the way of combining
 * chosen.
 */
function MatchDepth({
  settings,
  onChange,
  measured,
  index,
  matcher,
}: {
  settings: NameMatch;
  onChange: (settings: NameMatch) => void;
  measured: Measured;
  index: number;
  matcher: MatcherProps;
}) {
  const chosen = depthChoice(settings);
  const byIdentifiers = settings.identifierMode === "identifiers_only";
  const fuzzy = settings.depth?.fuzzy ?? null;
  const count = measured.status === "done" ? measured.counts[index] : undefined;
  const line = fuzzyLine(count);
  return (
    <Question
      title="How far should matching go?"
      hint="Exact matches always count. Fuzzy matching only looks at rows the rules left without a partner, and can pair names that are not the same."
    >
      {DEPTH_CHOICES.map((choice) => {
        const fuzzyChoice = choice === "fuzzy_raw" || choice === "fuzzy_cleaned";
        const comparesNames = fuzzyChoice || choice === "ai";
        const disabled = comparesNames && byIdentifiers;
        const hint =
          comparesNames && byIdentifiers
            ? "Pairing by the identifiers alone compares no names."
            : choice === "ai"
              ? "An AI chooses among the closest names for each row the rules left without a partner."
              : choice === "fuzzy_raw"
                ? "Names as written, only trimmed."
                : choice === "fuzzy_cleaned"
                  ? "Names cleaned the same way as above."
                  : undefined;
        return (
          <Choice
            key={choice}
            name="match-depth"
            label={DEPTH_WORDS[choice]}
            hint={hint}
            disabled={disabled}
            checked={chosen === choice}
            onChange={() => onChange({ ...settings, depth: withDepthChoice(settings, choice) })}
          >
            {chosen === choice && fuzzyChoice && fuzzy !== null ? (
              <div className="flex flex-col gap-1">
                <Similarity
                  value={fuzzy.matchAt}
                  onChange={(matchAt) => onChange(withMatchAt(settings, matchAt))}
                />
                {measured.status === "failed" || measured.status === "idle" ? null : (
                  <p className="text-xs text-mute" aria-live="polite">
                    {line ?? "Measuring how many rows it would match..."}
                  </p>
                )}
              </div>
            ) : undefined}
          </Choice>
        );
      })}
      {chosen === "ai" && fuzzy !== null && (
        <AiStep
          settings={settings}
          onChange={onChange}
          names={unmatchedNames(count)}
          matcher={matcher}
        />
      )}
    </Question>
  );
}

/**
 * The AI step's own settings: which names the fuzzy step compares to find the
 * close ones, how many it offers the AI, and whether the closest name may
 * still match without asking when it is similar enough; then which matcher.
 */
function AiStep({
  settings,
  onChange,
  names,
  matcher,
}: {
  settings: NameMatch;
  onChange: (settings: NameMatch) => void;
  names: number | null;
  matcher: MatcherProps;
}) {
  const fuzzy = settings.depth?.fuzzy ?? null;
  if (fuzzy === null) {
    return null;
  }
  return (
    <div className="mt-2 flex flex-col gap-2 border-t border-hair pt-3">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Pick
          label="Find close names among"
          value={fuzzy.on}
          options={[
            { value: "cleaned", label: "Names cleaned as above" },
            { value: "raw", label: "Names as written, trimmed" },
          ]}
          onChange={(on) => onChange(withFuzzyOn(settings, on))}
        />
        <Pick
          label="Close names offered for each row"
          value={String(fuzzy.candidates)}
          options={Array.from({ length: 10 }, (_, at) => ({
            value: String(at + 1),
            label: String(at + 1),
          }))}
          onChange={(value) => onChange(withCandidates(settings, Number(value)))}
        />
      </div>
      <Check
        label="Match the closest name without asking the AI when it is very similar"
        hint="Rows at or above the similarity match by fuzzy matching, and only the rest go to the AI."
        checked={fuzzy.matchAt !== null}
        onChange={(on) => onChange(withFuzzyFirst(settings, on))}
      />
      {fuzzy.matchAt !== null && (
        <Similarity
          value={fuzzy.matchAt}
          onChange={(matchAt) => onChange(withMatchAt(settings, matchAt))}
        />
      )}
      <MatcherChoice
        names={names}
        shape={{ candidates: fuzzy.candidates, identifiers: settings.identifiers.length }}
        chosen={matcher.chosen}
        {...(matcher.onChoose === undefined ? {} : { onChoose: matcher.onChoose })}
        {...(matcher.unavailable === undefined ? {} : { unavailable: matcher.unavailable })}
      />
    </div>
  );
}

/** "Match the closest name when it is at least [0.90] similar", the number read as it is typed. */
function Similarity({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState(similarityText(value));
  // A value changed from outside, such as by the chat, is shown as it now is.
  useEffect(() => {
    setText((typed) => {
      const read = readSimilarity(typed);
      return "value" in read && read.value === value ? typed : similarityText(value);
    });
  }, [value]);
  const read = readSimilarity(text);
  const error = "error" in read ? read.error : null;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
        <span>Match the closest name when it is at least</span>
        <input
          id={id}
          type="number"
          min={0}
          max={1}
          step={0.01}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            const next = readSimilarity(event.target.value);
            if ("value" in next) {
              onChange(next.value);
            }
          }}
          onBlur={() => {
            if (error === null && value !== null) {
              setText(similarityText(value));
            }
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className={`min-h-9 w-20 border bg-leaf px-2 font-mono text-sm ${error ? "border-rubric" : "border-ink"}`}
        />
        <span>similar</span>
      </label>
      {error && (
        <p id={`${id}-error`} className="text-xs font-medium text-rubric-deep">
          {error}
        </p>
      )}
    </div>
  );
}
