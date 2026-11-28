import { describe, expect, it } from "vitest";
import { historyFor } from "./ai";

describe("historyFor", () => {
  it("sends whole exchanges that got a reply, and leaves out declined ones", () => {
    expect(
      historyFor([
        { role: "user", text: "Start from cases." },
        { role: "assistant", text: "Done." },
        { role: "user", text: "Something it declines." },
        { role: "assistant", text: "", refused: true },
        { role: "user", text: "Add the firm." },
        { role: "assistant", text: "Added, then stopped.", stopped: true },
      ]),
    ).toEqual([
      { role: "user", text: "Start from cases." },
      { role: "assistant", text: "Done." },
      { role: "user", text: "Add the firm." },
      { role: "assistant", text: "Added, then stopped." },
    ]);
  });

  it("keeps the newest forty turns, starting with the person", () => {
    const entries = Array.from({ length: 30 }, (_, index) => [
      { role: "user" as const, text: `question ${index}` },
      { role: "assistant" as const, text: `answer ${index}` },
    ]).flat();
    const history = historyFor(entries);
    expect(history).toHaveLength(40);
    expect(history[0]).toEqual({ role: "user", text: "question 10" });
    expect(history.at(-1)).toEqual({ role: "assistant", text: "answer 29" });
  });
});
