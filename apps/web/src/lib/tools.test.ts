import { describe, expect, it } from "vitest";
import { TOOLS, toolForKey } from "./tools";

describe("the toolbar's tools", () => {
  it("each have a letter of their own, as Mission.md lists them", () => {
    expect(Object.fromEntries(TOOLS.map((tool) => [tool.name, tool.key]))).toEqual({
      Move: "V",
      Link: "L",
      "Bring over": "B",
      Clean: "E",
      Formula: "F",
      Classify: "I",
      Keep: "K",
      Dedupe: "D",
      Sample: "R",
      Split: "S",
      Count: "G",
      "Spread over years": "Y",
      Stack: "A",
      Confidential: "C",
      Output: "O",
    });
  });

  it("are picked up by their letter in either case, and nothing else is", () => {
    expect(toolForKey("b")?.name).toBe("Bring over");
    expect(toolForKey("B")?.name).toBe("Bring over");
    expect(toolForKey("m")).toBeNull();
    expect(toolForKey("Enter")).toBeNull();
  });

  it("show Classify switched off until AI steps arrive", () => {
    expect(TOOLS.filter((tool) => !tool.enabled).map((tool) => tool.name)).toEqual(["Classify"]);
  });
});
