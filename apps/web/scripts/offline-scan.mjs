// Reads the built offline page and names every place that mentions AI.
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

/** Words that must never reach the offline page, wherever they appear. */
export const FORBIDDEN = [
  "Anthropic",
  "Claude",
  "TypeSafe",
  "System 1",
  "System One",
  "AI key",
  "claude-",
  "anthropic-workspace-id",
];

// The word AI as page copy. Built scripts also hold minified names, so only
// an AI set off by a space is read as copy: a name never has one beside it.
const AI_WORD = / AI\b|\bAI /g;

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      yield* files(path);
    } else {
      yield path;
    }
  }
}

/** Every mention found under dir, as { file, word, context }. */
export function scanOffline(dir) {
  const hits = [];
  for (const file of files(dir)) {
    const kind = extname(file);
    if (![".html", ".txt", ".js", ".css", ".json", ".svg"].includes(kind)) {
      continue;
    }
    const text = readFileSync(file, "utf8");
    for (const word of FORBIDDEN) {
      for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
        hits.push({ file, word, context: text.slice(Math.max(0, at - 50), at + 60) });
      }
    }
    for (const found of text.matchAll(AI_WORD)) {
      const at = found.index;
      hits.push({ file, word: "AI", context: text.slice(Math.max(0, at - 50), at + 110) });
    }
  }
  return hits;
}

if (process.argv[2]) {
  const hits = scanOffline(process.argv[2]);
  for (const hit of hits) {
    console.log(`${hit.file}\n  ${hit.word}: ${JSON.stringify(hit.context)}`);
  }
  console.log(`${hits.length} mention(s)`);
  process.exit(hits.length === 0 ? 0 : 1);
}
