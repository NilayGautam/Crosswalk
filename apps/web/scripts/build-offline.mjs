// Builds the AI-free static copy of the canvas page, beside the hosted build.
//
// The hosted build stays untouched: this script stages a pruned copy of the
// web app and of the shared contract in .offline-build/, overlays the files
// in offline/overlay/ on it, builds it as a static export, and moves the
// result to out-offline/. A copy is needed because a page route and a
// module's text can only be left out by not having them, and the bundler
// cannot be told to skip a route.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { scanOffline } from "./offline-scan.mjs";

const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(web, "../..");
const contract = join(repo, "packages/contract");
const stage = join(web, ".offline-build");
const out = join(web, "out-offline");

/** Routes that need an account or hold AI, left out of the copy. */
const LEFT_OUT_ROUTES = [
  "account",
  "canvases",
  "device",
  "devices",
  "forgot-password",
  "login",
  "reset-password",
  "signup",
  "verify-email",
];

const isTest = (path) => /\.test\.tsx?$/.test(path);

function copyTree(from, to, skip) {
  cpSync(from, to, {
    recursive: true,
    filter: (path) => !skip(relative(from, path)),
  });
}

/**
 * The bundler folds a constant only within one module, so a module that
 * imports OFFLINE keeps both of its branches, and the words of the one it
 * does not use. Each importer gets its own constant instead, which is folded
 * and takes the dead branch's text with it.
 */
const OFFLINE_IMPORT = /^import \{ OFFLINE \} from "(?:@\/lib|\.)\/mode";\n/m;

/** Fails when a file still reads the mode, since its branches would then stay in the page. */
function checkInlined(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      checkInlined(path);
    } else if (/\.tsx?$/.test(entry.name) && entry.name !== "mode.ts") {
      if (/from "(?:@\/lib|\.)\/mode"/.test(readFileSync(path, "utf8"))) {
        throw new Error(`${path} imports the mode in a form the build does not rewrite.`);
      }
    }
  }
}

function inlineOffline(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      inlineOffline(path);
    } else if (/\.tsx?$/.test(entry.name)) {
      const text = readFileSync(path, "utf8");
      if (OFFLINE_IMPORT.test(text)) {
        writeFileSync(path, text.replace(OFFLINE_IMPORT, "const OFFLINE = true;\n"));
      }
    }
  }
}

/** Rewords the contract's sentences that name an AI, and fails when one is no longer there. */
async function reword() {
  const { WORDING } = await import(pathToFileURL(join(web, "offline/wording.mjs")).href);
  for (const [file, from, to] of WORDING) {
    const path = join(stage, "contract/src", file);
    const text = readFileSync(path, "utf8");
    if (!text.includes(from)) {
      throw new Error(`offline/wording.mjs: ${file} no longer says ${JSON.stringify(from)}.`);
    }
    writeFileSync(path, text.replaceAll(from, to));
  }
}

export async function buildOffline() {
  rmSync(stage, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(stage, "web"), { recursive: true });

  copyTree(join(web, "src"), join(stage, "web/src"), (path) => {
    if (isTest(path)) {
      return true;
    }
    return LEFT_OUT_ROUTES.some((route) => path === join("app", route));
  });
  copyTree(join(contract, "src"), join(stage, "contract/src"), isTest);
  cpSync(join(contract, "package.json"), join(stage, "contract/package.json"));
  symlinkSync(join(contract, "node_modules"), join(stage, "contract/node_modules"));
  symlinkSync(join(web, "node_modules"), join(stage, "web/node_modules"));
  cpSync(join(web, "postcss.config.mjs"), join(stage, "web/postcss.config.mjs"));
  cpSync(join(web, "offline/next.config.ts"), join(stage, "web/next.config.ts"));

  inlineOffline(join(stage, "web/src"));
  checkInlined(join(stage, "web/src"));
  await reword();

  // The hosted client stays beside its stand-in so the stand-in can borrow its types.
  cpSync(join(stage, "web/src/lib/api-online.ts"), join(stage, "web/src/lib/api-online.hosted.ts"));

  const overlay = join(web, "offline/overlay");
  if (existsSync(overlay)) {
    for (const part of ["web/src", "contract/src"]) {
      const from = join(overlay, part);
      if (existsSync(from)) {
        cpSync(from, join(stage, part), { recursive: true });
      }
    }
  }

  writeFileSync(
    join(stage, "web/tsconfig.json"),
    JSON.stringify(
      {
        extends: relative(join(stage, "web"), join(repo, "tsconfig.base.json")),
        compilerOptions: {
          lib: ["ES2023", "DOM", "DOM.Iterable"],
          jsx: "preserve",
          incremental: true,
          allowJs: false,
          plugins: [{ name: "next" }],
          paths: {
            "@/*": ["./src/*"],
            "@crosswalk/contract": ["../contract/src/index.ts"],
            "@crosswalk/contract/*": ["../contract/src/*.ts"],
          },
        },
        include: ["next-env.d.ts", "src", ".next/types/**/*.ts"],
        exclude: ["node_modules"],
      },
      null,
      2,
    ),
  );

  const next = join(web, "node_modules/.bin/next");
  const run = spawnSync(next, ["build"], {
    cwd: join(stage, "web"),
    stdio: "inherit",
    env: process.env,
  });
  if (run.status !== 0) {
    throw new Error("The offline page did not build.");
  }
  // Nothing is published until the export has been read for AI words and online requests.
  const hits = scanOffline(join(stage, "web/out"));
  if (hits.length > 0) {
    const shown = hits
      .slice(0, 10)
      .map((hit) => `  ${hit.word}: ${hit.file}`)
      .join("\n");
    throw new Error(`The offline page holds ${hits.length} forbidden mention(s):\n${shown}`);
  }
  cpSync(join(stage, "web/out"), out, { recursive: true });
  rmSync(stage, { recursive: true, force: true });
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(`Built ${await buildOffline()}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
