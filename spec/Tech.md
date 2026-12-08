# Tech

## Guiding choices

- Crosswalk is its own project.
  Its stack was chosen to match the one I already know from nilaygautam.com, and it depends on nothing in that site.
- It is a hosted web app with accounts, plus a command line tool on the user's machine.
  Until the deployment phase, the whole thing runs on one laptop, started with one command.
  The command also has an Offline mode that needs neither the account nor the hosted site (see "Offline mode" under The CLI).
- Local-first.
  The command is the source of truth for a canvas and saves it in the data folder.
  The server only relays a live session, from memory, and keeps nothing about a canvas.
- Favor quality, simplicity, robustness, and long term maintainability over development speed.
- Nothing runs 24/7, and nothing makes the user wait for it to wake.
  Every server-side workload scales to zero, on a platform that starts in milliseconds, so there is no cold start.
- Each choice in the stack is made for what the product needs, not for what I already know.
- Each side uses the language its ecosystem is best at: TypeScript for the web, Python for the CLI and the data work.
- Deterministic by construction.
  Tested templates do the work, and no code is ever written at run time.
  A custom tool's code is written once by the tool builder, checked, tested, and saved under a version (see "Custom tools" under Templates).

## System overview

```
 Browser                       Crosswalk server                 User's machine
 ---------------------         ----------------------           ---------------------------
 Canvas  <-- one Plan -->      Accounts, linked computers       crosswalk CLI (stays running)
 Chat                          Live session, in memory only     - saves crosswalk/<canvas>/
 Toolbar, output pane          AI planning and suggestions      - reads headers and profiles
 Estimate and consent          AI keys, encrypted               - compiles the Plan with templates
                                                                - runs the script in its own Python
                                                                - calls AI providers directly
                                                                - files stay here; only approved AI values leave
        <-- schema cards, canvas state, changes and acks, run requests, status, results -->
```

There are three parts, when working Online. Offline uses only the web app's static AI-free build and the CLI, which serves it on this computer (see "Offline mode" under The CLI).

1. **Web app.**
   The canvas with its toolbar, the chat, the output pane, and the account pages: sign in, AI keys, and linked computers.
   It has no list of saved work.
2. **Server.**
   Stores accounts, linked computers, the user's AI keys, copies of the user's custom tools, and the marketplace of published tools.
   Holds a live session in memory, passes changes between the browser and the command, and talks to the AI models that help build a Plan.
   It writes nothing about a canvas.
3. **CLI.**
   One long-running command on the user's machine, in the folder with the datasets.
   It is the only part that ever opens a file, the only part that runs anything, and the only part that saves a canvas.

## Stack

| Layer                 | Choice                                                                                                 |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| Web language          | TypeScript (strict)                                                                                    |
| Web framework         | Next.js (App Router, React 19), built as a static export                                               |
| Canvas                | React Flow (`@xyflow/react`)                                                                           |
| Client state          | Zustand, holding the Plan                                                                              |
| Styling               | Tailwind CSS v4, with the tokens recorded in `apps/web/DESIGN.md`                                      |
| API                   | Hono on Cloudflare Workers, with the static web build served from the same Worker as static assets     |
| Validation            | Zod, with the Plan schema exported as JSON Schema for the CLI                                          |
| Database              | Cloudflare D1 (SQLite) with Drizzle, the same on a laptop through the local Workers runtime            |
| File storage          | Cloudflare R2, for custom tool packages only                                                           |
| Auth                  | Better Auth: email and password, Google sign-in, and the device authorization flow for linking the CLI |
| Live updates          | One Durable Object per live session, with a WebSocket to the open canvas and one to the running CLI    |
| Planning models       | Claude through the Anthropic API, a ChatGPT plan, or the user's own assistant through MCP              |
| Custom tool isolation | A separate, closed-off Python process for each custom tool's code                                      |
| CLI language          | Python 3.12 or newer                                                                                   |
| CLI distribution      | `uv`, installed by a one-line installer; every start looks for a newer release                         |
| Data runtime          | Polars and DuckDB, with pandas where a format reader needs it                                          |
| File formats          | CSV, TSV, XLSX, XLS, Parquet, Stata `.dta`                                                             |
| Name matching         | RapidFuzz for candidate retrieval                                                                      |
| Statistics and charts | statsmodels, pyfixest, matplotlib                                                                      |
| Package manager       | pnpm for the web, uv for Python                                                                        |
| Lint and format       | Biome for TypeScript, Ruff for Python                                                                  |
| Unit tests            | Vitest for TypeScript, pytest for Python                                                               |
| E2E tests             | Playwright driving the real server, a real browser, and the real CLI                                   |
| Hosting               | Cloudflare Workers, on the paid plan I already have. See Hosting.                                      |
| CI/CD                 | GitHub Actions                                                                                         |

The API, database, live updates, and hosting rows are what the code in the repository runs on, since the Roadmap's Phase 13.
The hosted site itself is moved to it once, by hand, as `infra/README.md` says; until then it still runs the last Node build on Azure.
The web app did not change: Next.js built as a static export was never the cause of the wait.

### Database

- The schema and queries are written once, for SQLite, with Drizzle, and the database is Cloudflare D1.
  The database is small and simple, a handful of tables read by key, so it does not need Postgres, and D1 has no server to wake.
- On a laptop the same Worker runs in the local Workers runtime that `wrangler` brings, with D1 as a file in a local folder.
  There is no Docker and no database to install.
- Migrations are applied by the deploy, before the new code goes live, never when the server starts.
- It holds only users, sign-in sessions, linked computers, sealed AI keys, the user's toolbar arrangement, the list of their custom tools, and the marketplace's listings, and later credits and their usage.
  A custom tool's files are kept in R2 under the hash of their contents, and the database holds the hash.
  Nothing about a canvas is ever written to either.
- There is one migration to start from, `apps/api/drizzle/0000_accounts.sql`, written for SQLite.
  The Postgres migrations before it are gone: what they changed in the accounts is already in the accounts that are copied.
- The move copies the accounts, linked computers, and sealed keys across once, with `pnpm copy-accounts`, which reads the Azure Postgres and writes SQL that D1 loads, and carries the secret that seals the keys with them.
  A time is kept as whole milliseconds and a yes or no as 1 or 0.
- The API's tests open the same tables in memory, in Node's own SQLite, from the same migration files.

### Accounts

- Email and password works with no outside service.
- Email is sent through Resend, from `noreply@crosswalk.nilaygautam.com`, when `CROSSWALK_RESEND_API_KEY` and `CROSSWALK_EMAIL_FROM` are set.
  A hosted server refuses to start without them.
  Without them, on a laptop, each email is printed to the server's console instead, so its link can still be opened.
- Email verification is on only where email really leaves the server.
  Then a new email account cannot log in until its address is confirmed: sign up sends a link, and opening it confirms the address and signs the person in, on the page they were going to, such as the device page the command opened.
  Logging in before that is refused with a plain message and an offer to send the link again.
  `GET /api/config` says whether verification is on, so the web app shows the right words.
  On a laptop a new account is signed in right away, as before.
- Accounts made before verification existed were marked confirmed by a migration, since none of them was ever asked to confirm.
- A confirmation link works for one day.
- A forgotten password is reset by email: "Forgot your password?" on the log in page asks for the address and answers the same whether or not it has an account.
  The emailed link opens `/reset-password/` to choose a new password, works once and for one hour, signs out every browser and linked computer, and ends on the log in page.
  A reset also confirms an address that was not confirmed yet, since the link reached it.
  Without email, `pnpm reset-password` sets a new password from the terminal, through `wrangler`, on the laptop's database or with `--remote` on the site's.
- Signing up again with an address that has an account answers the same as a new sign up, and emails the owner that they already have an account.
- Google sign-in is switched on by setting a Google OAuth client ID and secret.
  Without them the Google button is not shown.
- An account signed up by email and the same email signing in through Google are one account, once the email account's address is confirmed.
- An account exists only for signing in, linked computers, the user's AI keys, their toolbar arrangement and custom tools, and later bought credits and their usage.
- It holds no projects, canvases, datasets, profiles, Plans, chat history, or run records, and there is no project list page.
- Signing in on the website with no command running shows the account, with its AI keys and linked computers, and says to open a terminal in a data folder and run `crosswalk`.

### AI keys

- A user adds one key per AI provider in their account settings.
  Providers supported first: Anthropic, OpenAI, and OpenRouter.
- Keys are encrypted at rest with a key that is not stored in the database.
  The sealing key is a Worker secret, `CROSSWALK_AI_KEY_SECRET`, and on a laptop a file in the server's data folder; each sealed key is bound to its user and provider.
- Keys are sealed and opened with AES-256-GCM through Web Crypto.
  A sealed key is the IV, the tag, and the body, each base64url, joined by dots, which is the form the Node server wrote, so a key sealed on Azure opens on the Worker with the same secret.
  A test opens a key that Node's own crypto sealed, and Node's crypto opens one the Worker sealed.
- A key is never sent to a browser after it is saved, and never logged.
  The AI keys page shows only the provider, the last four characters, and when it was added.
- An Anthropic key that belongs to the whole organization rather than one workspace is kept with the ID of the workspace to use.
  The ID is not a secret, so the page shows it, and every call made with the key sends it in the `anthropic-workspace-id` header.
- A key is trimmed and checked for its form before it is kept.
  An Anthropic key is also checked with the cheapest call the API has, listing one model, and refused in a plain sentence if Anthropic rejects it.
  An OpenRouter key is checked by reading its own details, `GET https://openrouter.ai/api/v1/key`, which spends no credits, and refused in a plain sentence if OpenRouter rejects it.
  The check follows no redirect, and `CROSSWALK_OPENROUTER_KEY_URL`, the stand-in for tests, is taken only as an http address on the same machine, since every saved key is sent to it.
  An OpenAI key is checked on first use.
- A migration deleted the TypeSafe keys saved before OpenRouter replaced TypeSafe, since nothing calls TypeSafe any more.
- Keys are managed only from a browser; the linked CLI is refused.
- For a run, the server hands the needed key to the user's own linked CLI over its authenticated connection.
  The CLI holds it in memory for that run and never writes it to disk.
- When the browser starts a run whose plan has AI steps, the server unseals the user's keys for exactly the providers those steps and their audits' judges use and puts them on that one `run` command as `aiKeys: { anthropic?: { apiKey, workspaceId }, openrouter?: { apiKey } }`.
  The contract takes `aiKeys` on the run command only: any other command, and the browser's request to start a run, loses it.
- The server keeps no copy: the run it holds for the canvas has the plan and never the keys, nothing logs them, and no command is ever sent again.
  Every run, a resumed one too, unseals the keys afresh, so a key replaced or removed since the last run is never used.
- A run whose AI step uses a provider with no key is refused with a sentence naming the key to add, and so is a step whose model the registry does not offer.
  An estimate calls no provider and is handed no key.
- The command takes the keys off the run command before it keeps the command, so the command it reports, carries when it opens its session again, or resends never holds them.
  It holds them as `AiKeys` in the runtime, whose text, copies, and pickles never show a key, and lets them go when the run ends.
  A run that needs a key it was not handed fails and asks for it again.
- AI calls then go from the user's machine straight to the provider, so cell values never pass through Crosswalk's server.
- The model registry offers only models from providers the user has a key for, and a plan that needs AI cannot be confirmed until one is added.
  `GET /api/ai-models` gives the browser the registry cut down to those providers, and says nothing about the keys but which providers have one.
- Later, credits will let a user skip keys altogether.
  Credit calls are made through Crosswalk's server, which is the one case where values pass through it, and that needs its own privacy terms first.

## The Plan

The Plan is the single source of truth.
The canvas draws it, the chat edits it, and the CLI compiles it into a script.

A Plan is a JSON document validated by one Zod schema.
It records cards, the steps applied to each card in order, the cards made from other cards, and the output files.
There is no main dataset: what one row of a file is follows from the steps of the card it is made from.

| Part         | Holds                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Datasets     | Name, columns, types, profiles, and which columns are confidential.                                                                               |
| Cards        | Each starts from a dataset, or is a derived card made from one or more cards by a tool that changes what one row is, and holds its list of steps. |
| Steps        | An ordered list per card, where each step names one tool, its settings, and the columns it reads and writes, and maps to one template.            |
| Links        | Each says a column on one card and a column on another identify the same thing, with a number, a colour, a match kind, and a nuance note.         |
| Output files | An ordered list, each with a file name, a format, the one card its rows come from, its columns in order, and the order of its rows.               |
| Analysis     | Optional tables, models, and charts made from a card, in later phases.                                                                            |
| Run choices  | The audit, the models, and which columns each AI step may send.                                                                                   |

- Every card, step, link, and output file has a status, `proposed` or `confirmed`, and records who created it: the user or the AI.
- A derived card names the card it comes from and the step of that card it starts after, so later steps on the source do not flow into it and no card can depend on itself.
- A step that replaces a column, such as Clean, keeps the old column on the card marked as going away.
  Later steps and output files leave it out, and restoring it is a setting on that step.
- The Plan is language-neutral.
  It says what each file is, never how to build it in a particular language.
- One canvas has exactly one Plan, and the Plan can name several output files.
- What a Plan means, step by step, is written down in `packages/contract/PLAN.md`.

### Tools and templates

Each tool on the toolbar writes one kind of Plan part, and each kind of step is carried out by one template family.

| Tool              | Writes                                                           | Template                                                               |
| ----------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Move              | Card positions, kept in `canvas.json`, not in the Plan           | None                                                                   |
| Link              | A link                                                           | Match: measured for evidence, and reused by Bring over                 |
| Bring over        | A step on the card that receives the columns, or a derived card  | Enrich: bring columns across, paired by a Match template               |
| Clean             | A step on the card, adding the cleaned column beside the old one | Clean                                                                  |
| Split             | A derived card                                                   | Reshape: one row per value of a multi-value cell                       |
| Stack             | A derived card from two or more cards                            | Reshape: stack cards with the same columns                             |
| Keep              | A step on the card                                               | Rows: keep rows where a rule holds, or keep rows found in another card |
| Formula           | A step on the card, adding a computed column                     | Formula evaluator                                                      |
| Count             | A derived card                                                   | Summarize                                                              |
| Spread over years | A derived card                                                   | Reshape: one row per year between two dates                            |
| Dedupe            | A step on the card                                               | Rows: remove duplicates                                                |
| Sample            | A step on the card                                               | Rows: seeded sample                                                    |
| Classify          | A step on the card, adding the category                          | Enrich: classify each row into fixed categories with AI                |
| Extract           | A step on the card, adding the field found in each row           | Enrich: extract a field with AI                                        |
| Confidential      | A confidential mark on a dataset's column or on a card           | None: enforced by the outbound gate                                    |
| Output            | An output file, or a column added to one                         | Write                                                                  |

### How the canvas shows it

- A **card** shows its dataset as it stands after its steps, with its list of steps, each of which can be undone or removed.
- A **derived card** sits beside its source, joined to it by a thin derivation line.
- A **changed column** sits beside the column it replaces.
  The old name is struck through in grey and the new column wears a "New" tag, in a final form set in the design pass, and one click restores the old one.
- A **link** is a match line between two cards, always drawn, in its own colour with its number.
  A column brought over through it wears its number and colour.
- A link's **second pair** is a column on each card that must agree as well as its keys, kept on the link's rule as `confirmWith`, for an exact link and a normalized ID only, at most one per link.
  It is drawn as two thinner arms from the link's number to the two columns' squares, which wear the link's colour, and the line's label names both pairs.
  Dragging from the number to a column of either card drops an arm there (`dropArm` in `apps/web/src/lib/second-pair.ts`): it moves that card's arm when the link has a pair; otherwise it makes the pair with the other card's column of the same name, read from the names alone, or with the arm the canvas is holding for the other card; otherwise the canvas holds the arm, dashed and unsaved, until the other is dropped.
  A drop that makes or changes the pair opens the link's panel, and a drop on the link's own key, on a third card, or for a name match or a time-aware link changes nothing and says why.
  The keyboard path is the tick box "The rows must also agree on a second pair of columns" in the link's panel, which the Bring over dialog also has for an exact match and a cleaned identifier by its own columns; it first offers the columns the two cards name alike.
  The second pair is compared as written for an exact match and cleaned as the keys are for a normalized ID, and a blank never agrees.
- Choosing a **name match**, for a link or a Bring over, opens the name match settings, asked in the order matching runs (see Name match settings in `Mission.md`).
  First "How far should matching go?": Same name only, Also after cleaning, Also close names, or Also ask an AI, each also doing the ones above it.
  Then only the chosen rungs' settings: which cleanings to apply (case, punctuation, legal suffixes, extra spaces) with the match evidence; for close names, "What kind of names are these?" (people, companies and organizations, drugs, places, or something else, filled in with Crosswalk's guess from the column names), "How are close names scored?" (a switch and a weight for each of Accents, Word order, Initials, Nicknames, and Typos), then "Match the closest name when it is at least [0.90] similar" and the measured count of rows it would match at that similarity; for an AI, "Which matcher?", with the cleaning folded under Advanced, since it still decides which rows reach the AI.
  A saved plan that fits no rung keeps running as saved, and the ladder shows the closest rung with a note and a button that makes the plan fit it.
  Pairing by the identifiers alone compares no names, so close names and an AI cannot be chosen with it.
  Then it asks which other identifiers in both cards confirm a match, and how the name and identifiers combine.
  Each way of combining shows measured counts of pairs found, rows with several partners, and rows with none.
  Folded under "More options": a card of pairs the person has already checked, under "Pairs you have already checked", with its column of names like each side's and an optional verdict column, with plain words saying these pairs are applied first and that a "never" pair stops a match; and where each row's match decision is kept: in the run's folder only, the default, or also as two columns on the card, the match source and the match reason, which can then go into an output file like any column.
- The Bring over dialog, lists "Through a link already drawn" first and chooses it with that link when it is the only link joining the two cards, it is accepted, and it runs on this page; with two or more links it lists that way first and chooses none, and otherwise it starts with no way chosen.
- Putting a column of another card on an output file appends it to the one accepted Bring over step from that card on the file's card, with no dialog, when that Bring over, a step or the one that made the file's card, does not count partners, runs on this page, and the column's name is not one that card has from where the Bring over runs, or that a card made from it after the Bring over has; otherwise the dialog opens.
- When a Bring over keeps every partner, its dialog asks whether to make a new card or grow the card in place, with measured counts and a small before-and-after picture for each, and a warning on growing in place that later steps and outputs will count one row per pair.
  Clicking a name match's line opens the same settings.
- A Bring over that counts partners writes a blank, never 0, for a row with no partner.
- **Classify** (I) and **Extract** (X) are the AI steps, beside Formula in the toolbar.
  Clicking a column with either in hand opens its panel on that card with the column chosen, and each further click on the card adds or takes out a column.
  The panel asks for the columns the AI reads, Classify's categories one a line with whether Unsure and Other are allowed, or Extract's field in the person's words and whether it is text, a number, or a date, the new column's name, the person's note, and where each row's confidence and reason are kept.
  It shows the fixed prompt as it will be sent, with the note at its end, which is how the person changes it.
  Extract refuses a confidential column in the panel, since its text cannot leave the machine.
- The **toolbar** switches the cursor between tools, each with a one-letter shortcut and a cursor that shows it.
  Move is the default, and Escape returns to it.
- The **output pane** is fixed beside the canvas and is not part of it, so output cards cannot be moved.
  It is empty until the user makes an output card, with the Output tool or the pane's "New file" control.
  On a narrow window it sits along the bottom and opens on request.
- An **output card** has the shape of a dataset card and reads clearly as output.
  It shows the file name and format, its columns in order, and in plain words what one row is, and never a preview of values.
- A `proposed` part is drawn dashed, with accept and reject.
- A line that would pass behind another card goes over it, so it never seems to touch a card it does not join.
- Every tool has a keyboard path: with a column row focused, pressing Enter applies the active tool to it, and a tool that needs a second column opens a list to choose it from.
- The chat is a panel at the left edge that folds away, or a bar above the output pane on a narrow window.
- An estimate or run is shown in the output pane in place of the output cards, covering every file, with its own buttons in the pane's foot.
- Each open canvas holds one WebSocket to its session, which says when the datasets or the Plan, the command's connection, or the latest run changed.
  The Offline page, served by the command, is told the same over a server-sent event stream.

### How the Plan is stored

- The command keeps the Plan, with a revision number, in the canvas's `canvas.json` in the data folder.
  A new canvas starts with the empty Plan at revision 0.
- While the command is connected, the server holds the session's Plan in memory and serves it to the browser.
- A save names the revision it was made on.
  The server passes it to the command, which writes `canvas.json` and answers with the new revision, and only then is the save confirmed to the browser.
  A save on an older revision is refused with 409 and the current Plan, so two windows never silently overwrite each other.
- While the command is not connected, nothing can be saved and the canvas is read-only.
- Each confirmed save tells the session's open canvases to read the Plan again, over the same socket that announces new datasets.
- The canvas holds the Plan in a Zustand store, shows a change at once, and saves after a short pause, one save at a time.
  When a save is refused, the canvas takes the current Plan and tells the user that their last change conflicted.
- The Plan refers to datasets by id.
  Removing a card leaves the parts that used it in place, and `planProblems` names each of them.
- Formulas are parsed in TypeScript by `packages/contract/src/formula.ts` as they are typed, and in Python by the runtime when they run.
  Both parsers are tested against `packages/contract/fixtures/formulas.json`.

Because the canvas is only a view of the Plan, no AI is needed to read it.
Using a tool writes a step, a derived card, a link, or an output file.
The chat changes the Plan through the same tools, and its changes arrive as proposed parts.
The same Plan always gives the same files, and the chat only ever adds proposals to it.

### Saved workflows

- A workflow is one or more confirmed parts of a plan, saved together: steps on a card, links, and derived cards, with a name, a description, who saved it, and a version number.
  It holds only parts made by tools, built-in or custom, and never code of its own; a custom tool it uses is named by id and version.
- Each column a workflow reads is a slot, with the role it plays, its type, and the name of the column it was saved with.
  Columns the workflow's own steps make are not slots.
- Using a workflow opens a dialog with one button per slot.
  A button starts filled with the saved column when the card in hand has a column of that name and type, and empty otherwise.
  Clicking a button and then a column on the canvas fills it, and the keyboard does the same through a list of columns.
  The workflow cannot be added until every slot is filled with a column of a type it accepts.
- Its parts are then added as proposed parts drawn dashed, like the chat's suggestions.
- A plan records the workflow and version each part came from, and the run record lists them.
- Workflows are saved on the user's machine, in `~/.crosswalk/workflows/`, and are shared by sending the file.
  A workflow carries column names, so it is not stored on the account and is not in the marketplace.
- They are listed in a panel of their own on the canvas, not in the toolbar.
  How the dialog and the list look is settled in a design pass.

## Templates

A template is a tested piece of the runtime that does one job.
Compiling a Plan means choosing templates and filling in their settings.
Each step of a card, each derived card, and each output file maps to one template, as the table under The Plan shows.
No AI takes part in compiling.

| Family    | Templates                                                                                                                                             |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read      | Read a file or a sheet, with the header row, rows to skip, and column types as settings.                                                              |
| Clean     | Trim and case, pad with zeros, strip punctuation or legal suffixes, standardize names, parse a date, take a year, rename.                             |
| Match     | Exact and normalized ID, each with an optional second pair of columns, name match, time-aware.                                                        |
| Enrich    | Bring columns across a match. Classify each row into fixed categories with AI. Extract a field with AI.                                               |
| Rows      | Keep rows where a rule holds, keep rows found in another card, top N, seeded sample, remove duplicates.                                               |
| Reshape   | One row per value of a multi-value cell, collapse back, wide to long and back, one row per year between two dates, stack files with the same columns. |
| Summarize | Group and count, sum, average, or count distinct. Counts by category spread across columns.                                                           |
| Analyze   | Coverage and summary tables, cross tabulations, regressions with fixed effects and clustered errors, windows before and after a date, charts.         |
| Write     | CSV, XLSX, `.dta`, and the run record.                                                                                                                |

### What an AI may set

- **Settings.**
  Each template declares its settings and their allowed values, and anything outside them is refused.
- **Formulas.**
  A computed column is a formula in a small expression language: arithmetic, comparisons, `if`, text and date functions, and references to columns.
  A formula is parsed into a syntax tree and evaluated by the runtime.
  It is never executed as code, and it cannot open a file, reach the network, or loop.
- **Prompts.**
  An AI matching or classifying template has a fixed prompt with marked places for the user's nuance note and for instructions the planning model writes.
  The prompt text is part of the Plan, shown to the user, and part of the cache key.
  For an AI name match the instructions the planning model writes are written by Claude Opus 5.5 from the link's note, on the user's request and for one matcher, as the AI matcher section says.

### When no template fits

- The chat says what it cannot do and why, proposes the nearest thing it can, and offers to make a custom tool for the rest.
- The request is recorded, with the Plan around it, as a template request.
  It is kept locally in the canvas folder, for example as a list in `canvas.json` or a file beside it, and nothing about it goes to the server.
- New built-in templates ship in a release of the runtime, with tests.
  Nothing is ever patched in at run time: a custom tool is installed before a plan can use it, and a plan names the exact version.

### Custom tools

A custom tool is a template the user owns, written by the tool builder (see "The tool builder" under Where AI is used).
It is the one place where code an AI wrote is run, so everything about it is fixed in advance: its shape, what it may import, how it is checked, and where it runs.

**The package.**
A custom tool is a folder:

```
<tool id>/<version>/
  tool.json    name, description, mark, key, kind, version, author, the builder and model that wrote it,
               the columns or cards the user clicks (by role and type), the settings and their allowed values,
               the columns it adds, the contract version, and the SHA-256 of every other file
  tool.py      the code, in named sections
  notes.json   a plain explanation of each section, written for someone who does not program
  tests/       cases: small input tables, settings, and the expected output
```

- The settings are declared as a small JSON Schema, and the web app draws the tool's form from it, so a custom tool brings no code to the browser.
- The columns a tool adds are declared in `tool.json`, by name pattern and type, so the canvas shows them without running anything.
  The check below proves on the tests that the code's output matches what is declared.
- A test made from the user's own rows is marked private.
  It stays on the computer and is left out of the account's copy and of anything published.

**Kinds.**
Each kind is a contract and a starter template the builder begins from, grouped the way the built-in tools are.

| Kind            | Like                  | Takes                        | Gives back                                                   |
| --------------- | --------------------- | ---------------------------- | ------------------------------------------------------------ |
| Column          | Clean, Formula        | The chosen columns of a card | New columns, with the same rows in the same order            |
| Rows            | Keep, Dedupe, Sample  | A card                       | Which rows to keep, and nothing else                         |
| New card        | Split, Count, Stack   | One or more cards            | A derived card, and a sentence saying what one row is        |
| AI for each row | Classify, Extract     | The chosen columns of a card | The text to ask about each row, and how to read the answer   |
| Analysis        | The Analyze templates | A card                       | Tables or charts, written beside the output files in the run |

- The code is one pure function per kind: tables and settings in, tables out, as Polars frames.
- A tool of the AI kind never calls a model.
  It builds the question and reads the answer, and the runtime's own AI client makes every call, so consent, the outbound gate, the estimate, the cache, and the audit are the built-in ones.
- A tool that needs chance takes its seed from the runtime, so the same plan gives the same files.
- No kind changes how rows pair.
  A custom match kind would have to write match decisions and evidence, and is left for later.

**The check.**
The checker is part of the runtime, plain Python with no AI in it, and the same checker runs when a tool is built, when it is installed, and before it is published.

- `tool.json` is valid for its kind and contract version, and every file's hash matches.
  A tool whose files were changed by hand fails here and does not run; the way to change a tool is to ask the builder.
- The code is parsed, never run, and refused if it imports anything outside the kind's allowed list (Polars, the standard library's text, number, and date modules, RapidFuzz, and for Analysis the statistics and chart libraries), or uses `eval`, `exec`, `compile`, `__import__`, `open`, attribute tricks that reach them, or anything that starts a process, opens a file, or reaches the network.
- Every top-level block of the code sits in a named section, and every section has an explanation in `notes.json`.
- The tests pass, the output matches the declared columns, running twice gives the same answer, and a Column tool returns the rows it was given.

An antivirus scanner is not part of the check.
A scanner recognises known malicious files, and a tool is new code no scanner has seen, so it would pass every tool and promise a safety it does not give.
The allowed list and the closed-off process below are what stop a tool from doing harm.

**Where it runs.**
A custom tool's code never runs inside the command's own process.

- The runtime starts a separate Python process for it, hands it tables as Arrow data over a pipe, and takes tables back the same way.
- That process has no network, can read and write nothing but its own temporary folder, is given none of the command's environment, AI keys, or tokens, and is stopped at a time and memory limit.
- The walls are layered, and none is trusted alone: the parsed-code check, a Python audit hook in the child that refuses file, network, and process events, and the operating system's own sandbox where there is one (Landlock and seccomp on Linux, the sandbox profile on macOS).
- This applies to every custom tool, the user's own included, since the user did not write the code either.

**In a Plan.**

- A step or derived card made by a custom tool names the tool's id, version, and package hash, with its settings and the columns playing each role.
- The compiled script calls the tool through the closed-off process, and the step's cache key includes the package hash.
- The run record lists every custom tool used, with its version, hash, and author.
- The chat can propose a step that uses a custom tool the user has, as a proposed part like any other.

**Where tools are kept.**

- On the computer, in `~/.crosswalk/tools/`, which is the source of truth and works offline.
- On the account, as a copy, so a newly linked computer gets the same toolbar.
  The command syncs when it starts Online: the newer version wins, and no version is ever deleted by a sync.
- In the canvas folder, `crosswalk/<canvas name>/tools/`, as a copy of each version that canvas's plan uses.
  A canvas opened on a computer without the tool offers to add it from there, after the check.
- The account counts the tools a user made and keeps there.
  The first three are free, and what more costs is decided with the paid product; nothing is charged or refused before then.

**The marketplace.**

- Publishing sends the package, without private tests and without the conversation that built it, to the server, which runs the check again and lists it.
  The check is plain Python, so the server runs it in a Python Worker; the check that protects a user is still the one their own command runs when it adds the tool.
- A listing has the description, kind, author's display name, version, the test results, the number of times it was added, and a "Made by Crosswalk" mark for ours.
- See the code splits the page 40 to 60: the marketplace stays on the left, and the right shows the package with one tab per file, each section beside its explanation.
- Adding a tool that Crosswalk did not make asks the user to agree, once per tool, that they use it at their own risk.
- A tool is added at one version and stays there; an update is offered and never applied by itself.
- A listing can be reported, and I can take one down.
  Taking it down stops new adds and tells those who added it; it does not reach into their computers.
- Everything in the marketplace is free in the first version.

**The toolbar.**

- The toolbar's order, the hidden tools, each custom tool's key, and where the toolbar is docked (any edge, or floating) are one small document, kept on the account and in `~/.crosswalk/toolbar.json` for Offline.
- The built-in letters stay reserved; a custom tool gets a free letter or a two-key shortcut, and is always reachable with Tab and the arrow keys.
- Marks come from one set drawn in Crosswalk's style and recorded in `apps/web/DESIGN.md`; the builder offers a few and the user picks. No image is generated.

### Determinism

- The same Plan and the same runtime version always compile to the same script, byte for byte.
- A deterministic step always gives the same output for the same input.
- An AI step gives the same output on a second run because its answers are cached.
  The cache key covers the model, the prompt text, the template version, and the row.

## Where AI is used, and where it is not

| Job                                                  | How it is done                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Turn the canvas into a Plan                          | No AI. The canvas is the Plan.                                                                     |
| Tag column roles, suggest a match as a line is drawn | Small fast model, one short structured call.                                                       |
| Choose how Bring over pairs rows                     | No AI. The dialog recommends no pairing, and a single accepted link is only the way already drawn. |
| Understand a typed request and propose Plan parts    | Large model with tool calls that edit the Plan.                                                    |
| Write a formula or a prompt                          | Large model. The user reads it before confirming.                                                  |
| Build a custom tool                                  | Large model, ahead of time, through the tool builder. The check and the tests have no AI in them.  |
| Run a custom tool                                    | No AI, unless the tool is of the AI kind, and then the runtime's own AI client makes the calls.    |
| Compile the Plan into a script                       | No AI. Templates and settings.                                                                     |
| Match or classify rows at run time                   | A model from a provider the user has a key for, called from the CLI.                               |
| Judge a sample of matches in an accuracy audit       | A second model, different from the matcher, called from the CLI.                                   |
| Draw the audit sample and score it                   | No AI. Seeded sampling and arithmetic.                                                             |
| Estimate time and cost                               | No AI. Counted locally by the CLI.                                                                 |
| Choose the run-time model                            | No AI. A rule over the model registry, which the user can override.                                |

Model names are configuration, not code.
The planning models in the first two AI rows are paid for with the user's own Anthropic key until credits exist.

### The planning chat

- The chat runs on the server with the user's Anthropic key and the model `claude-opus-5-5`.
  On a refusal, the API's server-side fallback retries the request on a model chosen for the refusal's category.
- Each message is sent with the session's Plan, which is the one the command last saved, its revision, and up to 40 earlier turns of the chat history the command saved.
  A message on a revision that is no longer the saved one is refused, so the model always works on the saved Plan.
- The model sees the datasets as names, column names, types, and profiles, and the Plan as JSON.
  It never sees a cell value, because the server never has one.
  A confidential dataset is shown to it the same way, since confidential governs cell values, not names or profiles.
- It changes the Plan only through tools that mirror the toolbar: `add_link`, `add_step` (Bring over, Clean, Keep, Formula, Classify, Extract, Dedupe, or Sample on a card), `add_derived_card` (Split, Count, Spread over years, or Stack), `mark_confidential`, `add_output_file`, `add_output_column`, `set_output_file` for a file's name and format, and `withdraw` for its own proposals.
  Every part it adds is `proposed`, it cannot change or remove a part the user confirmed, and its formulas pass the same checks as the canvas's.
  `set_output_file` only proposes a name and format, held on that output file as `proposedFile`; the file keeps the user's until they accept it.
  A Bring over it proposes states its pairing and what to do with several matches, like any other setting, and the user sees both before accepting; it is a proposal, not a recommendation made inside the dialog.
  `mark_confidential` can only add a mark, never remove one.
  When a request is ambiguous it asks a question in its reply instead of guessing.
- The reply streams to the browser as server-sent events: the text as it is written, the Plan after each change, and a final result or a plain sentence about what went wrong.
  Closing the reply, or pressing Stop, ends the model call.
- The chat never saves the Plan.
  When a reply ends, the server itself sends the finished turn to the command, which saves it in the chat history in `canvas.json`, so a closed tab never loses a turn.
  The server stores none of it.
- The canvas merges the result into the Plan as it is now: parts with new ids are added, parts it withdrew are removed while still proposed, and a new link on two columns a link already joins is left out.
  A proposed file name is taken only while the user has not accepted or rejected the one there was when the message was sent, and a proposed step on a card or column the user has since removed is left out.

### The chat test bench

- `apps/api/bench` measures the planning chat on cases: made-up CSVs, a request in plain words, and its known answer, which is the parts to propose with their settings, what to ask, and the output rows.
- Every turn gets five measures: valid, right tool and settings, asked when needed, right final rows once every proposal is accepted, and how many parts nobody asked for.
- A scripted replay of each case's recorded turns runs with the API's tests on every pull request, through the real chat tools and plan checks, the canvas's merge and Accept, and the local runner, with no model.
- A separate live runner sends the cases to the real model on the researcher's key.
  It needs a dollar cap of at most $5, sends no request whose ceiling would pass it, and records tokens and dollars per case.
  A request's ceiling is Anthropic's count of its prompt tokens at twice the input rate plus the whole reply allowance; the count is an estimate, so a count far enough low can pass the cap by one reply, after which the run stops.
  It counts each request's prompt with Anthropic's free token count, or, for a continued conversation, from the last reply's reported usage, and it always sends to Anthropic's own address, with no redirect and no header but its own key, workspace, version, betas and content type.
  It turns off the chat's server-side fallback, whose cost cannot be bounded ahead, so a refusal the fallback would have answered scores as a refusal.
  A request whose reply's cost is not confirmed in full keeps its ceiling counted, and nothing more is sent; a reply that reports more than its ceiling also stops the run.
  A run with a failed or unrun turn, a reply whose cost is still unknown, or turns that could not be scored says it is incomplete, and still records what it spent.
  A run it wrote to a file can be scored again with the current scorer, with no model, from each turn's kept reply and plan.
- The cases in the project are for development; held-out cases are kept outside it and scored with the same frozen scorer.
  A change to the chat's wording is kept only when a comparison of live runs of today's chat and the changed chat on the same held-out cases says keep: the changed chat must be right (right tool and settings, and asked when needed) more often by more than the noise range, on at least 20 cases, with right final rows not dropping and unrequested parts not rising.
  The comparison scores both sides again with one scorer and prints only totals, so whoever changes the chat sees no held-out case.
  `apps/api/bench/README.md` says how.

### Using an AI plan instead of a key

The chat and the tool builder are long conversations with a large model, which an API key makes costly.
A user can run both on a plan they already pay for instead.
What each maker allows was read on 2026-12-04 and decides the design.

- Anthropic's Claude Code terms say a third-party developer may not offer Claude.ai sign-in in their own application, or route requests through a user's plan on their behalf, and must use API keys in a product.
  So Crosswalk never starts `claude` for the user and never touches a Claude sign-in.
  The same page says nothing stops a person using the unmodified Claude Code with their own plan, which is what the first way below is.
- OpenAI's Codex pages recommend API keys for automation and do not say a third-party tool may start `codex` on the user's sign-in, so Crosswalk does not do that either.
  OpenAI does offer "ChatGPT plan usage" in Sign in with ChatGPT, for open-source and locally hosted apps, with a form to fill in for a paid or hosted one.

| Way                  | The conversation happens in    | Pays                    | Used for                                  |
| -------------------- | ------------------------------ | ----------------------- | ----------------------------------------- |
| The user's assistant | Claude or ChatGPT, through MCP | The user's own plan     | The chat and the tool builder             |
| ChatGPT plan sign-in | Crosswalk's own chat box       | The user's ChatGPT plan | The chat and the tool builder             |
| API key              | Crosswalk's own chat box       | The user's key, by use  | Both, and every step that asks row by row |

**The user's assistant, through MCP.**
MCP, the Model Context Protocol, is the standard way an AI assistant uses tools that another program offers.
Crosswalk offers its tools this way, and the user adds Crosswalk to the assistant they already use.

- The same tools are offered in two forms.
  - A local server, `crosswalk mcp`, for assistants that run on the computer: Claude Code, Codex, and the Claude desktop app.
    It talks to the running `crosswalk` command on the same computer and to nothing else.
  - A remote server on the hosted site, at `/mcp`, for assistants that run in a browser or on a phone: Claude's and ChatGPT's chat apps, which add it as a connector.
    The user signs in to their Crosswalk account to connect it, and the server passes each tool call to their running command through the live session, as it passes the canvas's changes today.
- The tools are the chat's Plan tools and the tool builder's tools, and nothing that reads a file.
  The assistant sees names, column names, types, and profiles, never a cell value, and every part it adds is proposed.
- The user types in their assistant's window, and the canvas or the workshop in the browser shows each change as it is made.
  Accepting, rejecting, and agreeing to a blueprint stay in the browser.
- The tool builder's instructions ship as a skill for each assistant that takes one, and are also given by the server itself, so an assistant with no skill installed is still led through the phases.
- Which chat apps can add a connector, and on which of their plans, is their makers' choice and changes; the page that explains connecting says what works today.
- A tool's description and results are text an AI reads, so nothing from a user's file, a published tool, or a workflow is put there unescaped.

**ChatGPT plan sign-in.**

- The command, not the server, signs the user in with OpenAI's own flow and keeps the token in the operating system's keychain.
  The chat loop then runs in the command, calling OpenAI directly, and the browser's messages reach it through the live session.
- It qualifies as an open-source, locally hosted app only once the repository has an open-source licence.
  Because the site is hosted and a paid product is planned, the interest form is sent before this is built, and it is built only on a yes.
- The planning model is then an OpenAI model, so the chat test bench and the builder test bench must pass on it before it is offered.

**In every way.**

- Steps that ask an AI about every row (name matching, Classify, Extract, a custom tool of the AI kind, and audits) always use an API key through the runtime's AI client.
- Offline has none of this, since it has no AI.
- The chat test bench and the builder test bench score each way on its own.

### The tool builder

The builder is a fixed harness, not an open conversation: the same phases, starter templates, and checks whichever model drives it.

- The harness is code in the command.
  The model is whichever way the user chose above, and with an API key the loop runs in the command with the key handed over as it is for a run.
- The builder is a state machine.
  Each phase has its own tools and its own structured output, checked against a schema, and the tools of a later phase are refused until the earlier phase's output is valid and, where marked, the user has agreed.
  The same machine sits behind the MCP tools, so an outside assistant cannot skip a phase.

| Phase                | What the model returns                                                                       | What code does with it                                                            | Next                                  |
| -------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------- |
| 1. Understand        | The request restated: inputs, outputs, examples, limits, and questions for the user          | Validates it, and puts the questions to the user                                  | When no question is open              |
| 2. Check what exists | Either a set of Plan parts that does the job with the tools the user has, or why none can    | Runs the plan checks on the parts; a set that passes is shown as the way to do it | The user saves a workflow, or goes on |
| 3. Blueprint         | Name, kind, what the user clicks, settings, columns added, example rows, what it will not do | Validates it against the kind, and shows it                                       | When the user agrees                  |
| 4. Fill the template | The package: code in sections, explanations, and tests that include the blueprint's examples | Writes it into an empty scratch folder outside the data folder                    | At once                               |
| 5. Check             | Fixes for what failed                                                                        | Runs the checker and the tests, up to a set number of rounds, then says it cannot | When everything passes                |
| 6. Finish            | A few marks from Crosswalk's set                                                             | Installs the version the user names and adds it to the toolbar                    | When the user picks a mark            |
| 7. Hone              | A changed blueprint                                                                          | Goes back to phase 3, and an accepted change becomes a new version                | For as long as the user asks          |

- Phase 2 is why a tool is not built when it is not needed.
  The parts it proposes use built-in tools, the user's custom tools, and their workflows.
  When the set passes, the user is told how to do it by hand, the parts are proposed on the canvas if one is open, and saving them as a workflow is one click.
  The user can still ask for a tool, and the reason they give goes into the blueprint.
- Every phase's output is kept with the tool, in its history on the computer, so a later change starts from what was understood before.
- What the builder may see is the user's choice.
  By default it sees the request, the blueprint, and made-up rows.
  The user may give it rows they type or a file they point to; rows from a card go only for the columns the user ticks, never from a confidential column, and the screen names the AI maker they go to.
  Trying a tool on a card's real rows without showing them to the builder is always possible: the command runs it and reports counts and errors, and writes example rows to a file it opens on the computer, as See sample pairs does.
- The workshop is a page of the web app with the conversation, the blueprint, the test results, the code viewer, and a place to try the tool.
  The `Tools` choice in the command opens it without a canvas, and the canvas opens it from the toolbar.
- The builder test bench, beside the chat test bench, holds written requests with held-out tests for each kind, and requests that are already possible.
  It scores each phase: whether the request was understood, whether an already possible request was caught and a new one was not, whether the blueprint chose the right kind and settings, whether the built tool passes the held-out tests, how many rounds it took, and whether asking twice gives the same blueprint.
  A change to the builder's instructions is kept only when it does at least as well on the held-out requests.

### Model registry

The registry is one versioned file that lists each run-time model Crosswalk supports, with its provider, price per token, typical speed, and which templates it has been tested on.
Each model's tier is also what the audits choose their judge from: a deep audit prefers the more expensive tier, and a wide one the cheaper.
The chooser picks the cheapest model that has passed the template's test set, among the providers the user has keys for.
Prices are updated from the providers' published pricing, never guessed.

How this is built so far:

- `MODEL_REGISTRY` in `packages/contract/src/model-registry.ts`, with `MODEL_REGISTRY_VERSION`, is the one file.
  `pnpm --filter @crosswalk/contract schema` writes the runtime's copy, `runtime/src/crosswalk_runtime/ai/models.json`, and a contract test checks the two are the same.
- Its providers are Anthropic and OpenRouter.
  Each model has its provider, id, display name, tier, whether it explains its decisions in full, its price, and the requests a name match usually makes per 1,000 rows.
- The tiers are the estimate screen's three kinds of matcher: `system1` for Perplexity's Decider V1.3 through OpenRouter (`perplexity/pplx-decider-v1.3:free`), `cheaper` for Claude Haiku 5.5 and Claude Sonnet 5.5, and `expensive` for Claude Opus 5.5, the one that describes each decision in full.
- A model is priced per million input and output tokens, or per request, and a price of null is one not confirmed, which the estimate screen says rather than guessing.
  The prices are kept in one place in `model-registry.ts`, with where they came from: Anthropic's standard rates as its model table listed them on 2026-11-03, still to be checked against its pricing page before a release.
  The Decider is free, $0 for input and output, as OpenRouter's list of decision models showed on 2026-12-01.
- A free model also says how many requests it allows a day (`freeRequestsPerDay`): OpenRouter allows 50, or 1,000 once $10 of credits were bought, and the registry names 50.
  The "Which matcher?" panel says the match is free, names the daily limit, and says how many days of pressing Run a bigger match takes.
  It also says that a `crosswalk` command installed before OpenRouter was added cannot run the Decider and must be installed again, as the AI keys page does; the change is released as a breaking one.
- A model reached through OpenRouter names its `maker`, Perplexity for the Decider, so the estimate screen can say who else receives what a step sends.
- A name match usually makes one request per distinct name the rules left without a partner, so every model says 1,000 requests per 1,000 rows.
- Speed and tested templates are still to come.
- `MODEL_REGISTRY_VERSION` is 4: the registry also holds `matchPrompt`, what one AI match question holds in tokens.
  The fixed prompt is about 400 tokens, each candidate it may choose adds a line of about 15, every name or identifier sent adds about 12, and the answer is about 300 tokens from a model that describes its decision in full and about 60 from one that gives a sentence.
  The figures come from the runtime's prompt at four characters a token, and a runtime test checks they still fit it.
- `estimateMatch` in `models.ts` is the pure estimate of an AI name match, and `estimate_match` in the runtime's `registry.py` does the same arithmetic on counted questions:
  requests = ceil(names x requestsPer1000Rows / 1000);
  input tokens a request = 400 + candidates x 15 + (1 + candidates) x (1 + identifiers) x 12;
  output tokens a request = 300 or 60;
  cost = requests x the price per request, or (input x the input price + output x the output price) / 1,000,000, and null while a price is not confirmed.
- It also holds `rowPrompt`, what one Classify or Extract question holds in tokens: about 350 for the fixed prompt, 15 for each category offered, 40 for each column sent, and the same answers as a match question.
  `estimateRows` in `models.ts` and `estimate_rows` in `registry.py` price a step's distinct rows with it: one request a row, input tokens a request = 350 + categories x 15 + columns x 40, and the cost as above.
- Each model says whether it writes an answer of its own (`writesText`), as Extract needs: the Claude models do, and the Decider only chooses among the answers it is offered, so Extract is never offered it and its client refuses a prompt that asks for text.
- On the estimate screen, each AI step chooses its model among the registry the browser was given, grouped by tier, each with its provider, price, and requests per 1,000 rows.
  Choosing one sets the step's provider and model in the plan's run choices and keeps what its columns send.
  With no key at all, the step says to add one on the AI keys page.

## The CLI

### One command

- One installer command sets up `uv` and installs the `crosswalk` command.
  `uv` downloads its own Python, so the user needs neither Python nor an editor.
- The user opens a terminal in the folder with their files and runs `crosswalk`.
- At every start, before the Online or Offline question, the command looks up the newest release number (`crosswalk_cli/update.py`): where `github.com/NilayGautam/Crosswalk/releases/latest` redirects, the lookup the installer makes, with no API and no rate limit, held to 2 seconds.
  The request names only `crosswalk-cli/<version>` as its client, never the computer's name.
  Only a higher number counts; an equal or lower one, or an answer it cannot read, goes on without a message.
  With no answer in time (no connection, or GitHub down) the Online or Offline question follows a line saying the command could not check for updates and that Online needs an internet connection.
  A newer release shows "Would you like to update?" with Yes chosen first.
  Yes updates and starts the command again with the same options, which then asks Online or Offline on the new version, unless `--online` was given, which the new version follows.
  No goes to the Online or Offline question on the installed version: Offline works on it, and choosing Online updates first, then starts Online.
  `--online` meets the same question; No there shows the Online or Offline question too, so nothing is installed without a Yes or a choice of Online, whose row says it updates first.
  Updating needs nothing from the person: `crosswalk_cli/update.py` downloads that release's own `install.sh` (`releases/download/v<version>/install.sh`, never "latest", so the version cannot move in between), runs it with `CROSSWALK_VERSION` set and `CROSSWALK_QUIET=1`, prints "Updated crosswalk A to B.", and starts the command again with the same options, adding `--online` when it was Online's choice that asked for it.
  Using the new release's installer keeps how a release installs in one place, so a release that changes its Python version or files still installs from an older command.
  If the install fails or is stopped, the command says so in a sentence by its cause: when the installer never started (the download failed, the settings or temporary folder cannot be written) it says the installed version is still installed; when the installer ran and failed, timed out or was stopped with Ctrl+C (exit code 130) it says the install may not have finished; both print the install line to run by hand, which repairs the install.
  While another crosswalk is running it prints only "Another crosswalk is running on this computer. Stop it to update.", with no install line, since installing by hand would replace the command under it.
  Replacing the installed command under a running one mixes old and new files, so every running crosswalk holds a shared lock on `running.lock` in the settings folder (`$XDG_CONFIG_HOME/crosswalk`, else `~/.config/crosswalk`, never the data folder), and an update needs that lock to itself.
  While another crosswalk holds it, the update question is replaced by "Another crosswalk is running on this computer. Stop it to update to <version>, or work Offline.", the Online or Offline question follows even under `--online`, and choosing Online stops with "Another crosswalk is running on this computer. Stop it to update.", and `crosswalk update` stops with "Another crosswalk is running on this computer. Stop it to update."
  A crosswalk started while an update is installing says so and waits for the lock, then starts again with the same options when the installed version changed meanwhile, so it never runs on files being replaced; `--offline` starts wait too.
  Commands from before this change hold no lock, so this protects from this release on.
  `crosswalk update` looks up and installs the newest release at any time, with the same installer, lock and messages; it says "crosswalk X is the newest." when nothing is newer, and refuses on a checkout install.
  It is how a person updates before going offline, and how a script updates after the no-terminal stop below.
  With nobody at the terminal, a newer release stops the command with exit code 1 before anything is sent, with "Run crosswalk update, or crosswalk --offline."
  No check runs with `--offline`, with `--show` (which contacts nobody), for `--version` or `crosswalk audit`, for a command installed from a checkout (`0.0.0.dev0`), or for any server other than the hosted one.
- In an interactive terminal, and without `--show`, the command first clears the screen and draws the welcome box with the folder's name.
  The canvas list, reading progress, header questions, and file list are drawn beneath it, so the whole session reads as one screen.
- If `crosswalk/` holds saved canvases, the command first lists them by name, most recent first and chosen, with "Start a new canvas" at the end.
  The arrow keys move through the list as in the file list, and Enter resumes the chosen canvas, so Enter at once resumes the most recent.
  When the terminal is not interactive, the command resumes the most recent canvas, or starts a new one when there is none.
  `--new` starts a new canvas without asking.
- The command lists every file it found, readable or not, and the user chooses which to send:
  - The list has File, Sheet, and Size headings; a workbook's file name is written once, above its sheets, and a CSV or similar file has no sheet.
  - The arrow keys move through the list, Space ticks or unticks a file, and Enter sends the ticked files.
  - Every readable file starts ticked, so pressing Enter at once sends them all.
  - A file that cannot be sent (an unreadable format, a link, a held-back header, an Office lock file) is shown with its reason and cannot be ticked.
  - An Office lock file (`~$name.xlsx`) means the workbook is open in Excel; the list says so and suggests closing it and starting again.
  - Hidden files are listed too, at the end, so nothing is skipped without the user seeing it.
  - For a resumed canvas, files that changed or vanished since it was saved are marked.
  - Choosing Online or Offline, the canvas, this, and saying which row of a file holds its column names when the header check finds its first row may be data, are the only choices made in the terminal; everything else happens in the browser.
  - With `--all`, or when the terminal is not interactive (its input or output is not a terminal), the choice is skipped and every readable file is sent.
  - The list is drawn one row per line, each cut to the terminal's width, and scrolls when it is longer than the height left beneath the welcome box and any header questions; the reasons cut short there are printed in full once the choice is made.
  - The keys are read from the terminal with Python's standard library and the list is drawn with Rich, so the choice needs no further library.
- If the computer is not linked yet, the command opens the browser on a page that links it.
  The token is stored in the operating system's keychain.
- The command then opens the browser on its session and stays running.
  Its live screen opens the page again only on `o`, and a second press within 3 seconds opens no second tab; Enter does nothing there, and keys typed before the live screen starts are flushed.
- Stopping the command, or closing the terminal, disconnects the session.
  The canvas shows whether the command is connected, and is read-only while it is not.
- If the server stops knowing the computer's token, the command clears it and links the computer through the browser again.
  Unlinking is done from the web app's Your computers page, which also stops a command running on that computer.
- `--show` prints exactly what would be sent and contacts nobody, after the same choice of files, and `--no-browser` prints the pages to open instead of opening them.
- At every start, in an interactive terminal, after the update check and its question, the command asks Online or Offline, on the answer last used in this folder (kept in `crosswalk/last-mode`, written only when `crosswalk/` is Crosswalk's own folder) and on Online the first time.
  `--offline` and `--online` answer it (with a newer release out, `--online` is the requested mode but still meets the update question, and No there, or another crosswalk running, returns to the Online or Offline question), cannot be used together, and `--offline` cannot be used with `--server`.
- The same question gets a third answer, Tools, and `--tools` answers it.
  It opens the workshop where custom tools are made, tried, and arranged, with no canvas and without reading the folder, so it works in any folder.
  It needs the account, like Online, because copies of the tools and the marketplace live there.
  When the terminal is not interactive there is no question and the mode is Online; an interactive `--show` asks, and on Offline prints that nothing is sent, and a piped `--show` prints the scan as before.

### Offline mode

- Offline needs no sign-in, no server and no AI, and no update check when `--offline` is given; the check at the start of an unflagged run comes before the question, and with an update the person chooses there, which downloads the release's installer and files, is all an Offline session can have requested. The command starts a Python standard library `ThreadingHTTPServer` on `127.0.0.1` and a free port, serving the page folder `cli/src/crosswalk_cli/page` and answering the session routes the page calls (`/api/sessions/:id` and its `plan`, `events`, `approve`, `measure`, `examples`, `pairs`, `runs`, `cards` and `datasets` routes) itself, in `crosswalk_cli/offline.py`.
- The session's changes are saved by the same `CanvasFolder.apply` as online, one at a time, so `canvas.json` is identical in both modes.
  The layout of new cards is a port of `placeCards`, `cardHeight` and `sendScan`; `packages/contract/fixtures/send-scan.json` is run against both by `apps/api/test/send-scan.test.ts` and `cli/tests/test_offline.py`.
- The server answers only a request whose `Host` is its own `127.0.0.1:port` or `localhost:port`, whose cookie is the tab's, and, for a change, whose `Origin` is its own page.
  The cookie (`HttpOnly`, `SameSite=Strict`) is given in exchange for a one-time key in the address the command prints or opens; a spent key is refused.
  Addresses that exist only on the hosted server (the command's socket, chat, keys) answer 404.
  The page's signals stay a server-sent event stream here, since the standard library has no WebSocket server; the page chooses by its build.
- The page is the web app's static AI-free build (`apps/web/scripts/build-offline.mjs`), which scans its output for AI words.
  `scripts/build-offline-page.sh` copies it into the command's package, and the wheel includes it (`artifacts` in `cli/pyproject.toml`).
  The release job builds it before the wheels and checks the built command serves it.
- `crosswalk_runtime.estimate` and `run` take `offline=True`, which refuses a plan with an AI step (an AI name match, Classify or Extract) before reading anything, and the page session checks the same first.
  An audit judged by an AI runs only on an AI step, so it needs no check of its own, and a choice left for a removed step is ignored.
  `crosswalk_runtime.ai` loads its provider clients lazily, so offline never imports `anthropic`.
- Custom tools already on the computer work Offline, since they are files and running one needs no AI; a tool of the AI kind is marked online-only like any AI step.
  Making or changing a tool, syncing, and the marketplace need Online or Tools.
- The canvas shows the plan's AI steps marked online-only, and Run waits until they are removed or the user chooses Online.
  Plan problems the web app finds before a run show as a failed run from the runtime's own check, and evidence for the chat is not sent, since there is no chat.

### The canvas folder

The folder is the project.

- Everything Crosswalk keeps lives in a visible `crosswalk/` folder at the top of the data folder.
  Deleting it forgets everything.
- Only that top-level `crosswalk/` folder is Crosswalk's, and it is recognised by a marker file inside it.
  It is never scanned and is not shown in the not read list.
  A subfolder named `crosswalk` deeper down is the user's own data and is scanned like any other.
- When a top-level `crosswalk/` folder exists without the marker, the command stops and asks the user to rename it.
- Each canvas has its own subfolder, `crosswalk/<canvas-name>/`, whose name is a filesystem-safe form of the canvas's name.
  Canvas names are unique within the data folder.
  When two names give the same folder name, the later one gets a numeric suffix, as in `name-2`.
- The token key lives in `crosswalk/`, for example as `crosswalk/token-key`, so it covers every canvas of the data folder.
- `canvas.json` in that subfolder holds the canvas's display name, when it was created and last updated, the cards with their column names and profiles, the confidential marks, the card positions, the Plan with its revision, and the chat history.
- `canvas.json` is written atomically, to a temporary file that is then renamed into place.
  It carries a schema version and is validated against the contract when it is read.
- `runs/<timestamp>/` in that subfolder holds each run's output, run record, and script, and its `cache/` while the run is incomplete.
- `ai-cache/` in that subfolder keeps the answers AI steps were given, one file per provider and model.
- This layout replaces the old `.crosswalk/folder.json` and the `crosswalk_out/` output folder.
- While a command has a canvas open, it holds a lock file in the canvas's subfolder.
  A second command for the same canvas is refused with a plain message.
  The lock is per canvas, so two commands can work on different canvases of the same data folder at once.

### The live session

The protocol is written down in `packages/contract/src/folder.ts`.

- The command is the source of truth.
  Each start opens a session with the scan, which is the cards it could read and the list of what it did not read, and with the canvas state of a resumed canvas, or nothing for a new one.
- The server holds that session state in memory only, to serve the browser and to call the AI.
- Every change from the browser, such as a Plan edit, a card move, or a confidential mark, goes to the command, and so does each finished chat turn, which the server sends.
  The command writes `canvas.json` and answers with the new revision, and only then is the change confirmed to the browser.
  A change made on an older revision is refused with the current state, as the 409 rule for the Plan does.
- The command holds one WebSocket open, to `/api/sessions/:id/commands`, reconnecting with a growing wait when it drops.
  The server sends it commands on that socket, and it answers with acknowledgements and reports, each an ordinary request.
- Each message on a session's socket is JSON text, `{ event, data }`: `ready` when it opens, `ping` every 20 seconds, and `command` with the command to the command line tool, or the name of the part to read again to an open tab.
  A socket that says nothing for a minute is taken to have gone.
- A command from before sockets asks for a stream at that address and is answered 426 with one sentence that says to update it.
- Each session is held in a room (`apps/api/src/room.ts`): the session, its sockets, and the routes about it.
  On the site a room is the Durable Object `SessionObject`, named by the session's id, and the Worker passes it every request about that session after the session check.
  A session's id is worked out from its account, so a request for another account's session is refused before any object is woken.
- One more Durable Object per account, `DirectoryObject`, knows which of the account's sessions are live, for the page that lists them and for unlinking a computer.
  Each session's object holds a socket to it for as long as it has a session, so the list is exactly the sessions that are live, and both hold this in memory only.
- When the command disconnects, the browser says it is gone and the canvas is read-only.
  The server keeps the session in memory for 5 minutes, so a network blip or a laptop sleeping does not end it, and then drops it.
- After that window, or after a server restart, an open browser tab shows that the command has gone and how to start it again.
  The canvas comes back when the command reconnects and sends its state.
- Nothing about a canvas is ever written to the server's database or logs.
- There is no pending scan on the server that outlives its command.

### Approving what is sent

The approval page lists every dataset the command found, with its row count and every column name, and has one button to send them onto the canvas.

- Only the files chosen in the terminal reach the page.
  Their names and profiles are held by the server in memory for the live session only, and nothing goes onto the canvas before the user presses Send.
- For a new canvas, the page first asks for its name, with the data folder's name filled in as a suggestion.
- The page is where the user marks a dataset confidential.
- Anything in the folder that was not read is listed with the reason: a file type Crosswalk does not read, a file or folder that is a link, a followed link that leads outside the folder or to a folder read already, a file or folder that could not be opened, a hidden file, an Office lock file.
- The command looks inside subfolders.
- A resumed canvas whose files are unchanged needs no approval, and the browser opens the canvas.
  When files changed or vanished since the canvas was saved, the page marks them.

### Header check

Every reader treats the first row of a file as its column names, unless the user said which row holds them, and column names are sent.
A file whose first row is really data would leak cell values that way.

- The command checks each file's first row before offering it.
  Names that look like values mark the file as suspect: a decimal number, a whole number or a date with the very shape of the values beneath it, an email address over email addresses, a name holding a digit with the exact pattern of the values beneath it (a code such as `A-001` over `A-002`), or a name that appears again among its own column's values.
  A year over counts, as in a wide panel, and names made only of words are kept as names.
  A name holding a digit with only the outline of the values beneath it, the same runs of letters, digits, and signs but not the same lengths (`icd10` over `E11` and `J45`), is kept as a name when every other name of the file looks like a name.
  Over a column with no values, an email address, a whole number, or a date is taken for a value, since nothing shows it is a name.
  A file with no rows beneath its first row is suspect whatever its names are.
  In a workbook, a first row holding a cell stored as a date or as true or false is suspect too.
- In an interactive terminal, the command asks about each suspect file, naming it, before the file list and before the live screen starts.
  It shows the file's first rows, up to 8, each cut to the terminal's width, since the terminal is on the user's own machine.
  The arrow keys and Enter choose the row that holds the column names, that the file has no column names, or to leave the file out.
  The cursor starts on row 1 when it may be names, and on "has no column names" when it looks like data.
  Rows are numbered as the file numbers them: a sheet's rows as Excel does, and a CSV or TSV file's rows leaving out blank lines at the top.
- The rows above the chosen row are skipped: they are not read, counted, profiled, or sent.
  The chosen row's names are checked again, and a row whose names look like values too is refused in the terminal, so the user chooses again.
- A file with no column names has its columns named by position, `column_1`, `column_2`, and so on, and every row is data.
  No cell is ever sent as a name.
- The choice is sent with the dataset's card as `header`, `{ "row": 3 }` or `{ "none": true }`, and saved with the dataset in canvas.json.
  A dataset without it is read from its first row, as before.
  A resumed canvas reads the file the same way without asking again, even when the terminal is not interactive.
  A saved row whose names now look like values is asked about again.
- Runs, estimates, and measures read the file as the saved choice says, so the plan's column names are the ones the canvas shows.
- Parquet and Stata files carry their column names in their schema and are never asked about.
- A suspect file is held back and shown on the approval page with the reason when nobody can be asked, or when the user leaves it out.
  What is sent about it never quotes the row; the names that looked like values are printed in the terminal only.
  The reason says that running `crosswalk` in a terminal lets the user say which row holds the column names, or that the file has none.
- The approval page notes a dataset read from a chosen row, such as "Column names from row 3.", or "No column names in the file; named by position."
- A file whose first row looks like names, such as a title above the real header, is read as it is; the check only asks about rows that look like data.

### Match evidence

When a match line is drawn or suggested, or a Bring over's pairing is being chosen, the server asks the folder's command to measure it.

- The command reads both columns in full, on the user's machine.
- For each pairing option in the Bring over dialog, and each way of combining names and identifiers in the name match settings, it counts the pairs found, the near rows with more than one partner, and the near rows with none.
- For each option it also counts the distinct keys on each side as read, the near keys that find a partner, and the near keys whose partners hold more than one distinct far key, which is what a cleaning that merges names written apart does.
- For keeping every partner, it counts the near card's rows now and the rows it would have, for a new card and for growing in place.
- For a name match or a normalized ID by its own columns, it measures match evidence: the same counts under each cleaning, as read, trimmed and case-folded, punctuation stripped, legal suffixes stripped for names, padded with zeros to the longest key for identifiers, and all of them together.
- Each cleaning's counts come back with the settings it measured, so the canvas can apply it as it is.
- For a name match with a fuzzy step, it also counts the near rows the fuzzy step would match at its similarity, so the settings can show the effect before a run; match evidence is about the cleaning, so it is measured by the rules alone.
- It sends back only those counts, the share they make, and the settings, never a key or a cell.
- A confidential dataset is measured the same way, since only counts leave the machine.
- Measuring is deterministic and uses no AI.

The panel of a link, the Bring over dialog, and the name match settings show the match evidence as a table of cleaning against near rows with a partner and keys merged.
They suggest the cleaning with the most near rows with a partner, among those whose merged keys rise above the as-read count by no more than 1% of the distinct near keys, or by no more than one when that is less.
At equal counts the fewer cleanings win.
A cleaning passed over for merging keys is named with how many more rows it would pair, and one click applies the suggested one.

The server keeps the latest match evidence for each pair of columns, up to 20, in memory for the live session, as counts only.
The chat's canvas JSON carries it as `match_evidence`, with the links and Bring overs that pair by those columns, the suggested cleaning, and the cleanings that merge keys.
The system prompt says once that it may be there and how to use it, and stays the same from request to request so it can be cached.
It also says never to choose fuzzy matching unless the researcher asks for it, because fuzzy matching can pair names that are not the same.

### The join check

An exact or normalized ID pairing can look right and still use the wrong key, so its measure also counts the far card's other columns that look like the key: the same type and value shape in their profile.

- The other columns go to the command as extra options of the same measure, so only counts come back, as for any measure.
- A link's panel and the Bring over dialog warn when another column pairs at least as many near rows as the key, naming it and both counts, such as "firm_id also pairs 5 of 5 rows, as many as legacy_id pairs (5 of 5 rows)".
- They also warn when near rows have more than one partner and nothing settles which to keep: always for a link, and for a Bring over until it counts, lists or keeps every partner.
- The check needs no AI and no key, so a link drawn without a key is checked too.
- When the chat proposes a link or a Bring over by an identifier, the server asks the command for the same counts on the plan as it was before the proposal, and the tool answer carries them with any warning, which the chat is told to repeat and to ask which column is the key when the request did not name it.
  The proposal stays, warned; the chat waits at most 10 seconds for the counts, and otherwise its answer says they are not measured yet.

### What is sent to the server

| What            | Contents                                                                                     |
| --------------- | -------------------------------------------------------------------------------------------- |
| Schema cards    | File names, sheet names, row counts, and column names.                                       |
| Not read list   | The path of each thing not read, and a reason written by the command.                        |
| Column profiles | Inferred type, null rate, uniqueness, and value shape.                                       |
| Run status      | Step reached, row counts, match rates, time, cost, and the audit result.                     |
| Canvas state    | For a resumed canvas: its cards, Plan, confidential marks, card positions, and chat history. |
| Match evidence  | Rows and distinct keys that find a partner under each cleaning, and the settings measured.   |

Value shape describes form, not content, for example "six digits", "date as MM-DD-YYYY", or "several lines per cell".
A profile is computed from the first 100,000 rows of a file, and the row count is always the real one.
No cell value is ever sent to the server.
The server holds all of this in memory for the live session only, and keeps none of it.

### Confidential data and AI steps

Cell values leave the machine only for an AI step, and only to the AI provider.
OpenRouter is a provider that passes them on to the model's maker, Perplexity for the Decider, and the estimate screen says so beside a step or an audit judge that uses it.

- Before a run, the estimate screen lists each AI step with exactly the columns it would send, and the run cannot start until the user agrees to each.
- `confidential` means a column's cell values never leave the machine: the CLI's outbound gate refuses them, whatever the Plan says.
- A confidential dataset's name, path, column names, types, and profiles are not cell values, so they are shared like any dataset's, with the server and with the planning chat.
- A dataset marked confidential when it is added has every column marked.
  The Confidential tool marks a column or a whole card on the canvas later.
- A column made from a confidential column by any step, on the same card or on a card derived from it or brought over onto another, is confidential too.
- A column can be sent as tokens: a keyed hash of the cleaned value.
  The same value gets the same token in every canvas of the data folder, because the key is kept once per data folder, in `crosswalk/`.
  The key and the token-to-value map stay on the user's machine.
- A step that compares names needs real values, so a confidential column can reach it only as tokens, which say whether two names are equal and nothing more.
  A Plan whose name compare would need a confidential column's values, with no choice to send it as tokens, is refused at confirm time with an explanation.
- The outbound gate is the one place these rules are enforced, and every AI call passes through it.

How this is built:

- `PlanReader` in `packages/contract/src/cards.ts` gives each column of a card at each point of its steps a `confidential` flag, which the canvas shows.
  A column is confidential when its dataset was sent as confidential, when it or its card is marked, or when a Clean, a Formula, a Bring over of a confidential far column, a Split, a Count summary of it, a Spread over years, a Stack, or a Classify or an Extract made it from a confidential column.
- The runtime works out the same flags in `confidential.py`, from the cards as the engine made them and never from the cache, so a mark added after a step was cached still counts.
  A column made in a way those rules do not know is confidential whenever anything its card read was.
  `packages/contract/fixtures/confidential.json` holds the two to the same answers.
- The command keeps a dataset confidential when its own `canvas.json` saved it so, whatever the server sent with the run.
- The Plan's `runChoices.aiSteps` holds, by step id, what the person chose for each AI step: `{ provider, model, columns: [{ columnId, send }] }`, where `send` is `value` or `tokens`, and a column left out is not sent.
  Provider and model are null until they are chosen.
- The choices are part of the Plan, so a run carries exactly the choices that were estimated and agreed to, and changing one makes the estimate out of date, as any change to the Plan does.
  The chat cannot set them.
- `aiStepsOf` lists each AI step with the columns it would send, and `planProblems` refuses a confidential column chosen as values, and a name compare on a confidential column that is not sent as tokens.
- An AI name match is a Bring over whose name match ends with an AI step, its own rule or its link's, and its run choices are kept under the Bring over's id, or its derived card's.
  It reads two cards, so its columns are named `near:<columnId>` and `far:<columnId>`, each with the name of its card.
  It sends the near name, the far name of each candidate, and the confirming identifiers of both cards, which are marked as evidence: they are not names compared, so a confidential one may be kept back or sent as tokens without refusing the plan.
- Classify and Extract read one card, so their columns are named by their ids on it.
  Extract reads the text of its columns, which a token would hide, so `planProblems` refuses a column of it sent as tokens, any confidential column it reads, and a model that does not write its answer.
  The server checks every plan with `planProblems` alone.
- `gate_match` in `outbound.py` gates both cards of an AI name match with the same rules, and gives one row: the near row's columns, named `near: <column>`, then each candidate's, named `candidate <n>: <column>`.
- `gate` in `runtime/src/crosswalk_runtime/outbound.py` takes the step, the columns it asks for, the card with its confidential columns, the rows, and the choices, and gives an `Outbound` holding only what was approved.
  Only the gate can make an `Outbound`: made any other way, copied, pickled, or changed, it refuses, and its text shows counts only.
- The gate refuses a step with no choices or no model, a column chosen not to be sent, and a confidential column chosen as values.
  A step marked `reads_text`, as Extract is, is also refused a column as tokens and any confidential column.
  Every refusal names the step and the column and never a value, so no value reaches an error, the log, or `run.json`.
- A token is `tok_` and the first 24 hex digits of the HMAC-SHA256 of the trimmed value under the data folder's `crosswalk/token-key`, and a blank stays blank.

This is the same idea as the pointer tokens in `src/lex_machina_vault`, made general.

### Running a Plan

1. The user confirms the Plan and presses Run on the canvas.
2. The server sends the Plan to the canvas's running command.
3. The command compiles the Plan into a script with its templates.
4. The command runs the script on synthetic data built from the profiles, to catch crashes before touching real data.
5. The command does a dry run on the real data: it runs every deterministic step that any output file needs, counts the rows that still need AI, and reports the estimated time and cost for the run; the browser prices each audit option from those counts.
6. The estimate screen shows that, the columns each AI step would send, and the audit choices, for every output file of the canvas.
   For each file it shows its rows and columns, and for each card the file is made from it shows each Bring over's paired and unpaired rows and pairing rate and the rows left after each step that removes rows, with the time the estimate took.
   Under a name match's pairing rate, one line counts its rows by how each was decided: equal names, equal after cleaning, an identifier alone, a reviewed pair, the closest name, the AI, and no match.
   These are counts only, so they may go to the server, which reads a result without them as having none.
   For each AI step it lists the columns it would send, each with "Send values", "Send as tokens", or "Do not send", which leaves the step unable to run, and it offers a confidential column only as tokens or not at all.
   For an AI name match it also says how many distinct names the estimate found to ask about, and their cost with the model chosen, from `aiMatches` in the result.
   For Classify and Extract it says how many distinct rows the estimate found to ask about, how many have nothing to read, and their cost, from `aiSteps`, and each model it offers says what those rows would cost with it.
   An Extract column is offered as values or not at all, and only models that write their answer are offered for Extract.
   The files cannot be written until every AI step can run as chosen, and every name match with fuzzy or AI decisions and every Classify and Extract has its audit.
   When no step of the Plan is an AI step, it says that no cell value is sent to an AI provider, and the list is not shown.
   An estimate describes the Plan it was made from: once the Plan changes, the screen says so and only a new estimate can lead to a run.
   The user agrees.
7. The command runs the script.
   Every output file of the canvas goes to one new `crosswalk/<canvas-name>/runs/<timestamp>/` folder, under its own file name, and inputs are opened read-only.
   While it runs, the terminal shows the step, rows done, time so far and time left, and the size on disk of what it has written; once AI steps exist it also shows the cost so far.
   The canvas shows the same step and figures.
   Each report carries them as counts and times only: steps done and in all, steps taken from the cache, rows so far, time so far and left, and bytes written.
   They are reported as each step begins and every two seconds between, which also keeps a long step from looking like a command that died.
   The time left is the input still to work through, by bytes, at the pace of the steps worked out so far.
8. The chosen audits run once the decisions are written, and their accuracy is shown in the output pane and saved in run.json.

### Caching and resuming

- Every step's result is cached, keyed by the SHA-256 of the input files it reads, the part of the plan it carries out, and the runtime's version.
- Crosswalk is used once per task, so the cache only lasts until the file is written.
  Estimates keep their steps in `crosswalk/<canvas-name>/estimate-cache/`, which a new estimate of the same or a changed plan reuses, and which is deleted when it has not been used for a day.
  A run takes that cache over into its own folder, `crosswalk/<canvas-name>/runs/<timestamp>/cache/`, and deletes the cache of every run before it.
  The run's cache is deleted as soon as every output file is written, and kept when the run stops or fails.
- Ctrl+C stops the run in progress: the command tells the canvas the run was stopped in the terminal and exits.
  The canvas is told at once, with the error "Stopped in the terminal.", and the work stops before its next step; `run.json` and `log.txt` say the same.
  Stop means stop: when the last step finishes after Ctrl+C, the run is still recorded as stopped in `run.json` (state `stopped`), the terminal does not say it succeeded, and no succeeded report is sent.
  A run that has finished can no longer be stopped, so the two never disagree.
  A second Ctrl+C exits at once.
- When the command opens a canvas whose most recent run stopped or failed and still holds its cache, it says so in one plain line and sends that run's folder name with the scan.
  The offer comes from the canvas folder, not from anything the server kept.
  The canvas then offers to resume it, until a run is started.
  Resuming carries out the plan as it is now in that run's folder, reusing its cache, and deletes the cache once every file is written.
- Reports go to the session the command holds at the time, so a run that started before the command reconnected still reaches the canvas.
- Writing an output file is the one kind of step that is not cached, since every run writes a new folder.
  A card that several output files are made from is worked out once and shared by them.
  How keys are made, and why caching never changes a result, is written down in `packages/contract/PLAN.md`.
- Deleting a run's folder removes that run and its cache.
- The cache only ever holds data that was already on the user's machine, and it never leaves it.

The script is saved next to its output, so anyone can read what was done.
It is thin: it imports the runtime and calls templates with the Plan's settings.

## The runtime

The runtime is a versioned Python library that ships with the CLI.
It holds the templates, and it is where the accumulated judgment lives.

- **Readers** for each file format, which keep identifiers as text so leading zeros survive.
- **Templates**, as listed above, each with its own test set built from synthetic data; the name match is also checked against openly licensed public name lists (`runtime/tests/data/names/`).
- **Formula evaluator** for computed columns.
- **Cell tools** for columns that hold several values per cell, which keep every derived column aligned.
- **AI client** with retries, bounded concurrency, results consumed in order, and a versioned cache that is saved in checkpoints so an interrupted run resumes without paying twice.
  It is described under The AI client below.
- **Outbound gate** that enforces confidential and tokenized columns, and the only maker of what is sent to a provider.
- **Auditor**, described below.
- **Run record**: input hashes, the Plan, template versions, models, token counts, cost, row counts at every step, and the audit result.
  `run.json` lists each name match's decisions, and each Classify and Extract step's answers, as `decisions: [{stepId, file, rows}]`, where `file` is `decisions/<stepId>.parquet` in the run's folder.
  Its result holds `aiMatches`, one for each AI name match: the provider and model, the distinct questions, how many were asked and how many came from the AI cache, the tokens, and the cost, or the estimate of them.
  It holds `aiSteps`, one for each Classify and Extract step, with the same figures and the step's tool, its rows with something to read, those answered and left blank, and those with nothing to read (`aiStepReportSchema` in folder.ts).
  It lists each draw of examples as `examples: [{stepId, kind, count, seed, file, createdAt}]`, where `file` is `examples/<stepId>-<kind>-<seed>.csv` in the run's folder.
  It lists each audit as `audits: [{stepId, cardId, step, kind, seed, judge, state, groups, notAudited, correct, wrong, unsure, accuracy, interval, asked, cached, cost, sheet, error, rows, file}]`, described under The auditor.

A change to a template or a prompt bumps its version, which invalidates the matching cache entries.

### The AI client

The AI client is `runtime/src/crosswalk_runtime/ai/`.
The AI steps ask through it: the AI matcher in `templates/ai_match.py`, and Classify and Extract in `templates/ai_rows.py`.
Each gates every question before it sends any, then asks `decide_all` about the distinct ones through one `Counted` client, which counts what was really asked and the tokens it took.

- Every client has one method, `decide(prompt, payload)`, which takes a template's fixed `Prompt` and an `Outbound` from the gate, and gives an `Answer`: one of the prompt's choices, the AI's confidence, its reason, the model that answered, and the tokens it used.
  A client refuses anything but an `Outbound`, and one made for another provider or model.
- `AnthropicClient` uses the official `anthropic` Python SDK's Messages API, with structured output that holds the answer to a JSON schema whose choice can only be one the prompt offered.
  A `Prompt` whose `answer` is `text`, as Extract's is, offers no choices, and the schema then takes any text, an empty one for none; only such a prompt names its answer in its cache key, so every other prompt's answers stay cached.
  A model that explains its decisions is asked for a full description, and the others for one short sentence.
  It sends the workspace in the `anthropic-workspace-id` header when the key has one.
  A refusal or an answer cut short is an error that names the model, never the row.
- `OpenRouterClient` posts to OpenRouter's decisions address, `https://openrouter.ai/api/alpha/decisions`, with httpx; OpenRouter marks it alpha, so the address is one constant in `ai/openrouter.py`.
  The body is `{ model, state: { task, rows, prompt_version }, questions: { <name>: { type: "choice", instructions, criteria } } }`, and the key goes in `Authorization: Bearer`.
  The answer is `answers.<name>`, of type `choice`, with its choice and confidence, or the choice's probability when there is none; a decision model gives no reason.
  An answer of type `refusal`, or none at all, is `Unreadable`, so the AI matcher reads it as no match. Tokens and the cost OpenRouter charged are read from `usage`, and a run reports that cost for the answers it really asked, with the registry's price only for an answer that gave none.
  402 says the OpenRouter account has no credits left. A 429 for the free daily limit, which OpenRouter names `free-models-per-day` in its message or marks with an `X-RateLimit-Reset` more than ten minutes off, stops the run at once with "OpenRouter's free limit for today is used up. Try again tomorrow; questions already answered are not asked again.", naming the button a stopped run shows; any other 429 is the per-minute limit and is tried again.
  From then on no request with that key is sent until the limit clears, for the questions still waiting, those waiting to be tried again, and every later step and audit of the run, which fail at once with the same sentence.
  Columns sent as tokens are named in `state.columns_sent_as_tokens`, and Claude is told the same.
- Both try again with a growing wait, up to 30 seconds, or as long as the provider asks, on 408, 409, 429, 500, 502, 503, 504, and 529, a dropped connection, and a timeout, eight tries in all.
  The SDK's own retries are off, so both providers are tried again the same way.
  A refused key, 401 or 403, is never tried again and ends with "<Provider> did not accept your key. Add it again on the AI keys page, then press Run again."
  Any other error ends the call at once.
- An answer that is not one of the prompt's choices, or that does not read, is `Unreadable`, an `AiError` a step may take as no decision, as the AI matcher does.
- `CROSSWALK_OPENROUTER_URL` points the OpenRouter client at a stand-in, for tests that run the real command, and `CROSSWALK_ANTHROPIC_URL` does the same for the Anthropic client; each is taken only for an address on this machine, so a key is never sent anywhere else.
- A `Prompt` can be `brief`, as the judge's is, which asks even a model that explains its decisions for one short sentence; only a brief prompt says so in its cache key, so every other prompt's answers stay cached.
- Every error is an `AiError`, a `PlanError` whose sentence is written in the client and never holds a key, a value, or the provider's own text, and it is raised with the provider's error left out of its traceback.
- `decide_all` asks about many payloads with at most four calls going at once and no more than eight waiting, and gives the answers back in the payloads' order, as the research pipeline does, so a failure still keeps every answer before it.
  When the work stops, any later answer that already came back is kept too, so a run stopped at OpenRouter's daily limit asks none of them again on the next Run.
- `AnswerCache` keeps the answers in `crosswalk/<canvas-name>/ai-cache/<provider>-<model>.json`, under the SHA-256 of the provider, the model, the prompt's version, the template's version, and the exact data the request sends, prompt text included.
  The file carries `CACHE_SCHEMA_VERSION`, and one of another version is read as empty.
  It is written whole and renamed into place every 100 new answers and whenever the work stops, so an interrupted run resumes from its last checkpoint without paying twice.
  Unlike a run's step cache, it is kept after the run, because its answers were paid for; deleting it asks again.

### Match decisions

A match template gives every row one of two answers, `match` or `no_match`.
There is no uncertain answer, no threshold that withholds a match, and no approval step.
Each decision records its source, its reason, and, for an AI decision, the model and the AI's confidence.
The name match's rules give the sources `exact` (the trimmed names are equal), `cleaned` (equal after the chosen cleaning), `identifier` (paired by an identifier alone), and `none`; a fuzzy step gives `fuzzy`, and an AI step gives `ai`.
Reviewed pairs, a card of name pairs the person already trusts, are applied before any rule and give the source `reviewed`, as the research pipeline this grew from applied its reviewed company relationships first.
Each pair says a near name is the far name ("same", "yes", "true", or "1", or a blank verdict) or never is ("never", "no", "false", or "0"), read ignoring case, and its names are cleaned as the match cleans the data's.
A "same" pair matches the row with every far row of that name, with the reason "a reviewed pair", and a "never" pair takes its partner out of what the rules find, leaving the row no_match with the reason "a reviewed pair says these are different" when none is left.
A verdict it cannot read stops the run with a sentence naming its row and column, never the cell, though the check on made-up data counts it as same.
The reviewed card is read as it stands after its steps and is an input of the match's cache keys, so a change to it is worked out again.

How deep a name match goes is its `depth`: rules only, as a plan saved before it means, or a fuzzy step on raw names (trimmed) or on names cleaned as the match cleans them.
Reviewed pairs and the rules, exact names among them, always decide first, and the fuzzy step looks only at the rows they left with no match, so it never changes a match they made.
It finds each such row's closest far names, up to the number of candidates set (1 to 10), leaving out a far name a "never" pair rules out and far rows the identifiers do not let pair, as the rules would.
Spelling similarity is the Sorensen-Dice coefficient of the two names' sets of three-letter pieces, each name padded with a space at each end, from 0 to 1.
A set measure lets an inverted index of pieces, ordered rarest first, block the search exactly by prefix and size filtering, so no two names are compared unless they can reach the floor of 0.6 (or the similarity to match at, when lower), and the result is what comparing every pair would give.
A fuzzy step saved before the lexical stage, with no `lexical`, scores close names by this spelling similarity alone and decides exactly as it did; on a laptop, 5,000 unmatched rows against 20,000 far names take about two seconds.

A fuzzy step with `lexical` (`{ version: "1", kind, scorers }`, `templates/lexical.py`) scores close names with the lexical stage, which every new close-name step gets:

- The `kind` is `people`, `organizations`, `drugs`, `places`, or `other`, guessed from the two columns' names (`guessNameKind` in `plan.ts`) and asked on the settings.
  Each `scorers` entry (`accents`, `wordOrder`, `initials`, `nicknames`, `typos`) has `on` and a `weight` from 0 to 1, the credit a word earns when it agrees only that way; the defaults are 1, 1, 0.9, 0.95, and 0.92.
- Standardize: accents and other scripts fold to plain letters (anyascii); a person's "Last, First" reads as First Last and titles and Jr. are set aside; companies spell out abbreviations (Intl, Mgmt) and drop legal forms (Inc, Corp) after the first word; drugs drop doses and salts; St and Ft are spelled out as Saint and Fort, and places treat County or City as weak.
- Find candidates: the far names today's spelling search finds, plus those sharing one of the near name's three rarest strong words (a word on more than 2% of far names, at least 50, only when it is the rarest), a nickname for people (the Apache-2.0 list in `templates/data/`), or whose first letters a short all-capitals near name spells, so an acronym such as LFIC is offered, built with and without the legal form.
- Score: words pair one to one in any order, each pair earning 1 for the same word or a scorer's weight for an accent, a nickname, an initial, or a typo (one letter off in a word of five letters or more, a doubled letter in one of four, or two letters off, for 0.04 less, in one of twelve or more, by rapidfuzz's OSA distance; never for drugs), and each word counts by how rare it is among the far names (IDF); the share of credit both ways is combined as a harmonic mean, times the word-order weight when the order crosses.
  People compare surnames first, a surname earning typo credit only as any word does, so Li and Lin stay two surnames, then first names, and a conflicting middle name costs 0.05.
  The score is never below the spelling similarity, and a far name written several ways, such as two rows that clean to the same name, is scored by its best way, so the order of the far rows never matters.
- Vetoes, with no AI step only: two names whose numbers, Jr. and Sr., or North and South differ are never alike, whatever their spelling.
  With an AI step nothing is vetoed: a name with such a difference is offered like any other close name, and the AI decides.
- Clear winner, with no AI step: the closest name is a match at the similarity asked for only when it is at least 0.04 ahead of the next, or 0.1 ahead by spelling; when it rests on an acronym, or in part on an initial, a middle initial included, it is offered, never matched.
  The reason says what the score rests on, such as "closest name, 0.97 similar, by word order and a nickname", and a row left unmatched says why, such as "the closest name is not clearly ahead of the next", "the closest name agrees in part by an initial", or "the close names were ruled out: numbers differ".
- Nothing is learned from the data but how rare each word is among the far names, and nothing is random, so the same names give the same decisions in any row order.
  On a laptop, 5,000 unmatched rows against 20,000 far names take about six to seven seconds.
- There are two modes. With an AI step the stage finds and orders the candidates and offers the AI every one scoring at or above the AI threshold (default 0.60), the closest first and at most the number of candidates set (default 10); the AI step and its prompt are unchanged.
  With no AI step the stage picks the best lexical match, the closest name, only when it scores at or above the minimum score (default 0.90), else the row has no match.
  The AI threshold, the number of candidates, and the minimum score are editable in the match's settings, each with its default, and are part of the decisions' cache key.
- A version the runtime does not know is refused with "<link> scores close names in a way this version of Crosswalk does not know. Choose close names again."; the settings show a step saved without `lexical` with a note, "This plan scores close names the older way", and a button that switches it to the stage.
- On a set of 4,509 public names (members of Congress and candidates, companies, drugs, cities, counties, countries, universities, and federal agencies, with their right partners), the stage at 0.90 matches 2,185 rightly with 55 wrong partners and reaches 72.0% of names; spelling alone matched 991 with 9 wrong and reached 57.7%.
  These lists are in the runtime's tests, and a test fails when a change matches fewer than 2,150 rightly, more than 70 wrongly, or reaches fewer than 70% of names.

Candidates are ordered by similarity and then by the far name's text (with the lexical stage, by its score, then similarity, then text), so they are the same on every run and in any order of the rows.
With a similarity to match at, the closest name at or above it is a match with every far row of that name, with source `fuzzy`, its score, and a reason such as "closest name, 0.93 similar", the score rounded down to two decimals.
Two names equally close at the top make no match, with the reason "two names are equally close", and a closest name under the similarity makes none, with the reason saying how close it was.
Without a similarity, fuzzy matching only finds candidates for an AI step, and the row stays no_match with source `none` and a reason such as "3 candidates found for the AI step"; a fuzzy step with no AI step must have a similarity, which the contract and the runtime both check.
A decision also holds its `score`, null for a rule, and its `candidates`, a list of the far row, the far name as written, and the score, kept in the decisions file on the machine.
A depth of rules only is left out of the decisions' cache key, so a plan saved before depths keeps its cache, and any other depth is part of it.
A decision holds the near row, the partners' count and rows, the first partner's row, the near and partner names as read and as compared, and a short plain reason that names columns but never quotes a cell; confidence and model are null for a rule.
Decisions are cached under a step key of their own, and a run writes them to `decisions/<stepId>.parquet` in its folder; an estimate writes none.
Cell values in them never leave the machine: the server sees only the counts by source.
The person chooses, per name match, to keep them in the run's folder only, or also as two columns on the near card, `Bring over <n> match source` and `Bring over <n> match reason`.

### The AI matcher

An AI step at the end of a name match chooses among the close names the fuzzy step found, for the rows still without a partner.

- The depth's `ai` is `null` or `{ promptVersion }`, and needs a fuzzy step.
  The model and what each column sends are the Bring over's run choices, `runChoices.aiSteps[<Bring over id>]`.
- With an AI step, the fuzzy step only finds candidates, using the AI threshold and the number of candidates, and takes no minimum score to match at: the AI decides every row the rules left that has candidates, and the contract and the runtime refuse a plan that sets both.
- Reviewed pairs and the rules decide first, so the AI never changes their decisions, and a "never" pair or identifiers that disagree keep a far name out of the candidates, so the AI can never pick it.
- Each question goes through `gate_match`, and every question is gated before anything is sent.
  Rows that would send exactly the same thing are asked once, and the answers are kept in the AI cache, so a run asked again or resumed asks only what it has not.
- The answer is a candidate's number or `none`, with a confidence; a model that explains its decisions also gives its reason.
  A number with no candidate, or anything else, is no_match with the reason "the model's answer was not one of the candidates", so the AI never invents a partner.
- Every row it decides gets source `ai`, the model, the confidence, `aiAnswer` (what it answered), and a reason: the model's own, or one written for it, such as "System 1 chose candidate 2" or "System 1 chose none of the candidates".
  A pick matches the row with every far row of that candidate's name that the identifiers let pair.
- An estimate, a measure, and the check on made-up rows ask nothing.
  An estimate counts the distinct questions a run would ask and prices them with `estimate_match`, and its decisions and Bring over are cached apart from a run's, so a run never reuses an estimate's unasked rows.
- The prompt is fixed and versioned (`AI_MATCH_PROMPT_VERSION` in `plan.ts`, `PROMPT_VERSION` in `ai_match.py`, both "1").
  Its only part the person writes is the note on the link, which ends the instructions as "The person who set up this match noted: <note>", unless instructions were written from it for the matcher, below.
  The question is `same_entity`, the choices are `1` to the number of candidates and `none`, and the task and instructions are:

> Decide which of the numbered candidate names, if any, is the same entity as the near name.
>
> The row holds one name from the near file, in the columns whose names start with "near:", and the close names found for it in the far file, in the columns that start with "candidate 1:", "candidate 2:", and so on, the closest first.
> Beside each name are its identifiers, such as a state, a ticker, or a CUSIP, as evidence: an identifier that agrees makes the two more likely the same entity, one that disagrees makes them less likely, and a blank one says nothing.
> A candidate is the same entity only when both names refer to the same organization or person, not to a related one such as a parent, a subsidiary, or another with a similar name.
> Choose the number of the one candidate that is the same entity, or none when no candidate is.
> Never choose a number that has no candidate in the row.

- The command hands the run the keys it holds for that run, and the runtime passes them only to the client that calls the provider.

Instructions written from the note:

- When the person presses "Write instructions from this note" on a name match link that has an AI step and a chosen matcher, the server calls Claude Opus 5.5 (`WRITER_MODEL` in `apps/api/src/ai/match-writer.ts`, the chat's model) with the person's Anthropic key, at effort high and `max_tokens` 8000, with the chat's server-side fallback, and a structured answer.
  The route is `POST /sessions/:sessionId/match-instructions` with `{ linkId, provider, model, revision }`; the server reads the note and the columns from the canvas it holds, answers the written fields, and saves and logs nothing, and the browser saves them in the plan as an ordinary change.
- The writer is told which matcher reads the instructions, from its tier in the model registry: for a System 1 model (`system1`) it writes a short, concrete, literal definition with at most three exceptions, and for any other model a fuller one with the principle behind "the same" and how to weigh the identifiers.
  It sees the note and the matched columns' names, types, and profiles, never a cell value or a confidential column, and is told to use only the note, to write no example names, and never to tell the matcher to choose outside the candidates.
- The result is kept in the link's `depth.ai.written`, by `provider/model` of the matcher, as `{ writerVersion, model, audience, note, sameWhen, notSame, identifiers, unsure }`, with `writerVersion` `MATCH_WRITER_VERSION` ("1") and `note` the note it was written from.
  A plan whose written instructions name an earlier note, or a writer version Crosswalk does not know, has a problem and cannot run until they are written again or the note is put back.
- For a matcher with written instructions, the runtime sends the fixed layout lines, the written definition (`sameWhen`, "Not the same entity: <notSame, separated by semicolons>.", then `identifiers` and `unsure` when they are not empty), and the fixed lines that give the answer and forbid a number with no candidate; the definition that "the same" means the same organization or person and the raw note are left out.
  `Prompt.parts()` adds `writer_version` only for such a prompt, and the written text is in the instructions, so it is in the cache key; a matcher with none, a link with no written block, and every plan saved before them send exactly the prompt above, so saved answers still count.
  `AI_MATCH_PROMPT_VERSION` stays "1".
- The audit judge keeps reading the raw note, so a writer that misread the note shows up as lower measured accuracy.
- `run.json` records for each AI match, when instructions were written, the instructions as sent (`instructions`), the writer's model (`writerModel`) and its version (`writerVersion`).

How it is shown:

- "Also ask an AI" in "How far should matching go?" opens "Which matcher?", with an Advanced fold under it holding the cleaning, which names the fuzzy step compares, and how many close names it offers for each row.
- "Which matcher?" offers three kinds from the whole registry: "System 1 matches" (Perplexity's Decider V1.3 through OpenRouter, free, answering with a choice and a confidence), "Cheaper models that explain each decision", and "More expensive models that explain each decision".
  Each model shows its provider, about how many requests this match takes, from the distinct names the measure found without a partner, and its estimated cost from `estimateMatch`; a model whose provider the person has no key for says so and cannot be chosen.
- The Bring over dialog keeps the choice for the Bring over it makes, and a link's panel writes it for every Bring over that pairs through the link.
  A confidential name starts as tokens, the one way it can go, which the estimate screen still shows and lets the person change.

### Classify and Extract

Classify and Extract are AI steps on a card: each asks a model about every row, one row at a time, and adds one column under the name the person gives it.
They are `templates/ai_rows.py` in the runtime, and their prompts and new columns are `packages/contract/src/ai-steps.ts`.

- A Classify step is `{ name, columns, categories, allowUnsure, allowOther, note, keepDecisions, promptVersion }`, and an Extract step `{ name, columns, field, valueType, note, keepDecisions, promptVersion }`, where `valueType` is `text`, `number`, or `date`.
- Classify adds `<step id>:category`, holding one of the person's categories, or `Unsure` or `Other` when they allow it.
  Extract adds `<step id>:value`, holding the field as text, a number in plain digits, or a date written `YYYY-MM-DD`, blank when the row does not hold it.
- With `keepDecisions` set to `output`, either also adds `<step id>:confidence` and `<step id>:reason`, named `<name> confidence` and `<name> reason`; with `run_folder`, the default, they are kept only in the run's `decisions/<step id>.parquet`.
- The new columns' ids, names, and types are `madeColumns` in the contract and `made_columns` in the runtime, and `fixtures/ai-steps.json` holds the two to the same answers, with the rows a fake model's answers give.
- Each row goes alone through `gate`, every row is gated before anything is sent, and rows that would send exactly the same thing are asked once.
  A row whose columns are all blank is not asked, and stays blank with the reason that there was nothing to read.
- Every answer is kept in the AI cache, so a run asked again, or resumed after it stopped, asks only what it has not.
- Each row gets a confidence, and a reason: a model that explains its decisions gives its own, and a System 1 model, which gives none, gets one written for it, such as "System 1 chose company."
- An answer that is not one of the categories, a number or a date that does not read as one, or an answer that does not read at all, leaves the row blank with its reason, so the step never invents a category or a value.
  A category answered in another case or with other spaces is read as that category; a number may have thousands separators in their usual places, and nothing else.
- Extract needs the text of its columns, so the gate refuses a column of it sent as tokens and any confidential column, and the step refuses a model that does not write its answer; Classify may send a confidential column as tokens, like any AI step.
  The columns either makes are confidential when any column it reads is.
- An estimate, a measure, and the check on made-up rows ask nothing: an estimate counts the distinct rows a run would ask about and prices them with `estimate_rows`, and its answers are cached apart from a run's.
- Each step's run choices are kept under its own id, like any AI step's, and each must choose an audit before a run, as described under The auditor.
- The prompts are fixed and versioned (`CLASSIFY_PROMPT_VERSION` and `EXTRACT_PROMPT_VERSION` in `plan.ts`, both "1", and `AI_ROW_TEMPLATE_VERSION`, "1").
  Their only part the person writes is the note, which ends the instructions as "The person who set up this step noted: <note>".
  The step's panel shows the prompt as it will be sent.

Classify asks the question `category`, with the person's categories as its choices, each meaning `The row belongs in the category "<category>".`, then `Unsure` ("The row does not show enough to tell.") and `Other` ("The row fits none of the categories.") when allowed.
Its task and instructions, with Unsure allowed, are:

> Put the row into the one category that fits it best.
>
> The row holds the columns this step reads, each under its name on the card.
> Choose the one category, of those listed, that fits the row best, reading every column it holds.
> Answer Unsure when the row does not show enough to tell.
> Never answer with a category that is not listed.

With Other allowed it adds "Answer Other when the row fits none of the categories." after that, and with neither allowed it says "Choose the closest category even when none fits well, and say so in your reason." instead.

Extract asks the question `value`, writes its own answer, and offers no choices.
For a field such as "the amount claimed, in dollars", to be written as a number, its task and instructions are:

> Find one field in the row: the amount claimed, in dollars.
>
> The row holds the columns this step reads, each under its name on the card.
> Write the field as the row gives it, as a number in digits only, such as 1234.5, with no thousands separators, units, or currency signs.
> Leave the answer empty when the row does not hold the field, and never guess a value the row does not show.

A text field is written "as text, with no words of your own around it", and a date "as a date written YYYY-MM-DD, such as 2019-03-01".

### The auditor

The auditor is modeled on how accuracy was checked by hand in this repo: `scripts/evaluation/sample_final_audit.py` draws the sample and `scripts/evaluation/score_company_group_holdout.py` scores it.
It is `runtime/src/crosswalk_runtime/audit.py`, and its choices and costs are `packages/contract/src/audit.ts`.

| Audit     | Sample                                                            | Judge                                             |
| --------- | ----------------------------------------------------------------- | ------------------------------------------------- |
| `deep`    | 100 rows from each of the AI's matches and the rows with no match | A more expensive model, unless the matcher is one |
| `wide`    | 40 rows from every group                                          | A cheaper model, unless the matcher is one        |
| `custom`  | The rows from each group the person sets, 30 at first             | The model the person picks                        |
| `by_hand` | The rows from each group the person sets, 20 at first             | The person, in a verdict sheet                    |
| `none`    | None                                                              | None                                              |

- **Choosing.**
  Each name match's audit is part of the plan's run choices, `runChoices.audits[<Bring over id>] = { kind, judge: { provider, model } | null, perGroup?, seed }`.
  There is no default: the estimate screen asks under "How each name match is audited", and "Write the files" stays off until every name match with fuzzy or AI decisions has chosen.
  A name match by its rules alone needs none, and its choice reads "Rules alone are not audited."
  An AI judge sends what the AI step was agreed to send, so it is offered only for a match with an AI step; a match with a fuzzy step alone can be audited by hand or not at all.
  The seed is drawn in the browser when an audit is first chosen and kept when the kind changes, so a sample can always be drawn again.
  `auditProblems` names what stops a run: a match with no audit, an AI judge where there is no AI step, and a judge that is missing, not in the registry, or the matcher.
  The server checks it before a run is started, and the runtime again before a run's folder is made; an estimate needs none.
- **Costs.**
  Each choice shows what it would sample and cost from `estimateAudit`, a pure function like `estimateMatch`: at most the rows per group, or the group's size when smaller, for each group it samples, and for a judged audit one request a row, priced as a match question with a short answer.
  An estimate asks no AI, so the AI's matches and the rows with no match are counted at most, and the screen says "At most".
- **Groups.**
  A name match's decisions fall into the AI's matches (`ai`), the rule and fuzzy matches (`rules`: exact, cleaned, identifier, and fuzzy), and the rows left with no match that had close names to choose from (`unmatched`, the AI's "none" among them).
  Reviewed pairs are trusted and never audited, and a row with no close name gave nothing to choose from; both are counted as not audited, and the output pane says so.
- **Sampling.**
  Seeded, without replacement, and stratified: each group is sampled on its own, over distinct pairs of near and partner keys, so a name that appears a thousand times is judged once.
  The groups are drawn in a fixed order from one `random.Random(seed)`, so the same seed and decisions always give the same rows.
  The seed and the sampled rows, by their row on the near card, are written to run.json; no key or value is.
- **Judging.**
  The judge must be a different model from the matcher, and a different tier is preferred; the same model is refused with "<Bring over> would be judged by <model>, the model that made its matches. A model cannot check its own answers, so choose a different judge."
  It sees the same gated payload as the matcher, through `gate_match` with the judge's provider and model and the AI step's column choices, so a confidential column still goes only as tokens.
  A match is sent with its partner as candidate 1, then its other close names; a row with no match is sent with its close names.
  Its prompt is fixed and versioned (`JUDGE_PROMPT_VERSION`, "1"), brief, and ends with the person's note on the link, like the matcher's.
  An answer that does not read counts as unsure.
  The judge's answers are kept in the AI cache like the matcher's, so a run asked again pays nothing twice.
  A judge that fails, or a gate that refuses, fails that audit with its plain sentence and leaves the run's files as they are.
  For a row with no match, its instructions say instead that the close names are in the "candidate" columns and that the match decided none of them is the same entity, and `correct` means no candidate is.
  The question is `decision_right`, the choices are `correct`, `wrong`, and `unsure`, and the task and instructions for a match are:

> Judge whether a name match decided this row rightly.
>
> The row holds one name from the near file, in the columns whose names start with "near:", and the name the match paired it with, in the columns that start with "candidate 1:".
> Any further candidates, "candidate 2:" and on, are other close names the match could have chosen.
> Beside each name are its identifiers, such as a state, a ticker, or a CUSIP, as evidence: an identifier that agrees makes the two more likely the same entity, one that disagrees makes them less likely, and a blank one says nothing.
> Two names are the same entity only when both refer to the same organization or person, not to a related one such as a parent, a subsidiary, or another with a similar name.
> Answer unsure when the row does not show enough to tell, and give a one-line reason.

- **Scoring.**
  Accuracy is correct over correct and wrong, per group and over all groups, each group weighted by its rows.
  Unsure verdicts are left out of it, and counted on their own.
  Each accuracy has its 95% Wilson interval; the overall one is Wilson's at the effective sample size of the weighted estimate, p(1 - p) over its variance, which for one group is exactly that group's interval.
- **Reporting.**
  run.json keeps each audit with its sampled rows and its sheet, and the run's result carries it as `audits`, counts only (`auditReportSchema` in folder.ts).
  The output pane shows, under the name match's counts, "Accuracy 94% (90 to 97%), judged by Claude Haiku 5.5 on 120 sampled rows", with how many unsure verdicts were left out, and each group's verdicts and the rows not audited when it is opened.
  An audit of `none` reads "Not audited."
- **Sheets.**
  A judged audit writes its sample with each verdict and the judge's reason to `audits/<stepId>-<kind>-<seed>.csv` in the run's folder, on the person's machine only.
- **By hand.**
  A by-hand audit writes the same sheet with an empty Verdict column, which the command opens on the person's computer, as it opens examples, unless it was started with `--no-browser`.
  The person writes correct, wrong, or unsure in each row (right, yes, no, uncertain, and the like are read too, ignoring case) and saves it.
  `crosswalk audit [sheet]`, run in the data folder, scores it, or the one sheet still waiting when none is named, prints the accuracy and each group, and saves the score in the run's run.json.
  A sheet not done yet, a verdict it cannot read, or a row that is not one the audit sampled is refused with the sheet's row numbers, never what was written in them.
  The canvas shows the score the run reported, so a sheet scored later is read in run.json and the terminal.
- **Classify and Extract.**
  Each Classify and Extract step chooses its audit the same way, and every audit is offered for it.
  Its answers fall into two groups: the rows the AI answered (`ai`, shown as "Rows the AI put in a category" or "Rows the AI found a value for") and the rows it was asked about and left blank (`unmatched`, "Rows left blank"); deep and wide both sample the two.
  Rows with nothing to read were not asked, so they are counted as not audited (`notAudited.nothingToRead`), and the sample is drawn over distinct inputs.
  A step that reads a confidential column gives confidential answers, which no AI judge may see, so it is offered an audit by hand or none.
  Its judge sees the row's columns as the step was agreed to send them, and the step's answer beside them, read from the card just after the step, through the same gate; the judge's prompt (`ROW_JUDGE_PROMPT_VERSION`, "1") is brief, names the categories or the field, and ends with the step's note.
  An estimate counts the rows with something to read as the most either group could hold, and a judge's request is priced as the row's question with its answer: 350 + categories x 15 + (columns + 1) x 40 tokens in, and a short answer out.
  Its sheet has the answer, what the row read, the reason, the AI's own answer, the confidence, the model, and the row on the card.
- **No feedback.**
  The auditor never changes the output it audited, and its sample is never used to tune a prompt or a template.

### Examples to see

- After a run, every step that made a judgment (a name match that is not exact, an AI match, a Classify, an Extract) offers "See examples" on its card.
  See examples is built for name matches; Classify and Extract keep their answers in the run's folder for it, and their own button is still to come.
  For name matches, the button is under each Bring over's counts in the output pane, once the run has written its folder.
- The browser asks how many (20 at first, from 1 to 500) and which kind (matches, rows with no match, both, or, once the run was audited, the audited rows), and sends only that request to the command.
  It is the `examples` command, `{examplesId, runFolder, stepId, kind, count}`, which the server passes on like a measure.
- The command draws the examples on the user's machine from the run's decisions file, with a seed it chooses, so the same seed always gives the same rows.
  For both, the count is split in half, the odd one going to the matches, and a kind with fewer rows than its half leaves the rest to the other.
  A count larger than there are takes them all.
- It writes them to `examples/<stepId>-<kind>-<seed>.csv` in the run's folder, one row per example: the decision, its source, its reason, its score, the near name and key, the partner name and key, the number of partners, the row on the card, and the closest names a fuzzy step found, one a line with its score.
  The closest names are numbered, and the AI's answer, its confidence, and its model follow, blank for a rule's decision.
  Last come the audit's verdict and why, read from the audit's sheet, blank for a row the audit did not sample.
- It opens the file with the computer's default app for it (`open` on macOS, `xdg-open` on Linux), unless the command was started with `--no-browser`, and says so in the terminal.
- It answers the server with the file's name, how many matches and rows with no match it holds, and whether it was opened; no example passes through the server.
- A run whose decisions are gone, or a command that is not connected, gets a plain sentence in the dialog instead.
- The seed and count are added to the run record, and drawing examples never changes an output: only `examples/` and `run.json` are written.

### Sample pairs before a run

- Every link and every Bring over, proposed or drawn, offers "See sample pairs" before any run: in the link's panel, in the Bring over dialog once a pairing is chosen, under a Bring over step in its card's steps, and on a card a Bring over made.
  It needs no AI and no key, and looking never changes the plan.
- The browser sends the plan on screen and `{near, far, pairing, afterStep, count}`, which the server passes on to the command as the `pairs` command, like a measure.
  `count` is 20, the most is 500. `afterStep` says where on the near card the pairing is made: after that step, before any with null, or after all its steps when left out, so a Bring over step's pairs come from its card as it stood just before it.
- The command works out both cards on the real files as a measure does, proposed parts read as accepted, and pairs them by the rules alone, never asking an AI step.
  It works out the near card only up to that point, so a later step that cannot be worked out never stops the draw.
  It draws `count` of every pair, or every pair when there are fewer, with a seed it chooses, so the same seed gives the same pairs, in the near card's order.
- It writes them to a new `sample-pairs/<near>-<far>-<seed>.csv` in the canvas's folder, never over another file and never through a link out of the canvas, one row per pair: the pair's number, its row on each card counting from 1, how many partners the near row has, then every column of the near row and of the far row, each headed with its card's name.
- When any heading or cell begins like a spreadsheet formula (with =, +, -, @, a tab or a carriage return, and is not only a number), the same CSV is named `.txt` instead, and the command opens it in a known text editor it names, never the app the file is tied to, so every value stays as written and no spreadsheet runs it as a formula: `open -a TextEdit` on macOS, and on Linux the first of a fixed list of editors (GNOME Text Editor, gedit, Kate, KWrite, Mousepad, Xed, Pluma) that is installed, the one plain text is tied to first, started with `gio launch`. An app plain text is tied to that is not on the list is never used. When no listed editor is found or a start cannot be confirmed, the file stays in the folder and the terminal and browser say to open it in a text editor, not a spreadsheet. Crosswalk supports macOS and Linux; the command's Notepad branch is only exercised by an isolated test.
- It opens any other file as See examples does, and answers the server with the file's name, how many pairs it holds, how many the pairing makes, whether it opened it, and whether it is text; no pair passes through the server.
- A pairing that pairs no rows, or a command that is not connected, gets a plain sentence instead.

### Evaluation across runs (later)

- A frozen holdout: a seeded sample of rows saved once with the user's verdicts, kept in the canvas folder, and scored again by every later run of the same plan, so accuracy can be compared over time.
- Comparing two runs: which rows changed answer between them, and the accuracy of each on the same holdout.
- Ablations: running a plan with one part switched off, such as the reviewed pairs list, to measure what that part adds.
- A holdout's verdicts are never used to tune a prompt, a cleaning, or a threshold, as with the auditor.

## Script languages

The Plan is language-neutral, so one Plan can compile to more than one target.

| Target                 | Status | Notes                                                                           |
| ---------------------- | ------ | ------------------------------------------------------------------------------- |
| Python                 | First  | The default. The CLI provides the runtime.                                      |
| Stata `.do` for models | Later  | Stata is licensed, so the CLI detects a local install and cannot bundle one.    |
| R                      | Later  | The CLI provisions R, and each template needs an R version with the same tests. |

The target is inferred from the conversation and the user's profile.
A user who never mentions a language gets Python and is not asked.
A target is only offered once every template a Plan needs exists and is tested for it.

## Repo layout

```
projects/Crosswalk/
  apps/
    web/               # Next.js canvas, toolbar, chat, and output pane, static export
    api/               # Hono server: accounts, linked computers, AI keys, live session relay, AI planning
  packages/
    contract/          # shared by web, api, and cli: dataset cards, card geometry, the Plan
                       # and its formula parser, canvas.json and the live session protocol
  cli/                 # Python CLI: link, canvas folder, scan, profile, compile, run
  runtime/             # Python runtime library: templates, formulas, AI client, auditor
  registry/            # model registry
  spec/                # this constitution
```

Crosswalk lives at `projects/Crosswalk/` inside the Lex Machina project, because that project is where the job being replaced is done.
It is self-contained, with its own git repository, dependencies, and tests, so the folder can be moved anywhere.
The Lex Machina project's rules still apply to it: Crosswalk's code and tests never read `folder1/` or the `data/`, `outputs/`, and `legacy/` links, and its tests use synthetic data, or openly licensed public data with its source and license noted beside it, such as the public name lists the name match is checked against.

## Hosting

How the code in the repository runs, since Phase 13:

- Crosswalk runs on Cloudflare Workers, on the paid plan I already have, at `crosswalk.nilaygautam.com`, whose DNS is already in Cloudflare.
  Its use fits inside what the plan includes, so the site costs nothing beyond the plan.
- One Worker serves everything from one origin, so there is still no CORS.
  The static web build is served as the Worker's static assets, from the edge, without running any code.
  The API is the same Hono app, which runs on Workers as it does on Node.
- A Worker starts in milliseconds, so the site scales to zero and nobody waits for it.
- Each live session is one Durable Object, named by the session.
  The browser and the command each hold a WebSocket to it, and it relays between them as the server's memory does today.
  It keeps the session's state in memory only and never writes it to its storage, so the rule that nothing about a canvas is stored still holds.
  When the object is restarted or put to sleep, the command sends its saved state again, as it does today after a server restart.
- Because sessions no longer share one process, nothing limits the site to one copy.
- Accounts are in D1, and custom tool packages in R2.
- The remote MCP server is a route of the same Worker, signed in to with the Crosswalk account, and it reaches the user's command through that session's Durable Object.
- The chat's calls to Anthropic stream through the Worker; waiting on a stream does not count against a Worker's processing time.
  A reply that is saying nothing writes a comment line every second, because a browser that has left is only noticed when something is written to it, and a stopped chat must stop calling the model.
- Secrets (`auth-secret`, `ai-key-secret`, the Resend key, the Google client secret) are Worker secrets.
  `ai-key-secret` is carried over from Azure unchanged, or every stored key becomes unreadable.
- `wrangler.jsonc` in the repository describes the Worker, its database, bucket, and Durable Object, and replaces the Terraform files and the Dockerfile.
- Locally, `pnpm start` builds the web app and serves it with the API at `localhost:8787` in the local Workers runtime, with D1 and the Durable Objects on the laptop.
  `pnpm dev` does the same with live reload, with the web app on port 3210 forwarding `/api` to the server.
  `apps/api/scripts/serve.mjs` starts both: it makes the two secrets in the data folder on the first start, applies the migrations to the local database, and runs `wrangler dev`.
- Better Auth needs Node's `AsyncLocalStorage`, so the Worker runs with the `nodejs_compat` flag.
  Crosswalk's own server code imports no Node module.
- An email sent after the answer has gone out is kept going with the Worker's `waitUntil`.
- The API's tests run in Node against the same rooms held in memory, and `apps/api/test/worker.test.ts` runs the real Worker in the local Workers runtime, with real sockets, and then searches everything the runtime wrote to disk, the Durable Objects' storage included, for anything about the canvas.

Where the hosted site is until it is moved:

- One container on Azure Container Apps in the environment it shares with Stepwise, with its accounts in a database of its own on Stepwise's Postgres server, running the last build made before Phase 13.
- The wait on a first visit comes from three things there: the container scales to zero and takes seconds to start, it compiles its TypeScript with `tsx` each time it starts, and it migrates the database before it answers.
- Until the move, the container is kept awake with one copy always running (`min_replicas = 1` in `infra/terraform`), paid from the Azure credit.
- The move is done once, by hand, as `infra/README.md` lists step by step.
  The new command cannot talk to the old site, so this code is merged to `main` only as part of the move.
- After the move, the Azure container, registry, and `crosswalk` database are removed, and Stepwise keeps its own.

What was considered and not chosen:

- Keeping Azure and one copy always on: the smallest change, but it pays for an idle server once the student credit ends and still limits the site to one copy.
- A small always-on server of my own: almost no code change, but a machine to patch and watch.
- Keeping Postgres on a host that sleeps: the database would then be the thing that wakes slowly.

In both:

- The server stores only accounts, sign-in sessions, linked computers, sealed AI keys, toolbar arrangements, and custom tools, and later credits and their usage.
  Live sessions are held in memory, so a restart ends them, and each command opens its session again with the canvas state it saved.

## Security and privacy

- The user's files stay on their machine. Cell values leave it only for an AI step the user approves, and only to the AI provider the user chose, which for OpenRouter passes them on to the model's maker.
- The server stores accounts, sign-in sessions, linked computers, and encrypted AI keys, and later credits and their usage.
- It holds a canvas's schema cards, profiles, Plan, chat, and run status in memory only, while its command is connected and for 5 minutes after, and never writes them to its database or logs.
- It never stores or receives a cell value.
- The command downloads a release's `install.sh` from GitHub and runs it only when the person chooses to update or runs `crosswalk update`, only for the version it found.
- The command's update check asks GitHub for the newest release number at every start except `--offline` and `--show`, sending only `crosswalk-cli/<version>`, and nothing about the files, the account or the computer.
- Canvases, Plans, chat history, run records, and audit results are saved only in the data folder, on the user's machine.
- Cell values go only to an AI provider, only for an AI step or its audit, only for the columns the user agreed to, and directly from the user's machine; OpenRouter passes them on to the model's maker.
- An AI key is given only to a CLI linked to the same account, for one run, and is held in memory.
- The approval page shows what will be sent before it is sent, and the estimate screen shows what a run will do before it runs.
- A script is compiled on the user's machine from templates that shipped with the CLI, and from the custom tools the user installed.
  A custom tool is the only code that can arrive from the server.
  It is checked on the user's machine before it is installed, whoever published it, and it runs only in a closed-off process with no network and no access to the user's files (see "Custom tools" under Templates).
- A custom tool's copy on the account and in the marketplace holds no file name, column name, or value from the user's files, and never a private test or the conversation that built it.
- Crosswalk never starts another maker's assistant and never holds its sign-in.
  An assistant the user connects through MCP is given Crosswalk's own tools only, none of which reads a file, and a cell value only when the user chooses to show rows to the tool builder.
- The remote MCP server passes tool calls to the user's running command and stores nothing about a canvas, like the rest of the server.
- A ChatGPT plan token is kept by the command in the operating system's keychain and is never sent to Crosswalk's server.
- Whether a dataset's license allows sending values to an AI provider is the user's call.
  Crosswalk shows the columns and asks, and does not guess.

## CI/CD

- Every pull request runs Biome, Ruff, type checks, Vitest, pytest, a build, and the Playwright suite with the real CLI.
- A merge to `main` deploys the site, by applying the D1 migrations and then `wrangler deploy`, once the repository variable `CLOUDFLARE_DEPLOY` is `true`, which is set when the site moves.
- The No waiting workflow asks the site for its first page and first API answers twice a day, each once and unwarmed, and fails if one takes a second or more.
- The installer is `apps/web/public/install.sh`, attached to each release; the release notes tell people to run it again to update, which the command also does for them. The installer's `CROSSWALK_QUIET` switch leaves out its closing "Done. Open a terminal" lines, for that use.
- Merging to main publishes a release of the CLI and the runtime by itself, when the merge changes what people download.
  The version comes from the merged pull request's title and stays below 1.0; a pull request titled exactly `chore: release 1.0.0` declares 1.0.

## Quality bars

- **Same answer as by hand.**
  For each template, a reference task done by hand must produce the same output through Crosswalk.
- **Deterministic:** compiling the same Plan twice gives the same script, and a test checks it for every example Plan.
- **Estimates:** the cost shown before a run is within 15% of the actual cost.
- **Resumable:** stopping a run at any point and starting it again loses no paid answers.
- **Audits agree with people:** on the template test sets, an AI-judged accuracy is within 5 points of the by-hand accuracy, or that judge model is not offered for that template.
- **Nothing leaks:** no test can make a cell value appear in anything sent to the server, or a confidential value appear in anything sent to a provider.
- **Nothing kept:** no test can find anything about a canvas in the server's database or logs.
- **Aligned:** every derived column on a multi-value cell has the same number of slots as its source, checked on every run, and Split keeps the per-value columns it splits together aligned.
- **One template per step:** every tool's step has a template with its own test set, and a Plan using every tool compiles to the same script twice.
- **No waiting:** the first page of the hosted site, and its first API answer, arrive in under a second after any length of idle time, measured by a check that runs after a quiet hour.
- **Custom tools stay shut in:** for every way out the check names (a file, the network, a process, the environment), a test tool that tries it is refused by the checker, and, with the checker switched off, is stopped by the closed-off process.
- **Custom tools are deterministic:** every custom tool's tests run twice with the same result before it can be installed.
- **The builder is reliable:** on the held-out requests of the builder test bench, the share of tools that pass their held-out tests is recorded for every builder version and each way of running it, and a version that does worse is not shipped.
- **Accessible:** WCAG 2.2 AA, and everything that can be done by drawing can also be done from the keyboard and from the chat.
- **Zero tolerance:** no lint warnings, and no failing or flaky tests on `main`.
