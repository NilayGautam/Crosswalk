import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error The build scripts are plain modules with no types.
import { buildOffline } from "../../scripts/build-offline.mjs";
// @ts-expect-error The build scripts are plain modules with no types.
import { scanOffline } from "../../scripts/offline-scan.mjs";

// Intent: the offline copy mentions no AI anywhere in its built files (CROS-57, part 1).

// What the approved plan says a built file must never hold, typed here and not read from the scanner.
const REQUIRED_MARKERS = [
  "Anthropic",
  "Claude",
  "TypeSafe",
  "OpenRouter",
  "Perplexity",
  "System 1",
  "System One",
  "AI key",
  "claude-",
  "anthropic-workspace-id",
];

function scanned(files: Record<string, string>): { file: string; word: string }[] {
  const dir = mkdtempSync(join(tmpdir(), "offline-scan-"));
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(dir, name), text);
  }
  return scanOffline(dir);
}

describe("the offline scan", () => {
  it.each(REQUIRED_MARKERS)("finds %s, in any letter case, in a page and a script", (marker) => {
    expect(scanned({ "a.html": `<p>x ${marker} y</p>` }).map((hit) => hit.word)).toContain(marker);
    expect(scanned({ "a.js": `f("${marker.toUpperCase()}")` })).not.toEqual([]);
  });

  it.each([
    ["a heading with only the word", "<h2>AI</h2>"],
    ["a string with only the word", 'label:"AI"'],
    ["the word in a sentence", "<p>Ask an AI to help</p>"],
    ["lowercase claude with no dash", "<p>claude</p>"],
    ["an account address", 'fetch("/api/me")'],
    ["an AI keys address", "fetch(`/api/ai-keys/`+p)"],
    ["a models address", 'fetch("/api/ai-models")'],
    ["a sign-in address", 'post("/api/auth/sign-in/email")'],
    ["a devices address", 'fetch("/api/devices")'],
    ["the session list address", 'request("/api/sessions")'],
    ["a chat address", 'request(at(id,"/chat"))'],
  ])("finds %s", (_name, text) => {
    expect(scanned({ "a.js": text })).not.toEqual([]);
  });

  it("lets through the provider words a saved plan holds, and names of code", () => {
    expect(
      scanned({
        "plan.js":
          'z.object({anthropic:z.string(),openrouter:z.string(),typesafe:z.string()});["anthropic","openrouter","typesafe"]',
        "names.js": "const aiStepsOf = 1; const mapAI = 2; const AiStepPanel = 3;",
        "session.js": 'fetch("/api/sessions/"+id+"/plan");const at=`/api/sessions/`+id',
      }),
    ).toEqual([]);
  });
});

describe("the offline build", () => {
  let out = "";
  beforeAll(async () => {
    out = await buildOffline();
  }, 280_000);

  it("holds no mention of an AI in any built file", () => {
    expect(scanOffline(out)).toEqual([]);
  });

  it("leaves out the account pages and keeps the canvas page", () => {
    expect(existsSync(join(out, "canvas/index.html"))).toBe(true);
    for (const route of ["account", "canvases", "login", "signup", "device", "devices"]) {
      expect(existsSync(join(out, route))).toBe(false);
    }
  });
});
