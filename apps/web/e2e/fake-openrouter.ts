import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { FAKE_OPENROUTER_PORT } from "../playwright.config";

/** A decision request as the fake received it. */
export interface DecisionRequest {
  key: string | null;
  body: {
    model: string;
    state: { task: string; rows: Record<string, string | null>[]; prompt_version: string };
    questions: Record<string, { type: string; instructions: string; criteria: object }>;
  };
}

/**
 * A stand-in for OpenRouter. It answers the two calls Crosswalk makes: the
 * server's key check, GET /api/v1/key, and the runtime's decisions, POST
 * /api/alpha/decisions, which the crosswalk command under test calls through
 * CROSSWALK_OPENROUTER_URL, taken only for an address on this machine. It
 * accepts only the keys it is told are valid and answers every question
 * with the choice `answer` gives.
 */
export class FakeOpenRouter {
  readonly validKeys = new Set<string>();
  readonly requests: DecisionRequest[] = [];
  /** Every request that reached it, as its method and path, before any key is checked. */
  readonly arrived: string[] = [];
  answer: (request: DecisionRequest) => string = () => "1";
  /** How many more decisions it answers before its free daily limit is used up; null for no limit. */
  answersLeftToday: number | null = null;
  /** Decision requests refused for the daily limit. */
  limited = 0;
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });

  /** The address the command is pointed at. */
  static readonly url = `http://127.0.0.1:${FAKE_OPENROUTER_PORT}/api/alpha/decisions`;

  static async start(): Promise<FakeOpenRouter> {
    const fake = new FakeOpenRouter();
    await new Promise<void>((resolve) =>
      fake.server.listen(FAKE_OPENROUTER_PORT, "127.0.0.1", resolve),
    );
    return fake;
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
    const header = request.headers.authorization;
    const key = typeof header === "string" ? header.replace(/^Bearer /, "") : null;
    if (key === null || !this.validKeys.has(key)) {
      return json(response, 401, { error: { code: 401, message: "No auth credentials found" } });
    }
    if (request.method === "GET" && request.url === "/api/v1/key") {
      return json(response, 200, { data: { label: "made-up", is_free_tier: true, usage: 0 } });
    }
    if (request.method !== "POST" || request.url !== "/api/alpha/decisions") {
      return json(response, 404, { error: { code: 404, message: "Not found" } });
    }
    if (request.method === "POST" && this.answersLeftToday !== null) {
      if (this.answersLeftToday === 0) {
        this.limited += 1;
        // OpenRouter's answer once a free model's daily requests are used up.
        return json(response, 429, {
          error: {
            code: 429,
            message:
              "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day",
          },
        });
      }
      this.answersLeftToday -= 1;
    }
    const received: DecisionRequest = {
      key,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as DecisionRequest["body"],
    };
    this.requests.push(received);
    const [question] = Object.keys(received.body.questions);
    return json(response, 200, {
      model: received.body.model,
      answers: {
        [question ?? "answer"]: { type: "choice", choice: this.answer(received), confidence: 0.92 },
      },
    });
  }
}

function json(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}
