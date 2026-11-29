import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  CANVAS_SCHEMA_VERSION,
  type CanvasFile,
  type CanvasFileV1,
  canvasChangeSchema,
  canvasFileSchema,
  canvasFileV1Schema,
  canvasJsonSchema,
  canvasV1JsonSchema,
  changeAnswerSchema,
  storedCanvasSchema,
  upgradeCanvas,
} from "./canvas";
import { canvasNameSchema, sameCanvasName, suggestCanvasName } from "./index";
import { emptyPlan } from "./plan";

function readJson(relative: string): unknown {
  return JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
}

function canvas(): CanvasFile {
  return {
    schemaVersion: CANVAS_SCHEMA_VERSION,
    name: "Firm panel",
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:05:00.000Z",
    datasets: [
      {
        id: "d1",
        key: "firms.csv",
        name: "firms.csv",
        path: "firms.csv",
        sheet: null,
        format: "csv",
        rowCount: 3,
        profiledRows: 3,
        columns: [
          {
            name: "gvkey",
            type: "text",
            nullRate: 0,
            distinctCount: 3,
            uniqueRate: 1,
            shape: "6 digits",
          },
        ],
        x: 0,
        y: 0,
        confidential: false,
        updatedAt: "2026-11-28T10:00:00.000Z",
      },
    ],
    plan: emptyPlan(),
    revision: 0,
    chat: [
      { role: "user", text: "one row per firm" },
      { role: "assistant", text: "", stopped: true, proposed: 1 },
    ],
    templateRequests: [],
    cardPositions: {},
  };
}

/** The same canvas as it was saved before Canvas tools. */
function oldCanvas(): CanvasFileV1 {
  const { cardPositions: _positions, plan: _plan, ...rest } = canvas();
  return {
    ...rest,
    schemaVersion: 1,
    revision: 4,
    plan: {
      version: 1,
      matches: [],
      output: {
        mainDatasetId: "d1",
        rowUnit: "one firm",
        columns: [
          {
            id: "c1",
            status: "confirmed",
            createdBy: "user",
            name: "gvkey",
            source: { kind: "column", from: { datasetId: "d1", column: "gvkey" }, viaMatch: null },
          },
        ],
        rows: [],
        removeDuplicates: false,
        order: [],
        fileName: "firms_out",
        format: "csv",
      },
    },
  };
}

describe("canvas.json as JSON Schema", () => {
  it("is the copy written beside the contract and the copy the command ships", () => {
    const fresh = canvasJsonSchema();
    const again = "Run pnpm --filter @crosswalk/contract schema to write them again.";
    expect(readJson("../canvas.schema.json"), again).toEqual(fresh);
    expect(readJson("../../../cli/src/crosswalk_cli/canvas.schema.json"), again).toEqual(fresh);
    expect(readJson("../../../cli/src/crosswalk_cli/canvas.v1.schema.json"), again).toEqual(
      canvasV1JsonSchema(),
    );
  });

  it("describes a canvas with its version, datasets, plan, revision, chat, and card positions", () => {
    const schema = canvasJsonSchema() as { required: string[]; additionalProperties: boolean };
    expect(schema.required.sort()).toEqual(
      [
        "cardPositions",
        "chat",
        "createdAt",
        "datasets",
        "name",
        "plan",
        "revision",
        "schemaVersion",
        "templateRequests",
        "updatedAt",
      ].sort(),
    );
    expect(schema.additionalProperties).toBe(false);
  });
});

describe("canvasFileSchema", () => {
  it("takes a saved canvas, including a reply that stopped before it wrote anything", () => {
    expect(canvasFileSchema.parse(canvas())).toEqual(canvas());
  });

  it("refuses another schema version, a missing plan, and a card without a position", () => {
    expect(canvasFileSchema.safeParse({ ...canvas(), schemaVersion: 3 }).success).toBe(false);
    const { plan: _plan, ...noPlan } = canvas();
    expect(canvasFileSchema.safeParse(noPlan).success).toBe(false);
    const [first] = canvas().datasets;
    const { x: _x, ...unplaced } = first ?? {};
    expect(canvasFileSchema.safeParse({ ...canvas(), datasets: [unplaced] }).success).toBe(false);
  });

  it("keeps a dataset's chosen header row, and refuses one in another form", () => {
    const [first] = canvas().datasets;
    if (first === undefined) {
      throw new Error("Expected a dataset.");
    }
    const withHeader = (header: unknown) => ({ ...canvas(), datasets: [{ ...first, header }] });
    for (const header of [{ row: 3 }, { none: true }]) {
      expect(canvasFileSchema.parse(withHeader(header)).datasets[0]?.header).toEqual(header);
    }
    for (const header of [{ row: 0 }, { row: 1.5 }, { none: false }, { row: 2, none: true }, {}]) {
      expect(canvasFileSchema.safeParse(withHeader(header)).success).toBe(false);
    }
  });
});

describe("a canvas saved before Canvas tools", () => {
  it("is still read, and only in its own shape", () => {
    expect(storedCanvasSchema.parse(oldCanvas()).schemaVersion).toBe(1);
    expect(canvasFileV1Schema.safeParse({ ...oldCanvas(), plan: emptyPlan() }).success).toBe(false);
  });

  it("is converted once, its plan's revision moved on by one", () => {
    const upgraded = upgradeCanvas(oldCanvas());
    expect(canvasFileSchema.parse(upgraded)).toEqual(upgraded);
    expect(upgraded.schemaVersion).toBe(CANVAS_SCHEMA_VERSION);
    expect(upgraded.revision).toBe(5);
    expect(upgraded.plan.outputs.map((file) => [file.fileName, file.cardId])).toEqual([
      ["firms_out", "d1"],
    ]);
    expect(upgraded.chat).toEqual(oldCanvas().chat);
    expect(upgradeCanvas(upgraded)).toBe(upgraded);
  });
});

describe("changes and their answers", () => {
  it("are the five changes a browser can make, each checked", () => {
    expect(canvasChangeSchema.parse({ kind: "move", cardId: "d1", x: 10, y: -4 })).toEqual({
      kind: "move",
      cardId: "d1",
      x: 10,
      y: -4,
    });
    expect(
      canvasChangeSchema.safeParse({ kind: "plan", plan: emptyPlan(), revision: -1 }).success,
    ).toBe(false);
    expect(canvasChangeSchema.safeParse({ kind: "chat", entries: [] }).success).toBe(false);
    expect(canvasChangeSchema.safeParse({ kind: "rename", name: "x" }).success).toBe(false);
    expect(canvasChangeSchema.parse({ kind: "create", canvas: canvas() }).kind).toBe("create");
  });

  it("say whether a refused change was made on an older revision", () => {
    expect(changeAnswerSchema.parse({ ok: false, error: "No room on the disk." })).toEqual({
      ok: false,
      error: "No room on the disk.",
      stale: false,
    });
    expect(
      changeAnswerSchema.safeParse({ ok: true, revision: 3, updatedAt: "2026-11-28T10:00:00Z" })
        .success,
    ).toBe(true);
  });
});

describe("canvas names", () => {
  it("are trimmed, and refused when empty, too long, or holding a control character", () => {
    expect(canvasNameSchema.parse("  Firm panel  ")).toBe("Firm panel");
    expect(canvasNameSchema.safeParse("   ").success).toBe(false);
    expect(canvasNameSchema.safeParse("x".repeat(81)).success).toBe(false);
    expect(canvasNameSchema.safeParse("a\tb").success).toBe(false);
    expect(canvasNameSchema.safeParse("a\u0000b").success).toBe(false);
    expect(canvasNameSchema.parse("Études: 2010-2020 / panel")).toBe("Études: 2010-2020 / panel");
  });

  it("are the same name whatever their case and surrounding spaces", () => {
    expect(sameCanvasName("Firm Panel", " firm panel")).toBe(true);
    expect(sameCanvasName("Firm panel", "Firm panels")).toBe(false);
  });

  it("are suggested from the folder's name, numbered past the ones taken", () => {
    expect(suggestCanvasName("survey data", [])).toBe("survey data");
    expect(suggestCanvasName("survey data", ["Survey Data", "survey data 2"])).toBe(
      "survey data 3",
    );
    expect(suggestCanvasName("   ", [])).toBe("Canvas");
    expect(suggestCanvasName("x".repeat(200), []).length).toBeLessThanOrEqual(80);
  });
});
