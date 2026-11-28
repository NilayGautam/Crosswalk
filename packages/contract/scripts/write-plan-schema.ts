import { writeFileSync } from "node:fs";
import { canvasJsonSchema } from "../src/canvas";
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
