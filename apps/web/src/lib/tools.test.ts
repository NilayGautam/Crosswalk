import { describe, expect, it } from "vitest";
import { TOOLS, toolForKey } from "./tools";

describe("the toolbar's tools", () => {
  it("have the letters the toolbar list in Mission.md gives them", () => {
    expect(Object.fromEntries(TOOLS.map((tool) => [tool.name, tool.key]))).toEqual({
      Move: "V",
      Link: "L",
      "Bring over": "B",
      Clean: "E",
      Formula: "F",
      Classify: "I",
      Extract: "X",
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

  it("each have one letter of their own, which picks that tool", () => {
    const keys = TOOLS.map((tool) => tool.key);
    for (const tool of TOOLS) {
      expect(tool.key).toMatch(/^[A-Z]$/);
      expect(toolForKey(tool.key)?.id).toBe(tool.id);
      expect(toolForKey(tool.key.toLowerCase())?.id).toBe(tool.id);
    }
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("are picked up by their letter in either case, and nothing else is", () => {
    expect(toolForKey("b")?.name).toBe("Bring over");
    expect(toolForKey("B")?.name).toBe("Bring over");
    expect(toolForKey("m")).toBeNull();
    expect(toolForKey("Enter")).toBeNull();
  });

  it("are all switched on, Classify and Extract with them now that AI steps run", () => {
    expect(TOOLS.filter((tool) => !tool.enabled).map((tool) => tool.name)).toEqual([]);
    const shape = TOOLS.filter((tool) => tool.group === "shape").map((tool) => tool.name);
    expect(shape.slice(-2)).toEqual(["Classify", "Extract"]);
  });
});
