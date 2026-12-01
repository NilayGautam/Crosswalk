import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_PROJECT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "cli");

export interface CliResult {
  code: number | null;
  output: string;
}

export interface Running {
  process: ChildProcess;
  done: Promise<CliResult>;
  output: () => string;
  /** Presses Ctrl+C and waits for the command to end. */
  stop: () => Promise<CliResult>;
  /**
   * Freezes the command and everything it started the moment it prints
   * something that matches, until `resume`. Resolves once it is frozen.
   */
  pauseAt: (pattern: RegExp) => Promise<void>;
  resume: () => void;
}

/** How long a command left running when its test ends has to stop before it is killed. */
const STOP_TIMEOUT_MS = 10_000;

/** Ends every command still running, with everything it started. */
const ends = new Set<() => Promise<void>>();

/**
 * Stops every command a test started that is still running: Ctrl+C to its
 * whole process group, waking it first if it was frozen, then a kill if it
 * has not ended in time.
 */
export async function stopEveryCommand(): Promise<void> {
  await Promise.all([...ends].map((end) => end()));
}

/** One person's terminal: its own token store and its own folder of datasets. */
export class Terminal {
  readonly home = mkdtempSync(join(tmpdir(), "crosswalk-e2e-"));
  readonly folder = join(this.home, "data");
  /** More of the command's environment, such as a stand-in for the desktop's opener. */
  readonly env: Record<string, string> = {};

  constructor(private readonly server: string) {
    mkdirSync(this.folder);
  }

  /** Writes a small made-up dataset into the folder. */
  write(name: string, content: string): void {
    const path = join(this.folder, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, "utf8");
  }

  /**
   * Starts `crosswalk` with the given arguments, in the dataset folder. Nothing
   * is ever typed into it: its input is not a terminal, so it sends every
   * readable file without asking which, as it does with --all.
   *
   * It runs as its own process group, so `pause` can freeze `uv` and the
   * Python it starts together.
   */
  start(args: string[]): Running {
    const child = spawn(
      "uv",
      ["run", "--quiet", "--no-editable", "--project", CLI_PROJECT, "crosswalk", ...args],
      {
        cwd: this.folder,
        env: {
          ...process.env,
          CROSSWALK_SERVER: this.server,
          CROSSWALK_TOKEN_FILE: join(this.home, "tokens.json"),
          COLUMNS: "200",
          NO_COLOR: "1",
          TERM: "dumb",
          ...this.env,
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      },
    );
    const group = (signal: NodeJS.Signals) => {
      if (child.pid !== undefined) {
        try {
          process.kill(-child.pid, signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
            throw error;
          }
        }
      }
    };
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const done = new Promise<CliResult>((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, output }));
    });
    const end = async () => {
      group("SIGCONT");
      group("SIGINT");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), STOP_TIMEOUT_MS);
      });
      const ended = done.then(
        () => "ended" as const,
        () => "ended" as const,
      );
      if ((await Promise.race([ended, late])) === "late") {
        group("SIGKILL");
        await ended;
      }
      clearTimeout(timer);
    };
    ends.add(end);
    child.on("close", () => ends.delete(end));
    child.on("error", () => ends.delete(end));
    return {
      process: child,
      done,
      output: () => output,
      stop: () => {
        child.kill("SIGINT");
        return done;
      },
      pauseAt: (pattern) =>
        new Promise((resolve) => {
          let seen = "";
          const watch = (chunk: Buffer) => {
            seen += chunk.toString();
            if (pattern.test(seen)) {
              group("SIGSTOP");
              child.stdout?.off("data", watch);
              resolve();
            }
          };
          child.stdout?.on("data", watch);
        }),
      resume: () => group("SIGCONT"),
    };
  }

  async run(args: string[]): Promise<CliResult> {
    return this.start(args).done;
  }
}

/**
 * Waits until the running command has printed something that matches, in
 * what it printed after the first `from` characters.
 */
export async function waitForOutput(
  read: () => string,
  pattern: RegExp,
  from = 0,
  timeoutMs = 30_000,
): Promise<RegExpMatchArray> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = read().slice(from).match(pattern);
    if (match !== null) {
      return match;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`The command never printed ${pattern}. It printed:\n${read()}`);
}
