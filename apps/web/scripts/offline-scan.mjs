// Reads the built offline page and names every place that mentions AI.
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

/** Words that must never reach the offline page, wherever they appear, in any letter case. */
export const FORBIDDEN = [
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

/**
 * Addresses of the online-only requests: the offline page has no code that calls
 * them. Each is checked whole, so the canvas's own /api/sessions/<id> prefix passes
 * while the session list and a chat suffix do not.
 */
export const ONLINE_ADDRESSES = [
  /\/api\/ai-keys/,
  /\/api\/ai-models/,
  /\/api\/auth/,
  /\/api\/config/,
  /\/api\/devices/,
  /\/api\/me/,
  /\/api\/sessions["'`]/,
  /["'`]\/chat["'`/]/,
];

// The word AI as copy: standing alone, whatever sits around it. A name such as
// aiStepsOf or mapAI has a letter or digit beside it, so it is not copy.
const AI_WORD = /(?<![A-Za-z0-9_$])AI(?![A-Za-z0-9_$])/g;

/**
 * A saved plan names its AI steps' providers as "anthropic" and "openrouter", or the retired "typesafe", and
 * the page must still read such a plan. Only those three lowercase words, as
 * a whole quoted word or an object key, are let through.
 */
function isSavedPlanField(text, at, needle) {
  if (needle !== "anthropic" && needle !== "openrouter" && needle !== "typesafe") {
    return false;
  }
  const word = text.slice(at, at + needle.length);
  const before = text[at - 1];
  const after = text[at + needle.length];
  return word === needle && /["'`{,]/.test(before ?? "") && /["'`:]/.test(after ?? "");
}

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
    const lower = text.toLowerCase();
    for (const word of FORBIDDEN) {
      const needle = word.toLowerCase();
      for (let at = lower.indexOf(needle); at !== -1; at = lower.indexOf(needle, at + 1)) {
        if (isSavedPlanField(text, at, needle)) {
          continue;
        }
        hits.push({ file, word, context: text.slice(Math.max(0, at - 50), at + 60) });
      }
    }
    for (const address of ONLINE_ADDRESSES) {
      const found = text.matchAll(new RegExp(address, "g"));
      for (const match of found) {
        const at = match.index;
        hits.push({
          file,
          word: String(address),
          context: text.slice(Math.max(0, at - 50), at + 60),
        });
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
