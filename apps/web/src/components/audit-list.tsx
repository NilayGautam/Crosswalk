"use client";

import {
  AUDIT_PER_GROUP_MAX,
  type AuditedStep,
  aiStepsOf,
  auditedStepsOf,
  auditSizes,
  isJudged,
  judgeProblem,
  type Plan,
  type PlanDataset,
  rowAuditSizes,
} from "@crosswalk/contract";
import type { RunResult } from "@crosswalk/contract/folder";
import type { MatchShape, ModelRegistry, RowShape } from "@crosswalk/contract/models";
import { useMemo, useState } from "react";
import { passedOn } from "@/lib/ai-send";
import { auditOptions, choiceFor, judgeName, withAuditChoice } from "@/lib/audit";
import { readWhole } from "@/lib/format";
import { OFFLINE } from "@/lib/mode";
import { Choice, Input, Pick } from "./panel";

/**
 * The estimate screen's audit choices: for each name match, Classify, and
 * Extract, how its judgments are checked after the run, each choice with what it would sample
 * and cost. There is no default for a match with fuzzy or AI decisions, so
 * the files cannot be written until one is chosen; a match by its rules
 * alone needs none. Each answer changes the plan's run choices, so the
 * estimate is made again before the run can start.
 */
export function AuditList({
  plan,
  datasets,
  result,
  registry,
  onChange,
  disabled = false,
}: {
  plan: Plan;
  datasets: readonly PlanDataset[];
  result: RunResult;
  /** The models the person may choose as a judge, or null while they are read. */
  registry: ModelRegistry | null;
  onChange: (edit: (plan: Plan) => Plan) => void;
  disabled?: boolean;
}) {
  const steps = useMemo(() => auditedStepsOf(plan, datasets), [plan, datasets]);
  const shapes = useMemo(
    () =>
      new Map(
        aiStepsOf(plan, datasets).map((step) => [step.stepId, step.match ?? step.row?.shape]),
      ),
    [plan, datasets],
  );
  if (steps.length === 0) {
    return null;
  }
  return (
    <>
      <h4 className="double-rule mt-5 pb-1.5 text-sm font-bold">How each step is audited</h4>
      <p className="mt-2 text-sm">
        {OFFLINE
          ? "After the files are written, a seeded sample of each match's decisions can be put in a sheet for you to check by hand, though reviewed pairs are not audited."
          : "After the files are written, a seeded sample of each step's judgments is checked: for a name match, the AI's matches, the rule and fuzzy matches, and the rows left with no match, though reviewed pairs are not audited; for Classify and Extract, the rows the AI answered and the rows it left blank. A judge is a second model, never the one that decided, and sees only what the AI step sends."}
      </p>
      <ul aria-label="How each step is audited" className="flex flex-col">
        {steps.map((step) => (
          <AuditStep
            key={step.stepId}
            step={step}
            plan={plan}
            result={result}
            registry={registry}
            shape={shapes.get(step.stepId) ?? { candidates: 0, identifiers: 0 }}
            onChange={onChange}
            disabled={disabled}
          />
        ))}
      </ul>
    </>
  );
}

function AuditStep({
  step,
  plan,
  result,
  registry,
  shape,
  onChange,
  disabled,
}: {
  step: AuditedStep;
  plan: Plan;
  result: RunResult;
  registry: ModelRegistry | null;
  shape: MatchShape | RowShape;
  onChange: (edit: (plan: Plan) => Plan) => void;
  disabled: boolean;
}) {
  const choice = plan.runChoices?.audits?.[step.stepId];
  const sizes =
    step.reach === "row"
      ? rowAuditSizes(result.aiSteps.find((item) => item.stepId === step.stepId))
      : auditSizes(
          result.decisions.find((item) => item.stepId === step.stepId),
          result.aiMatches.find((item) => item.stepId === step.stepId),
        );
  const options = auditOptions(step, sizes, shape, choice, registry);
  // A match by its rules alone is not audited until the person asks for one.
  const shown = choice?.kind ?? (step.reach === "rules" ? "none" : null);
  // What the person typed for the rows a group, while it is being typed; null shows the plan's.
  const [count, setCount] = useState<string | null>(null);
  const read = count === null ? null : readWhole(count);
  const countProblem =
    count !== null && (read === null || read < 1 || read > AUDIT_PER_GROUP_MAX)
      ? `Sample from 1 to ${AUDIT_PER_GROUP_MAX} rows a group.`
      : null;
  const choose = (kind: (typeof options)[number]["kind"]) => {
    onChange((current) =>
      withAuditChoice(
        current,
        step.stepId,
        choiceFor(kind, step, current.runChoices?.audits?.[step.stepId], registry ?? undefined),
      ),
    );
    setCount(null);
  };
  const judgeSaid =
    !OFFLINE && choice !== undefined && isJudged(choice.kind)
      ? judgeProblem(step.label, step.matcher, choice.judge, registry ?? undefined, step.tool)
      : null;
  const name = `audit-${step.stepId}`;
  return (
    <li className="border-b border-hair py-3">
      <fieldset disabled={disabled}>
        <legend className="text-sm font-semibold break-words">{step.label}</legend>
        {step.reach === "rules" && (
          <p className="text-xs text-mute">It matches by its rules alone, which are not audited.</p>
        )}
        {!OFFLINE && !step.judgeable && (
          <p className="text-xs text-mute">
            It reads a confidential column, so its answers are confidential too: no AI judge may see
            them, and it can be audited by hand only.
          </p>
        )}
        <div
          className="mt-2 flex flex-col gap-1.5"
          role="radiogroup"
          aria-label={`Audit of ${step.label}`}
        >
          {options.map((option) => (
            <Choice
              key={option.kind}
              name={name}
              label={option.label}
              hint={
                <>
                  {option.hint} <span className="block">{option.cost}</span>
                </>
              }
              checked={shown === option.kind}
              onChange={() => choose(option.kind)}
            >
              {!OFFLINE &&
                shown === option.kind &&
                choice !== undefined &&
                isJudged(choice.kind) && (
                  <JudgeChooser
                    step={step}
                    judge={choice.judge}
                    registry={registry}
                    onChoose={(judge) =>
                      onChange((current) =>
                        withAuditChoice(current, step.stepId, { ...choice, judge }),
                      )
                    }
                  />
                )}
              {shown === option.kind &&
                choice !== undefined &&
                (choice.kind === "custom" || choice.kind === "by_hand") && (
                  <div className="mt-2 max-w-48">
                    <Input
                      label="Rows from each group"
                      type="number"
                      min={1}
                      max={AUDIT_PER_GROUP_MAX}
                      step={1}
                      value={count ?? String(choice.perGroup ?? "")}
                      onChange={(text) => {
                        setCount(text);
                        const whole = readWhole(text);
                        if (whole !== null && whole >= 1 && whole <= AUDIT_PER_GROUP_MAX) {
                          onChange((current) =>
                            withAuditChoice(current, step.stepId, { ...choice, perGroup: whole }),
                          );
                        }
                      }}
                      error={countProblem}
                      hint={`From 1 to ${AUDIT_PER_GROUP_MAX}.`}
                    />
                  </div>
                )}
            </Choice>
          ))}
        </div>
        {shown === null && (
          <p className="mt-2 text-sm text-mute">
            Choose how this {step.tool === "name_match" ? "match" : "step"} is audited.
          </p>
        )}
        {judgeSaid !== null && <p className="mt-2 text-sm text-rubric-deep">{judgeSaid}</p>}
      </fieldset>
    </li>
  );
}

/** The models a judged audit may use: any the person has a key for but the matcher. */
function JudgeChooser({
  step,
  judge,
  registry,
  onChoose,
}: {
  step: AuditedStep;
  judge: { provider: "anthropic" | "openai" | "openrouter"; model: string } | null;
  registry: ModelRegistry | null;
  onChoose: (judge: { provider: "anthropic" | "openai" | "openrouter"; model: string }) => void;
}) {
  if (registry === null) {
    return <p className="mt-2 text-xs text-mute">Reading the models you have keys for.</p>;
  }
  const others = registry.models.filter(
    (model) =>
      step.matcher === null ||
      model.provider !== step.matcher.provider ||
      model.id !== step.matcher.model,
  );
  if (others.length === 0) {
    return (
      <p className="mt-2 text-xs">
        A judge must be a different model from the matcher. Add a key for another provider on the AI
        keys page to choose one.
      </p>
    );
  }
  const value = judge === null ? "" : `${judge.provider}/${judge.model}`;
  return (
    <div className="mt-2">
      <Pick
        label="Judge"
        value={value}
        options={[
          ...(judge === null ? [{ value: "", label: "Choose a judge" }] : []),
          ...others.map((model) => ({
            value: `${model.provider}/${model.id}`,
            label: judgeName({ provider: model.provider, model: model.id }, registry),
          })),
        ]}
        onChange={(picked) => {
          const found = others.find((model) => `${model.provider}/${model.id}` === picked);
          if (found !== undefined) {
            onChoose({ provider: found.provider, model: found.id });
          }
        }}
      />
      <p className="mt-1 text-xs text-mute">
        {step.tool === "name_match" ? "The matcher" : "The step's model"},{" "}
        {step.matcher === null ? "not chosen yet" : judgeName(step.matcher, registry)}, cannot judge
        its own answers.
      </p>
      {judge !== null && passedOn(registry, judge.provider, judge.model, "the sampled rows") && (
        <p className="mt-1 text-xs text-mute">
          {passedOn(registry, judge.provider, judge.model, "the sampled rows")}
        </p>
      )}
    </div>
  );
}
