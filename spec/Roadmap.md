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
      Renamed in Canvas tools: the page is called Your computers.

### Phase 3: The canvas

- [x] A canvas per project with pan and zoom.
- [x] Dataset cards that arrive live, do not overlap, and show a column's profile.
- [x] Draggable cards whose positions are saved.
      Replaced in part by Local-first in v2: positions are saved in the canvas's `canvas.json`, not on the server.
- [x] Every canvas action also works from the keyboard.
- [x] An end-to-end test that runs the real CLI against the real server in a real browser.
- [ ] **v1 gate:** I do it by hand with my own files, from a clean start.

## v2: the first output file

v2 is Phases 4 to 7, the Local-first phase, and the Canvas tools phase, all in one pull request.
It is done when I can open a folder, run one command, shape the cards with the toolbar's tools or by typing, and get every file the canvas describes.
v2's pairings are exact, normalized ID, a name match by rules only, and a date window.
v2 has no AI steps: Classify is in the toolbar but switched off, marked as coming with AI steps in v3.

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
- [x] The header check, with a way to say which row holds the headers.
- [x] A "not read" list on the approval page: other file types, links, and files that could not be opened.
- [x] The folder's choices are remembered, so a second start goes straight to the canvas.
      Replaced by Local-first: the terminal lists the saved canvases, and a resumed canvas with unchanged files opens without approval.
- [x] The canvas shows whether the folder's command is connected.
- [x] Remove the `login`, `link`, and `status` commands.
- [ ] **Replace-me check:** my professor gets their own files onto a canvas by typing one word.

### Phase 5: The Plan, lines, and the output area

- [x] The Plan schema in Zod, exported as JSON Schema, with three example Plans written by hand.
- [x] The fixed output area: columns, what one row is, and which rows are kept.
      Replaced by Canvas tools: output cards in a fixed output pane, one per file, made only when the user asks.
- [x] Match lines between cards: numbered, colour coded, with a match kind and a nuance note.
      Kept by Canvas tools as the Link tool.
- [x] Output columns added from a card, wearing their match's number and colour, with the line drawn on hover, focus, or selection.
      Replaced by Canvas tools: the Output tool puts columns on an output card, and output lines are gone.
- [x] Choose the main dataset, and what happens to rows that find no match.
      Replaced by Canvas tools: there is no main dataset, and the Bring over dialog asks how rows pair and what to do with several matches.
- [x] Row rules: keep rows where a rule holds, and keep rows found in another dataset.
      Replaced by Canvas tools: the Keep tool adds these rules as steps on a card.
- [x] The Plan read back in plain language.
      Replaced in part by Canvas tools: each output card says in plain words what one row is, and each card lists its steps.
- [x] Everything that can be drawn can also be done from the keyboard.
      Replaced in part by Canvas tools: every tool has a shortcut and a keyboard path.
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
      Replaced in part by Canvas tools: the output pane shows them for every file, with each Bring over's pairing rate.
- [x] A clear message when no template fits, and a recorded template request.
      The chat says plainly that Crosswalk cannot do that part yet, calls `request_template` with it in the person's words, and the reply shows it under "Crosswalk cannot do this yet".
- [ ] **Replace-me check:** an identifier join and a filtered subset that I built by hand come out identical through Crosswalk.

### Phase 7: Keys and chat

- [x] AI keys in account settings, one per provider, encrypted at rest.
- [x] Chat that edits the Plan through tool calls, using the user's Anthropic key.
- [x] Proposed matches and output columns drawn dashed, with accept and reject.
      Replaced in part by Canvas tools: every proposed link, step, derived card, and output file is drawn dashed.
- [ ] Match suggestions and column role tags from the small model as lines are drawn.
- [x] The chat writes formulas, shown to the user before they are accepted.
- [x] The chat asks a question when a request is ambiguous instead of guessing.
- [x] A whole task done by typing only, with nothing drawn.

### Local-first

The work moves off the server and into the data folder, before the v2 pull request.
The account keeps only sign-in, linked computers, and AI keys.

- [x] The database holds only users, sign-in sessions, linked computers, and sealed AI keys; projects, datasets, Plans, folder sessions, and runs are removed from it.
- [x] Signing in with no command running shows the account, with its AI keys and linked computers, and says to run `crosswalk` in a data folder; the project list page is removed.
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
- [x] Template requests are recorded in the canvas folder, and nothing about them is kept on the server.
      They are saved in canvas.json's `templateRequests` with the chat turn that made them.
- [x] A test that nothing about a canvas reaches the server's database or logs.
- [x] The end-to-end test starts a canvas, names it, stops the command, and resumes it.
- [ ] **Replace-me check:** I stop `crosswalk` halfway through a canvas, run it again in the same folder the next day, and pick up exactly where I left off.

### Canvas tools

The canvas stops leading into one output fed by a main dataset.
Cards are shaped in place by tools from a toolbar, cards that change what one row is are made beside their source, and output files live in a pane of their own, before the v2 pull request.

The Plan:

- [x] The Plan records cards, each card's steps in order, derived cards with the step of their source they start after, links, and output files, and has no main dataset.
- [x] `packages/contract/PLAN.md` says what every tool's step means, and each tool maps to one template with its own test set.
- [x] The same Plan gives the same files, byte for byte, with a test that compiles a Plan using every tool twice.
- [x] `planProblems` names a step whose column was removed by an earlier step, a card that would depend on itself, and an output file whose card is gone.
- [x] A canvas saved with the old Plan shape opens in the new one (see open decision 13).

Cards and steps:

- [x] A card shows its dataset as it stands after its steps, and the raw file is never changed.
- [x] Each card lists its steps in order, and any step can be undone or removed.
- [x] Split, Count, Spread over years, and Stack make a new card beside the source, joined to it by a thin derivation line.

The toolbar, one item per tool:

- [x] The toolbar switches the cursor between tools, each with a one-letter shortcut and a cursor that shows the active tool; Move is the default and Escape returns to it.
- [x] Move (V): drag and select cards.
- [x] Link (L): draw a match line between two columns, with its kind: exact, normalized ID, name match, or time-aware.
- [x] A second pair of columns on an exact or normalized ID match, for an ID that repeats each year: a tick box in the link's panel and the Bring over dialog, and two arms dragged from the link's number on the canvas.
- [x] Bring over (B): drag a column from one card onto another, with a dialog that asks how rows pair, starting with the link chosen when it is the only one, accepted, and runs on the page, (exact, cleaned ID, built-in name match, within a date window, or a Link already drawn) and what to do when several rows match (first, all as extra rows, count, or list in one cell), with no recommendation offered.
- [x] Clean (E): click a column to trim it, change its case, pad it with zeros, parse dates with a pattern, standardize names, take the year, or rename it.
- [x] Split (S): a cell holding several values becomes one row per value, with the other per-value columns kept aligned.
- [x] Stack (A): put cards with the same columns on top of each other.
- [x] Keep (K): click a column to set a rule for which rows stay, including keeping rows found in another card.
- [x] Formula (F): build a computed column from the columns clicked.
- [x] Count (G): one row per group, with counts, sums, or other summaries.
- [x] Spread over years (Y): a row with a start and an end date becomes one row per year.
- [x] Dedupe (D): keep one row per value of a column.
- [x] Sample (R): a random set of rows with a fixed seed.
- [x] Classify (I): shown in the toolbar but switched off, saying it comes with AI steps in v3, and the chat cannot propose it.
- [x] Name match settings: using a name match, in Bring over or as a Link's kind, opens a settings panel that asks whether exact matches are expected, whether to clean the names first and with which cleanings (case, punctuation, legal suffixes such as Inc, Corp, and LLC, extra spaces), and whether other identifiers in both datasets, such as state, ticker, or CUSIP, can confirm a match, with their columns picked.
- [x] Name match by rules only: names cleaned as the settings say are paired when they come out equal, with the identifiers combined as the user chooses: all must agree, the name or any identifier agrees, the name agrees and no identifier disagrees with the most agreeing identifiers breaking ties (the default), or identifiers only.
- [x] Each way of combining names and identifiers shows measured counts of pairs found, rows with several partners, and rows with none.
- [x] Keeping every partner in Bring over asks each time whether to make a new card with one row per pair or grow the card in place, each with measured counts (rows now, rows after, rows with more than one partner, rows with none) and a small before-and-after picture, and growing in place warns that later steps and outputs will count one row per pair.
- [x] Match measuring: the folder's command counts, for each pairing option, the pairs found and the rows with several partners or none, with no AI, and sends back counts only, never a key or a cell.
- [x] Clicking the line of a name match opens the same settings, to change them.
- [x] Counting partners in Bring over leaves a row with no partner blank, never 0, so a row missing from the other card never reads as a count of 0.
- [x] Confidential (C): mark a column or a whole card.
- [x] Output (O): click columns, or the wider strip above a card's column headers to pick them all, to put them in a file.
- [x] Every tool also works from the keyboard, on a focused column row.

The output pane:

- [x] Output cards live in a fixed pane beside the canvas, not on it, and cannot be moved.
- [x] Output cards have the shape of dataset cards and are styled to read clearly as output.
- [x] No output card exists until the user makes one, with the Output tool or the pane's "New file" control.
- [x] An output card is made from one card's rows, set by the first column put on it, and a column from another card opens the Bring over dialog, unless the file's card already has one Bring over from it, which the column joins.
- [x] A later column from the same card joins the file's one Bring over from that card in one click, and the dialog lists the link first and chooses it when it is the only accepted link that runs on the page (part 1 of linked columns filling the output; part 2, a link's own answer to several partners, and part 3, a match set in the dialog saved as a link, are planned and not built).
- [x] An output card shows its file name and format, its columns in order, and in plain words what one row is, with no preview of values.
- [x] A canvas can make several files, and the estimate and the run cover every one, written together in one run folder.

Changed-column cues:

- [x] A tool that changes a column adds the new column beside the old one.
- [x] The old column is marked as going away and the new one as new with still cues, the old name struck through in grey and a "New" tag on the new column, in a final form set in the design pass.
- [x] The old column is left out of later steps and outputs, and one click restores it.

The chat using the tools:

- [x] The chat can use every tool, through Plan tools that mirror the toolbar, and `set_main_dataset` and `set_row_unit` are removed.
- [x] Everything the chat does is a proposal drawn dashed until the user accepts it, including a Bring over's pairing, which it states as a setting rather than recommending it in the dialog.
- [x] The chat can propose a confidential mark but never remove one.
- [x] A whole task with several files done by typing only, with nothing drawn.

Naming:

- [x] "Linked devices" is renamed "Your computers" in the web app: its page, its link in the top bar, and every message that names it.

Design and checks:

- [x] A design pass names the tools and draws their cursors, the toolbar, the derivation line, the changed-column cues, and the output cards, recorded in `apps/web/DESIGN.md`.
- [x] The end-to-end test shapes cards with the tools, makes two output files on one canvas, and runs them.
- [ ] **Replace-me check:** a task of mine with no base file, such as a firm-year panel and a count by firm from the same files, comes out identical through one canvas.
- [ ] **v2 gate:** my professor types a request the way they would email it to me, accepts the proposed tools and lines, and gets the right files.

## v3: AI matching

### Phase 8: Name matching and accuracy

Decided with the user on 2026-11-29:

- Every row of a name match ends as a match or no match with its source, its reason, and, for an AI decision, its confidence.
  The person chooses, per name match, whether these are kept in the run's folder or also written as columns of the output file.
- Exact matches always count.
  Every other row goes through the rest of the pipeline the person chose for that match.
- The person chooses how deep the pipeline goes: fuzzy matching on raw names, fuzzy matching on cleaned names, or either of those followed by an AI step.
  A fuzzy step can make matches only when the person chose to stop at fuzzy matching, picking the best lexical match above a minimum score they can edit; otherwise fuzzy only finds candidates.
  With an AI step, every candidate above a threshold they can edit, up to a number of candidates they can edit (10 by default), goes to the AI; each number has a default we set.
- Choosing an AI step opens a second screen with three kinds of matcher: System 1 models, cheaper LLMs, and more expensive LLMs, which give a full description of each decision.
  Each kind says how many requests a match of this size usually takes and estimates the cost before anything is sent.
- The first providers were Anthropic and TypeSafe, for the matcher and the auditor.

Decided with the user on 2026-12-01:

- OpenRouter replaces TypeSafe everywhere in Crosswalk; System 1 matches use Perplexity's Decider V1.3, free on OpenRouter.
  Saved TypeSafe keys are deleted, and a canvas that chose TypeSafe asks for a matcher again.
- The Claude models stay matcher choices beside it.
- A match bigger than the free daily limit stops at the limit; pressing Run the next day asks only the names still unanswered.
- No Sonar and no web search for name matching.
- Each person adds their own OpenRouter key and judges for themselves whether a provider's data policy suits their data; the send screen names everyone who receives the values, OpenRouter and Perplexity for the Decider.
- OpenRouter is the only System 1 provider for now; TypeSafe's API and other providers may be offered beside it later.
- See examples comes first, for rule matches, and asks how many matches, unmatched rows, or both to show, on the person's own machine.

- [x] Name match template: clean, match exactly, retrieve candidates, AI picks only from candidates.
      Rules and reviewed pairs came with Canvas tools, close candidates with the fuzzy step, and the AI matcher picks only among them.
- [x] Match evidence: the folder's command measures how many keys find a partner under each cleaning, and sends back counts only.
      The measuring of counts per pairing option, for the Bring over dialog and the name match settings, came with Canvas tools.
- [x] The match panel shows the evidence and suggests the cleaning that fits best.
- [x] The chat sees match evidence when it proposes or explains a match.
      It sees the latest evidence measured on the canvas for each pair of columns; it does not ask for new measures itself.
- [ ] Time-aware match template.
      Moved to Canvas tools: Bring over pairs rows within a date window, and Link has the time-aware kind.
- [x] AI classify and AI extract templates, with their prompts shown and editable through the nuance note.
      Classify and Extract are steps on a card; the step's panel shows the fixed, versioned prompt as it is sent, and the note ends it.
      An answer outside the categories, or a number or date that does not read, leaves the row blank with its reason.
- [x] The Classify tool, shown but switched off since Canvas tools, is switched on, going through every AI step rule: columns shown, consent, confidential, estimate, and audit.
      Extract sits beside it in the toolbar (X) and goes through the same rules; it reads text, so it takes no column as tokens and no confidential column.
      The chat can propose both.
      See examples for them is still to come.
- [x] The AI matcher chooses among close name candidates for names the rules left without a partner, and uses the confirming identifiers from the name match settings as evidence.
      Chosen on the "Which matcher?" panel among System 1 matches and cheaper and more expensive models that explain each decision, each with its typical requests and estimated cost.
- [x] AI client with retries, bounded concurrency, and a versioned, checkpointed cache.
      Anthropic through its SDK, and decision models such as Perplexity's Decider through OpenRouter, which took TypeSafe's place.
- [x] The key handed to the linked CLI for one run and held in memory only.
- [x] Model registry, limited to the providers the user has keys for.
      The Decider is free through OpenRouter, and the Anthropic prices still need checking before a release.
- [x] Confidential columns and datasets, sending a column as tokens, and the outbound gate, with tests that try to leak a value.
      Nothing calls a provider yet: the AI client and the AI steps come next, and each call goes through the gate.
- [x] The estimate screen lists the columns each AI step would send and asks for each.
      The AI matcher is the first AI step that runs; Classify and Extract use the same list.
- [x] Every row ends as a match or no match, with the source and confidence recorded and nothing withheld.
- [x] The auditor: seeded sampling across AI matches, exact matches, and unmatched rows.
      Stratified over the AI's matches, the rule and fuzzy matches, and the rows with no match that had close names; reviewed pairs and rows with no close name are counted as not audited.
- [x] Audit choices on the estimate screen with their cost: deep, wide, custom, by hand, none.
      An AI judge is offered only for a match with an AI step, whose columns were agreed to; a match with a fuzzy step alone is audited by hand or not at all.
- [x] Accuracy shown in the output pane and saved in the run record.
      A by-hand sheet is scored afterwards with `crosswalk audit`, into run.json and the terminal; the canvas shows the score a run reported.
- [x] See examples: after a step that made a judgment, the user asks for a number of examples of matches, unmatched rows, or both, drawn seeded and shown on their machine with the reason for each, never changing the output.
      Built for rule matches: the output pane's See examples opens a file of them on the user's computer; AI reasons come with the AI matcher.
- [x] See sample pairs: every link and Bring over, proposed or drawn, opens up to 20 seeded pairs on the user's computer before any run, paired by the rules alone with no AI or key, never changing the plan. Only the plan, the pairing asked for, and the file's name and counts pass through the server; the pairs' values stay on the computer.
- [x] Instructions written from the note: on a name match link, "Write instructions from this note" has Claude Opus 5.5 turn the link's note into saved, versioned instructions for the AI matcher the link uses, written for that matcher: short and literal for a System 1 model, fuller for a smarter one.
      They are kept in the plan beside the matcher's name, shown before any run, and replace the matcher's fixed definition of "the same" and the raw note; an edited note makes them out of date and a run waits until they are written again.
      Only the person's note and the matched columns' names and profiles go to Anthropic, never a cell value, and no labeled pair is used.
- [x] Reviewed pairs: a name match can take a card of pairs the user already trusts (this name is that one, or this name is never that one), applied before any rule or AI.
- [x] How deep a name match goes: rules only, or fuzzy matching on raw or cleaned names for the rows the rules left without a partner, matching the closest name at a similarity the person sets, with its candidates and score kept in the decisions.
      Fuzzy matching that only finds candidates waits for the AI matcher, whose choice is shown switched off.
- [ ] **Replace-me check:** I run a name match on files of my own, read the accuracy, and then check it with a by-hand audit of the same run.

### Phase 8b: Company families

- [ ] Group names within one card: a name match of a card against itself puts names that are the same entity into one group, with a group label column, never merging two rows' raw values.
- [ ] Subsidiary to parent: find the parent of a name from evidence in the user's own files, such as co-parties on the same row, shared family words, and a card of parent candidates, with the AI choosing only among those candidates.
- [ ] Each rule that proposes a parent is audited on its own, and a rule whose audited accuracy is too low is withheld, with the reason recorded in the run record.
- [ ] Evaluation across runs: a frozen holdout scored by every later run, a comparison of two runs, and ablations that switch one part off.
- [ ] **Replace-me check:** a company-group crosswalk I built by hand comes out within its audited accuracy.

## Custom tools, and a site that does not make you wait

Decided with the user on 2026-12-04.
These four phases are numbered in the order they were added, not the order of the versions around them.
They are built after Phase 8, before v4, and Phase 13 can start at once since it depends on nothing else.

### Phase 13: No waiting

The hosted site moves from one Azure container that sleeps to Cloudflare Workers, which have no cold start.
`spec/Tech.md`, "Hosting", has the design and what was not chosen.

The code was written on 2026-12-08 and runs on a laptop.
The boxes still open are the move itself, which is done once, by hand, as `infra/README.md` lists, and this code is merged to `main` only as part of it.

- [ ] Until the move is done, keep one copy of the Azure container awake (`min_replicas = 1`), paid from the Azure credit.
      Set in `infra/terraform/main.tf`; it takes effect with the next `terraform apply`.
- [x] The API runs on the Workers runtime: the Hono app with no Node-only parts, started locally by `wrangler`, and the Node entry point removed.
- [x] The database schema and its migrations are rewritten for SQLite and D1, with Better Auth on D1, and PGlite removed.
- [x] Migrations are applied by the deploy, not when the server starts.
- [x] AI keys are sealed and unsealed with Web Crypto, readable with the same `ai-key-secret` as today.
- [x] Each live session is a Durable Object that relays between a WebSocket from the browser and one from the command, holds the session in memory only, and never writes it to storage.
- [x] A second Durable Object per account lists the account's live sessions and finds them when a computer is unlinked, in memory only.
- [x] The browser's server-sent events and the command's long-lived connection become those WebSockets, in the web app, the contract, and the command; the Offline page keeps its own local server.
- [x] The chat streams from Anthropic through the Worker.
- [x] The static web build is served as the Worker's static assets.
- [x] `pnpm start`, `pnpm dev`, and the end-to-end tests run on the local Workers runtime, with the real browser and the real command.
- [x] The test that nothing about a canvas reaches the server's database or logs also covers the Durable Object's storage.
- [ ] The Deploy workflow applies the D1 migrations and runs `wrangler deploy`.
      Written, and it waits for the repository variable `CLOUDFLARE_DEPLOY`; not run yet.
- [ ] Accounts, linked computers, and sealed keys are copied from Postgres to D1 once, and every existing account can still sign in and still read its keys.
      `pnpm copy-accounts` is written and tested on made-up rows; the copy itself is part of the move.
- [ ] `crosswalk.nilaygautam.com` is pointed at the Worker, and an older installed command keeps working or is told to update in one plain sentence.
      An older command is told to update, which is tested; the name is pointed at the Worker in the move.
- [ ] The Azure container, registry, and `crosswalk` database, the Dockerfile, and the Terraform files are removed, and `infra/README.md` and the README are rewritten.
      The Dockerfile is removed and both READMEs are rewritten; the Terraform files stay until they have removed what is on Azure.
- [ ] A check that runs after the site has been idle for an hour confirms the first page and the first API answer arrive in under a second.
      Written as the No waiting workflow, which asks twice a day; not run yet.
- [ ] **Replace-me check:** I open the site first thing in the morning, run `crosswalk`, and reach my canvas without once waiting on the server.

### Phase 14: An AI plan instead of a key

The chat, and later the tool builder, can run on the AI plan the user already pays for.
`spec/Tech.md`, "Using an AI plan instead of a key", has the design and what each maker's terms allow.

- [x] Read Anthropic's and OpenAI's terms.
      Done on 2026-12-04: Crosswalk may not start `claude` or `codex` on a user's plan, so the user connects Crosswalk to their own assistant instead.
- [ ] `crosswalk mcp`, a local MCP server that offers the chat's Plan tools to Claude Code, Codex, and the Claude desktop app, and talks only to the running command.
- [ ] A remote MCP server on the hosted site, signed in to with the Crosswalk account, that passes each tool call to the user's running command through the live session.
- [ ] Every part an assistant adds is proposed, and accepting and rejecting stay in the browser.
- [ ] A test that no MCP tool returns a cell value or reads a file, and that text from a file's column names cannot pass as instructions.
- [ ] A page that says, for each assistant and plan that works today, how to add Crosswalk to it, written for someone who has never heard of MCP.
- [ ] Choose an open-source licence for the repository, and send OpenAI's interest form for ChatGPT plan usage in a hosted, later paid, product.
- [ ] On a yes: the command signs the user in with OpenAI's own flow, keeps the token in the keychain, and runs the browser's chat on the ChatGPT plan.
- [ ] The web app lets the user choose what the chat runs on, says in plain words what each choice costs, and remembers the choice.
- [ ] The chat test bench scores each way on the same cases as the API, and a way that does clearly worse says so where it is chosen.
- [ ] **Replace-me check:** I do a whole chat task of mine from Claude Code, from Codex, and from a chat app, with no API key on the account.

### Phase 15: Custom tools

A user describes a tool, the builder makes it, and it joins their toolbar.
`spec/Mission.md`, "Custom tools" and "The tool builder", and `spec/Tech.md`, "Custom tools", have the design.

The package and the runtime:

- [ ] The package format and its contract version, with a schema for `tool.json` in the shared contract.
- [ ] The five kinds, Column, Rows, New card, AI for each row, and Analysis, each with its contract, its starter template, and a hand-written example tool that is tested like a built-in template.
      Analysis follows the others if Phase 10's writing of tables and charts is not there yet.
- [ ] The checker: the manifest, the hashes, the parsed-code check against each kind's allowed imports, sections with explanations, tests, declared columns, and determinism.
- [ ] The closed-off process: Arrow in and out over a pipe, no network, no files but a temporary folder, no environment or keys, a time and memory limit, the audit hook, and the operating system's sandbox on Linux and macOS.
- [ ] Tests that a tool trying each way out is refused by the checker and, with the checker off, stopped by the process.
- [ ] A custom tool step and a custom derived card in the Plan, naming the tool's id, version, and hash, with plan checks, the compiled script, the cache key, and the run record.
- [ ] A custom tool of the AI kind goes through the runtime's AI client, with consent, the outbound gate, the estimate, the cache, and the audit.
- [ ] Tools are kept in `~/.crosswalk/tools/`, and a canvas keeps a copy of each version its plan uses and offers to add a missing one.

The builder:

- [ ] The builder's skill: its instructions, the kinds' contracts and starter templates, and how to write sections, explanations, and tests.
- [ ] The builder as a state machine in the command, with seven phases: understand, check what exists, blueprint, fill the template, check, finish, and hone.
      Each phase has its own tools and a structured output checked against a schema, and a later phase's tools are refused until the earlier one is done.
- [ ] Check what exists: the builder tries the request with the tools and workflows the user has, the plan checks decide whether it works, and the user is shown the steps and offered a workflow before any tool is built.
- [ ] The blueprint, shown to the user and accepted before anything is written.
- [ ] The builder runs on an API key in the command, through the MCP tools from the user's own assistant, or on a ChatGPT plan, with the same state machine behind each.
- [ ] Trying a tool: on made-up rows, on rows the user types or a file they point to, or on a card's rows with only counts and errors coming back and examples written to a file on the computer.
- [ ] Showing real rows to the builder is asked column by column, names the AI maker, and is refused for a confidential column.
- [ ] Asking for a change makes a new version, and a plan keeps the version it used.
- [ ] The builder test bench, with held-out requests for each kind and requests that are already possible, scored phase by phase for every way of running it.

Workflows:

- [ ] Save one or more confirmed parts of a canvas as a workflow, with a name, a description, and a version, in `~/.crosswalk/workflows/`.
- [ ] Each column a workflow reads is a slot that remembers the column it was saved with.
- [ ] Using a workflow opens a dialog with one button per slot, filled with the saved column when the canvas has it; click a button, then a column, to change it, and the same from the keyboard.
- [ ] The workflow's parts are added as proposed, and the plan and the run record say which workflow and version they came from.
- [ ] A list of workflows on the canvas, apart from the toolbar.
- [ ] A design pass, with the impeccable skill, for the dialog and the list, so a workflow with many slots still reads at a glance.
- [ ] A workflow is shared by sending its file.

The web app and the command:

- [ ] A design pass for the workshop, the code viewer, the movable toolbar, and the set of marks, recorded in `apps/web/DESIGN.md`.
- [ ] The workshop page: the conversation, the blueprint, the test results, a place to try the tool, and the code one click away with each section beside its explanation.
- [ ] The toolbar can be reordered, have tools hidden, hold custom tools with their marks and keys, and be docked on any edge or floated, all from the keyboard too.
- [ ] A custom tool's settings form is drawn from its declared settings, and its new columns from its declared columns.
- [ ] The command's first question offers Tools beside Online and Offline, and `--tools` answers it.
- [ ] The account keeps the toolbar arrangement and a copy of each tool the user made, and the command syncs them when it starts Online.
- [ ] The account counts a user's tools against the three free ones and shows the count, and nothing is charged or refused.
- [ ] Tools already on the computer work Offline, and making one does not.
- [ ] When no template fits, the chat offers to make a custom tool.
- [ ] The chat can propose a step that uses a custom tool the user has.
- [ ] The end-to-end test makes a tool with a stand-in builder, adds it to the toolbar, uses it on a canvas, and runs the plan.
- [ ] **Replace-me check:** a step from a task of mine that no built-in tool covers, made as a custom tool by describing it, gives the same output as my hand-written code.

### Phase 16: The marketplace

- [ ] Publishing a tool, as the user's choice for each tool, sends the package without private tests and without the conversation that built it.
- [ ] The server checks a published package again and stores it in R2 under its hash, with its listing in D1.
- [ ] The marketplace page: search, the kinds, each tool's description, author, version, test results, and how often it was added.
- [ ] See the code: the page splits 40 to 60, the marketplace on the left, and on the right one tab per file with each section beside its explanation.
- [ ] Adding a tool: the terms the user agrees to for a tool Crosswalk did not make, the check on their own computer, and the tool pinned to that version.
- [ ] An update is offered and shows what changed, and is never applied by itself.
- [ ] Reporting a listing, and taking one down.
- [ ] The words of the terms, and a page that says what publishing sends.
- [ ] The first tools in the marketplace are ones I made, marked "Made by Crosswalk".
- [ ] **Replace-me check:** my professor adds a tool I published and uses it on a canvas without contacting me.

## v4: the rest of the job

### Phase 9: Reshaping and summaries

- [ ] Templates: split a multi-value cell into rows and collapse it back, wide to long and back, one row per year between two dates, stack files.
      Moved in part to Canvas tools: Split, Spread over years, and Stack; collapsing back and wide to long stay here.
- [ ] Templates: group and summarize, counts by category, top N, seeded sample.
      Moved in part to Canvas tools: Count and Sample; counts by category spread across columns and top N stay here.
- [ ] "What one row is" in the output area drives these.
      Replaced by Canvas tools: each tool states what it does to rows, and an output card says what one row is.
- [ ] Change from the prior period: a value from the previous year (or other period) of the same group, as a Formula function or a Bring over that pairs on year minus one, blank where the previous period is missing.
- [ ] Coverage kept apart from counts: a "found in" column beside anything brought from a file that covers only some rows, so a summary can tell "not covered" from "none".
- [ ] **Replace-me check:** a firm-year panel I built by hand comes out identical.

### Phase 10: Analysis

- [ ] Coverage and summary tables written to a workbook.
- [ ] Regressions with pyfixest and statsmodels, with a results table.
- [ ] Windows before and after a date.
- [ ] Charts with matplotlib.
- [ ] Enriched copies: write each input file again in its own layout, every original column and sheet kept, with the new columns added, beside the new output files.
- [x] Export to `.dta` so work can continue in Stata.
      Built in v2: the output file can be written as `.dta`, with the renamed columns listed in the run record.
- [ ] **Replace-me check, and the goal:** my professor completes a real request end to end without contacting me.

## v5: other people

### Phase 11: Deployment and the research group

- [x] Choose a host that scales to zero and a hosted Postgres.
      Built early, so a version is live: one container on Azure Container Apps, sharing Stepwise's environment and Postgres server, at `crosswalk.nilaygautam.com`.
- [x] Deploy on merge to `main`.
- [x] Email verification and password reset.
      Email goes through Resend from `crosswalk.nilaygautam.com`; on a laptop each email is printed to the console and no confirmation is needed.
- [ ] Shared projects.
      Replaced by Local-first: the server stores no projects, so how a canvas is shared is still to be decided.
- [x] Offline mode.
      The command asks Online or Offline at every start; Offline serves an AI-free build of the canvas from the command itself, with no account, no internet and no AI. See `spec/Tech.md`, "Offline mode".
- [x] The command updates itself.
      At every start, before the Online or Offline question, it looks up the newest release and asks whether to update (Yes installs the release's own installer and starts again; No goes to the Online or Offline question, where Online updates first and Offline works on the installed version); `crosswalk update` updates at any time, and a lock keeps an update from replacing a running crosswalk.
- [ ] Saved definitions.
      Replaced by workflows in Phase 15: a definition was a workflow with one part.
- [ ] Workflows shared across a research group.
      To be revisited, since workflows are files on the user's machine and not on the account.
- [ ] Windows and Linux installers.
- [ ] A short guide written for someone who has never used a terminal.

### Phase 12: Paid product

- [ ] Public sign-up.
- [ ] Credits, so a user never needs an AI key.
- [ ] Billing and usage limits.
- [ ] What a user pays for keeping more than three custom tools on the account.
- [ ] Stata `.do` target for models.
- [ ] R target.
- [ ] A privacy page that states exactly what leaves the user's machine.

## Later

- A desktop app that starts the command for users who will not open a terminal.
- More audit options, such as two judges that must agree.
- A public library of plans for common datasets.
  It would be an opt-in publish, since plans are otherwise kept only on the user's machine.
- Re-running a plan when a source file changes.
- Outside research, such as looking up a company's subsidiaries in public filings.
  Not planned, since it breaks "no scraping or crawling" and few users need it; see open decision 18.
- Labeled sample pairs: before the AI step, a person answers yes or no on a few seeded pairs from their own files, and the writing model uses those answers with the note to write the matcher's instructions.
  Planned, not built: it needs its own approved plan, and until then no labeled pair shapes a match.
- An other-names list step for names that cleaning and fuzzy matching cannot reach: renames, tickers, brands, acronyms, and subsidiaries, taken from public lists such as GLEIF and RxNorm.

## Open decisions

These are my recommendations.
Each one is written into the spec as if decided, and should be confirmed or changed before the phase it belongs to.

1. **The AI key is handed to the user's CLI for a run.**
   You asked for keys on the account.
   I chose to send the key to the linked CLI rather than route every AI call through the server, so cell values never pass through Crosswalk.
   The cost is that a key leaves the server, to a machine the same user already linked.
2. **Chat uses the user's own Anthropic key.**
   Until credits exist, a user with no Anthropic key can draw but cannot chat.
   Changed on 2026-12-04: from Phase 14 the chat can also run on the user's AI plan; see decision 26.
3. **The formula language is small on purpose.**
   Arithmetic, comparisons, `if`, text and date functions.
   Anything it cannot express becomes a template request, not a bigger language.
4. **Template requests are only recorded.**
   Nothing reviews them automatically; I read them and decide what to build.
   From Phase 15 the chat also offers to make a custom tool for the request.
5. **The old commands are removed.**
   `login`, `link`, and `status` go away in Phase 4, since one command does everything.
6. **Linking Google to an email account.**
   Settled in Phase 11: the hosted site confirms an email account's address before it can log in, and Google is linked only to an account whose address is confirmed.
   So someone who signs up with another person's address cannot wait for them to arrive through Google.
7. **PGlite on the laptop.**
   It allows one server process at a time, which is fine until deployment.
8. **Python is the only script language until Phase 12.**
9. **Credits route values through our server.**
   That is the one case where values pass through Crosswalk, and it needs its own privacy terms first.
10. **The server keeps a live session for 5 minutes after its command disconnects.**
    You asked for whatever is usual when a command line tool uses a website as its front end.
    I chose to keep the session in memory only, for a short window so a network blip or a laptop sleeping does not end it, and to write nothing about a canvas to the database or logs.
11. **v2's name match is rules only.**
    Confirmed by you.
    Names are cleaned as the name match settings say and paired when they come out equal, and the user chooses how the identifiers combine with the name, with measured counts for each choice; the default is that the name must agree and no identifier may disagree, with the most agreeing identifiers breaking ties.
    The AI choosing among close candidates, using the same identifiers, and its accuracy audit stay in Phase 8.
12. **Classify is shown but switched off in v2.**
    Confirmed by you.
    It appears in the toolbar, says it comes with AI steps in v3, and is switched on in Phase 8, so the AI client, the key handed to the CLI, the model registry, the outbound gate, and the consent on the estimate screen stay there.
13. **Canvases saved with the old Plan shape are converted once.**
    Confirmed by you.
    A saved Plan's main dataset becomes a card whose matches and output columns turn into Bring over steps and one output card, and its row rules become Keep steps.
    The old file is kept beside the new one until the user saves a change.
14. **A derived card starts after one step of its source.**
    Confirmed by you.
    A derived card is made from its source as it stood when it was made, so a later step on the source does not flow into it.
    This lets a count be brought back onto the card it counts without the two depending on each other.
15. **Keeping every partner: a new card or the card grown in place.**
    Decided by you.
    The Bring over dialog asks each time whether to make a new card beside the card with one row per pair, or to grow the card in place to one row per pair, with measured counts and a small picture for each.
    Growing in place warns that later steps and outputs built on that card will count one row per pair.
16. **The order of a file's rows is set on its output card.**
    Confirmed by you.
    No tool sorts, so sorting is a setting of each output file, and a card keeps its rows in the order its steps leave them.
17. **Tool shortcuts replace the old column keys.**
    Confirmed by you.
    `A` used to add a focused column to the output and `M` to match it, and `A` is now Stack.
    With a column row focused, Enter applies the active tool, so `A` and `M` no longer act on a row.
18. **No outside research.**
    Under discussion with you.
    Crosswalk only uses files the user brings, and no step fetches from the web.
    Lists found elsewhere, such as subsidiaries from SEC filings, come in as a card like any other file.
19. **No human in the loop, but examples to see.**
    Decided by you.
    There is still no review queue or approval column, and no cell is edited by hand.
    The user can always ask to see a chosen number of examples of a judgment, which never changes the output.
20. **Missing is never zero.**
    Decided by you.
    Counting partners leaves a row with no partner blank, so a row outside another file's coverage is never counted as 0.
21. **A later column from the same card joins the existing Bring over.**
    Decided by you.
    Putting a further column of a card on a file joins the one accepted Bring over from that card on the file's card, without the dialog, when its name is on no card it would reach and the Bring over does not count partners.
    Where the several-partners question should be answered once, on the link, and a match set in the dialog saved as a link, are the next parts, not built yet.
22. **No labeled pairs shape a match, for now.**
    Decided by you.
    The note is the only thing a person writes that shapes the AI matcher, and Claude Opus 5.5 turns it into the matcher's instructions when the person asks.
    Labeled sample pairs are a later roadmap item, built only once you approve its plan.
23. **Code an AI wrote is run, but only code written once.**
    Decided by you on 2026-12-04.
    A custom tool is real Python the tool builder writes against a fixed contract, with tests, saved under a version.
    The rule "no AI-written code is ever run" becomes "no code is written at run time", and built-in templates are unchanged.
24. **A check and a closed-off process, not an antivirus.**
    You asked for an open source antivirus so a tool can never be malware.
    I chose a parsed-code check against a short list of allowed imports, and a separate process with no network and no file access, because an antivirus only recognises malware it has seen before and would pass any newly written tool.
    Your other safeguards are in as you described them: code in explained sections one click away, and terms to agree to for a tool Crosswalk did not make.
25. **They are called custom tools, not plugins.**
    You wondered about "plugins".
    I kept "custom tool" because the toolbar already holds tools, and a non-programmer needs no new word; the place to find them is the marketplace.
26. **An AI plan is used through MCP, and through ChatGPT plan sign-in.**
    Decided by you on 2026-12-04, after the terms were read.
    You asked for a way to use a Claude Code or Codex account instead of an API key, for the tool builder and the chat.
    Anthropic does not allow a product to start Claude Code on a user's plan, and OpenAI does not say a product may start Codex on one.
    So the user adds Crosswalk to their own assistant as an MCP server, local for Claude Code, Codex, and the Claude desktop app, and remote for the chat apps.
    You also chose to build OpenAI's ChatGPT plan sign-in in the same phase; it waits on a licence for the repository and OpenAI's answer to the interest form.
27. **The user decides what the tool builder sees.**
    Decided by you on 2026-12-04.
    The default is made-up rows; the user may give it their own rows, asked column by column and never from a confidential column.
28. **Tools are kept on the computer and copied to the account, and three are free.**
    You left the choice to me, between our cloud and a folder on the computer.
    I chose both: `~/.crosswalk/tools/` is the source of truth so tools work offline, and the account keeps a copy so the toolbar follows the user.
    The three free tools are counted from the start, and nothing is charged until Phase 12.
29. **Five kinds, and no custom match kinds yet.**
    You chose every kind for the first version, and suggested grouping the built-in tools into buckets with a template each.
    The kinds are those buckets.
    How rows pair in a Link or a Bring over is left out, since a match must also write decisions and evidence.
30. **The site moves to Cloudflare Workers, D1, and Durable Objects.**
    You said to choose anything, at about $5 a month, with a paid Workers plan in hand.
    I chose Workers because they have no cold start and still scale to zero, D1 over Postgres because the database is a few small tables, and Durable Objects for live sessions, which the spec already named.
    Next.js as a static export, React Flow, Hono, Drizzle, Better Auth, and the Python command stay.
31. **Custom tools come before v4.**
    You did not say when.
    I placed Phases 13 to 16 after Phase 8, with Phase 13 able to start now, because a custom tool can cover a reshaping or summary job before its built-in template exists.
32. **Workflows replace saved definitions, and stay separate from custom tools.**
    Decided by you on 2026-12-04.
    A workflow is one or more steps of tools the user already has; its columns are asked for at every use, starting on the ones it was saved with.
    Workflows live in a list of their own, not in the toolbar.
33. **Workflows are not in the marketplace yet.**
    You did not say.
    I kept them as files on the computer, shared by sending them, because a workflow carries column names and the account stores none.
    Publishing one, with its column names replaced by roles, can be added to the marketplace later.
34. **The builder checks what exists before it builds.**
    Decided by you on 2026-12-04.
    The builder works in phases held in code, and the second phase offers a workflow when the request is already possible.
    I added that the plan checks, not the model, decide whether the proposed steps work.
35. **The remote MCP server passes names and profiles through the hosted site.**
    A chat app in a browser cannot reach a program on the user's computer, so its tool calls go through Crosswalk's server to the running command.
    That is what the server-side chat already sees, and nothing is stored, but it is one more thing passing through, so it should be confirmed.
36. **A link's second pair is arms on one link, one pair at most.**
    You asked on 2026-12-07 for a way to pair by an ID and a year, and suggested dragging a third and fourth arm from the link's number.
    The normalized ID already had a second pair for collisions, so I extended it to exact matches and to the Bring over dialog, and drew it as the arms you described, with no change to saved canvases.
    I chose three things you did not say: a link takes one second pair, not several; an arm dropped on a column whose name the other card also has draws the other arm for you; and name matches and time-aware links take no arms.
    A third pair, such as ID, year, and quarter, still needs a Formula column that joins two of them.
37. **How Phase 13 was built, where the spec left it open.**
    Decided by me on 2026-12-08, while building it; say if you want any changed.
    The command's answers and reports stay ordinary requests, and only the server's commands to it, and the signals to an open tab, go down the sockets, which changes the least.
    An account's live sessions are listed by a second Durable Object per account, since one object per session cannot say which others exist; nothing is written to storage for it.
    A session's object stays in memory while a socket is open to it, which is what keeps the session, so it is not put to sleep between messages.
    The API's tests run in Node on the same session code held in memory, and one test runs the real Worker in the local Workers runtime, because the Workers test runner does not yet work with this repository's version of Vitest.
    The Offline page keeps server-sent events, since the command's own server is Python's standard library.
    Better Auth needs the Worker's `nodejs_compat` flag.
    The Deploy workflow does nothing until the repository variable `CLOUDFLARE_DEPLOY` is `true`, so a merge cannot put an empty site in place of the real one.
    The Terraform files stay until they have removed what is on Azure.
