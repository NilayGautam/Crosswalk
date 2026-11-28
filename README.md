# Crosswalk

Replacing me.

Crosswalk puts your datasets on a canvas so you can describe what you want done with them.
A command line tool reads the files on your machine and sends only column names and a profile of each column.
The constitution is in [`spec/`](spec/): [Mission](spec/Mission.md), [Tech](spec/Tech.md), and [Roadmap](spec/Roadmap.md).

Version 1 is the walking skeleton: accounts, projects, linking the command line tool, schema cards, and a canvas with draggable cards.
Version 2 makes the first output files: `crosswalk` links, scans, and stays connected, the browser approves what is sent, you shape the cards with the toolbar's tools or by chatting, and the command writes every file the canvas describes in your folder.
The toolbar, the output pane, and several files per canvas are the Canvas tools phase of the [Roadmap](spec/Roadmap.md) and are not built yet; the sections below describe what runs today.

## Run it

You need Node 24 and pnpm.
Everything else is installed for you.

```sh
pnpm install
pnpm start
```

`pnpm start` builds the web app and serves it, with the API, at <http://localhost:8787>.
The database is created on first run in `apps/api/.data/`.

Then install the command line tool, once:

```sh
pnpm install-cli
```

## Use it

1. Open <http://localhost:8787> and create an account.
   The account keeps only your AI keys and linked computers; with no command running, the page says to run `crosswalk` in a data folder.
2. Open a terminal in a folder that holds datasets and run `crosswalk`.
   This is the only thing you type in a terminal.
   If the folder already has saved canvases, the terminal first lists them by name, most recent first, with "Start a new canvas" at the end.
   Move with the arrows and press Enter; Enter at once resumes the most recent one.
3. The terminal lists every file it found, and every file it can read starts ticked.
   For a canvas you resume, files that changed or went missing since it was saved are marked.
   Move with the up and down arrows (Page Up, Page Down, Home, and End jump), press Space to untick or tick a file, and press Enter to send the ticked files.
   Pressing Enter at once sends them all.
   A file it cannot send is listed with the reason and cannot be ticked; hidden files are listed too, at the end.
   A file named like `~$firms.xlsx` means that workbook is open in Excel: close it there and start `crosswalk` again.
   With `--all`, or when nobody is at the terminal to press keys (its input is not a terminal, as in a script or CI), the list is skipped and every readable file is sent.
4. The first time, the browser opens a page to link this computer.
   Check that it shows the code the terminal printed, and link it.
5. The browser then opens the approval page.
   A new canvas first asks for its name, with the folder's name filled in.
   The page lists every dataset you ticked with its row count and every column name, and what was not read and why.
   A file you unticked is not sent at all, so it is not listed.
   Mark any dataset confidential, and press Send.
   Nothing goes onto the canvas until you do.
6. The cards appear on the canvas, and the top bar says the command is connected.
   Drag the cards where you want them.
7. Leave `crosswalk` running.
   Press Ctrl+C to stop it, which disconnects the canvas; the browser then says so and nothing can be changed.

Everything about a canvas is saved in the folder, in `crosswalk/<canvas name>/`, and nothing about it is kept on the server.
Running `crosswalk` again in the folder resumes it, and a resumed canvas whose files are unchanged opens straight on the canvas.
When files were added or changed, the approval page opens again and marks what is new or changed.
Deleting the `crosswalk` folder forgets every canvas in it.
To unlink a computer, open Linked devices in the web app, which the Canvas tools phase renames Your computers.

| Command                    | What it does                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `crosswalk`                | Link if needed, choose a canvas, scan, choose the files, open the browser, stay connected. |
| `crosswalk --new`          | Start a new canvas without choosing among the saved ones.                                  |
| `crosswalk --all`          | Send every readable file without choosing them in the terminal.                            |
| `crosswalk --show`         | Print exactly what would be sent, after choosing the files, and send nothing.              |
| `crosswalk --no-browser`   | Print the pages to open instead of opening them.                                           |
| `crosswalk --follow-links` | Also read files and folders that are links to somewhere in this folder.                    |
| `crosswalk --server <url>` | Talk to another Crosswalk server.                                                          |

The tool reads CSV, TSV, XLSX, XLS, Parquet, and Stata `.dta` files.
It never sends a cell value.

Everything it does not read is listed on the approval page with the reason:

- a file of another type,
- a file or folder that is a link, unless you pass `--follow-links`,
- with `--follow-links`, a link that leads outside the folder, because a run reads only files inside it, or to a folder that is read already,
- a folder that could not be opened,
- a hidden folder, or one of the tool folders `node_modules`, `__pycache__`, and `site-packages`,
- a file that could not be opened,
- a hidden file, whose name starts with a dot,
- an Office lock file, whose name starts with `~$`, which means a workbook or document is open,
- a file, or a single workbook sheet, whose first row looks like data rather than column names, because column names are sent: for example a name that appears again in its own column, an email address over email addresses, a code such as `A-001` over codes of the same shape, or an email address, a number, or a date over a column with no values,
- a file, or a single workbook sheet, with no rows beneath its first row, since nothing then tells that row apart from data,
- a table the server would refuse, for example one with more than 5,000 columns.

The other sheets of a workbook are still read.
Add a header row to what was held back and run `crosswalk` again.

A name with a digit that has only the outline of the values beneath it, such as `icd10` over ICD-10 codes like `E11`, is read as a name when every other name of the file looks like one.
When no other name settles it, `crosswalk` asks in the terminal whether that file's first row is column names, and holds the file back if you say no.
Without a terminal to ask in, as when its input is piped, the file is held back, and running `crosswalk` in a terminal lets you include it.

Each canvas is kept in its own folder, `crosswalk/<canvas name>/`, inside the data folder.
`canvas.json` there holds the cards, the plan, the confidential marks, the card positions, and the chat, and `runs/` holds every run.
Only one `crosswalk` can have a canvas open at a time; a second one for the same canvas is refused, but two can work on different canvases of the folder at once.
Only the `crosswalk` folder at the top of the data folder is Crosswalk's, marked by a file inside it, and it is never scanned or listed as not read.
A folder named `crosswalk` deeper down is read like any other.
If the top-level `crosswalk` folder is not Crosswalk's, the command stops and asks you to rename it.

## Describe the output file

This section describes the canvas as built today.
The Canvas tools phase replaces the output area and its main dataset with a toolbar of tools, changed columns shown beside the old ones, and output cards in a fixed pane, one per file; see [Mission](spec/Mission.md).

The panel at the right edge of the canvas is the one file the canvas makes.
Everything you draw is saved by the command as the canvas's plan, and every open window of the canvas shows the same plan.

- **Match two columns** by dragging from the square at the edge of a column's row to a column on another card.
  Each match gets a number and a colour.
  Click its line or its number to choose how the columns compare, write a note, and say what happens to rows with no match or with several.
- **Add a column to the file** with the Output button on a card's row.
  It wears the number and colour of the match it comes through.
  Point at it in the output area to see its line back to the card.
- **Add a formula column, keep only some rows, remove duplicates, and sort** in the output area.
  Formulas are checked as you type.
- **Read the plan in plain words** at the top of the output area.

Everything works from the keyboard too.
On a focused column row, press `A` to add it to the output and `M` to match it with a column of another dataset.
In the output area, `Alt` with the up or down arrow moves the focused column, `F2` renames it, and `Delete` removes it.

Anything an assistant proposes is dashed until you accept it.
Run stays off, and says why, until the plan has no problems and nothing is left to accept.

## Run the plan

Leave `crosswalk` running in the folder, and press Run in the output area.

1. Run asks the command for an estimate first, and nothing is written.
   The output area shows how many rows and columns the file will have, how many rows each match matched and left unmatched with its match rate, how many rows are left after each row rule, and how long the estimate took.
   Version 2 has no AI steps, so no data leaves your computer for a run.
2. Press Write the file.
   The output area shows the file's path inside the folder once it is written.
3. Each run writes a new folder, `crosswalk/<canvas name>/runs/<date and time>/`, holding the file, the `script.py` that made it, `run.json` with the plan and the input files' hashes, and `log.txt`.
   The input files are only read.

While an estimate or run works, the terminal shows one line that keeps itself up to date: the step, a bar of the steps done, the rows so far, the time so far and the time left, and how much the run has written to disk.
The output area shows the same step and figures, updated every few seconds.

Every step's result is kept on your computer while it is needed, keyed by the input files' SHA-256, the part of the plan the step carries out, and the version of Crosswalk.
Estimates keep their steps in `crosswalk/<canvas name>/estimate-cache/`, so changing one output column and estimating again does not read and join the files again.
The run after an estimate takes that cache into its own folder, as `crosswalk/<canvas name>/runs/<date and time>/cache/`, so it only writes the file.
Once the file is written, the run's cache is deleted; an estimate's cache not used for a day is deleted too.
The cache never changes a result, holds only what was read from your own files, and is never sent anywhere.

Press Ctrl+C in the terminal to stop an estimate or run.
The output area says at once that it was stopped in the terminal, the work stops before its next step, and the command exits.
A stopped run stays stopped: even if its last step finishes meanwhile, `run.json` records it as stopped and the terminal does not say it was written.
Press Ctrl+C a second time to exit without waiting for the step to finish.
A run that stopped or failed keeps its cache in its folder.
Start `crosswalk` again and open the same canvas: it says in one line that the run did not finish, and the output area offers to resume it.
Resuming carries out the plan again in that run's folder, reusing every step it worked out, and deletes the cache once the file is written.
Starting a new run instead deletes the caches of the runs before it.

If you change the plan after an estimate, the estimate no longer describes it: the output area says so, and you estimate again before writing.
When something stops a run, the output area says why in a plain sentence and offers to try again.

## Chat about the file

The chat uses your own Anthropic key.

1. Open AI keys in the top bar, press Add a key on the Anthropic row, paste the key, and save.
   Crosswalk checks the key with Anthropic before it keeps it.
   The key is stored sealed and is never shown again: the page shows only its last four characters, and you can replace or remove it there.
   A key made inside a workspace in the Claude Console needs nothing more.
   A key that belongs to the whole organization rather than one workspace also needs the ID of the workspace to use.
   Anthropic refuses such a key without one, and the page then says so and offers both fixes: create a key inside a workspace instead, or enter the workspace ID in the field below the key.
   The ID is in the workspace's settings in the Console and starts with `wrkspc_`.
   It is not a secret, so the page shows it beside the key, and every call Crosswalk makes with the key, the check and the chat alike, names that workspace in the `anthropic-workspace-id` header.
2. On the canvas, open the chat at the left edge, or above the output area on a phone.
3. Describe the file the way you would in an email, for example "one row per case, with the firm's name from firms.csv".
   The reply streams in, and Stop ends it early.
4. What the assistant proposes appears dashed on the canvas: matches, output columns, formulas, and row rules.
   A main dataset, what one row is, and a file name and format it proposes appear dashed in the output area, marked "(recommended)", for example "cases.csv (recommended)".
   Accept or reject each one.

The chat runs on the server, with the model `claude-opus-5-5`.
When the model declines a request, the API's server-side fallback tries again on a model suited to it, and a reply that is still declined is shown as declined.
The assistant sees dataset names, column names, and column profiles, never a cell value.
It cannot change or remove anything you confirmed.
It only proposes a main dataset or what one row is while you have not chosen one, and a proposal you settle, or a value you choose, while it is replying stays as you left it.
When a reply ends, the server sends it to the command, which saves the conversation in the canvas's `canvas.json`, so closing the tab never loses a reply and the server keeps none of it.

Keys for OpenAI and TypeSafe can be added too, for the AI steps of later versions.
They are checked the first time Crosswalk uses them.

## Develop

```sh
pnpm dev
```

This runs the API on port 8787 and the web app with live reload on <http://localhost:3210>.
The web app forwards `/api` to the API, so the browser sees one origin.

| Command                       | What it does                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `pnpm lint`                   | Biome for TypeScript, Ruff for Python.                                            |
| `pnpm typecheck`              | Type checks every TypeScript package.                                             |
| `pnpm test`                   | Unit tests: Vitest and pytest.                                                    |
| `pnpm e2e`                    | Builds the app and runs the real server, browser, and command line tool together. |
| `pnpm reset-password <email>` | Sets a new password. Stop the server first.                                       |

After changing the command line tool, run `pnpm install-cli` again to update the installed `crosswalk` command.
After changing the database schema in `apps/api/src/db/schema.ts`, run `pnpm --filter @crosswalk/api db:generate`.

## Settings

All settings are environment variables, and none are required.

| Variable                       | Default                  | Purpose                                                                                                         |
| ------------------------------ | ------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `CROSSWALK_PORT`               | `8787`                   | Port of the server.                                                                                             |
| `CROSSWALK_DATA_DIR`           | `apps/api/.data`         | Where the database, the signing secret, and the secret that seals AI keys are kept.                             |
| `CROSSWALK_PUBLIC_URL`         | The server's own address | The address people open in a browser.                                                                           |
| `GOOGLE_CLIENT_ID`             | Not set                  | Turns on Google sign-in, with the secret below.                                                                 |
| `GOOGLE_CLIENT_SECRET`         | Not set                  | The Google OAuth client secret.                                                                                 |
| `CROSSWALK_SERVER`             | `http://localhost:8787`  | The server the command line tool talks to. `--server` overrides it.                                             |
| `CROSSWALK_ANTHROPIC_BASE_URL` | Not set                  | For tests only: the address the server calls the Anthropic API at. The end-to-end tests point it at a stand-in. |

For Google sign-in, create an OAuth client in Google Cloud with the redirect address `<public URL>/api/auth/callback/google`.

## Layout

```
apps/api/           Hono server: accounts, linked computers, AI keys, live sessions held in memory, the chat, live events
apps/web/           Next.js web app: the canvas and every other screen
packages/contract/  Types, card geometry, the Plan, and the formula parser, shared by the server and the web app
cli/                The crosswalk command, in Python
runtime/            The runtime that carries out a Plan, in Python, used by the command
scripts/            The installer for the command line tool
spec/               Mission, Tech, and Roadmap
```

## Data rules

Crosswalk lives inside the Lex Machina project but never reads its data.
Its code and tests do not open `folder1/` or the `data/`, `outputs/`, and `legacy/` links, and every test uses made-up datasets.
