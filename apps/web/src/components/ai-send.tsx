"use client";

import type { AiStepColumns, Plan } from "@crosswalk/contract";
import { useState } from "react";
import { SEND_LABELS, type SendChoice, sendSteps, withSendChoice } from "@/lib/ai-send";
import { Choice } from "./panel";
import { ToolIcon } from "./tool-icons";

/**
 * The estimate screen's list of what each AI step would send: every column
 * it reads, each with "Send values", "Send as tokens", or "Do not send". A
 * confidential column can only be sent as tokens. Each answer changes the
 * plan's run choices, so the estimate is made again before the run can start.
 */
export function AiSendList({
  steps,
  plan,
  onChange,
  disabled = false,
}: {
  steps: readonly AiStepColumns[];
  plan: Plan;
  onChange: (edit: (plan: Plan) => Plan) => void;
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
        These columns leave your computer for the AI provider, and nothing else does. Choose for
        each one. A token stands for a value, so the AI can tell equal values apart from others
        without reading them.
      </p>
      <ul aria-label="What each AI step sends" className="flex flex-col">
        {shown.map((step, index) => {
          const source = steps[index];
          if (source === undefined) {
            return null;
          }
          return (
            <li key={step.stepId} className="border-b border-hair py-3">
              <p className="text-sm font-semibold break-words">{step.label}</p>
              {step.model !== null && (
                <p className="text-xs text-mute">
                  {step.provider}, {step.model}
                </p>
              )}
              <ul className="mt-2 flex flex-col gap-3" aria-label={`Columns ${step.label} sends`}>
                {step.rows.map((row) => (
                  <li key={row.columnId}>
                    <fieldset disabled={disabled}>
                      <legend className="flex items-center gap-1.5 font-mono text-sm font-bold break-all">
                        {row.confidential && <ToolIcon tool="confidential" size={12} />}
                        {row.name}
                        {row.confidential && <span className="sr-only">, confidential</span>}
                      </legend>
                      {row.confidential && (
                        <p className="text-xs text-mute">
                          Confidential, so its values never leave your computer. It can only be sent
                          as tokens.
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
