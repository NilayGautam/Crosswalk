import { writeFileSync } from "node:fs";
import { canvasJsonSchema, canvasV1JsonSchema } from "../src/canvas";
import { MODEL_REGISTRY } from "../src/models";
import { planJsonSchema } from "../src/plan";

function write(url: URL, schema: Record<string, unknown>): void {
  writeFileSync(url, `${JSON.stringify(schema, null, 2)}\n`);
}

write(new URL("../plan.schema.json", import.meta.url), planJsonSchema());
write(new URL("../canvas.schema.json", import.meta.url), canvasJsonSchema());
// The command validates every canvas.json it reads against this copy, which ships in its package.
write(
  new URL("../../../cli/src/crosswalk_cli/canvas.schema.json", import.meta.url),
  canvasJsonSchema(),
);
// A canvas saved before Canvas tools is still read, and converted once when it is opened.
write(
  new URL("../../../cli/src/crosswalk_cli/canvas.v1.schema.json", import.meta.url),
  canvasV1JsonSchema(),
);
// The runtime prices and checks AI steps with this copy of the model registry, which ships in its package.
write(new URL("../../../runtime/src/crosswalk_runtime/ai/models.json", import.meta.url), {
  ...MODEL_REGISTRY,
});
