"use client";

import {
  type CardColumn,
  type CleanOps,
  checkFormula,
  formulaWarning,
  liveColumns,
  resolveColumn,
  SUMMARY_KINDS,
  type Summary,
  type SummaryKind,
  stackGaps,
} from "@crosswalk/contract";
import { useState } from "react";
import { plural, readNumber, readWhole } from "@/lib/format";
import { addDerivedCard, addStep, lastStep, newId } from "@/lib/plan-edit";
import {
  columnName,
  type Panel,
  useCanvasUi,
  usePlanChange,
  useReader,
  useWorkspace,
} from "@/lib/workspace";
import { AiStepPanel } from "./ai-step-panel";
import { Check, Choice, Input, Pick, Question, ToolPanel } from "./panel";
import { SmallButton } from "./plan-ui";
import { Button } from "./ui";

function close() {
  useCanvasUi.getState().openPanel(null);
}

function Foot({
  action,
  disabled,
  onDo,
  why,
}: {
  action: string;
  disabled?: boolean;
  onDo: () => void;
  why?: string | null;
}) {
  return (
    <>
      {disabled && why && <p className="mr-auto text-xs text-mute">{why}</p>}
      <Button onClick={close}>Cancel</Button>
      <Button kind="primary" disabled={disabled} onClick={onDo}>
        {action}
      </Button>
    </>
  );
}

function Named({ name }: { name: string }) {
  return <span className="font-mono">{columnName(name)}</span>;
}

function useCard(cardId: string) {
  const reader = useReader();
  const { store } = useWorkspace();
  return {
    reader,
    name: reader.name(cardId),
    columns: liveColumns(reader.final(cardId)),
    /** The plan as it is now, for an edit made from a button press. */
    now: () => store.getState().plan,
  };
}

const columnOptions = (columns: CardColumn[]) =>
  columns.map((column) => ({ value: column.id, label: columnName(column.name) }));

/** The panel the open tool has, or nothing. */
export function ToolPanels({ panel }: { panel: Panel | null }) {
  if (panel === null) {
    return null;
  }
  switch (panel.kind) {
    case "clean":
      return (
        <CleanPanel
          key={`${panel.cardId}:${panel.columnId}`}
          cardId={panel.cardId}
          columnId={panel.columnId}
        />
      );
    case "split":
      return (
        <SplitPanel
          key={`${panel.cardId}:${panel.columnId}`}
          cardId={panel.cardId}
          columnId={panel.columnId}
        />
      );
    case "keep":
      return (
        <KeepPanel
          key={`${panel.cardId}:${panel.columnId}`}
          cardId={panel.cardId}
          columnId={panel.columnId}
        />
      );
    case "formula":
      return (
        <FormulaPanel key={panel.cardId} cardId={panel.cardId} expression={panel.expression} />
      );
    case "count":
      return <CountPanel key={panel.cardId} cardId={panel.cardId} groupBy={panel.groupBy} />;
    case "spread":
      return (
        <SpreadPanel
          key={`${panel.cardId}:${panel.start}`}
          cardId={panel.cardId}
          start={panel.start}
        />
      );
    case "dedupe":
      return <DedupePanel key={panel.cardId} cardId={panel.cardId} columns={panel.columns} />;
    case "sample":
      return <SamplePanel key={panel.cardId} cardId={panel.cardId} />;
    case "stack":
      return <StackPanel cards={panel.cards} />;
    case "classify":
    case "extract":
      return (
        <AiStepPanel
          key={`${panel.kind}:${panel.cardId}`}
          tool={panel.kind}
          cardId={panel.cardId}
          columns={panel.columns}
        />
      );
    default:
      return null;
  }
}

const NO_OPS: CleanOps = {
  trim: false,
  case: null,
  padZerosTo: null,
  stripPunctuation: false,
  stripLegalSuffixes: false,
  standardizeNames: false,
  parseDate: null,
  takeYear: false,
  rename: null,
};

function CleanPanel({ cardId, columnId }: { cardId: string; columnId: string }) {
  const { reader, name, columns } = useCard(cardId);
  const change = usePlanChange();
  const column = resolveColumn(reader.final(cardId), columnId);
  const [ops, setOps] = useState<CleanOps>({ ...NO_OPS, trim: true });
  const [pad, setPad] = useState("");
  const [pattern, setPattern] = useState("");
  const [rename, setRename] = useState("");
  if (column === undefined) {
    return null;
  }
  const final: CleanOps = {
    ...ops,
    padZerosTo: pad === "" ? null : Math.max(1, Math.min(64, Math.trunc(Number(pad)) || 1)),
    parseDate: pattern.trim() === "" ? null : pattern.trim(),
    rename: rename.trim() === "" ? null : rename.trim(),
  };
  const nothing = JSON.stringify(final) === JSON.stringify(NO_OPS);
  const taken =
    final.rename !== null &&
    columns.some(
      (item) =>
        item.id !== column.id &&
        item.name.trim().toLowerCase() === final.rename?.trim().toLowerCase(),
    );
  const set = (next: Partial<CleanOps>) => setOps({ ...ops, ...next });
  return (
    <ToolPanel
      label={`Clean ${column.name} of ${name}`}
      title={
        <>
          Clean <Named name={column.name} />
        </>
      }
      subtitle={`On ${name}. The cleaned column goes beside the old one, which is struck through and can be restored with one click.`}
      onClose={close}
      foot={
        <Foot
          action="Clean"
          disabled={nothing || taken}
          why={taken ? "The card has a column with that name." : "Choose at least one change."}
          onDo={() => {
            change(
              (plan) =>
                addStep(plan, cardId, {
                  tool: "clean",
                  column: column.id,
                  ops: final,
                  restored: [],
                }).plan,
            );
            close();
            useCanvasUi.getState().announce(`Cleaned ${column.name}.`);
          }}
        />
      }
    >
      <Question title="What should change?" hint="Applied in this order.">
        <Check
          label="Trim spaces at either end"
          checked={ops.trim}
          onChange={(trim) => set({ trim })}
        />
        <Pick
          label="Case"
          value={ops.case ?? "keep"}
          options={[
            { value: "keep", label: "As written" },
            { value: "upper", label: "Upper case" },
            { value: "lower", label: "Lower case" },
          ]}
          onChange={(value) => set({ case: value === "keep" ? null : value })}
        />
        <Input
          label="Pad with zeros to this many characters"
          type="number"
          min={1}
          max={64}
          placeholder="No padding"
          value={pad}
          onChange={setPad}
        />
        <Check
          label="Strip punctuation"
          checked={ops.stripPunctuation}
          onChange={(stripPunctuation) => set({ stripPunctuation })}
        />
        <Check
          label="Strip legal suffixes such as Inc, Corp, and LLC"
          checked={ops.stripLegalSuffixes}
          onChange={(stripLegalSuffixes) => set({ stripLegalSuffixes })}
        />
        <Check
          label="Standardize names"
          hint="Upper case, no punctuation, no legal suffixes, single spaces, as the name match cleans them."
          checked={ops.standardizeNames}
          onChange={(standardizeNames) => set({ standardizeNames })}
        />
        <Input
          label="Read dates written like"
          mono
          placeholder="MM-DD-YYYY"
          hint="Use YYYY, MM, and DD. Dates are written as YYYY-MM-DD, and a value that does not fit is left blank."
          value={pattern}
          onChange={setPattern}
        />
        <Check
          label="Take the year"
          checked={ops.takeYear}
          onChange={(takeYear) => set({ takeYear })}
        />
        <Input
          label="Rename to"
          mono
          placeholder={column.name}
          value={rename}
          onChange={setRename}
          hint="Renaming alone changes the name in place."
        />
      </Question>
    </ToolPanel>
  );
}

function SplitPanel({ cardId, columnId }: { cardId: string; columnId: string }) {
  const { reader, name, columns, now } = useCard(cardId);
  const change = usePlanChange();
  const column = resolveColumn(reader.final(cardId), columnId);
  const [separator, setSeparator] = useState("\n");
  const [other, setOther] = useState("");
  const [along, setAlong] = useState<string[]>([]);
  if (column === undefined) {
    return null;
  }
  const sep = separator === "other" ? other : separator;
  return (
    <ToolPanel
      label={`Split ${column.name}`}
      title={
        <>
          Split <Named name={column.name} />
        </>
      }
      subtitle={`A new card beside ${name}, with one row per value of each cell.`}
      onClose={close}
      foot={
        <Foot
          action="Make the card"
          disabled={sep === ""}
          why="Say what separates the values."
          onDo={() => {
            const made = addDerivedCard(
              now(),
              {
                kind: "split",
                from: { cardId, afterStep: lastStep(now(), cardId) },
                column: column.id,
                alongWith: along,
                separator: sep,
              },
              `${name} by ${column.name}`,
            );
            change(() => made.plan);
            close();
          }}
        />
      }
    >
      <Question title="What separates the values in a cell?">
        {[
          ["\n", "A new line"],
          [",", "A comma"],
          [";", "A semicolon"],
          ["|", "A vertical bar"],
          ["other", "Something else"],
        ].map(([value, label]) => (
          <Choice
            key={value}
            name="separator"
            label={label}
            checked={separator === value}
            onChange={() => setSeparator(value ?? "")}
          />
        ))}
        {separator === "other" && (
          <Input label="Separator" mono value={other} onChange={setOther} />
        )}
      </Question>
      <Question
        title="Split these columns with it"
        hint="Columns that hold one value per value of this one stay aligned with it. The rest repeat on every new row."
      >
        {columns
          .filter((item) => item.id !== column.id)
          .map((item) => (
            <Check
              key={item.id}
              label={<Named name={item.name} />}
              checked={along.includes(item.id)}
              onChange={(checked) =>
                setAlong((list) =>
                  checked ? [...list, item.id] : list.filter((id) => id !== item.id),
                )
              }
            />
          ))}
      </Question>
    </ToolPanel>
  );
}

function KeepPanel({ cardId, columnId }: { cardId: string; columnId: string }) {
  const { reader, name, columns } = useCard(cardId);
  const change = usePlanChange();
  const column = resolveColumn(reader.final(cardId), columnId);
  const others = reader.cards.filter((info) => info.card.id !== cardId);
  const [kind, setKind] = useState<"where" | "in_card" | null>(null);
  const [expression, setExpression] = useState(
    column === undefined ? "" : `not(isblank([${column.name.replaceAll("]", "]]")}]))`,
  );
  const [otherCard, setOtherCard] = useState(others[0]?.card.id ?? "");
  const [otherColumn, setOtherColumn] = useState("");
  const [negate, setNegate] = useState(false);
  if (column === undefined) {
    return null;
  }
  const problems =
    kind === "where"
      ? checkFormula(expression, { card: { name, columns: columns.map((item) => item.name) } })
      : [];
  const otherColumns = otherCard === "" ? [] : liveColumns(reader.final(otherCard));
  const ready =
    kind === "where"
      ? expression.trim() !== "" && problems.length === 0
      : kind === "in_card" && otherColumn !== "";
  return (
    <ToolPanel
      label={`Keep rows of ${name}`}
      title="Keep rows"
      subtitle={
        <>
          On {name}, by <Named name={column.name} />. Rows the rule does not keep are removed.
        </>
      }
      onClose={close}
      foot={
        <Foot
          action="Keep these rows"
          disabled={!ready}
          why={kind === null ? "Choose a rule." : null}
          onDo={() => {
            change(
              (plan) =>
                addStep(plan, cardId, {
                  tool: "keep",
                  rule:
                    kind === "where"
                      ? { kind: "where", expression: expression.trim() }
                      : {
                          kind: "in_card",
                          column: column.id,
                          other: { cardId: otherCard, columnId: otherColumn },
                          negate,
                        },
                }).plan,
            );
            close();
          }}
        />
      }
    >
      <Question title="Which rows stay?">
        <Choice
          name="keep"
          label="Rows where a rule holds"
          checked={kind === "where"}
          onChange={() => setKind("where")}
        >
          {kind === "where" && (
            <FormulaField
              value={expression}
              onChange={setExpression}
              problems={problems}
              hint="A row stays when this is true. False and blank both remove it."
            />
          )}
        </Choice>
        <Choice
          name="keep"
          label={
            <>
              Rows whose <Named name={column.name} /> is found in another card
            </>
          }
          checked={kind === "in_card"}
          disabled={others.length === 0}
          onChange={() => setKind("in_card")}
        >
          {kind === "in_card" && (
            <div className="flex flex-col gap-2">
              <div className="grid grid-cols-2 gap-2">
                <Pick
                  label="Card"
                  value={otherCard}
                  options={others.map((info) => ({ value: info.card.id, label: info.name }))}
                  onChange={(value) => {
                    setOtherCard(value);
                    setOtherColumn("");
                  }}
                />
                <Pick
                  label="Column"
                  mono
                  value={otherColumn}
                  options={[
                    { value: "", label: "Choose a column" },
                    ...columnOptions(otherColumns),
                  ]}
                  onChange={setOtherColumn}
                />
              </div>
              <Check
                label="Keep the rows that are not found instead"
                checked={negate}
                onChange={setNegate}
              />
            </div>
          )}
        </Choice>
      </Question>
    </ToolPanel>
  );
}

function FormulaField({
  value,
  onChange,
  problems,
  hint,
}: {
  value: string;
  onChange: (value: string) => void;
  problems: string[];
  hint: string;
}) {
  const warning = problems.length === 0 ? formulaWarning(value) : null;
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-semibold" htmlFor="formula-text">
        Formula
      </label>
      <textarea
        id="formula-text"
        data-autofocus
        value={value}
        onChange={(event) => onChange(event.target.value)}
        rows={3}
        spellCheck={false}
        aria-invalid={problems.length > 0 || undefined}
        aria-describedby="formula-hint"
        className={`min-h-16 border bg-leaf px-2 py-1.5 font-mono text-sm ${problems.length > 0 ? "border-rubric" : "border-ink"}`}
      />
      <div id="formula-hint" aria-live="polite">
        {problems.length > 0 ? (
          problems.map((problem) => (
            <p key={problem} className="text-xs font-medium text-rubric-deep">
              {problem}
            </p>
          ))
        ) : (
          <p className="text-xs text-mute">{warning ?? hint}</p>
        )}
      </div>
    </div>
  );
}

function FormulaPanel({ cardId, expression }: { cardId: string; expression: string }) {
  const { name, columns } = useCard(cardId);
  const change = usePlanChange();
  const [column, setColumn] = useState("");
  const setExpression = (next: string) =>
    useCanvasUi.getState().openPanel({ kind: "formula", cardId, expression: next });
  const problems =
    expression.trim() === ""
      ? []
      : checkFormula(expression, { card: { name, columns: columns.map((item) => item.name) } });
  const taken = columns.some(
    (item) => item.name.trim().toLowerCase() === column.trim().toLowerCase(),
  );
  const ready = expression.trim() !== "" && problems.length === 0 && column.trim() !== "" && !taken;
  return (
    <ToolPanel
      label={`Formula on ${name}`}
      title="Formula"
      subtitle={`A computed column on ${name}. Click its columns to put them in the formula.`}
      onClose={close}
      foot={
        <Foot
          action="Add the column"
          disabled={!ready}
          why={
            column.trim() === ""
              ? "Name the new column."
              : taken
                ? "The card has a column with that name."
                : null
          }
          onDo={() => {
            change(
              (plan) =>
                addStep(plan, cardId, {
                  tool: "formula",
                  name: column.trim(),
                  expression: expression.trim(),
                }).plan,
            );
            close();
          }}
        />
      }
    >
      <div className="flex flex-col gap-3">
        <Input
          label="New column's name"
          mono
          value={column}
          onChange={setColumn}
          error={taken ? "The card has a column with that name." : null}
        />
        <FormulaField
          value={expression}
          onChange={setExpression}
          problems={problems}
          hint='For example: year(date([filed], "MM-DD-YYYY")) or [a] & " " & [b].'
        />
      </div>
    </ToolPanel>
  );
}

const SUMMARY_WORDS: Record<SummaryKind, string> = {
  rows: "Number of rows",
  distinct: "Number of different values",
  sum: "Sum",
  mean: "Average",
  min: "Smallest",
  max: "Largest",
};

function CountPanel({ cardId, groupBy }: { cardId: string; groupBy: string[] }) {
  const { reader, name, columns, now } = useCard(cardId);
  const change = usePlanChange();
  const [summaries, setSummaries] = useState<Summary[]>([
    { id: newId("sum"), kind: "rows", column: null, name: "rows" },
  ]);
  const state = reader.final(cardId);
  const groups = groupBy
    .map((id) => resolveColumn(state, id))
    .filter((item): item is CardColumn => item !== undefined);
  const names = [...groups.map((item) => item.name), ...summaries.map((item) => item.name)].map(
    (item) => item.trim().toLowerCase(),
  );
  const clash = new Set(names).size !== names.length;
  const ready =
    summaries.length > 0 &&
    summaries.every(
      (item) => item.name.trim() !== "" && (item.kind === "rows" || item.column !== null),
    ) &&
    !clash;
  return (
    <ToolPanel
      label={`Count ${name}`}
      title="Count"
      subtitle={`A new card beside ${name}, with one row per group. Click its columns to group by them.`}
      onClose={close}
      foot={
        <Foot
          action="Make the card"
          disabled={!ready}
          why={clash ? "Two columns would have the same name." : null}
          onDo={() => {
            const plan = now();
            const made = addDerivedCard(
              plan,
              {
                kind: "count",
                from: { cardId, afterStep: lastStep(plan, cardId) },
                groupBy: groups.map((item) => item.id),
                summaries,
              },
              groups.length === 0
                ? `${name} counted`
                : `${name} by ${groups.map((item) => item.name).join(" and ")}`,
            );
            change(() => made.plan);
            close();
          }}
        />
      }
    >
      <Question
        title="Group by"
        hint={
          groups.length === 0 ? "No columns yet, so the card will have one row in all." : undefined
        }
      >
        {groups.map((item) => (
          <p key={item.id} className="flex items-baseline text-sm">
            <Named name={item.name} />
            <span className="leader" aria-hidden="true" />
            <SmallButton
              onClick={() =>
                useCanvasUi.getState().openPanel({
                  kind: "count",
                  cardId,
                  groupBy: groupBy.filter((id) => id !== item.id),
                })
              }
            >
              Remove
            </SmallButton>
          </p>
        ))}
      </Question>
      <Question title="Summaries" hint="Each is one column of the new card.">
        {summaries.map((summary, index) => (
          <div
            key={summary.id}
            className="grid grid-cols-[1fr_1fr] gap-2 border-t border-hair pt-2 first:border-t-0 first:pt-0"
          >
            <Pick
              label="What"
              value={summary.kind}
              options={SUMMARY_KINDS.map((kind) => ({ value: kind, label: SUMMARY_WORDS[kind] }))}
              onChange={(kind) =>
                setSummaries((list) =>
                  list.map((item, at) =>
                    at === index
                      ? {
                          ...item,
                          kind,
                          column: kind === "rows" ? null : (item.column ?? columns[0]?.id ?? null),
                        }
                      : item,
                  ),
                )
              }
            />
            {summary.kind === "rows" ? (
              <span />
            ) : (
              <Pick
                label="Of"
                mono
                value={summary.column ?? ""}
                options={columnOptions(columns)}
                onChange={(column) =>
                  setSummaries((list) =>
                    list.map((item, at) => (at === index ? { ...item, column } : item)),
                  )
                }
              />
            )}
            <Input
              label="Column name"
              mono
              value={summary.name}
              onChange={(text) =>
                setSummaries((list) =>
                  list.map((item, at) => (at === index ? { ...item, name: text } : item)),
                )
              }
            />
            <div className="flex items-end">
              <SmallButton
                className="mb-1"
                disabled={summaries.length === 1}
                onClick={() => setSummaries((list) => list.filter((_, at) => at !== index))}
              >
                Remove
              </SmallButton>
            </div>
          </div>
        ))}
        <div>
          <SmallButton
            onClick={() =>
              setSummaries((list) => [
                ...list,
                {
                  id: newId("sum"),
                  kind: "distinct",
                  column: columns[0]?.id ?? null,
                  name: `summary ${list.length + 1}`,
                },
              ])
            }
          >
            Add a summary
          </SmallButton>
        </div>
      </Question>
    </ToolPanel>
  );
}

function SpreadPanel({ cardId, start }: { cardId: string; start: string }) {
  const { reader, name, columns, now } = useCard(cardId);
  const change = usePlanChange();
  const startColumn = resolveColumn(reader.final(cardId), start);
  const [end, setEnd] = useState("");
  const [pattern, setPattern] = useState("YYYY-MM-DD");
  const [open, setOpen] = useState(String(new Date().getFullYear()));
  if (startColumn === undefined) {
    return null;
  }
  const year = readWhole(open);
  const ready = end !== "" && pattern.trim() !== "" && year !== null && year >= 1 && year <= 9999;
  return (
    <ToolPanel
      label={`Spread ${name} over years`}
      title="Spread over years"
      subtitle={
        <>
          A new card beside {name}, with one row per year from <Named name={startColumn.name} /> to
          the end date.
        </>
      }
      onClose={close}
      foot={
        <Foot
          action="Make the card"
          disabled={!ready}
          why={end === "" ? "Choose the end date." : null}
          onDo={() => {
            if (year === null) {
              return;
            }
            const plan = now();
            const made = addDerivedCard(
              plan,
              {
                kind: "spread",
                from: { cardId, afterStep: lastStep(plan, cardId) },
                start: startColumn.id,
                end,
                pattern: pattern.trim(),
                openEndYear: year,
              },
              `${name} by year`,
            );
            change(() => made.plan);
            close();
          }}
        />
      }
    >
      <div className="flex flex-col gap-3">
        <Pick
          label="End date"
          mono
          value={end}
          options={[
            { value: "", label: "Choose a column" },
            ...columnOptions(columns.filter((item) => item.id !== startColumn.id)),
          ]}
          onChange={setEnd}
        />
        <Input
          label="Both dates are written like"
          mono
          value={pattern}
          onChange={setPattern}
          hint="Use YYYY, MM, and DD."
        />
        <Input
          label="A row with no end date runs to"
          type="number"
          min={1}
          max={9999}
          value={open}
          onChange={setOpen}
          hint='Those rows say "true" in a still open column.'
        />
      </div>
    </ToolPanel>
  );
}

function DedupePanel({ cardId, columns: chosen }: { cardId: string; columns: string[] }) {
  const { reader, name, columns } = useCard(cardId);
  const change = usePlanChange();
  const state = reader.final(cardId);
  const picked = chosen
    .map((id) => resolveColumn(state, id))
    .filter((item): item is CardColumn => item !== undefined);
  return (
    <ToolPanel
      label={`Dedupe ${name}`}
      title="Dedupe"
      subtitle={`Keeps the first row of ${name} for each value of the columns chosen together. Click columns to choose them.`}
      onClose={close}
      foot={
        <Foot
          action="Remove the repeats"
          disabled={picked.length === 0}
          why="Choose at least one column."
          onDo={() => {
            change(
              (plan) =>
                addStep(plan, cardId, { tool: "dedupe", columns: picked.map((item) => item.id) })
                  .plan,
            );
            close();
          }}
        />
      }
    >
      <Question
        title={`${plural(picked.length, "column")} chosen`}
        hint={
          picked.length === columns.length
            ? "With every column chosen, rows equal in every column are removed."
            : undefined
        }
      >
        {columns.map((item) => (
          <Check
            key={item.id}
            label={<Named name={item.name} />}
            checked={picked.some((column) => column.id === item.id)}
            onChange={() =>
              useCanvasUi.getState().openPanel({
                kind: "dedupe",
                cardId,
                columns: chosen.includes(item.id)
                  ? chosen.filter((id) => id !== item.id)
                  : [...chosen, item.id],
              })
            }
          />
        ))}
      </Question>
    </ToolPanel>
  );
}

function SamplePanel({ cardId }: { cardId: string }) {
  const { name } = useCard(cardId);
  const change = usePlanChange();
  const [kind, setKind] = useState<"rows" | "share">("rows");
  const [rows, setRows] = useState("100");
  const [share, setShare] = useState("10");
  const [seed, setSeed] = useState(() => String(Math.floor(Math.random() * 1_000_000)));
  const count = readWhole(rows);
  const percent = readNumber(share);
  const seedNumber = readWhole(seed);
  const ready =
    seedNumber !== null &&
    seedNumber >= 0 &&
    (kind === "rows"
      ? count !== null && count >= 0
      : percent !== null && percent >= 0 && percent <= 100);
  return (
    <ToolPanel
      label={`Sample ${name}`}
      title="Sample"
      subtitle={`Keeps a random set of the rows of ${name}, in their order. The same seed always draws the same rows.`}
      onClose={close}
      foot={
        <Foot
          action="Draw the sample"
          disabled={!ready}
          onDo={() => {
            if (seedNumber === null || (kind === "rows" ? count === null : percent === null)) {
              return;
            }
            change(
              (plan) =>
                addStep(plan, cardId, {
                  tool: "sample",
                  size:
                    kind === "rows"
                      ? { kind: "rows", rows: count ?? 0 }
                      : { kind: "share", share: (percent ?? 0) / 100 },
                  seed: seedNumber,
                }).plan,
            );
            close();
          }}
        />
      }
    >
      <Question title="How many rows?">
        <Choice
          name="sample"
          label="A number of rows"
          checked={kind === "rows"}
          onChange={() => setKind("rows")}
        >
          {kind === "rows" && (
            <Input label="Rows" type="number" min={0} value={rows} onChange={setRows} />
          )}
        </Choice>
        <Choice
          name="sample"
          label="A share of the rows"
          checked={kind === "share"}
          onChange={() => setKind("share")}
        >
          {kind === "share" && (
            <Input
              label="Per cent"
              type="number"
              min={0}
              max={100}
              value={share}
              onChange={setShare}
            />
          )}
        </Choice>
      </Question>
      <div className="mt-4">
        <Input
          label="Seed"
          type="number"
          min={0}
          value={seed}
          onChange={setSeed}
          hint="Write this down to draw the same sample again."
        />
      </div>
    </ToolPanel>
  );
}

function StackPanel({ cards }: { cards: string[] }) {
  const reader = useReader();
  const { store } = useWorkspace();
  const now = () => store.getState().plan;
  const change = usePlanChange();
  const [name, setName] = useState("");
  const gaps = stackGaps(cards.map((id) => reader.final(id)));
  const missing = cards.flatMap((id, index) => {
    const lack = gaps[index] ?? [];
    return lack.length === 0 ? [] : [{ id, lack }];
  });
  const fallback = cards.map((id) => reader.name(id)).join(" and ");
  return (
    <ToolPanel
      label="Stack cards"
      title="Stack"
      subtitle="A new card with the rows of each card one after another, in the order you clicked them. Click more cards to add them."
      onClose={close}
      foot={
        <Foot
          action="Make the card"
          disabled={cards.length < 2}
          why="Click at least two cards."
          onDo={() => {
            const plan = now();
            const made = addDerivedCard(
              plan,
              {
                kind: "stack",
                from: cards.map((cardId) => ({ cardId, afterStep: lastStep(plan, cardId) })),
              },
              name.trim() === "" ? fallback : name.trim(),
            );
            change(() => made.plan);
            close();
          }}
        />
      }
    >
      <Question title={`${plural(cards.length, "card")} chosen`}>
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-sm">
          {cards.map((id) => (
            <li key={id}>{reader.name(id)}</li>
          ))}
        </ol>
      </Question>
      {missing.length > 0 && (
        <Question
          title="Columns not on every card"
          hint="Columns are paired by name. A card without one has it blank on its rows."
        >
          {missing.map((item) => (
            <p key={item.id} className="text-xs">
              {reader.name(item.id)} has no{" "}
              <span className="font-mono">{item.lack.join(", ")}</span>
            </p>
          ))}
        </Question>
      )}
      <div className="mt-4">
        <Input
          label="Name of the new card"
          value={name}
          placeholder={fallback}
          onChange={setName}
        />
      </div>
    </ToolPanel>
  );
}
