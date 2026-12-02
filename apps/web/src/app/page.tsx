"use client";

import Link from "next/link";
import { HomeDemo } from "@/components/home-demo";
import { Command, INSTALL_COMMAND } from "@/components/link-steps";
import { Logo } from "@/components/logo";
import { TopBar } from "@/components/top-bar";
import { buttonClass, Leader } from "@/components/ui";
import { useSession } from "@/lib/session";

const GITHUB = "https://github.com/NilayGautam/Crosswalk";

const STEPS = [
  {
    title: "Install crosswalk, once",
    body: "Paste this into a terminal, on macOS or Linux. Windows is coming.",
  },
  {
    title: "Run it in the folder with your data",
    body: "It reads your files on your own computer and opens them here as cards on a canvas.",
    command: "crosswalk",
  },
  {
    title: "Draw the plan, then run it",
    body: "Link the columns that name the same thing, bring columns across, keep the rows you need, or ask the chat to propose it. Run, and the finished files are written into the same folder.",
  },
];

/**
 * The public home page: what Crosswalk does, shown on an example canvas, and
 * how to start. A signed-in visitor is offered their canvases instead of an account.
 */
export default function HomePage() {
  const { state } = useSession();
  const account = state.status === "signed-in" ? state.account : null;

  return (
    <div className="min-h-dvh">
      <TopBar account={account} guest={state.status === "signed-out"} />
      <main>
        <section
          aria-labelledby="home-title"
          className="mx-auto grid w-full max-w-6xl items-center gap-x-14 gap-y-12 px-4 pt-14 pb-16 sm:px-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:pt-20 lg:pb-24"
        >
          <div>
            <h1
              id="home-title"
              className="font-brand text-[2.5rem] leading-[1.04] font-extrabold tracking-[-0.02em] text-balance sm:text-[3.25rem]"
            >
              Describe the dataset you need. Crosswalk builds it.
            </h1>
            <p className="mt-6 max-w-[44ch] text-lg leading-relaxed text-mute">
              Put your files on a canvas, link the columns that mean the same thing, and get the
              finished file back. It joins datasets, brings columns across, and builds new tables.
              Your files are read on your computer. Crosswalk's server sees only names, column
              profiles, and counts, and cell values go to an AI provider only for an AI step you
              approve; OpenRouter passes them on to the maker of the model you chose. The note on a
              name match goes to Anthropic only when you ask Claude to write the matcher's
              instructions from it, and those instructions then go to the matcher with every
              question, as your note does today.
            </p>
            {/* Hidden, keeping its place, until it is known whether someone is signed in. */}
            <div
              className={`mt-8 flex flex-wrap items-center gap-x-5 gap-y-3 ${
                state.status === "loading" ? "invisible" : ""
              }`}
            >
              {account !== null ? (
                <Link href="/canvases/" className={`${buttonClass("primary")} min-h-12 px-6`}>
                  Go to your canvases
                </Link>
              ) : (
                <>
                  <Link href="/signup/" className={`${buttonClass("primary")} min-h-12 px-6`}>
                    Create an account
                  </Link>
                  <a href="#start" className="link text-sm font-medium">
                    See how to start
                  </a>
                </>
              )}
            </div>
          </div>
          <HomeDemo />
        </section>

        <section id="start" aria-labelledby="start-title" className="border-t-2 border-ink bg-leaf">
          <div className="mx-auto grid w-full max-w-6xl gap-x-14 gap-y-10 px-4 py-16 sm:px-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
            <div>
              <h2
                id="start-title"
                className="font-brand text-2xl font-extrabold tracking-[-0.01em]"
              >
                Three steps to start
              </h2>
              <p className="mt-3 max-w-[44ch] text-mute">
                There is no code to write. The command runs beside the canvas while you work. Stop
                it with q, and pick up the same canvas from the same folder another day.
              </p>
            </div>
            <ol className="flex flex-col">
              {STEPS.map((step, index) => (
                <li
                  key={step.title}
                  className="grid grid-cols-[2.25rem_1fr] items-baseline border-b border-hair py-6 first:pt-0 last:border-b-0"
                >
                  <span className="text-lg font-bold" aria-hidden="true">
                    {index + 1}.
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold">{step.title}</h3>
                    <p className="mt-1 max-w-[62ch] text-mute">{step.body}</p>
                    {index === 0 && <Command text={INSTALL_COMMAND} label="to install crosswalk" />}
                    {step.command !== undefined && (
                      <Command text={step.command} label={step.command} />
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="leaves-title" className="border-t border-ink">
          <div className="mx-auto grid w-full max-w-6xl gap-x-14 gap-y-8 px-4 py-16 sm:px-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
            <div>
              <h2
                id="leaves-title"
                className="font-brand text-2xl font-extrabold tracking-[-0.01em]"
              >
                What leaves your computer
              </h2>
              <p className="mt-3 max-w-[44ch] text-mute">
                The command reads your files where they are. This site only ever sees enough to draw
                the canvas.
              </p>
            </div>
            <dl className="flex max-w-xl flex-col gap-3 text-base">
              <Leader short label="File and column names">
                sent to the server while it runs
              </Leader>
              <Leader short label="Column types, and counts of empty and different values">
                sent to the server
              </Leader>
              <Leader short label="The values in your cells">
                never sent to the server
              </Leader>
              <Leader short label="Cell values for an AI step you approve">
                sent to the AI provider you choose, and by OpenRouter to the model's maker
              </Leader>
              <Leader short label="The note on a name match">
                sent to Anthropic only when you ask Claude to write the matcher's instructions
              </Leader>
              <Leader short label="Your canvases and finished files">
                kept in your folder
              </Leader>
            </dl>
          </div>
        </section>
      </main>
      <footer className="border-t-2 border-ink">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-baseline gap-x-6 gap-y-2 px-4 py-6 text-sm text-mute sm:px-6">
          <span className="text-ink">
            <Logo size={20} />
          </span>
          <span>Early testing, for research groups.</span>
          <span className="flex-1" />
          <a href={`${GITHUB}/releases/latest`} className="link">
            Latest release
          </a>
          <a href={GITHUB} className="link">
            Source on GitHub
          </a>
        </div>
      </footer>
    </div>
  );
}
