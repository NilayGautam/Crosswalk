import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sendScan } from "../src/live";

/**
 * The fixture is shared with the offline command's Python port (cli/tests/test_offline.py), so a
 * change to where a scan's cards land fails there too. New ids are masked as "<new>".
 */
const fixture = JSON.parse(
  readFileSync(
    new URL("../../../packages/contract/fixtures/send-scan.json", import.meta.url),
    "utf8",
  ),
);

describe("sendScan", () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      const known = new Set(c.existing.map((d: { id: string }) => d.id));
      const sent = sendScan(c.existing, c.cards, new Set(c.confidential), c.now).map((d) =>
        known.has(d.id) ? d : { ...d, id: "<new>" },
      );
      expect(sent).toEqual(c.expected);
    });
  }
});
