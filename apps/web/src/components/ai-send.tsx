"use client";

import type { AiStepColumns, Plan } from "@crosswalk/contract";
import type { AiMatchReport, AiStepReport } from "@crosswalk/contract/folder";
import type { ModelRegistry } from "@crosswalk/contract/models";
import Link from "next/link";
import { useState } from "react";
import {
  askedLine,
  modelGroups,
  modelLabel,
  passedOn,
  rowsAskedLine,
  SEND_LABELS,
  type SendChoice,
  type SendStep,
  sendSteps,
  withModelChoice,
  withSendChoice,
} from "@/lib/ai-send";
import { Choice } from "./panel";
import { ToolIcon } from "./tool-icons";

/**
 * The estimate screen's list of what each AI step would send: every column
 * it reads, each with "Send values", "Send as tokens", or "Do not send". A
 * confidential column can only be sent as tokens. Each step also chooses its
 * model from the registry, among the providers the person has a key for,
 * grouped by tier. Each answer changes the plan's run choices, so the
 * estimate is made again before the run can start.
 */
export function AiSendList({
  steps,
  plan,
  onChange,
  registry,
  asked = [],
  rowsAsked = [],
  disabled = false,
}: {
  steps: readonly AiStepColumns[];
  plan: Plan;
  onChange: (edit: (plan: Plan) => Plan) => void;
  /** The models the person may choose, or null while they are read. */
  registry: ModelRegistry | null;
  /** What the estimate counted for each AI name match. */
  asked?: readonly AiMatchReport[];
  /** What the estimate counted for each Classify and Extract step. */
  rowsAsked?: readonly AiStepReport[];
  disabled?: boolean;
}) {
  // The columns the person chose not to send, which the plan's choices leave out.
  const [kept, setKept] = useState<Map<string, Set<string>>>(new Map());
  const shown = sendSteps(steps, plan.runChoices, kept);

  const choose = (step: AiStepColumns, columnId: string, choice: SendChoice) => {
    setKept((before) => {
      const next = new Map(before);
      const columns = new Set(next.get(step.stepId));
      if (choice === "none") {
        columns.add(columnId);
      } else {
        columns.delete(columnId);
      }
      next.set(step.stepId, columns);
      return next;
    });
    onChange((current) => withSendChoice(current, step, columnId, choice));
  };

  return (
    <>
      <h4 className="double-rule mt-5 pb-1.5 text-sm font-bold">What each AI step sends</h4>
      <p className="mt-2 text-sm">
        These columns leave your computer for the AI provider, which for OpenRouter passes them on
        to the model's maker, and nothing else does. Choose for each one. A token stands for a
        value, so the AI can tell equal values apart from others without reading them.
      </p>
      <ul aria-label="What each AI step sends" className="flex flex-col">
        {shown.map((shownStep, index) => {
          const source = steps[index];
          if (source === undefined) {
            return null;
          }
          const counted = rowsAsked.find((report) => report.stepId === shownStep.stepId);
          const step = {
            ...shownStep,
            asked:
              source.row === undefined
                ? askedLine(asked.find((report) => report.stepId === shownStep.stepId))
                : rowsAskedLine(counted),
          };
          const row =
            source.row === undefined
              ? undefined
              : {
                  writes: shownStep.readsText,
                  questions: counted?.questions ?? null,
                  shape: source.row.shape,
                };
          return (
            <li key={step.stepId} className="border-b border-hair py-3">
              <p className="text-sm font-semibold break-words">{step.label}</p>
              {step.model !== null && (
                <p className="text-xs text-mute">
                  {modelLabel(registry, step.provider, step.model)}
                </p>
              )}
              {passedOn(registry, step.provider, step.model) !== null && (
                <p className="text-xs text-mute">{passedOn(registry, step.provider, step.model)}</p>
              )}
              {step.asked !== null && <p className="mt-1 text-sm">{step.asked}</p>}
              <ModelChooser
                step={step}
                registry={registry}
                row={row}
                disabled={disabled}
                onChoose={(model) => onChange((current) => withModelChoice(current, source, model))}
              />
              <ul className="mt-2 flex flex-col gap-3" aria-label={`Columns ${step.label} sends`}>
                {step.rows.map((row) => (
                  <li key={row.columnId}>
                    <fieldset disabled={disabled}>
                      <legend className="flex items-center gap-1.5 font-mono text-sm font-bold break-all">
                        {row.confidential && <ToolIcon tool="confidential" size={12} />}
                        {row.name}
                        {row.card !== null && (
                          <span className="font-sans text-xs font-normal text-mute">
                            in <span className="font-mono">{row.card}</span>
                          </span>
                        )}
                        {row.confidential && <span className="sr-only">, confidential</span>}
                      </legend>
                      {row.evidence && (
                        <p className="text-xs text-mute">
                          An identifier, sent beside each name as evidence.
                        </p>
                      )}
                      {row.confidential && (
                        <p className="text-xs text-mute">
                          {step.readsText
                            ? "Confidential, so its values never leave your computer, and a token would hide the text this step reads. It cannot be sent."
                            : "Confidential, so its values never leave your computer. It can only be sent as tokens."}
                        </p>
                      )}
                      {!row.confidential && step.readsText && (
                        <p className="text-xs text-mute">
                          This step reads its text, so it is sent as values or not at all.
                        </p>
                      )}
                      <div className="mt-1.5 flex flex-col gap-1.5" role="radiogroup">
                        {row.options.map((option) => (
                          <Choice
                            key={option}
                            name={`send-${step.stepId}-${row.columnId}`}
                            label={SEND_LABELS[option]}
                            checked={row.choice === option}
                            onChange={() => choose(source, row.columnId, option)}
                            hint={option === "none" ? "The step cannot run without it." : undefined}
                          />
                        ))}
                      </div>
                    </fieldset>
                  </li>
                ))}
              </ul>
              {step.waiting !== null && <p className="mt-2 text-sm text-mute">{step.waiting}</p>}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** The models one AI step can use, grouped by tier, with each one's provider and price. */
function ModelChooser({
  step,
  registry,
  row,
  disabled,
  onChoose,
}: {
  step: SendStep;
  registry: ModelRegistry | null;
  /** For Classify or Extract: whether it needs a model that writes, and what the estimate counted. */
  row: Parameters<typeof modelGroups>[1];
  disabled: boolean;
  onChoose: (model: ModelRegistry["models"][number]) => void;
}) {
  if (registry === null) {
    return <p className="mt-2 text-sm text-mute">Reading the models you have keys for.</p>;
  }
  if (registry.models.length === 0) {
    return (
      <p className="mt-2 text-sm">
        Choosing a model needs an AI key.{" "}
        <Link href="/account/" className="link font-medium">
          Add one on the AI keys page
        </Link>
        , then estimate again.
      </p>
    );
  }
  if (row?.writes === true && !registry.models.some((model) => model.writesText)) {
    return (
      <p className="mt-2 text-sm">
        This step needs a model that writes its answer, and System 1 models only choose.{" "}
        <Link href="/account/" className="link font-medium">
          Add an Anthropic key on the AI keys page
        </Link>
        , then estimate again.
      </p>
    );
  }
  return (
    <fieldset disabled={disabled} className="mt-2">
      <legend className="text-sm font-semibold">Model</legend>
      {row?.writes === true && registry.models.some((model) => !model.writesText) && (
        <p className="mt-1 text-xs text-mute">
          System 1 models only choose among answers, so they cannot find a field.
        </p>
      )}
      {modelGroups(registry, row).map((group) => (
        <div key={group.tier} className="mt-1.5">
          <p className="text-xs font-semibold text-mute">{group.label}</p>
          <div
            className="mt-1 flex flex-col gap-1.5"
            role="radiogroup"
            aria-label={`${group.label} for ${step.label}`}
          >
            {group.options.map((option) => (
              <Choice
                key={option.key}
                name={`model-${step.stepId}`}
                label={option.label}
                hint={option.hint}
                checked={step.provider === option.model.provider && step.model === option.model.id}
                onChange={() => onChoose(option.model)}
              />
            ))}
          </div>
        </div>
      ))}
    </fieldset>
  );
}
