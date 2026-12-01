"use client";

import {
  type AiRowStep,
  type CardColumn,
  CLASSIFY_PROMPT_VERSION,
  classifyChoices,
  EXTRACT_PROMPT_VERSION,
  freeName,
  type KeepDecisions,
  liveColumns,
  OTHER_CATEGORY,
  resolveColumn,
  stepPrompt,
  UNSURE_CATEGORY,
  type ValueType,
} from "@crosswalk/contract";
import { useId, useState } from "react";
import { aiStepWaiting, readCategories } from "@/lib/ai-step";
import { plural } from "@/lib/format";
import { addStep, type StepDraft } from "@/lib/plan-edit";
import { columnName, useCanvasUi, usePlanChange, useReader } from "@/lib/workspace";
import { Check, Choice, Input, Pick, Question, ToolPanel } from "./panel";
import { ToolIcon } from "./tool-icons";
import { Button } from "./ui";

function close() {
  useCanvasUi.getState().openPanel(null);
}

const TYPE_OPTIONS: { value: ValueType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "number", label: "A number" },
  { value: "date", label: "A date, written YYYY-MM-DD" },
];

/**
 * Classify or Extract on a card: the columns the AI reads, the categories
 * or the field, the new column's name, the person's note, and where each
 * row's confidence and reason are kept. The fixed prompt is shown as it will
 * be sent, with the note at its end, which is how the person changes it.
 */
export function AiStepPanel({
  tool,
  cardId,
  columns: chosen,
}: {
  tool: AiRowStep["tool"];
  cardId: string;
  columns: string[];
}) {
  const reader = useReader();
  const change = usePlanChange();
  const name = reader.name(cardId);
  const state = reader.final(cardId);
  const live = liveColumns(state);
  const taken = live.map((column) => column.name);
  const picked = chosen
    .map((id) => resolveColumn(state, id))
    .filter((column): column is CardColumn => column !== undefined);
  const [column, setColumn] = useState(() =>
    freeName(taken, tool === "classify" ? "category" : "value"),
  );
  const [categoryText, setCategoryText] = useState("");
  const [allowUnsure, setAllowUnsure] = useState(true);
  const [allowOther, setAllowOther] = useState(false);
  const [field, setField] = useState("");
  const [valueType, setValueType] = useState<ValueType>("text");
  const [note, setNote] = useState("");
  const [keep, setKeep] = useState<KeepDecisions>("run_folder");
  const categories = readCategories(categoryText);
  const ids = { categories: useId(), note: useId(), prompt: useId() };

  const shared = {
    name: column.trim(),
    columns: picked.map((item) => item.id),
    note: note.trim(),
    keepDecisions: keep,
  };
  const draft: Extract<StepDraft, { tool: AiRowStep["tool"] }> =
    tool === "classify"
      ? {
          ...shared,
          tool,
          categories,
          allowUnsure,
          allowOther,
          promptVersion: CLASSIFY_PROMPT_VERSION,
        }
      : {
          ...shared,
          tool,
          field: field.trim(),
          valueType,
          promptVersion: EXTRACT_PROMPT_VERSION,
        };
  const shown = { ...draft, id: "draft", status: "proposed", createdBy: "user" } as AiRowStep;
  const prompt = stepPrompt(
    shown.tool === "classify" && categories.length === 0
      ? { ...shown, categories: ["your categories"] }
      : shown.tool === "extract" && field.trim() === ""
        ? { ...shown, field: "the field you describe" }
        : shown,
  );
  const waiting = aiStepWaiting(tool, {
    columns: picked,
    name: column,
    taken,
    categories,
    field,
    allowUnsure,
    allowOther,
  });
  const toggle = (id: string) =>
    useCanvasUi.getState().openPanel({
      kind: tool,
      cardId,
      columns: chosen.includes(id) ? chosen.filter((item) => item !== id) : [...chosen, id],
    });

  return (
    <ToolPanel
      label={`${tool === "classify" ? "Classify" : "Extract"} on ${name}`}
      title={tool === "classify" ? "Classify" : "Extract"}
      subtitle={
        tool === "classify"
          ? `An AI step: each row of ${name} goes into one of the categories you name, read from the columns you choose.`
          : `An AI step: a field you describe is found in each row of ${name}, read from the columns you choose.`
      }
      onClose={close}
      foot={
        <>
          {waiting !== null && <p className="mr-auto text-xs text-mute">{waiting}</p>}
          <Button onClick={close}>Cancel</Button>
          <Button
            kind="primary"
            disabled={waiting !== null}
            onClick={() => {
              change((plan) => addStep(plan, cardId, draft).plan);
              close();
            }}
          >
            Add the step
          </Button>
        </>
      }
    >
      <Question
        title={`It reads ${plural(picked.length, "column")}`}
        hint="Their values go to the AI provider you choose on the estimate screen, and only once you agree there."
      >
        {live.map((item) => (
          <Check
            key={item.id}
            label={
              <span className="inline-flex items-center gap-1.5">
                {item.confidential && <ToolIcon tool="confidential" size={12} />}
                <span className="font-mono">{columnName(item.name)}</span>
                {item.confidential && <span className="sr-only">, confidential</span>}
              </span>
            }
            checked={picked.some((found) => found.id === item.id)}
            onChange={() => toggle(item.id)}
          />
        ))}
      </Question>

      {tool === "classify" ? (
        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-semibold" htmlFor={ids.categories}>
              Categories, one a line
            </label>
            <textarea
              id={ids.categories}
              data-autofocus
              value={categoryText}
              onChange={(event) => setCategoryText(event.target.value)}
              rows={4}
              spellCheck={false}
              className="min-h-20 border border-ink bg-leaf px-2 py-1.5 text-sm"
            />
            <p className="text-xs text-mute">
              Each row gets exactly one. An answer that is not one of them leaves the row blank.
            </p>
          </div>
          <Check
            label={`Allow ${UNSURE_CATEGORY}`}
            hint="For rows that do not show enough to tell."
            checked={allowUnsure}
            onChange={setAllowUnsure}
          />
          <Check
            label={`Allow ${OTHER_CATEGORY}`}
            hint="For rows that fit none of your categories."
            checked={allowOther}
            onChange={setAllowOther}
          />
        </div>
      ) : (
        <div className="mt-4 flex flex-col gap-3">
          <Input
            label="What to find in each row"
            value={field}
            onChange={setField}
            placeholder="the judge's name"
            hint="In your own words, such as the year the case was filed."
          />
          <Pick
            label="Write it as"
            value={valueType}
            options={TYPE_OPTIONS}
            onChange={setValueType}
          />
          <p className="text-xs text-mute">
            A row that does not hold it stays blank, and so does an answer that does not read as{" "}
            {valueType === "text" ? "text" : valueType === "number" ? "a number" : "a date"}.
          </p>
        </div>
      )}

      <div className="mt-4 flex flex-col gap-3">
        <Input label="New column's name" mono value={column} onChange={setColumn} />
        <div className="flex flex-col gap-1">
          <label className="text-xs font-semibold" htmlFor={ids.note}>
            Your note
          </label>
          <textarea
            id={ids.note}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            rows={2}
            aria-describedby={ids.prompt}
            className="min-h-12 border border-ink bg-leaf px-2 py-1.5 text-sm"
          />
          <p className="text-xs text-mute">
            What makes this tricky, in your words. It ends the prompt below, which is the one part
            of it you write.
          </p>
        </div>
      </div>

      <Question title="Each row's confidence and reason">
        {(
          [
            [
              "run_folder",
              "In the run's folder only",
              "Kept beside the files, for an audit or examples.",
            ],
            [
              "output",
              "Also as two columns on the card",
              `${column.trim() || "The column"} confidence and reason, which can go into a file.`,
            ],
          ] as const
        ).map(([value, label, hint]) => (
          <Choice
            key={value}
            name={`keep-${tool}-${cardId}`}
            label={label}
            hint={hint}
            checked={keep === value}
            onChange={() => setKeep(value)}
          />
        ))}
      </Question>

      <section aria-labelledby={ids.prompt} className="mt-4">
        <h3 id={ids.prompt} className="text-sm font-bold">
          The prompt it sends
        </h3>
        <p className="mt-0.5 text-xs text-mute">
          Fixed and versioned, so the same rows always get the same question. Each row goes with it
          alone.
        </p>
        <div className="mt-2 border border-hair bg-paper px-3 py-2 text-xs leading-relaxed">
          <p className="font-semibold">{prompt.task}</p>
          {prompt.instructions.split("\n\n").map((part) => (
            <p key={part} className="mt-1.5 whitespace-pre-wrap">
              {part}
            </p>
          ))}
          {tool === "classify" && (
            <ul className="mt-1.5 list-disc pl-4" aria-label="The answers it may give">
              {(categories.length === 0
                ? ["your categories"]
                : classifyChoices({ ...(shown as Extract<AiRowStep, { tool: "classify" }>) })
              ).map((category) => (
                <li key={category} className="font-mono break-words">
                  {category}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </ToolPanel>
  );
}
