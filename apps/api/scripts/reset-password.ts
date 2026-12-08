// Sets a new password for an account without email, on the laptop that runs
// Crosswalk or, with --remote, on the hosted site's database. A person who
// can open their email uses "Forgot your password?" on the log in page instead.
//
//   pnpm reset-password ada@example.com
//   pnpm reset-password ada@example.com --remote
//
// It changes the accounts database through wrangler, so a running server need
// not be stopped. --remote needs wrangler signed in to the Cloudflare account.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { hashPassword } from "better-auth/crypto";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const MIN_LENGTH = 8;

function ask(question: string): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _encoding, done) {
      if (!muted) {
        process.stdout.write(chunk);
      }
      done();
    },
  });
  const reader = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    reader.question(question, (answer) => {
      reader.close();
      process.stdout.write("\n");
      resolve(answer);
    });
    // What is typed after the question must not appear on screen.
    muted = true;
  });
}

/** A text as SQLite reads it. */
function quoted(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

class DatabaseFailed extends Error {}

/** Runs wrangler d1 execute on the accounts database and gives back what it printed. */
function execute(source: string[], remote: boolean): string {
  const where = remote
    ? ["--remote"]
    : [
        "--local",
        "--persist-to",
        join(resolve(process.env.CROSSWALK_DATA_DIR ?? join(ROOT, ".data")), "state"),
      ];
  const ran = spawnSync(
    join(ROOT, "node_modules", ".bin", "wrangler"),
    ["d1", "execute", "crosswalk", ...where, "--json", "--yes", ...source],
    { cwd: ROOT, encoding: "utf8", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
  );
  if (ran.status !== 0) {
    throw new DatabaseFailed();
  }
  return ran.stdout;
}

/** Runs a query on the accounts database and gives back the rows of its last statement. */
function query(command: string, remote: boolean): Record<string, unknown>[] {
  const answers = JSON.parse(execute(["--command", command], remote)) as {
    results?: Record<string, unknown>[];
  }[];
  return answers.at(-1)?.results ?? [];
}

/** Runs SQL from a private file, so what it holds is not on the command line. */
function change(statements: string, remote: boolean): void {
  const folder = mkdtempSync(join(tmpdir(), "crosswalk-reset-"));
  try {
    const file = join(folder, "reset.sql");
    writeFileSync(file, statements, { mode: 0o600 });
    execute(["--file", file], remote);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const remote = process.argv.includes("--remote");
  const email = process.argv
    .slice(2)
    .find((argument) => !argument.startsWith("--"))
    ?.trim()
    .toLowerCase();
  if (email === undefined || email === "") {
    console.error("Usage: pnpm reset-password <email> [--remote]");
    return 2;
  }
  try {
    const [found] = query(`select id from "user" where lower(email) = ${quoted(email)}`, remote);
    if (found === undefined) {
      console.error(`There is no account for ${email}.`);
      return 1;
    }
    const userId = String(found.id);
    const password = await ask("New password: ");
    if (password.length < MIN_LENGTH) {
      console.error(`The password must be at least ${MIN_LENGTH} characters.`);
      return 1;
    }
    if ((await ask("Type it again: ")) !== password) {
      console.error("The two passwords do not match. Nothing was changed.");
      return 1;
    }
    const hash = quoted(await hashPassword(password));
    const user = quoted(userId);
    // An account made with Google only has no password yet, so it is given one.
    change(
      [
        `update account set password = ${hash}, updated_at = cast(unixepoch('subsecond') * 1000 as integer) where user_id = ${user} and provider_id = 'credential'`,
        `insert into account (id, account_id, provider_id, user_id, password) select ${quoted(randomBytes(16).toString("hex"))}, ${user}, 'credential', ${user}, ${hash} where not exists (select 1 from account where user_id = ${user} and provider_id = 'credential')`,
        `delete from session where user_id = ${user}`,
      ].join(";\n") + ";\n",
      remote,
    );
    console.log(`The password for ${email} was changed, and every device was signed out.`);
    return 0;
  } catch (error) {
    if (!(error instanceof DatabaseFailed)) {
      throw error;
    }
    console.error(
      remote
        ? "The site's database could not be reached. Sign wrangler in to Cloudflare and try again."
        : "The database could not be opened. Start Crosswalk once with pnpm start, so it exists, and try again.",
    );
    return 1;
  }
}

process.exit(await main());
