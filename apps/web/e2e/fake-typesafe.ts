import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { FAKE_TYPESAFE_PORT } from "../playwright.config";

/** A System One request as the fake received it. */
export interface TypeSafeRequest {
  key: string | null;
  body: {
    model: string;
    state: { task: string; rows: Record<string, string | null>[]; prompt_version: string };
    questions: Record<string, { type: string; instructions: string; criteria: object }>;
  };
}

/**
 * A stand-in for TypeSafe's System One, for the crosswalk command under test
 * to call through CROSSWALK_TYPESAFE_URL, which the runtime takes only for an
 * address on this machine. It accepts only the keys it is told are valid and
 * answers every question with the choice `answer` gives.
 */
export class FakeTypeSafe {
  readonly validKeys = new Set<string>();
  readonly requests: TypeSafeRequest[] = [];
  /** Every request that reached it, as its method and path, before any key is checked. */
  readonly arrived: string[] = [];
  answer: (request: TypeSafeRequest) => string = () => "1";
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });

  /** The address the command is pointed at. */
  static readonly url = `http://127.0.0.1:${FAKE_TYPESAFE_PORT}/v1/systemone`;

  static async start(): Promise<FakeTypeSafe> {
    const fake = new FakeTypeSafe();
    await new Promise<void>((resolve) =>
      fake.server.listen(FAKE_TYPESAFE_PORT, "127.0.0.1", resolve),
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
      return json(response, 401, { error: "invalid key" });
    }
    if (request.method !== "POST" || request.url !== "/v1/systemone") {
      return json(response, 404, { error: "not found" });
    }
    const received: TypeSafeRequest = {
      key,
      body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as TypeSafeRequest["body"],
    };
    this.requests.push(received);
    const [question] = Object.keys(received.body.questions);
    return json(response, 200, {
      model: received.body.model,
      answers: { [question ?? "answer"]: { choice: this.answer(received), confidence: 0.92 } },
    });
  }
}

function json(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}
