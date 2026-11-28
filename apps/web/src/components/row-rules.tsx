"use client";

import {
  type ColumnRef,
  checkFormula,
  type Dataset,
  type RowRule,
  reachableDatasets,
} from "@crosswalk/contract";
import { useId, useState } from "react";
import {
  acceptPart,
  addRowRule,
  rejectPart,
  removeRowRule,
  setOrder,
  setOutput,
} from "@/lib/plan-edit";
import { columnName, useCanvasUi, usePlan, usePlanChange, useWorkspace } from "@/lib/workspace";
import { FormulaField } from "./output-columns";
import { IconButton, ProposedControls, Section, SmallButton } from "./plan-ui";
import { CloseIcon } from "./ui";

const SELECT = "h-9 min-w-0 border border-ink bg-leaf px-2 font-mono text-sm";

function refLabel(ref: ColumnRef, datasets: Dataset[]): string {
  const dataset = datasets.find((item) => item.id === ref.datasetId);
  return `${columnName(ref.column)} of ${dataset?.name ?? "a removed dataset"}`;
}

/** The chosen column, or null when the picker no longer lists it. */
function listed(ref: ColumnRef | null, datasets: Dataset[]): ColumnRef | null {
  const dataset = datasets.find((item) => item.id === ref?.datasetId);
  return ref !== null && dataset?.columns.some((item) => item.name === ref.column) ? ref : null;
}

/** A column picker over some datasets. Its values are "dataset index:column index". */
function ColumnSelect({
  label,
  datasets,
  value,
  onChange,
}: {
  label: string;
  datasets: Dataset[];
  value: ColumnRef | null;
  onChange: (ref: ColumnRef | null) => void;
}) {
  const id = useId();
  const encoded =
    value === null
      ? ""
      : (() => {
          const d = datasets.findIndex((item) => item.id === value.datasetId);
          const c = datasets[d]?.columns.findIndex((item) => item.name === value.column) ?? -1;
          return d < 0 || c < 0 ? "" : `${d}:${c}`;
        })();
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold">
        {label}
      </label>
      <select
        id={id}
        className={SELECT}
        value={encoded}
        onChange={(event) => {
          const [d, c] = event.target.value.split(":").map(Number);
          const dataset = datasets[d ?? -1];
          const column = dataset?.columns[c ?? -1];
          onChange(
            dataset === undefined || column === undefined
              ? null
              : { datasetId: dataset.id, column: column.name },
          );
        }}
      >
        <option value="">Choose a column</option>
        {datasets.map((dataset, d) => (
          <optgroup key={dataset.id} label={dataset.name}>
            {dataset.columns.map((column, c) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: names can repeat, so the position is the identity
              <option key={c} value={`${d}:${c}`}>
                {columnName(column.name)}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </div>
  );
}

/** Which rows are kept: formulas, lists in other datasets, and duplicates. */
export function RowRules() {
  const { datasets } = useWorkspace();
  const output = usePlan((state) => state.plan.output);
  const matches = usePlan((state) => state.plan.matches);
  const change = usePlanChange();
  const announce = useCanvasUi((state) => state.announce);
  const [where, setWhere] = useState("");
  const [column, setColumn] = useState<ColumnRef | null>(null);
  const [listedIn, setListedIn] = useState<ColumnRef | null>(null);
  const [negate, setNegate] = useState(false);

  const formulaDatasets = datasets.map((dataset) => ({
    name: dataset.name,
    columns: dataset.columns.map((item) => item.name),
  }));
  const whereProblems =
    where.trim() === ""
      ? []
      : checkFormula(where, { use: "row rule", outputColumns: [], datasets: formulaDatasets });
  const reached = reachableDatasets(output.mainDatasetId, matches);
  const rowDatasets = datasets.filter((dataset) => reached.has(dataset.id));
  const rowColumn = listed(column, rowDatasets);
  const listColumn = listed(listedIn, datasets);

  return (
    <Section
      id="output-rows"
      title="Rows kept"
      hint="Every row is kept unless a rule here says otherwise. Rules apply in order."
    >
      {output.rows.length > 0 && (
        <ol className="mb-3 border-t border-hair" aria-label="Row rules">
          {output.rows.map((rule) => (
            <RuleRow key={rule.id} rule={rule} datasets={datasets} />
          ))}
        </ol>
      )}

      <form
        className="flex flex-col gap-2"
        aria-label="Keep rows where a formula is true"
        onSubmit={(event) => {
          event.preventDefault();
          if (where.trim() === "" || whereProblems.length > 0) {
            return;
          }
          change((plan) => addRowRule(plan, { kind: "where", expression: where.trim() }).plan);
          announce("Added a row rule.");
          setWhere("");
        }}
      >
        <FormulaField
          label="Keep rows where"
          value={where}
          onChange={setWhere}
          problems={whereProblems}
          hint={
            <>
              For example <span className="font-mono">[cases.csv].[year] &gt;= 2010</span>.
            </>
          }
        />
        <SmallButton
          className="self-start"
          type="submit"
          disabled={where.trim() === "" || whereProblems.length > 0}
        >
          Add the rule
        </SmallButton>
      </form>

      <form
        className="mt-4 flex flex-col gap-2 border-t border-hair pt-3"
        aria-label="Keep rows listed in another dataset"
        onSubmit={(event) => {
          event.preventDefault();
          if (rowColumn === null || listColumn === null) {
            return;
          }
          change(
            (plan) =>
              addRowRule(plan, {
                kind: "in_dataset",
                column: rowColumn,
                listedIn: listColumn,
                negate,
              }).plan,
          );
          announce("Added a row rule.");
          setColumn(null);
          setListedIn(null);
          setNegate(false);
        }}
      >
        <p className="text-xs font-semibold">Keep rows listed in another dataset</p>
        <ColumnSelect
          label="When this column of the rows"
          datasets={rowDatasets}
          value={rowColumn}
          onChange={setColumn}
        />
        <ColumnSelect
          label="is listed in"
          datasets={datasets}
          value={listColumn}
          onChange={setListedIn}
        />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="accent-ink"
            checked={negate}
            onChange={(event) => setNegate(event.target.checked)}
          />
          Keep the rows that are not listed instead
        </label>
        <SmallButton
          className="self-start"
          type="submit"
          disabled={rowColumn === null || listColumn === null}
        >
          Add the rule
        </SmallButton>
      </form>

      <label className="mt-4 flex items-center gap-2 border-t border-hair pt-3 text-sm">
        <input
          type="checkbox"
          className="accent-ink"
          checked={output.removeDuplicates}
          onChange={(event) =>
            change((plan) => setOutput(plan, { removeDuplicates: event.target.checked }))
          }
        />
        Remove rows that are the same in every column
      </label>
    </Section>
  );
}

/** A row rule in words, with its formula or columns set as they are written. */
export function RuleText({ rule, datasets }: { rule: RowRule; datasets: Dataset[] }) {
  return rule.kind === "where" ? (
    <>
      Keep rows where <span className="font-mono">{rule.expression}</span>
    </>
  ) : (
    <>
      Keep rows whose <span className="font-mono">{refLabel(rule.column, datasets)}</span> is{" "}
      {rule.negate ? "not " : ""}listed in{" "}
      <span className="font-mono">{refLabel(rule.listedIn, datasets)}</span>
    </>
  );
}

function RuleRow({ rule, datasets }: { rule: RowRule; datasets: Dataset[] }) {
  const change = usePlanChange();
  const proposed = rule.status === "proposed";
  const text = <RuleText rule={rule} datasets={datasets} />;
  return (
    <li
      data-rule={rule.id}
      className={`border-b border-hair py-1.5 pl-1 ${proposed ? "my-1 border border-dashed border-ink px-1.5" : ""}`}
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 pt-1 text-sm break-words">{text}</p>
        <IconButton
          label="Remove this row rule"
          onClick={() => change((plan) => removeRowRule(plan, rule.id))}
        >
          <CloseIcon />
        </IconButton>
      </div>
      {proposed && (
        <div className="mt-1">
          <ProposedControls
            what="the row rule"
            onAccept={() => {
              change((plan) => acceptPart(plan, "row", rule.id));
              requestAnimationFrame(() =>
                document
                  .querySelector<HTMLElement>(`[data-rule="${CSS.escape(rule.id)}"] button`)
                  ?.focus(),
              );
            }}
            onReject={() => change((plan) => rejectPart(plan, "row", rule.id))}
          />
        </div>
      )}
    </li>
  );
}

/** The order of the rows, by output columns. */
export function SortOrder() {
  const output = usePlan((state) => state.plan.output);
  const change = usePlanChange();
  const names = output.columns.map((column) => column.name);
  const order = output.order;
  const free = names.find(
    (name) => !order.some((sort) => sort.column.toLowerCase() === name.toLowerCase()),
  );
  return (
    <Section id="output-order" title="Order of rows">
      {order.length === 0 && (
        <p className="text-sm text-mute">The rows keep the order of the main dataset.</p>
      )}
      {order.length > 0 && (
        <ol className="flex flex-col gap-2" aria-label="Sort order">
          {order.map((sort, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a sort has no id, and its place in the list is what it is
            <li key={index} className="flex items-center gap-2">
              <span className="w-12 shrink-0 text-xs text-mute">
                {index === 0 ? "Sort by" : "then"}
              </span>
              <select
                aria-label={`Sort column ${index + 1}`}
                className={`${SELECT} flex-1`}
                value={sort.column}
                onChange={(event) =>
                  change((plan) =>
                    setOrder(
                      plan,
                      order.map((item, at) =>
                        at === index ? { ...item, column: event.target.value } : item,
                      ),
                    ),
                  )
                }
              >
                {!names.includes(sort.column) && <option value={sort.column}>{sort.column}</option>}
                {names.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Direction of sort ${index + 1}`}
                className="h-9 border border-ink bg-leaf px-2 text-sm"
                value={sort.direction}
                onChange={(event) =>
                  change((plan) =>
                    setOrder(
                      plan,
                      order.map((item, at) =>
                        at === index
                          ? { ...item, direction: event.target.value as "asc" | "desc" }
                          : item,
                      ),
                    ),
                  )
                }
              >
                <option value="asc">Smallest first</option>
                <option value="desc">Largest first</option>
              </select>
              <IconButton
                label={`Remove sort ${index + 1}`}
                onClick={() =>
                  change((plan) =>
                    setOrder(
                      plan,
                      order.filter((_, at) => at !== index),
                    ),
                  )
                }
              >
                <CloseIcon />
              </IconButton>
            </li>
          ))}
        </ol>
      )}
      <SmallButton
        className="mt-3"
        disabled={free === undefined || order.length >= 20}
        onClick={() => {
          if (free !== undefined) {
            change((plan) => setOrder(plan, [...order, { column: free, direction: "asc" }]));
          }
        }}
      >
        Add a sort
      </SmallButton>
    </Section>
  );
}
