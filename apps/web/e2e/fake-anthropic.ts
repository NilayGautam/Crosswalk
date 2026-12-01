import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { FAKE_ANTHROPIC_PORT } from "../playwright.config";

/** A Messages API request as the fake received it. */
export interface FakeRequest {
  key: string | null;
  /** The workspace named in the anthropic-workspace-id header, if any. */
  workspace: string | null;
  body: {
    model: string;
    /** True for the planning chat's streamed replies; left out by the command's AI steps. */
    stream?: boolean;
    system?: string;
    messages: { role: string; content: string | { type: string; text?: string }[] }[];
  };
}

/** One reply: the content blocks the model answers with, and why it stopped. */
export interface FakeReply {
  content: ({ type: "text"; text: string } | { type: "tool_use"; name: string; input: object })[];
  stopReason: "end_turn" | "tool_use" | "refusal";
  /** Writes the content and then never finishes, like a long reply still being written. */
  hold?: boolean;
}

/**
 * A stand-in for the Anthropic API, for the server under test to call through
 * CROSSWALK_ANTHROPIC_BASE_URL, and for the command's AI steps through
 * CROSSWALK_ANTHROPIC_URL. It accepts only the keys it is told are valid,
 * answers the key check, and answers each Messages request with the next
 * scripted reply, streamed in the documented event order. A key that belongs
 * to a whole organization is refused, as Anthropic refuses it, unless the
 * request names its workspace.
 */
export class FakeAnthropic {
  readonly validKeys = new Set<string>();
  /** Keys that are not scoped to a workspace, with the workspace each must be used in. */
  readonly organizationKeys = new Map<string, string>();
  readonly requests: FakeRequest[] = [];
  /** Every request that reached it, as its method and path, before any key is checked. */
  readonly arrived: string[] = [];
  /** How many held replies were cut off by the caller going away. */
  cutOff = 0;
  /**
   * How a request that is not streamed is answered, as the command's AI steps
   * send it: the JSON its structured output holds, such as a judge's verdict.
   */
  answer: (request: FakeRequest) => object = () => ({
    choice: "correct",
    confidence: 0.9,
    reason: "The names and identifiers agree.",
  });
  private readonly replies: ((request: FakeRequest) => FakeReply)[] = [];
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });

  static async start(): Promise<FakeAnthropic> {
    const fake = new FakeAnthropic();
    await new Promise<void>((resolve) =>
      fake.server.listen(FAKE_ANTHROPIC_PORT, "127.0.0.1", resolve),
    );
    return fake;
  }

  /** Queues the replies to the next Messages requests, in order. */
  reply(...replies: ((request: FakeRequest) => FakeReply)[]): void {
    this.replies.push(...replies);
  }

  close(): Promise<void> {
    this.server.closeAllConnections();
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.arrived.push(`${request.method} ${request.url}`);
    const chunks: Buffer[] = [];
    for await (const chunk of request) {
      chunks.push(chunk as Buffer);
    }
    const header = (name: string) => {
      const value = request.headers[name];
      return typeof value === "string" ? value : null;
    };
    const key = header("x-api-key") ?? header("authorization")?.replace(/^Bearer /, "") ?? null;
    const path = new URL(request.url ?? "/", "http://fake").pathname;
    if (key === null || !this.validKeys.has(key)) {
      return json(response, 401, {
        type: "error",
        error: { type: "authentication_error", message: "invalid x-api-key" },
      });
    }
    const workspace = header("anthropic-workspace-id");
    const required = this.organizationKeys.get(key);
    if (required !== undefined && workspace !== required) {
      return json(response, 400, {
        type: "error",
        error: {
          type: "invalid_request_error",
          message:
            "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header with the ID of the workspace to use. Add the header, or use an API key that is scoped to a workspace.",
        },
      });
    }
    if (request.method === "GET" && path === "/v1/models") {
      return json(response, 200, {
        data: [
          {
            type: "model",
            id: "claude-opus-5-5",
            display_name: "Claude",
            created_at: "2026-01-01T00:00:00Z",
          },
        ],
        has_more: false,
        first_id: "claude-opus-5-5",
        last_id: "claude-opus-5-5",
      });
    }
    if (request.method === "POST" && path === "/v1/messages") {
      const received: FakeRequest = {
        key,
        workspace,
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as FakeRequest["body"],
      };
      this.requests.push(received);
      if (received.body.stream !== true) {
        return json(response, 200, {
          id: `msg_${Date.now()}`,
          type: "message",
          role: "assistant",
          model: received.body.model,
          content: [{ type: "text", text: JSON.stringify(this.answer(received)) }],
          stop_reason: "end_turn",
          stop_sequence: null,
          usage: { input_tokens: 50, output_tokens: 5 },
        });
      }
      const next = this.replies.shift();
      if (next === undefined) {
        return json(response, 500, {
          type: "error",
          error: { type: "api_error", message: "The test scripted no more replies." },
        });
      }
      const reply = next(received);
      if (reply.hold === true) {
        response.on("close", () => {
          this.cutOff += 1;
        });
      }
      return stream(response, reply, received.body.model);
    }
    return json(response, 404, {
      type: "error",
      error: { type: "not_found_error", message: path },
    });
  }
}

/** The canvas JSON the server showed the model with the newest message. */
export function canvasOf(request: FakeRequest): {
  cards: { id: string; name: string; columns: { id: string; name: string }[] }[];
  plan: { outputs: { id: string; fileName: string }[] };
} {
  // The canvas is the first block of the first message of the turn.
  const turn = [...request.body.messages].reverse().find((message) => {
    const content = message.content;
    const text = Array.isArray(content) ? content[0]?.text : content;
    return message.role === "user" && text?.startsWith("<canvas>");
  });
  if (turn !== undefined) {
    const content = turn.content;
    const text = Array.isArray(content) ? content[0]?.text : content;
    return JSON.parse((text ?? "").replace(/^<canvas>\n/, "").replace(/\n<\/canvas>$/, ""));
  }
  const content = request.body.messages.at(-1)?.content;
  const first = Array.isArray(content) ? content[0]?.text : content;
  return JSON.parse((first ?? "").replace(/^<canvas>\n/, "").replace(/\n<\/canvas>$/, ""));
}

function json(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function stream(response: ServerResponse, reply: FakeReply, model: string): void {
  response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const send = (data: { type: string; [field: string]: unknown }) =>
    response.write(`event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`);
  send({
    type: "message_start",
    message: {
      id: `msg_${Date.now()}`,
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 0 },
    },
  });
  reply.content.forEach((block, index) => {
    if (block.type === "text") {
      send({ type: "content_block_start", index, content_block: { type: "text", text: "" } });
      // A reply arrives in pieces, as a real one does.
      for (const piece of block.text.match(/.{1,12}/gs) ?? []) {
        send({ type: "content_block_delta", index, delta: { type: "text_delta", text: piece } });
      }
    } else {
      send({
        type: "content_block_start",
        index,
        content_block: {
          type: "tool_use",
          id: `toolu_${index}_${Date.now()}`,
          name: block.name,
          input: {},
        },
      });
      send({
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
      });
    }
    if (reply.hold !== true) {
      send({ type: "content_block_stop", index });
    }
  });
  if (reply.hold === true) {
    return;
  }
  send({
    type: "message_delta",
    delta: { stop_reason: reply.stopReason, stop_sequence: null },
    usage: { output_tokens: 5 },
  });
  send({ type: "message_stop" });
  response.end();
}

/** The id the chat's last tool result named, as "(id ...)". */
export function lastProposedId(request: FakeRequest): string {
  const content = request.body.messages.at(-1)?.content;
  const text = JSON.stringify(content ?? "");
  const found = [...text.matchAll(/\(id ([^)\s]+)\)/g)].at(-1);
  return found?.[1] ?? "";
}
