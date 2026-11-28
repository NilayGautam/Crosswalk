# Roadmap

Every phase ends with a **replace-me check**: a task I have already done by hand, redone through Crosswalk.

## v1: the walking skeleton (built)

v1 is Phases 0 to 3.
It runs on my laptop only and produces no output file.
It proved the plumbing: accounts, the link between the terminal and the browser, and a canvas that shows real datasets.

### Phase 0: Foundations

- [x] Check that the `crosswalk` name is free for the CLI package and the command.
      It is taken on PyPI, so the package is `crosswalk-cli` and the command stays `crosswalk`.
- [x] Create the repository at `projects/Crosswalk/` with pnpm workspaces, uv, Biome, Ruff, and strict TypeScript.
- [x] `pnpm start` runs the server, the web app, and the embedded database with one command.
- [x] Add a CI workflow for lint, type checks, tests, and build.
- [x] Design tokens: palette, type scale, spacing, and borders, recorded in `apps/web/DESIGN.md`.

### Phase 1: Accounts and projects

- [x] Database schema and migrations with Drizzle on PGlite.
- [x] Sign up, log in, and log out with email and password.
- [x] Google sign-in, shown only when the Google credentials are set.
      Built, but not yet tried with real Google credentials.
- [x] One account for the same email, whichever way it signs in.
- [x] Create, rename, open, and delete named projects.
      Replaced by Local-first in v2: canvases are saved in the data folder, and the account has no project list.
- [x] A project is only visible to its owner.
      Replaced by Local-first in v2: the server stores no projects at all.

### Phase 2: The CLI link and schemas

- [x] One-line installer that sets up `uv` and the `crosswalk` command, on macOS first: `pnpm install-cli`.
- [x] Linking a computer with the device authorization flow, and the token stored in the keychain.
- [x] Folder scan for CSV, TSV, XLSX, XLS, Parquet, and `.dta`, including subfolders.
- [x] A schema card per dataset, and a full profile per column.
- [x] Linked devices listed in the web app, with a way to unlink one.

### Phase 3: The canvas

- [x] A canvas per project with pan and zoom.
- [x] Dataset cards that arrive live, do not overlap, and show a column's profile.
- [x] Draggable cards whose positions are saved.
      Replaced in part by Local-first in v2: positions are saved in the canvas's `canvas.json`, not on the server.
- [x] Every canvas action also works from the keyboard.
- [x] An end-to-end test that runs the real CLI against the real server in a real browser.
- [ ] **v1 gate:** I do it by hand with my own files, from a clean start.

## v2: the first output file

v2 is Phases 4 to 7 and the Local-first phase, all in one pull request.
It is done when I can open a folder, run one command, describe a joined file by drawing or by typing, and get that file.
v2 has no AI matching: every match is exact or a normalized ID.

### Phase 4: One terminal action

- [x] `crosswalk` becomes one long-running command.
- [x] The command lists every file found and the user picks which to send with the arrow keys, with every readable file ticked so Enter sends all.
- [x] Office lock files and hidden files are listed with their reason, never skipped silently.
- [x] Runs show live progress in the terminal and on the canvas: step, rows, time so far and left, output size.
- [x] Every step is cached by input hash, plan part, and runtime version, so a stopped run resumes and a changed plan redoes only what changed.
- [x] Ctrl+C stops a run cleanly and tells the canvas.
- [x] It links the computer through the browser when needed, with no separate login command.
- [x] The approval page: pick or create the project, see every dataset with every column name, and send.
      Replaced by Local-first: the page names a new canvas instead of picking a project.
- [ ] The header check, with a way to say which row holds the headers.
- [x] A "not read" list on the approval page: other file types, links, and files that could not be opened.
- [x] The folder's choices are remembered, so a second start goes straight to the canvas.
      Replaced by Local-first: the terminal lists the saved canvases, and a resumed canvas with unchanged files opens without approval.
- [x] The canvas shows whether the folder's command is connected.
- [x] Remove the `login`, `link`, and `status` commands.
- [ ] **Replace-me check:** my professor gets their own files onto a canvas by typing one word.

### Phase 5: The Plan, lines, and the output area

- [x] The Plan schema in Zod, exported as JSON Schema, with three example Plans written by hand.
- [x] The fixed output area: columns, what one row is, and which rows are kept.
- [x] Match lines between cards: numbered, colour coded, with a match kind and a nuance note.
- [x] Output columns added from a card, wearing their match's number and colour, with the line drawn on hover, focus, or selection.
- [x] Choose the main dataset, and what happens to rows that find no match.
- [x] Row rules: keep rows where a rule holds, and keep rows found in another dataset.
- [x] The Plan read back in plain language.
- [x] Everything that can be drawn can also be done from the keyboard.
- [ ] **Replace-me check:** I draw one of my past join tasks and my professor reads the plain-language Plan correctly.

### Phase 6: Templates and the first output

- [x] The runtime library, with readers that keep identifiers as text.
- [x] Templates: read, clean, exact match, normalized ID match with a collision check, bring columns across, row rules, remove duplicates, write.
- [x] The formula language for computed columns: parser, evaluator, and tests.
- [x] The compiler, with a test that the same Plan always gives the same script.
- [x] Run from the canvas: the synthetic-data run, the dry run, and the estimate screen.
- [x] The output in a new folder with its script and run record, and inputs opened read-only.
      Replaced in part by Local-first: runs move from `crosswalk_out/` to `crosswalk/<canvas-name>/runs/`.
- [x] Run status and the result shown in the output area: rows, columns, and the match rate of each match.
- [ ] A clear message when no template fits, and a recorded template request.
- [ ] **Replace-me check:** an identifier join and a filtered subset that I built by hand come out identical through Crosswalk.

### Phase 7: Keys and chat

- [x] AI keys in account settings, one per provider, encrypted at rest.
- [x] Chat that edits the Plan through tool calls, using the user's Anthropic key.
- [x] Proposed matches and output columns drawn dashed, with accept and reject.
- [ ] Match suggestions and column role tags from the small model as lines are drawn.
- [x] The chat writes formulas, shown to the user before they are accepted.
- [x] The chat asks a question when a request is ambiguous instead of guessing.
- [x] A whole task done by typing only, with nothing drawn.

### Local-first

The work moves off the server and into the data folder, before the v2 pull request.
The account keeps only sign-in, linked devices, and AI keys.

- [x] The database holds only users, sign-in sessions, linked devices, and sealed AI keys; projects, datasets, Plans, folder sessions, and runs are removed from it.
- [x] Signing in with no command running shows the account, with its AI keys and linked devices, and says to run `crosswalk` in a data folder; the project list page is removed.
- [x] The `crosswalk/` folder in the data folder, with one subfolder per canvas, replacing `.crosswalk/folder.json` and `crosswalk_out/`.
- [x] Only the top-level `crosswalk/` is Crosswalk's, recognised by a marker file; it is never scanned and is not shown in the not read list.
- [x] A subfolder named `crosswalk` deeper down is scanned as ordinary data, and a top-level `crosswalk/` without the marker stops the command with a request to rename it.
- [x] The token key is kept once per data folder in `crosswalk/`, so a value gets the same token in every canvas of the folder.
- [x] `canvas.json` holds the display name, created and updated times, the cards with their column names and profiles, confidential marks, card positions, the Plan with its revision, and the chat history.
- [x] `canvas.json` is written atomically, validated against the contract on read, and carries a schema version.
- [x] Runs, their records, scripts, and caches are written in `crosswalk/<canvas-name>/runs/<timestamp>/`, and the resume offer comes from the canvas folder.
- [x] The terminal lists saved canvases by name, most recent first and chosen, plus "Start a new canvas", and Enter resumes the chosen one.
- [x] Without a terminal, the command resumes the most recent canvas or starts a new one when there is none, and `--new` starts a new one.
- [x] The file list marks files that changed or vanished since a resumed canvas was saved.
- [x] A new canvas is named in the browser, with the folder's name filled in, and names are unique within the folder; the canvas's folder name is a filesystem-safe form of it, with a numeric suffix such as `name-2` on a collision.
- [x] A resumed canvas whose files are unchanged opens without approval.
- [x] The command sends the canvas state when it connects, and the server holds the session in memory only.
- [x] Every change from the browser is written to `canvas.json` by the command and confirmed only once it answers with the new revision; a change on an older revision is refused with the current state.
- [x] The server streams a chat reply to the browser and sends the finished turn to the command, which saves it in `canvas.json`, so a closed tab never loses a turn; the server stores none of it.
- [x] When the command disconnects, the canvas says so and is read-only; the server keeps the session for 5 minutes, then drops it.
- [x] After that window or a server restart, an open tab says the command has gone and how to start it again, and the canvas comes back when the command reconnects.
- [x] A lock file in the canvas folder, so a second command for the same canvas is refused with a plain message, while two commands on different canvases of one folder work at once.
- [ ] Template requests are recorded in the canvas folder, and nothing about them goes to the server.
      canvas.json has a `templateRequests` list ready for them, but nothing records one until the Phase 6 item for a message when no template fits is built.
- [x] A test that nothing about a canvas reaches the server's database or logs.
- [x] The end-to-end test starts a canvas, names it, stops the command, and resumes it.
- [ ] **Replace-me check:** I stop `crosswalk` halfway through a canvas, run it again in the same folder the next day, and pick up exactly where I left off.
- [ ] **v2 gate:** my professor types a request the way they would email it to me, accepts the proposed lines, and gets the right file.

## v3: AI matching

### Phase 8: Name matching and accuracy

- [ ] Name match template: clean, match exactly, retrieve candidates, AI picks only from candidates.
- [ ] Match evidence: the folder's command measures how many keys find a partner under each cleaning, and sends back counts only.
- [ ] The match panel shows the evidence and suggests the cleaning that fits best.
- [ ] The chat sees match evidence when it proposes or explains a match.
- [ ] Time-aware match template.
- [ ] AI classify and AI extract templates, with their prompts shown and editable through the nuance note.
- [ ] AI client with retries, bounded concurrency, and a versioned, checkpointed cache.
- [ ] The key handed to the linked CLI for one run and held in memory only.
- [ ] Model registry, limited to the providers the user has keys for.
- [ ] Confidential columns and datasets, sending a column as tokens, and the outbound gate, with tests that try to leak a value.
- [ ] The estimate screen lists the columns each AI step would send and asks for each.
- [ ] Every row ends as a match or no match, with the source and confidence recorded and nothing withheld.
- [ ] The auditor: seeded sampling across AI matches, exact matches, and unmatched rows.
- [ ] Audit choices on the estimate screen with their cost: deep, wide, custom, by hand, none.
- [ ] Accuracy shown in the output area and saved in the run record.
- [ ] **Replace-me check:** I run a name match on files of my own, read the accuracy, and then check it with a by-hand audit of the same run.

## v4: the rest of the job

### Phase 9: Reshaping and summaries

- [ ] Templates: split a multi-value cell into rows and collapse it back, wide to long and back, one row per year between two dates, stack files.
- [ ] Templates: group and summarize, counts by category, top N, seeded sample.
- [ ] "What one row is" in the output area drives these.
- [ ] **Replace-me check:** a firm-year panel I built by hand comes out identical.

### Phase 10: Analysis

- [ ] Coverage and summary tables written to a workbook.
- [ ] Regressions with pyfixest and statsmodels, with a results table.
- [ ] Windows before and after a date.
- [ ] Charts with matplotlib.
- [x] Export to `.dta` so work can continue in Stata.
      Built in v2: the output file can be written as `.dta`, with the renamed columns listed in the run record.
- [ ] **Replace-me check, and the goal:** my professor completes a real request end to end without contacting me.

## v5: other people

### Phase 11: Deployment and the research group

- [ ] Choose a host that scales to zero and a hosted Postgres.
- [ ] Deploy on merge to `main`.
- [ ] Email verification and password reset.
- [ ] Shared projects.
      Replaced by Local-first: the server stores no projects, so how a canvas is shared is still to be decided.
- [ ] Saved definitions: save a confirmed match, formula column, or row rule with a name and description, on the user's machine, and reuse it in another canvas by choosing which column plays each role.
- [ ] A definition is shared by sending its file.
- [ ] A plan records which definition and version each part came from.
- [ ] Definitions shared across a research group.
      To be revisited, since definitions are files on the user's machine and not on the account.
- [ ] Windows and Linux installers.
- [ ] A short guide written for someone who has never used a terminal.

### Phase 12: Paid product

- [ ] Public sign-up.
- [ ] Credits, so a user never needs an AI key.
- [ ] Billing and usage limits.
- [ ] Stata `.do` target for models.
- [ ] R target.
- [ ] A privacy page that states exactly what leaves the user's machine.

## Later

- A desktop app that starts the command for users who will not open a terminal.
- More audit options, such as two judges that must agree.
- A public library of plans for common datasets.
  It would be an opt-in publish, since plans are otherwise kept only on the user's machine.
- Re-running a plan when a source file changes.

## Open decisions

These are my recommendations.
Each one is written into the spec as if decided, and should be confirmed or changed before the phase it belongs to.

1. **The AI key is handed to the user's CLI for a run.**
   You asked for keys on the account.
   I chose to send the key to the linked CLI rather than route every AI call through the server, so cell values never pass through Crosswalk.
   The cost is that a key leaves the server, to a machine the same user already linked.
2. **Chat uses the user's own Anthropic key.**
   Until credits exist, a user with no Anthropic key can draw but cannot chat.
3. **The formula language is small on purpose.**
   Arithmetic, comparisons, `if`, text and date functions.
   Anything it cannot express becomes a template request, not a bigger language.
4. **Template requests are only recorded.**
   Nothing reviews them automatically; I read them and decide what to build.
5. **The old commands are removed.**
   `login`, `link`, and `status` go away in Phase 4, since one command does everything.
6. **Linking Google to an email account.**
   An account made with email and password is not verified yet, because no email is sent.
   Before public sign-up, email accounts must be verified, or someone could sign up with another person's address and wait for them to arrive through Google.
7. **PGlite on the laptop.**
   It allows one server process at a time, which is fine until deployment.
8. **Python is the only script language until Phase 12.**
9. **Credits route values through our server.**
   That is the one case where values pass through Crosswalk, and it needs its own privacy terms first.
10. **The server keeps a live session for 5 minutes after its command disconnects.**
    You asked for whatever is usual when a command line tool uses a website as its front end.
    I chose to keep the session in memory only, for a short window so a network blip or a laptop sleeping does not end it, and to write nothing about a canvas to the database or logs.
