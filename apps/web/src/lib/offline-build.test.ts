import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
// @ts-expect-error The build scripts are plain modules with no types.
import { buildOffline } from "../../scripts/build-offline.mjs";
// @ts-expect-error The build scripts are plain modules with no types.
import { FORBIDDEN, scanOffline } from "../../scripts/offline-scan.mjs";

// Intent: the offline copy mentions no AI anywhere in its built files (CROS-57, part 1).

describe("the offline scan", () => {
  it("finds each forbidden word and the word AI in page copy", () => {
    const dir = mkdtempSync(join(tmpdir(), "offline-scan-"));
    for (const [index, word] of FORBIDDEN.entries()) {
      writeFileSync(join(dir, `w${index}.html`), `<p>before ${word} after</p>`);
    }
    writeFileSync(join(dir, "copy.txt"), "Ask an AI to help");
    writeFileSync(join(dir, "name.js"), "const aiStepsOf = 1; const mapAI = 2;");
    // "AI key" holds the word AI too, so it is found twice.
    const hits = scanOffline(dir) as { file: string; word: string }[];
    expect(hits.map((hit) => hit.word).sort()).toEqual([...FORBIDDEN, "AI", "AI"].sort());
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
