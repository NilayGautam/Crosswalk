"use client";

import {
  type CardColumn,
  DEFAULT_FUZZY,
  guessNameKind,
  IDENTIFIER_MODES,
  type IdentifierMode,
  keptDecisions,
  type Lexical,
  type MatchRule,
  matchDepth,
  NAME_KINDS,
  type NameKind,
  type NameMatch,
  type Pairing,
  RULES_ONLY,
  SCORERS,
} from "@crosswalk/contract";
import type { RunModel } from "@crosswalk/contract/models";
import { useEffect, useId, useState } from "react";
import {
  cleaningOf,
  fuzzyLine,
  KIND_WORDS,
  NO_CLEANING,
  RUNG_WORDS,
  RUNGS,
  readSimilarity,
  readWeight,
  rungOf,
  SCORER_WORDS,
  similarityText,
  withCandidates,
  withCleaning,
  withFuzzyOn,
  withKind,
  withLexical,
  withMatchAt,
  withRung,
  withScorer,
} from "@/lib/depth";
import { unmatchedNames } from "@/lib/matcher";
import { useMeasure } from "@/lib/measure";
import { moveReviewed, pairsCards, startReviewed } from "@/lib/reviewed";
import { columnName, usePlan, useReader, useWorkspace } from "@/lib/workspace";
import { MatchEvidence } from "./match-evidence";
import { MatcherChoice } from "./matcher";
import { Check, Choice, Counts, Fold, MeasuredNote, Pick, Question } from "./panel";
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
 * them, in plain words and in pipeline order: first how far matching goes,
 * a ladder of same name, cleaned name, close names, and an AI, each also
 * doing the ones above it; then the settings of the rungs chosen (the
 * cleaning, the similarity, the matcher); then the identifiers that confirm
 * a match at every stage; then, folded, reviewed pairs and where decisions
 * are kept. With an AI step the cleaning stays on, folded under Advanced.
 * Each way of combining the name and the identifiers shows the counts the
 * folder's command measured, so they can be compared before one is chosen,
 * and none is recommended. The cleaning is suggested from match evidence,
 * measured under each cleaning.
 *
 * `left` and `right` are the two cards: the near and far cards of a Bring
 * over, or a link's two ends, and `keyNames` the names of the two columns
 * whose names are matched, from which the kind of names is guessed. `pairing`
 * makes the option measured for a given rule. `matcher` is the AI step's matcher, chosen on the deeper panel
 * that an AI step opens.
 */
export function NameMatchSettings({
  settings,
  onChange,
  left,
  right,
  near,
  far,
  keyNames,
  pairing,
  matcher,
}: {
  settings: NameMatch;
  onChange: (settings: NameMatch) => void;
  left: { name: string; columns: CardColumn[] };
  right: { name: string; columns: CardColumn[] };
  keyNames: readonly string[];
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

  const place = rungOf(settings);
  const guess = guessNameKind(keyNames);
  const byIdentifiers = settings.identifierMode === "identifiers_only";
  const fuzzy = matchDepth(settings).fuzzy;
  const modeIndex = Math.max(
    0,
    (modes as readonly IdentifierMode[]).indexOf(settings.identifierMode),
  );
  const count = measured.status === "done" ? measured.counts[modeIndex] : undefined;
  const cleaning = (
    <Cleaning
      settings={settings}
      onChange={onChange}
      near={near}
      far={far}
      pairing={pairing(current)}
      rule={current}
      hint={
        place.rung === "ai"
          ? "Cleaning stays on with an AI step: it decides which rows reach the AI and which close names it is offered. Both names are cleaned the same way, in this order."
          : undefined
      }
    />
  );

  return (
    <div className="flex flex-col">
      <Question
        title="How far should matching go?"
        hint="Each choice also does the ones above it. A later step only looks at the rows the steps before it left without a partner."
      >
        {RUNGS.map((rung) => {
          const disabled = (rung === "close" || rung === "ai") && byIdentifiers;
          return (
            <Choice
              key={rung}
              name="match-reach"
              label={RUNG_WORDS[rung].label}
              hint={
                disabled
                  ? "Pairing by the identifiers alone compares no names."
                  : RUNG_WORDS[rung].hint
              }
              disabled={disabled}
              checked={place.rung === rung}
              onChange={() => onChange(withRung(settings, rung, guess))}
            />
          );
        })}
        {place.note !== null && (
          <div
            role="note"
            className="flex flex-wrap items-center gap-2 border border-ink bg-leaf px-3 py-2"
          >
            <p className="mr-auto min-w-0 flex-1 basis-48 text-xs">
              {place.note} It runs that way until you change it.
            </p>
            <SmallButton
              onClick={() =>
                onChange(
                  place.fixes === "lexical"
                    ? withLexical(settings, guess)
                    : withRung(settings, place.rung, guess),
                )
              }
            >
              {place.fix}
            </SmallButton>
          </div>
        )}
      </Question>

      {(place.rung === "cleaned" || place.rung === "close") && cleaning}

      {place.rung === "close" && fuzzy?.lexical != null && (
        <Scoring
          lexical={fuzzy.lexical}
          guess={guess}
          onChange={(change) => onChange(change(settings))}
        />
      )}

      {place.rung === "close" && fuzzy !== null && (
        <Question
          title="How similar is close enough?"
          hint="A similarity runs from 0 to 1. Only the rows the cleaned names left without a partner are looked at."
        >
          <Similarity
            value={fuzzy.matchAt}
            onChange={(matchAt) => onChange(withMatchAt(settings, matchAt))}
          />
          {measured.status === "failed" || measured.status === "idle" ? null : (
            <p className="text-xs text-mute" aria-live="polite">
              {fuzzyLine(count) ?? "Measuring how many rows it would match..."}
            </p>
          )}
        </Question>
      )}

      {place.rung === "ai" && fuzzy !== null && (
        <>
          <MatcherChoice
            names={unmatchedNames(count)}
            shape={{ candidates: fuzzy.candidates, identifiers: settings.identifiers.length }}
            chosen={matcher.chosen}
            {...(matcher.onChoose === undefined ? {} : { onChoose: matcher.onChoose })}
            {...(matcher.unavailable === undefined ? {} : { unavailable: matcher.unavailable })}
          />
          <Fold
            title="Advanced"
            hint="The cleaning, how close names are scored, and the close names the AI chooses among."
            defaultOpen={
              settings.expectExact ||
              fuzzy.on !== DEFAULT_FUZZY.on ||
              fuzzy.candidates !== DEFAULT_FUZZY.candidates
            }
          >
            {cleaning}
            {fuzzy.lexical != null && (
              <Scoring
                lexical={fuzzy.lexical}
                guess={guess}
                onChange={(change) => onChange(change(settings))}
              />
            )}
            <Question
              title="Which close names does the AI see?"
              hint="For each row still without a partner, the closest names on the other side."
            >
              <div className="flex flex-col gap-2">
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
            </Question>
          </Fold>
        </>
      )}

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

      <Fold
        title="More options"
        hint="Pairs you have already checked, and where each row's match decision is kept."
        defaultOpen={reviewed !== null || keptDecisions(settings) !== "run_folder"}
      >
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
                        set({
                          reviewed: { ...reviewed, verdictColumn: value === "" ? null : value },
                        })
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
      </Fold>
    </div>
  );
}

/**
 * Which cleanings both names get, with the match evidence that measures each
 * and suggests one. Choosing a cleaning turns cleaning on; choosing none, or
 * a suggestion to compare names as written, is "Same name only" when no step
 * goes past the rules.
 */
function Cleaning({
  settings,
  onChange,
  near,
  far,
  pairing,
  rule,
  hint = "Both names are cleaned the same way, in this order.",
}: {
  settings: NameMatch;
  onChange: (settings: NameMatch) => void;
  near: string;
  far: string;
  pairing: Pairing | null;
  rule: MatchRule;
  hint?: string | undefined;
}) {
  const clean = cleaningOf(settings);
  return (
    <>
      <Question title="Which cleanings?" hint={hint}>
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
            checked={clean[key]}
            onChange={(checked) => onChange(withCleaning(settings, { ...clean, [key]: checked }))}
          />
        ))}
      </Question>
      <MatchEvidence
        near={near}
        far={far}
        pairing={pairing}
        rule={rule}
        onApply={(made) =>
          made.nameMatch !== null &&
          onChange(
            withCleaning(settings, made.nameMatch.expectExact ? NO_CLEANING : made.nameMatch.clean),
          )
        }
      />
    </>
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

/**
 * How the lexical stage scores close names: the kind of names, filled in with
 * Crosswalk's guess from the column names, then each scorer with a switch and
 * a weight, from 0 to 1, of a word that agrees only through it.
 */
function Scoring({
  lexical,
  guess,
  onChange,
}: {
  lexical: Lexical;
  guess: NameKind;
  onChange: (change: (settings: NameMatch) => NameMatch) => void;
}) {
  return (
    <>
      <Question
        title="What kind of names are these?"
        hint={`Each kind has its own rules, such as reading Last, First for people or setting Inc aside for companies. Crosswalk guessed ${KIND_WORDS[guess]} from the column names.`}
      >
        <Pick
          label="Kind of names"
          value={lexical.kind}
          options={NAME_KINDS.map((kind) => ({ value: kind, label: KIND_WORDS[kind] }))}
          onChange={(kind) => onChange((settings) => withKind(settings, kind))}
        />
      </Question>
      <Question
        title="How are close names scored?"
        hint="Words that agree in each of these ways count toward the similarity. A weight from 0 to 1 says how much: 1 counts as the same word. Rarer words count for more, and names whose numbers, Jr. and Sr., or North and South differ never match."
      >
        {SCORERS.map((name) => {
          const scorer = lexical.scorers[name];
          return (
            <div key={name} className="flex items-start justify-between gap-3">
              <Check
                label={SCORER_WORDS[name].label}
                hint={SCORER_WORDS[name].hint}
                checked={scorer.on}
                onChange={(on) => onChange((settings) => withScorer(settings, name, { on }))}
              />
              <Weight
                label={`Weight of ${SCORER_WORDS[name].label.toLowerCase()}`}
                value={scorer.weight}
                disabled={!scorer.on}
                onChange={(weight) =>
                  onChange((settings) => withScorer(settings, name, { weight }))
                }
              />
            </div>
          );
        })}
      </Question>
    </>
  );
}

/** A scorer's weight, from 0 to 1, read as it is typed. */
function Weight({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState(value.toFixed(2));
  // A value changed from outside, such as by the chat, is shown as it now is.
  useEffect(() => {
    setText((typed) => {
      const read = readWeight(typed);
      return "value" in read && read.value === value ? typed : value.toFixed(2);
    });
  }, [value]);
  const read = readWeight(text);
  const error = "error" in read ? read.error : null;
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <label htmlFor={id} className="flex items-center gap-1.5 text-xs text-mute">
        <span>Weight</span>
        <input
          id={id}
          type="number"
          min={0}
          max={1}
          step={0.01}
          value={text}
          disabled={disabled}
          aria-label={label}
          onChange={(event) => {
            setText(event.target.value);
            const next = readWeight(event.target.value);
            if ("value" in next) {
              onChange(next.value);
            }
          }}
          onBlur={() => {
            if (error === null) {
              setText(value.toFixed(2));
            }
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className={`min-h-9 w-20 border bg-leaf px-2 font-mono text-sm text-ink disabled:opacity-55 ${error ? "border-rubric" : "border-ink"}`}
        />
      </label>
      {error && (
        <p id={`${id}-error`} className="max-w-40 text-right text-xs font-medium text-rubric-deep">
          {error}
        </p>
      )}
    </div>
  );
}
