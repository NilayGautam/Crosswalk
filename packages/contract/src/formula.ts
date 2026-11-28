import { type Plan, reachableDatasets } from "./plan";

/**
 * The formula language of PLAN.md, parsed in TypeScript so the canvas can
 * check a formula while it is typed. The runtime has its own parser, and both
 * are tested against `fixtures/formulas.json`.
 */

export const COMPARE_OPERATORS = ["=", "<>", "<", "<=", ">", ">="] as const;
export type CompareOperator = (typeof COMPARE_OPERATORS)[number];
export type BinaryOperator = CompareOperator | "and" | "or" | "&" | "+" | "-" | "*" | "/";

export type Formula =
  | { kind: "number"; value: number }
  | { kind: "text"; value: string }
  | { kind: "boolean"; value: boolean }
  | { kind: "blank" }
  /** An output column, written [name]. */
  | { kind: "column"; name: string }
  /** A source column, written [dataset].[column]. */
  | { kind: "source"; dataset: string; column: string }
  | { kind: "binary"; operator: BinaryOperator; left: Formula; right: Formula }
  | { kind: "negate"; operand: Formula }
  | { kind: "not"; operand: Formula }
  | { kind: "call"; name: string; args: Formula[] };

/**
 * How many arguments each function takes: exactly, or at least. A Map, so a
 * name such as constructor that every object has is not taken for a function.
 */
const FUNCTIONS = new Map<string, { min: number; max: number }>([
  ["if", { min: 3, max: 3 }],
  ["isblank", { min: 1, max: 1 }],
  ["coalesce", { min: 2, max: Number.POSITIVE_INFINITY }],
  ["upper", { min: 1, max: 1 }],
  ["lower", { min: 1, max: 1 }],
  ["trim", { min: 1, max: 1 }],
  ["len", { min: 1, max: 1 }],
  ["left", { min: 2, max: 2 }],
  ["right", { min: 2, max: 2 }],
  ["mid", { min: 3, max: 3 }],
  ["contains", { min: 2, max: 2 }],
  ["startswith", { min: 2, max: 2 }],
  ["endswith", { min: 2, max: 2 }],
  ["replace", { min: 3, max: 3 }],
  ["padleft", { min: 3, max: 3 }],
  ["number", { min: 1, max: 1 }],
  ["text", { min: 1, max: 1 }],
  ["round", { min: 2, max: 2 }],
  ["abs", { min: 1, max: 1 }],
  ["min", { min: 2, max: Number.POSITIVE_INFINITY }],
  ["max", { min: 2, max: Number.POSITIVE_INFINITY }],
  ["date", { min: 2, max: 2 }],
  ["year", { min: 1, max: 1 }],
  ["month", { min: 1, max: 1 }],
  ["day", { min: 1, max: 1 }],
]);

const KEYWORDS = new Set(["and", "or", "not", "true", "false", "blank"]);

/** A formula that cannot be read, with where the trouble starts. */
export class FormulaError extends Error {
  constructor(
    message: string,
    /** The character position, counting from 0. */
    readonly position: number,
  ) {
    super(message);
    this.name = "FormulaError";
  }
}

type Token =
  | { type: "number"; value: number; at: number }
  | { type: "string"; value: string; at: number }
  /** A name in brackets, from `at` up to `end`, just past its closing bracket. */
  | { type: "name"; value: string; at: number; end: number }
  | { type: "word"; value: string; at: number }
  | { type: "symbol"; value: string; at: number }
  | { type: "end"; at: number };

const SYMBOLS = [
  "<>",
  "!=",
  "<=",
  ">=",
  "=",
  "<",
  ">",
  "+",
  "-",
  "*",
  "/",
  "&",
  "(",
  ")",
  ",",
  ".",
];

function isDigit(char: string | undefined): boolean {
  return char !== undefined && char >= "0" && char <= "9";
}

function isWordStart(char: string): boolean {
  return /[A-Za-z_]/.test(char);
}

/** The whitespace PLAN.md allows between tokens: space, tab, line feed, and carriage return. */
const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);

/** Half of a character pair standing alone, which no file or name can hold as text. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

const BROKEN_CHARACTER =
  "The formula holds a broken character, half of a pair that makes one character. Type that part of the formula again.";

function tokenize(source: string): Token[] {
  const broken = LONE_SURROGATE.exec(source);
  if (broken !== null) {
    throw new FormulaError(BROKEN_CHARACTER, broken.index);
  }
  const tokens: Token[] = [];
  let at = 0;
  while (at < source.length) {
    const char = source.charAt(at);
    if (WHITESPACE.has(char)) {
      at += 1;
      continue;
    }
    const start = at;
    if (isDigit(char) || (char === "." && isDigit(source[at + 1]))) {
      while (isDigit(source[at])) {
        at += 1;
      }
      if (source[at] === "." && isDigit(source[at + 1])) {
        at += 1;
        while (isDigit(source[at])) {
          at += 1;
        }
      }
      const value = Number(source.slice(start, at));
      if (!Number.isFinite(value)) {
        throw new FormulaError("This number is too large for a formula to work with.", start);
      }
      tokens.push({ type: "number", value, at: start });
      continue;
    }
    if (char === '"' || char === "[") {
      const close = char === '"' ? '"' : "]";
      let value = "";
      at += 1;
      for (;;) {
        if (at >= source.length) {
          throw new FormulaError(
            char === '"'
              ? 'A piece of text is missing its closing quote ".'
              : "A column name is missing its closing bracket ].",
            start,
          );
        }
        const next = source.charAt(at);
        if (next === close) {
          if (source[at + 1] === close) {
            value += close;
            at += 2;
            continue;
          }
          at += 1;
          break;
        }
        value += next;
        at += 1;
      }
      tokens.push(
        char === '"'
          ? { type: "string", value, at: start }
          : { type: "name", value, at: start, end: at },
      );
      continue;
    }
    if (isWordStart(char)) {
      while (at < source.length && /[A-Za-z0-9_]/.test(source.charAt(at))) {
        at += 1;
      }
      tokens.push({ type: "word", value: source.slice(start, at), at: start });
      continue;
    }
    const symbol = SYMBOLS.find((candidate) => source.startsWith(candidate, at));
    if (symbol === undefined) {
      throw new FormulaError(`A formula cannot use the character ${char}.`, start);
    }
    tokens.push({ type: "symbol", value: symbol === "!=" ? "<>" : symbol, at: start });
    at += symbol.length;
  }
  tokens.push({ type: "end", at: source.length });
  return tokens;
}

function describe(token: Token): string {
  switch (token.type) {
    case "end":
      return "the end";
    case "number":
      return `the number ${token.value}`;
    case "string":
      return "a piece of text";
    case "name":
      return `the column [${token.value}]`;
    case "word":
      return `"${token.value}"`;
    case "symbol":
      return `"${token.value}"`;
  }
}

/**
 * How many levels deep a formula may nest, as PLAN.md sets it: a value or a
 * column is one level, and each bracket, call, not, or - around it is one
 * more. Operators do not nest, so a long chain such as [a] + [b] + [c] is one level.
 */
export const MOST_NESTED = 50;

const TOO_DEEP = `The formula nests too deeply. A formula can hold at most ${MOST_NESTED} levels of brackets, functions, not, and minus signs inside one another.`;

/**
 * A recursive descent parser that keeps the formula within MOST_NESTED
 * levels. `open` counts the brackets, calls, not, and - the parser is
 * inside, so a formula that nests too deeply is refused before the parser
 * itself goes too deep. Operator chains are parsed in a loop, so they never go deeper.
 */
class Parser {
  private index = 0;
  private open = 0;

  constructor(private readonly tokens: Token[]) {}

  /** Go one level into a bracket, a call, not, or -. Whatever it holds is at least a level. */
  private enter(at: number): void {
    this.open += 1;
    if (this.open >= MOST_NESTED) {
      throw new FormulaError(TOO_DEEP, at);
    }
  }

  /** Come back out of a level. */
  private leave(): void {
    this.open -= 1;
  }

  /** The operator between `left`, parsed last, and `right`. */
  private binary(operator: BinaryOperator, left: Formula, right: Formula): Formula {
    return { kind: "binary", operator, left, right };
  }

  private peek(): Token {
    return this.tokens[this.index] ?? { type: "end", at: 0 };
  }

  private take(): Token {
    const token = this.peek();
    this.index += 1;
    return token;
  }

  private isSymbol(value: string): boolean {
    const token = this.peek();
    return token.type === "symbol" && token.value === value;
  }

  private isWord(value: string): boolean {
    const token = this.peek();
    return token.type === "word" && token.value.toLowerCase() === value;
  }

  parse(): Formula {
    if (this.peek().type === "end") {
      throw new FormulaError("The formula is empty.", 0);
    }
    const formula = this.or();
    const rest = this.peek();
    if (rest.type !== "end") {
      throw new FormulaError(
        `Something is missing before ${describe(rest)}, such as an operator like + or &.`,
        rest.at,
      );
    }
    return formula;
  }

  private or(): Formula {
    let left = this.and();
    while (this.isWord("or")) {
      this.take();
      left = this.binary("or", left, this.and());
    }
    return left;
  }

  private and(): Formula {
    let left = this.not();
    while (this.isWord("and")) {
      this.take();
      left = this.binary("and", left, this.not());
    }
    return left;
  }

  private not(): Formula {
    if (this.isWord("not")) {
      const token = this.take();
      this.enter(token.at);
      const tree: Formula = { kind: "not", operand: this.not() };
      this.leave();
      return tree;
    }
    return this.compare();
  }

  private compareOperator(): CompareOperator | null {
    const token = this.peek();
    if (token.type !== "symbol") {
      return null;
    }
    return COMPARE_OPERATORS.find((operator) => operator === token.value) ?? null;
  }

  private compare(): Formula {
    const left = this.concat();
    const operator = this.compareOperator();
    if (operator === null) {
      return left;
    }
    this.take();
    const tree = this.binary(operator, left, this.concat());
    const again = this.peek();
    if (this.compareOperator() !== null) {
      throw new FormulaError(
        "Two comparisons cannot be chained. Join them with and, as in [a] < [b] and [b] < [c].",
        again.at,
      );
    }
    return tree;
  }

  private concat(): Formula {
    let left = this.sum();
    while (this.isSymbol("&")) {
      this.take();
      left = this.binary("&", left, this.sum());
    }
    return left;
  }

  private sum(): Formula {
    let left = this.product();
    while (this.isSymbol("+") || this.isSymbol("-")) {
      this.take();
      left = this.binary(this.previousSymbol(), left, this.product());
    }
    return left;
  }

  private product(): Formula {
    let left = this.unary();
    while (this.isSymbol("*") || this.isSymbol("/")) {
      this.take();
      left = this.binary(this.previousSymbol(), left, this.unary());
    }
    return left;
  }

  private previousSymbol(): "+" | "-" | "*" | "/" {
    const token = this.tokens[this.index - 1];
    if (token?.type === "symbol") {
      const value = token.value;
      if (value === "+" || value === "-" || value === "*" || value === "/") {
        return value;
      }
    }
    throw new Error("The parser lost its place.");
  }

  private unary(): Formula {
    if (this.isSymbol("-")) {
      const token = this.take();
      this.enter(token.at);
      const tree: Formula = { kind: "negate", operand: this.unary() };
      this.leave();
      return tree;
    }
    return this.primary();
  }

  private primary(): Formula {
    const token = this.take();
    switch (token.type) {
      case "number":
        return { kind: "number", value: token.value };
      case "string":
        return { kind: "text", value: token.value };
      case "name":
        return this.column(token.value);
      case "word":
        return this.word(token);
      case "symbol":
        if (token.value === "(") {
          this.enter(token.at);
          const inner = this.or();
          this.expectClose("(", token.at);
          this.leave();
          return inner;
        }
        throw new FormulaError(`Something is missing before ${describe(token)}.`, token.at);
      case "end": {
        const before = this.tokens[this.index - 2];
        throw new FormulaError(
          before === undefined
            ? "The formula is empty."
            : `The formula ends too soon. Something should follow ${describe(before)}.`,
          token.at,
        );
      }
    }
  }

  private column(name: string): Formula {
    if (!this.isSymbol(".")) {
      return { kind: "column", name };
    }
    this.take();
    const next = this.take();
    if (next.type !== "name") {
      throw new FormulaError(
        `After [${name}]. write the column in brackets, as in [${name}].[column].`,
        next.at,
      );
    }
    return { kind: "source", dataset: name, column: next.value };
  }

  private word(token: Token & { type: "word" }): Formula {
    const lower = token.value.toLowerCase();
    if (lower === "true" || lower === "false") {
      return { kind: "boolean", value: lower === "true" };
    }
    if (lower === "blank") {
      return { kind: "blank" };
    }
    if (KEYWORDS.has(lower)) {
      throw new FormulaError(`Something is missing before "${token.value}".`, token.at);
    }
    if (!this.isSymbol("(")) {
      throw new FormulaError(
        `"${token.value}" is not a word a formula knows. Put a column name in brackets, as in [${token.value}].`,
        token.at,
      );
    }
    const arity = FUNCTIONS.get(lower);
    if (arity === undefined) {
      throw new FormulaError(`There is no function called ${token.value}.`, token.at);
    }
    const open = this.take();
    this.enter(token.at);
    const args: Formula[] = [];
    if (!this.isSymbol(")")) {
      args.push(this.or());
      while (this.isSymbol(",")) {
        this.take();
        args.push(this.or());
      }
    }
    this.expectClose("(", open.at);
    this.leave();
    if (args.length < arity.min || args.length > arity.max) {
      throw new FormulaError(
        `${lower} takes ${arityWords(arity)}, and was given ${args.length}.`,
        token.at,
      );
    }
    return { kind: "call", name: lower, args };
  }

  private expectClose(open: string, at: number): void {
    if (this.isSymbol(")")) {
      this.take();
      return;
    }
    const token = this.peek();
    throw new FormulaError(
      token.type === "end"
        ? `A bracket ${open} is never closed with ).`
        : `Expected ) or a comma before ${describe(token)}.`,
      token.type === "end" ? at : token.at,
    );
  }
}

function arityWords({ min, max }: { min: number; max: number }): string {
  const count = (n: number) => (n === 1 ? "1 value" : `${n} values`);
  return max === Number.POSITIVE_INFINITY ? `at least ${count(min)}` : count(min);
}

/** Reads a formula, or throws a FormulaError that says what is wrong in plain words. */
export function parseFormula(source: string): Formula {
  return new Parser(tokenize(source)).parse();
}

/** A name written in brackets as a formula writes it, with "]]" for each "]". */
export function bracketed(name: string): string {
  return `[${name.replaceAll("]", "]]")}]`;
}

/**
 * The formula with each use of the output column `name`, found as PLAN.md
 * finds output columns, written as `replacement` instead. Everything else is
 * kept exactly as it was written. A formula that cannot be read is given
 * back as it is.
 */
export function replaceColumnReferences(source: string, name: string, replacement: string): string {
  let tokens: Token[];
  try {
    tokens = tokenize(source);
  } catch (error) {
    if (error instanceof FormulaError) {
      return source;
    }
    throw error;
  }
  const key = name.trim().toLowerCase();
  const isDot = (token: Token | undefined) => token?.type === "symbol" && token.value === ".";
  let written = "";
  let from = 0;
  tokens.forEach((token, index) => {
    if (
      token.type === "name" &&
      token.value.trim().toLowerCase() === key &&
      !isDot(tokens[index - 1]) &&
      !isDot(tokens[index + 1])
    ) {
      written += source.slice(from, token.at) + replacement;
      from = token.end;
    }
  });
  return written + source.slice(from);
}

/** The canonical form both parsers write, as PLAN.md defines it. */
export function canonical(formula: Formula): string {
  switch (formula.kind) {
    case "number":
      return `(num ${String(formula.value)})`;
    case "text":
      return `(str ${JSON.stringify(formula.value)})`;
    case "boolean":
      return `(bool ${formula.value})`;
    case "blank":
      return "(blank)";
    case "column":
      return `(col ${JSON.stringify(formula.name)})`;
    case "source":
      return `(src ${JSON.stringify(formula.dataset)} ${JSON.stringify(formula.column)})`;
    case "binary": {
      const chain: (Formula & { kind: "binary" })[] = [];
      let part: Formula = formula;
      while (part.kind === "binary") {
        chain.push(part);
        part = part.left;
      }
      return chain.reduceRight(
        (text, link) => `(${link.operator} ${text} ${canonical(link.right)})`,
        canonical(part),
      );
    }
    case "negate":
      return `(neg ${canonical(formula.operand)})`;
    case "not":
      return `(not ${canonical(formula.operand)})`;
    case "call":
      return `(call ${[formula.name, ...formula.args.map(canonical)].join(" ")})`;
  }
}

/** What a formula may refer to where it is used. */
export interface FormulaContext {
  /** A row rule sees no output columns, because rows are kept before columns are made. */
  use: "row rule" | "output column";
  /** Output columns the formula may use, by name. Empty where none exist yet, as in a row rule. */
  outputColumns: string[];
  /** Datasets by the name the canvas shows, with their column names. */
  datasets: { name: string; columns: string[] }[];
}

/** Every part of a formula, the formula first. */
export function formulaParts(formula: Formula): Formula[] {
  const parts: Formula[] = [];
  const waiting: Formula[] = [formula];
  for (let part = waiting.pop(); part !== undefined; part = waiting.pop()) {
    parts.push(part);
    switch (part.kind) {
      case "binary":
        waiting.push(part.right, part.left);
        break;
      case "negate":
      case "not":
        waiting.push(part.operand);
        break;
      case "call":
        waiting.push(...[...part.args].reverse());
        break;
      default:
        break;
    }
  }
  return parts;
}

/** How many operators and function calls a formula holds above which the canvas warns it may be slow. */
export const LARGE_FORMULA = 100;

/** The operators, not, -, and function calls in a formula. */
export function formulaSize(formula: Formula): number {
  return formulaParts(formula).filter(
    (part) =>
      part.kind === "binary" ||
      part.kind === "negate" ||
      part.kind === "not" ||
      part.kind === "call",
  ).length;
}

/**
 * A warning for a formula that reads correctly but is large enough to be slow,
 * with more than LARGE_FORMULA operators and function calls, or null.
 */
export function formulaWarning(source: string): string | null {
  let formula: Formula;
  try {
    formula = parseFormula(source);
  } catch (error) {
    if (error instanceof FormulaError) {
      return null;
    }
    throw error;
  }
  return formulaSize(formula) > LARGE_FORMULA
    ? "This formula is large and may take a while on your computer."
    : null;
}

/** The most characters `padleft` pads to, as PLAN.md sets it. A wider width gives blank. */
export const MOST_PADDED = 1000;

const DATE_PARTS = ["YYYY", "MM", "DD"];

/**
 * Whether a `date` pattern can work, as PLAN.md defines it: YYYY, MM, and DD
 * once each, and every other character a separator, not a letter.
 */
export function isDatePattern(pattern: string): boolean {
  const seen = new Set<string>();
  let at = 0;
  while (at < pattern.length) {
    const part = DATE_PARTS.find((candidate) => pattern.startsWith(candidate, at));
    if (part !== undefined) {
      if (seen.has(part)) {
        return false;
      }
      seen.add(part);
      at += part.length;
      continue;
    }
    const char = String.fromCodePoint(pattern.codePointAt(at) ?? 0);
    if (/\p{L}/u.test(char)) {
      return false;
    }
    at += char.length;
  }
  return seen.size === DATE_PARTS.length;
}

/**
 * Everything wrong with a formula where it is used, in plain words: the
 * syntax, unknown functions, the wrong number of values, unknown or
 * ambiguous columns, and a date pattern or padleft width written in the
 * formula that cannot work.
 * An empty list means the formula can be used.
 */
export function checkFormula(source: string, context: FormulaContext): string[] {
  let formula: Formula;
  try {
    formula = parseFormula(source);
  } catch (error) {
    if (error instanceof FormulaError) {
      return [error.message];
    }
    throw error;
  }
  const problems: string[] = [];
  const outputs = new Set(context.outputColumns.map((name) => name.trim().toLowerCase()));
  const say = (problem: string) => {
    if (!problems.includes(problem)) {
      problems.push(problem);
    }
  };
  for (const part of formulaParts(formula)) {
    if (part.kind === "call") {
      const problem = callProblem(part);
      if (problem !== null) {
        say(problem);
      }
      continue;
    }
    if (part.kind === "column") {
      if (context.use === "output column" && outputs.has(part.name.trim().toLowerCase())) {
        continue;
      }
      const holder = context.datasets.find((dataset) => dataset.columns.includes(part.name));
      const problem =
        context.use === "row rule"
          ? "A row rule can only use dataset columns, because rows are kept before output columns are made."
          : `There is no output column called [${part.name}] before this one.`;
      say(
        holder === undefined
          ? problem
          : `${problem} For the column of ${holder.name}, write [${holder.name}].[${part.name}].`,
      );
      continue;
    }
    if (part.kind !== "source") {
      continue;
    }
    const named = context.datasets.filter((item) => item.name === part.dataset);
    const dataset = named[0];
    if (dataset === undefined) {
      say(`There is no dataset called [${part.dataset}] on the canvas.`);
    } else if (named.length > 1) {
      say(
        `More than one dataset is called ${part.dataset}, so [${part.dataset}].[${part.column}] could mean either. Rename one of the files.`,
      );
    } else if (!dataset.columns.includes(part.column)) {
      say(`${part.dataset} has no column called [${part.column}].`);
    }
  }
  return problems;
}

/** What is wrong with a call that can be told from the formula alone, or null. */
function callProblem(call: Formula & { kind: "call" }): string | null {
  const [, second] = call.args;
  if (call.name === "date" && second?.kind === "text" && !isDatePattern(second.value)) {
    return `The date pattern ${JSON.stringify(second.value)} must use YYYY, MM, and DD once each, with only separators between them.`;
  }
  if (
    call.name === "padleft" &&
    second?.kind === "number" &&
    Math.trunc(second.value) > MOST_PADDED
  ) {
    return `padleft pads to at most ${MOST_PADDED} characters.`;
  }
  return null;
}

/** A dataset as a formula sees it: the name the canvas shows and its columns. */
export interface FormulaDataset {
  id: string;
  name: string;
  columns: string[];
}

/** The names of the datasets a formula uses, or none when it does not parse. */
function datasetsUsed(source: string): string[] {
  let formula: Formula;
  try {
    formula = parseFormula(source);
  } catch (error) {
    if (error instanceof FormulaError) {
      return [];
    }
    throw error;
  }
  const names = formulaParts(formula).flatMap((part) =>
    part.kind === "source" ? [part.dataset] : [],
  );
  return [...new Set(names)];
}

/**
 * The problems of every formula in a plan, in plain words. A row rule sees
 * only source columns, because rows are kept before output columns are made.
 * A formula column sees the output columns before it. A dataset a formula
 * uses must be joined to the main one through confirmed matches.
 */
export function planFormulaProblems(plan: Plan, datasets: FormulaDataset[]): string[] {
  const problems: string[] = [];
  const main = plan.output.mainDatasetId;
  const reached = reachableDatasets(
    main,
    plan.matches.filter((match) => match.status === "confirmed"),
  );
  const checkJoined = (expression: string, where: string) => {
    if (main === null) {
      return;
    }
    for (const name of datasetsUsed(expression)) {
      const named = datasets.filter((dataset) => dataset.name === name);
      const dataset = named[0];
      if (named.length === 1 && dataset !== undefined && !reached.has(dataset.id)) {
        problems.push(
          `${where} uses ${name}, which needs a confirmed match that connects it to the main dataset.`,
        );
      }
    }
  };
  plan.output.rows.forEach((rule, index) => {
    if (rule.kind === "where") {
      for (const problem of checkFormula(rule.expression, {
        use: "row rule",
        outputColumns: [],
        datasets,
      })) {
        problems.push(`Row rule ${index + 1}: ${problem}`);
      }
      checkJoined(rule.expression, `Row rule ${index + 1}`);
    }
  });
  plan.output.columns.forEach((column, index) => {
    if (column.source.kind === "formula") {
      const earlier = plan.output.columns.slice(0, index).map((item) => item.name);
      for (const problem of checkFormula(column.source.expression, {
        use: "output column",
        outputColumns: earlier,
        datasets,
      })) {
        problems.push(`Output column "${column.name}": ${problem}`);
      }
      checkJoined(column.source.expression, `Output column "${column.name}"`);
    }
  });
  return problems;
}
