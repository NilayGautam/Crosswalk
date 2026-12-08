import Anthropic from "@anthropic-ai/sdk";
import {
  audienceOfTier,
  bracketed,
  checkFormula,
  type Formula,
  FormulaError,
  formulaParts,
  newProposals,
  type Plan,
  parseFormula,
} from "@crosswalk/contract";
import {
  type AiProvider,
  type ChatEntry,
  type ChatRefusalCode,
  chatBodySchema,
  historyFor,
  isProvider,
  type KeyRefusalCode,
  type MatchInstructionsAnswer,
  matchInstructionsBodySchema,
  type PutKeyResponse,
  putKeyBodySchema,
} from "@crosswalk/contract/ai";
import type { CanvasFile } from "@crosswalk/contract/canvas";
import type { MeasureCount } from "@crosswalk/contract/folder";
import { findModel, registryFor } from "@crosswalk/contract/models";
import type { Context } from "hono";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { type AnthropicCredentials, needsWorkspace } from "../ai/anthropic";
import { type MeasureJoin, runChat } from "../ai/chat";
import type { KeyStore } from "../ai/keys";
import { linkColumns, WriterFailed, writeInstructions } from "../ai/match-writer";
import { checkOpenRouterKey, type OpenRouterFetch } from "../ai/openrouter";
import type { ChatDataset, FormulaCard, FormulaChecker } from "../ai/plan-editor";
import { type AppEnv, firstIssue, logError, readJson } from "../http";
import { type LiveSession, runDatasets, type SessionLookup } from "../live";
import { DISCONNECTED, NO_SESSION } from "./sessions";

/** Makes an Anthropic client that calls the API with the user's own key, in its workspace. */
export type AnthropicFactory = (credentials: AnthropicCredentials) => Anthropic;

export interface ChatRouteDeps {
  /** Where the session a request names is found. */
  rooms: SessionLookup;
  keys: KeyStore;
  anthropic: AnthropicFactory;
}

export interface KeyRouteDeps {
  keys: KeyStore;
  anthropic: AnthropicFactory;
  /** Calls OpenRouter to check a key being saved. */
  openrouter: OpenRouterFetch;
  /** Where OpenRouter's key details are read, when not at its usual address. */
  openrouterKeyUrl?: string;
}

const PROVIDER_NAMES: Record<AiProvider, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  openrouter: "OpenRouter",
};

/** How often a chat reply that is saying nothing writes a line, to find out whether the browser has left. */
const CHAT_HEARTBEAT_MS = 1000;

const NO_KEY = "The chat uses your own Anthropic key. Add one on the AI keys page to start.";

/**
 * What a key that belongs to the whole organization needs, in plain words,
 * with the two ways to give it. `where` says where the second one is done.
 */
function workspaceNeeded(where: string): string {
  return `This key belongs to your whole Anthropic organization rather than to one workspace, so Anthropic needs to be told which workspace to use. Either create a key inside a workspace in the Claude Console and use that instead, or enter the workspace ID ${where}. You find it in the Console's workspace settings, and it starts with wrkspc_.`;
}

/**
 * Whether the key works, checked with the cheapest call there is. Answers null
 * when it does, or the status and sentence to refuse it with.
 */
async function checkAnthropicKey(
  client: Anthropic,
  workspaceId: string | null,
): Promise<{ status: 400 | 502; error: string; code?: KeyRefusalCode } | null> {
  try {
    await client.models.list({ limit: 1 });
    return null;
  } catch (error) {
    if (needsWorkspace(error)) {
      return {
        status: 400,
        code: "workspace_required",
        error:
          workspaceId === null
            ? workspaceNeeded("along with the key")
            : `Anthropic did not accept the workspace ID ${workspaceId} for this key. Check that you copied it from the workspace's settings in the Claude Console, and that the workspace belongs to the same organization as the key.`,
      };
    }
    if (
      error instanceof Anthropic.AuthenticationError ||
      error instanceof Anthropic.PermissionDeniedError
    ) {
      return {
        status: 400,
        error:
          "Anthropic did not accept this key. Check that you copied all of it and that it has not been turned off.",
      };
    }
    if (error instanceof Anthropic.APIError) {
      return {
        status: 502,
        error: "Anthropic could not check the key just now. Try again in a moment.",
      };
    }
    throw error;
  }
}

/** A plain sentence for what stopped a chat reply. */
function chatErrorMessage(error: unknown): string {
  if (needsWorkspace(error)) {
    return `${workspaceNeeded("with the key on the AI keys page")} Then send your message again.`;
  }
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  ) {
    return "Anthropic did not accept your key. Replace it on the AI keys page, then send your message again.";
  }
  if (error instanceof Anthropic.RateLimitError) {
    return "Your Anthropic key has reached its rate limit. Wait a minute, then send your message again.";
  }
  if (error instanceof Anthropic.OverloadedError) {
    return "Anthropic is overloaded right now. Wait a moment, then send your message again.";
  }
  if (!(error instanceof Anthropic.APIError)) {
    logError("The chat", error);
  }
  return "The reply stopped because of a problem reaching Anthropic. Send your message again.";
}

const DATE_SHAPE = /^dates like (.+)$/;
const DATE_PART_FUNCTIONS = new Set(["year", "month", "day"]);

/**
 * year, month, and day read text as YYYY-MM-DD, so one given a column of
 * text dates in another order would be blank on every row. The profile's
 * shape says the order, so the chat is told to read the column with it.
 */
function textDateProblems(expression: string, card: FormulaCard): string[] {
  let formula: Formula;
  try {
    formula = parseFormula(expression);
  } catch (error) {
    if (error instanceof FormulaError) {
      return [];
    }
    throw error;
  }
  const problems: string[] = [];
  for (const part of formulaParts(formula)) {
    const [argument] = part.kind === "call" ? part.args : [];
    if (part.kind !== "call" || !DATE_PART_FUNCTIONS.has(part.name)) {
      continue;
    }
    const name =
      argument?.kind === "column"
        ? argument.name
        : argument?.kind === "source" && argument.dataset === card.name
          ? argument.column
          : null;
    if (name === null) {
      continue;
    }
    const wanted = name.trim().toLowerCase();
    const shape = card.columns.find((column) => column.name.trim().toLowerCase() === wanted)?.shape;
    const pattern = shape == null ? undefined : DATE_SHAPE.exec(shape)?.[1];
    if (pattern === undefined || pattern === "YYYY-MM-DD") {
      continue;
    }
    const source = bracketed(name);
    const said = `${part.name}(${source}) is blank on every row: ${source} holds ${shape}, and ${part.name} reads text as YYYY-MM-DD.`;
    const orders = pattern.split(" or ");
    problems.push(
      orders.length === 1
        ? `${said} Read it with its pattern first: ${part.name}(date(${source}, ${JSON.stringify(pattern)})).`
        : `${said} Its values do not say which order the day and month are in, so ask the researcher which of ${orders.join(" and ")} it is, then write ${part.name}(date(${source}, pattern)).`,
    );
  }
  return problems;
}

/**
 * The checker the chat's edits go through: the same formula rules the canvas
 * uses, against the card's columns, and text dates read in the order their
 * profile shows.
 */
export const formulaChecker: FormulaChecker = (expression, card) => {
  const problems = checkFormula(expression, {
    card: { name: card.name, columns: card.columns.map((column) => column.name) },
  });
  return problems.length > 0 ? problems : textDateProblems(expression, card);
};

/**
 * Sends a finished chat turn to the canvas's command, which saves it in the
 * canvas's chat. It is not waited for: the reply has already reached the
 * browser, and the tab may have closed.
 */
function saveTurn(session: LiveSession, entries: ChatEntry[], requested: string[] = []): void {
  const createdAt = new Date().toISOString();
  const templateRequests = requested.map((request) => ({ request, createdAt }));
  void session.change(() => ({
    change:
      templateRequests.length > 0
        ? { kind: "chat", entries, templateRequests }
        : { kind: "chat", entries },
    commit: (answer) => {
      const canvas = session.canvas;
      if (canvas !== null) {
        session.canvas = {
          ...canvas,
          chat: [...canvas.chat, ...entries],
          templateRequests: [...canvas.templateRequests, ...templateRequests],
          updatedAt: answer.updatedAt,
        };
        session.publish("chat");
      }
    },
  }));
}

/** A dataset as the model may see it: names, types, and shapes only. */
function chatDataset(dataset: CanvasFile["datasets"][number]): ChatDataset {
  return {
    id: dataset.id,
    name: dataset.name,
    path: dataset.path,
    rowCount: dataset.rowCount,
    confidential: dataset.confidential,
    columns: dataset.columns.map((column) => ({
      name: column.name,
      type: column.type,
      shape: column.shape,
      nullRate: column.nullRate,
      uniqueRate: column.uniqueRate,
    })),
  };
}

function refuseCli(c: Context<AppEnv>, what: string): Response | null {
  return c.get("cli")
    ? c.json({ error: `${what} in the browser, not by the command.` }, 403)
    : null;
}

/**
 * The AI keys of an account. Mounted inside the signed-in API. They are for a
 * person in a browser, so a linked CLI is refused.
 */
export function keyRoutes(deps: KeyRouteDeps) {
  const { keys } = deps;
  const routes = new Hono<AppEnv>();

  routes.get("/ai-keys", async (c) => {
    const refused = refuseCli(c, "AI keys are managed");
    if (refused !== null) {
      return refused;
    }
    return c.json({ keys: await keys.list(c.get("userId")) });
  });

  routes.put("/ai-keys/:provider", async (c) => {
    const refused = refuseCli(c, "AI keys are added");
    if (refused !== null) {
      return refused;
    }
    const provider = c.req.param("provider");
    if (!isProvider(provider)) {
      return c.json({ error: "Crosswalk does not take keys for that provider." }, 404);
    }
    const parsed = putKeyBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Paste the key." }, 400);
    }
    const credentials: AnthropicCredentials = {
      apiKey: parsed.data.key,
      workspaceId: parsed.data.workspaceId,
    };
    let note: string | null = null;
    if (provider === "anthropic") {
      const problem = await checkAnthropicKey(deps.anthropic(credentials), credentials.workspaceId);
      if (problem !== null) {
        return c.json({ error: problem.error, code: problem.code }, problem.status);
      }
    } else if (credentials.workspaceId !== null) {
      return c.json({ error: "Only an Anthropic key is used in a workspace." }, 400);
    } else if (provider === "openrouter") {
      const problem = await checkOpenRouterKey(
        credentials.apiKey,
        deps.openrouter,
        deps.openrouterKeyUrl,
      );
      if (problem !== null) {
        return c.json({ error: problem.error }, problem.status);
      }
    } else {
      note = `Saved. ${PROVIDER_NAMES[provider]} keys are checked the first time Crosswalk uses them.`;
    }
    const answer: PutKeyResponse = {
      key: await keys.put(c.get("userId"), provider, credentials),
      note,
    };
    return c.json(answer);
  });

  // The run-time models the estimate screen offers: only those of providers
  // the user has a key for. It says nothing about the keys but which exist.
  routes.get("/ai-models", async (c) => {
    const refused = refuseCli(c, "Models are chosen");
    if (refused !== null) {
      return refused;
    }
    const saved = await keys.list(c.get("userId"));
    return c.json(registryFor(saved.map((key) => key.provider)));
  });

  routes.delete("/ai-keys/:provider", async (c) => {
    const refused = refuseCli(c, "AI keys are removed");
    if (refused !== null) {
      return refused;
    }
    const provider = c.req.param("provider");
    if (!isProvider(provider) || !(await keys.remove(c.get("userId"), provider))) {
      return c.json({ error: "There is no key for that provider to remove." }, 404);
    }
    return c.json({ ok: true });
  });

  return routes;
}

/**
 * The planning chat and the matcher's instructions, which run in the
 * session's room. Both are for a person in a browser, so a linked CLI is
 * refused.
 */
export function chatRoutes(deps: ChatRouteDeps) {
  const { keys } = deps;
  const routes = new Hono<AppEnv>();

  routes.post("/sessions/:sessionId/chat", async (c) => {
    const refused = refuseCli(c, "The chat is used");
    if (refused !== null) {
      return refused;
    }
    const userId = c.get("userId");
    const session = deps.rooms.get(userId, c.req.param("sessionId"));
    if (session === null) {
      return c.json({ error: NO_SESSION }, 404);
    }
    const parsed = chatBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const body = parsed.data;
    const refuse = (error: string, code: ChatRefusalCode) => c.json({ error, code }, 409);

    const canvas = session.canvas;
    if (canvas === null || session.stage !== "canvas") {
      return c.json({ error: "Send the datasets onto the canvas first." }, 409);
    }
    // The finished turn is saved by the command, so a chat with no command to save it is not started.
    if (!session.connected) {
      return refuse(DISCONNECTED, "disconnected");
    }
    if (body.revision !== canvas.revision) {
      return refuse(
        "The plan changed in another window. Wait a moment for it to arrive, then send your message again.",
        "plan_moved",
      );
    }

    let credentials: AnthropicCredentials | null;
    try {
      credentials = await keys.get(userId, "anthropic");
    } catch {
      return refuse(
        "Your Anthropic key could not be read. Add it again on the AI keys page.",
        "no_key",
      );
    }
    if (credentials === null) {
      return refuse(NO_KEY, "no_key");
    }

    // Names, types, and shapes only: no cell value ever reaches the server, so none can reach the model.
    const datasets: ChatDataset[] = canvas.datasets.map(chatDataset);
    const history = historyFor(canvas.chat);
    const client = deps.anthropic(credentials);

    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      const controller = new AbortController();
      // When the browser leaves, the model call stops with it.
      stream.onAbort(() => controller.abort());
      let writing = Promise.resolve();
      const send = (event: string, data: unknown) => {
        writing = writing
          .then(() => stream.writeSSE({ event, data: JSON.stringify(data) }))
          .catch(() => {
            // The browser is gone, so there is no one left to tell.
          });
      };
      // A browser that has left is only noticed when something is written to
      // it, so a quiet reply, waiting on the model, writes a comment line now
      // and then. Without it a stopped chat would keep calling the model.
      const beat = setInterval(() => {
        writing = writing
          .then(() => stream.write(": waiting\n\n"))
          .then(
            () => undefined,
            () => undefined,
          );
      }, CHAT_HEARTBEAT_MS);
      let text = "";
      let latest: Plan | null = null;
      try {
        const result = await runChat({
          client,
          plan: canvas.plan,
          datasets,
          history,
          message: body.message,
          checkFormula: formulaChecker,
          evidence: session.evidence,
          measure: (join) => measureJoin(session, canvas, join),
          onText: (delta) => {
            text += delta;
            send("text", { delta });
          },
          onPlan: (plan) => {
            latest = plan;
            send("plan", { plan });
          },
          signal: controller.signal,
        });
        send("done", result);
        saveTurn(
          session,
          [
            { role: "user", text: body.message },
            result.refused
              ? { role: "assistant", text: result.reply, refused: true }
              : result.requested.length > 0
                ? { role: "assistant", text: result.reply, requested: result.requested }
                : { role: "assistant", text: result.reply },
          ],
          result.refused ? [] : result.requested,
        );
      } catch (error) {
        if (!controller.signal.aborted) {
          send("error", { message: chatErrorMessage(error) });
        }
        // A reply that stopped after it wrote or proposed something is kept as far as it got.
        const proposed = latest === null ? 0 : newProposals(canvas.plan, latest);
        if (text.trim() !== "" || proposed > 0) {
          saveTurn(session, [
            { role: "user", text: body.message },
            { role: "assistant", text, stopped: true, proposed },
          ]);
        }
      }
      clearInterval(beat);
      await writing;
    });
  });

  // Writes a matcher's instructions from a link's note. Nothing is saved here: the browser
  // saves the answer in the plan, which is shown before any run. Nothing is logged or kept.
  routes.post("/sessions/:sessionId/match-instructions", async (c) => {
    const refused = refuseCli(c, "Instructions are written");
    if (refused !== null) {
      return refused;
    }
    const userId = c.get("userId");
    const session = deps.rooms.get(userId, c.req.param("sessionId"));
    if (session === null) {
      return c.json({ error: NO_SESSION }, 404);
    }
    const parsed = matchInstructionsBodySchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return c.json({ error: firstIssue(parsed.error) }, 400);
    }
    const body = parsed.data;
    const canvas = session.canvas;
    if (canvas === null || session.stage !== "canvas") {
      return c.json({ error: "Send the datasets onto the canvas first." }, 409);
    }
    if (body.revision !== canvas.revision) {
      return c.json(
        {
          error:
            "The plan changed in another window. Wait a moment for it to arrive, then write the instructions again.",
          code: "plan_moved",
        },
        409,
      );
    }
    const link = canvas.plan.links.find((item) => item.id === body.linkId);
    const matcher = findModel(body.provider, body.model);
    if (link === undefined || link.rule.nameMatch === null || matcher === undefined) {
      return c.json({ error: "That link or matcher is no longer there." }, 404);
    }
    if (link.note.trim() === "") {
      return c.json({ error: "Write a note on the link first." }, 409);
    }
    let credentials: AnthropicCredentials | null;
    try {
      credentials = await keys.get(userId, "anthropic");
    } catch {
      return c.json(
        {
          error: "Your Anthropic key could not be read. Add it again on the AI keys page.",
          code: "no_key",
        },
        409,
      );
    }
    if (credentials === null) {
      return c.json({ error: NO_KEY, code: "no_key" }, 409);
    }
    // Names, types, and shapes only: no cell value ever reaches the server, so none can reach the model.
    const datasets = canvas.datasets.map(chatDataset);
    try {
      const written = await writeInstructions({
        client: deps.anthropic(credentials),
        note: link.note,
        audience: audienceOfTier(matcher.tier),
        columns: linkColumns(canvas.plan, link, datasets),
        signal: c.req.raw.signal,
      });
      const answer: MatchInstructionsAnswer = { written };
      return c.json(answer);
    } catch (error) {
      return c.json(
        { error: error instanceof WriterFailed ? error.message : chatErrorMessage(error) },
        502,
      );
    }
  });

  return routes;
}

/** How long a chat reply waits for the join check before it says the check is not measured yet. */
export const JOIN_CHECK_WAIT_MS = 10_000;

/**
 * Asks the folder's command to measure a join check for the chat, as the
 * canvas's measures are asked: only counts come back. A check slower than
 * JOIN_CHECK_WAIT_MS is given up on, so the reply does not stall.
 */
async function measureJoin(
  session: LiveSession,
  canvas: CanvasFile,
  join: MeasureJoin,
): Promise<MeasureCount[] | string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), JOIN_CHECK_WAIT_MS);
  });
  const outcome = await Promise.race([
    session.measure((measureId) => ({
      type: "measure",
      measureId,
      plan: join.plan,
      datasets: runDatasets(canvas),
      request: { near: join.near, far: join.far, options: join.options },
    })),
    late,
  ]);
  clearTimeout(timer);
  if (outcome === "late") {
    return `The folder's command took longer than ${JOIN_CHECK_WAIT_MS / 1000} seconds to count.`;
  }
  switch (outcome.status) {
    case "answered":
      return outcome.answer.ok ? outcome.answer.counts : outcome.answer.error;
    case "disconnected":
      return "The folder's command is not connected.";
    case "timeout":
      return "The folder's command did not finish counting in time.";
  }
}
