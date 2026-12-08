# Crosswalk

Replacing me.

Crosswalk puts your datasets on a canvas so you can describe what you want done with them.
A command line tool reads the files on your machine. Crosswalk's server gets only column names, column profiles, and counts, and cell values go to an AI provider only for an AI step you approve; OpenRouter passes them on to the maker of the model you chose.
The constitution is in [`spec/`](spec/): [Mission](spec/Mission.md), [Tech](spec/Tech.md), and [Roadmap](spec/Roadmap.md).

Version 1 is the walking skeleton: accounts, linking the command line tool, schema cards, and a canvas with draggable cards.
Version 2 makes the output files: `crosswalk` links, scans, and stays connected, the browser approves what is sent, you shape the cards with the toolbar's tools or by chatting, and the command writes every file the canvas describes in your folder.
There is no main dataset: a canvas can make several files, each from the card you choose.

## Install the command

Crosswalk is live at <https://crosswalk.nilaygautam.com>.
To use it, install the `crosswalk` command once from the latest [release](https://github.com/NilayGautam/Crosswalk/releases/latest), with no need to clone this repository.
On macOS or Linux, paste this into a terminal:

```sh
curl -LsSf https://github.com/NilayGautam/Crosswalk/releases/latest/download/install.sh | sh
```

Windows is not supported yet.

The installer sets up [uv](https://docs.astral.sh/uv/) if it is missing, which brings its own Python, and installs the command from the release.
When a newer release is out, the command says so before it asks Online or Offline, and asks whether you would like to update; Yes updates and starts again on its own, with nothing to run.
Answer No and the Online or Offline question follows: Offline works on the installed version, and choosing Online updates first, since Online needs the newest release.
With no connection the check gives up after 2 seconds and says Online needs an internet connection.
`crosswalk update` updates at any time, and waits for no question; the install line above also still works, and is how a command from before this feature updates once.
Then open a terminal in a folder of data files and run `crosswalk`.

The command first asks whether to work **Online** or **Offline**, and Enter repeats the answer last used in that folder. (When a newer release is out, the update question comes first, with Yes chosen.)
Offline needs no account, no sign-in, no internet, and no AI: the command opens the canvas in a browser tab on this computer, from a copy of the page inside the command, and nothing leaves the computer.
Before it asks, the command looks up the newest release number on GitHub, sending only its own version, and `--offline` skips that look-up.
Offline canvases are the same files as online ones, so a canvas made in one mode opens in the other.
A canvas that has AI steps opens offline with those steps marked online-only, and its Run waits until you remove those steps or choose Online.
See [Work offline](#work-offline).

## Run it yourself

You need Node 24 and pnpm.
Everything else is installed for you.

```sh
pnpm install
pnpm start
```

`pnpm start` builds the web app and serves it, with the API, at <http://localhost:8787>.
It runs the same Worker as the hosted site, in the local Workers runtime, so nothing is sent to Cloudflare and no Cloudflare account is needed.
The database is created on first run in `apps/api/.data/`.

Crosswalk is also live at <https://crosswalk.nilaygautam.com>, which the command line tool uses by default.
To point the tool at the server you run yourself, set `CROSSWALK_SERVER=http://localhost:8787`.

Then install the command line tool from this checkout, once:

```sh
pnpm install-cli
```

## Use it

The steps below are the Online way, which needs an account.
Offline skips the account, linking and the server, and opens the approval page in a tab on this computer at once; see [Work offline](#work-offline).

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
   With `--all`, or when nobody is at the terminal to press keys (its input or its output is not a terminal, as when it is piped, or in a script or CI), the list is skipped and every readable file is sent.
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
   In a terminal it clears the screen, shows what it found, and keeps a status box at the bottom; press `o` to open the page in the browser again (once; pressing it again within a few seconds opens no second tab).
   Press `q` or Ctrl+C to stop it, which disconnects the canvas; the browser then says so and nothing can be changed.

Everything about a canvas is saved in the folder, in `crosswalk/<canvas name>/`, and nothing about it is kept on the server.
Running `crosswalk` again in the folder resumes it, and a resumed canvas whose files are unchanged opens straight on the canvas.
When files were added or changed, the approval page opens again and marks what is new or changed.
Deleting the `crosswalk` folder forgets every canvas in it.
To unlink a computer, open Your computers in the web app.

| Command                    | What it does                                                                               |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `crosswalk`                | Link if needed, choose a canvas, scan, choose the files, open the browser, stay connected. |
| `crosswalk --new`          | Start a new canvas without choosing among the saved ones.                                  |
| `crosswalk --all`          | Send every readable file without choosing them in the terminal.                            |
| `crosswalk --show`         | Print exactly what would be sent (Online), after choosing the files, and send nothing.     |
| `crosswalk --no-browser`   | Print the pages to open instead of opening them.                                           |
| `crosswalk --follow-links` | Also read files and folders that are links to somewhere in this folder.                    |
| `crosswalk --server <url>` | Talk to another Crosswalk server.                                                          |
| `crosswalk --offline`      | Work offline without asking: no account, no internet, no AI, no update check.              |
| `crosswalk --online`       | Work online as the requested mode; a newer release may still ask first.                    |
| `crosswalk update`         | Install the newest release now. It stops while another crosswalk is running.               |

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
Without a terminal to ask in, as when its input or its output is not a terminal because it is piped, the file is held back, and running `crosswalk` in a terminal lets you include it.

Each canvas is kept in its own folder, `crosswalk/<canvas name>/`, inside the data folder.
`canvas.json` there holds the cards, the plan, the confidential marks, the card positions, and the chat, and `runs/` holds every run.
Only one `crosswalk` can have a canvas open at a time; a second one for the same canvas is refused, but two can work on different canvases of the folder at once.
Only the `crosswalk` folder at the top of the data folder is Crosswalk's, marked by a file inside it, and it is never scanned or listed as not read.
A folder named `crosswalk` deeper down is read like any other.
If the top-level `crosswalk` folder is not Crosswalk's, the command stops and asks you to rename it.

## Work offline

Run `crosswalk --offline`, or choose Offline when the command asks.
The command serves the canvas from a small web server inside it, on `127.0.0.1` and a free port, and opens the tab itself.
With `--no-browser` it prints the address instead, and `o` opens the page again.
Each address works once: it hands the tab a cookie, so a web page from another site cannot read or change the canvas, and a program that was not given the address cannot open it.
A program running as you could still read a cookie or the printed address, as it could read your files.
Two canvases open offline in one browser keep separate cookies and stay usable.

Offline has no AI anywhere.
To run a canvas that has AI steps, remove those steps, or run `crosswalk` again and choose Online.
The page is a build of the same web app with every AI part removed, and the command refuses to estimate or run a plan with an AI step.
Once you work offline it makes no network connection except the one from your own browser to itself.
The only requests before that are the update check, which asks GitHub for the newest release number and is skipped by `--offline`, and an update you choose there, which downloads the new release.
The AI library is installed with the command, since one install serves both modes, but offline never loads it.
`--offline` cannot be used with `--server`, and `--show` asks the question in a terminal, and on Offline only says there is nothing to send; piped, it prints the scan as before.
A canvas saved by an older command must be opened once online to be converted.

## Shape the cards

Each dataset is a card on the canvas, showing its columns as they stand after the steps you add to it.
The file itself is never changed: every step is recorded in the canvas's plan, in order, and carried out by a tested template when the files are written.
Everything you do is saved by the command, and every open window of the canvas shows the same plan.

The toolbar above the canvas holds the tools, each named under its mark.
Point at one, or reach it with Tab and the arrow keys, to see its key and what it does.
Click one, or press its letter, and the cursor shows it; Escape puts it down again for Move.

| Tool              | Key | What it does                                                                                                                                     |
| ----------------- | --- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Move              | V   | Drag cards, and point at a column to read its profile.                                                                                           |
| Link              | L   | Click a column, then a column of another card, or drag between their squares, to say they identify the same thing.                               |
| Bring over        | B   | Drag a column onto another card, then choose how their rows pair and what to do when several match.                                              |
| Clean             | E   | Click a column to trim it, change its case, pad it with zeros, strip punctuation or legal suffixes, read its dates, take the year, or rename it. |
| Formula           | F   | Click columns to build a computed column from them.                                                                                              |
| Classify          | I   | Click the columns an AI reads to put each row into categories you name, with Unsure or Other if you allow them.                                  |
| Extract           | X   | Click the columns an AI reads to find a field you describe in each row, as text, a number, or a date.                                            |
| Keep              | K   | Click a column to keep the rows where a rule holds, or whose value is found in another card.                                                     |
| Dedupe            | D   | Click the columns whose values each row must not repeat.                                                                                         |
| Sample            | R   | Click a card to keep a random set of its rows, with a seed you can write down.                                                                   |
| Split             | S   | Click a column whose cells hold several values to make a new card with one row per value.                                                        |
| Count             | G   | Click the columns to group by, for a new card with one row per group and its counts or other summaries.                                          |
| Spread over years | Y   | Click a start date to make a new card with one row per year until the end date.                                                                  |
| Stack             | A   | Click two or more cards with the same columns to put their rows one after another in a new card.                                                 |
| Confidential      | C   | Click a column, or a card's name, to mark it confidential, or to take the mark off.                                                              |
| Output            | O   | Click columns, or the strip above a card's columns for all of them, to put them in a file.                                                       |

- Bring over asks how the rows pair: exactly, by a cleaned identifier, by the built-in name match, within a date window, or through a link already drawn.
  It also asks what to do when several rows match: take the first, keep them all as extra rows, count them, or list them in one cell.
  Keeping them all asks whether to make a new card with one row per pair or to grow the card in place, with a picture of each.
  Crosswalk recommends none of these.
- An exact match or a cleaned identifier can ask a second pair of columns to agree too, for an ID that repeats, such as one row per firm and year: the rows pair only when the ID and the year both agree.
  Tick "The rows must also agree on a second pair of columns" in the Bring over dialog or in a link's panel and choose the column on each card.
  On the canvas, drag from a link's number to a column of either card to drop an arm there; the two arms, one to each card, are the second pair, and every Bring over through that link uses it.
  When the other card has a column of the same name, its arm is drawn for you; otherwise the first arm waits, dashed, until you drag the second.
  The second pair is compared as written for an exact match and cleaned like the keys for a cleaned identifier, and a blank never agrees.
- Each choice shows counts the command measured on your computer: the pairs found, the rows with more than one partner, and the rows with none.
  Only the counts leave your computer.
- The built-in name match is by rules: it cleans the names as you choose, and can check other identifiers in both cards, such as state, ticker, or CUSIP.
  Choosing a name match, in Bring over or as a link's kind, opens its settings, and clicking a name match's line opens them again.
  Under "Pairs you have already checked" it can take any card of name pairs you trust, with an optional verdict column of same or never: these pairs are applied first, and a "never" pair stops a match whatever the rules find.
  Under "How far should matching go?" it can also try fuzzy matching, on raw or cleaned names, for the rows the rules left without a partner: the closest name is a match when it is at least as similar as you say, 0.90 at first, and clearly ahead of the next, and the settings show how many rows that would match.
  Close names are scored word by word for the kind of names you say they are (people, companies, drugs, places, or something else, guessed from the column names), with a switch and a weight for accents, word order, initials, nicknames, and typos; names whose numbers, Jr. and Sr., or North and South differ never match, and each match's reason says what it rests on.
  Fuzzy matching can pair names that are not the same, so it is off unless you choose it.
- A tool that changes a column, such as Clean, puts the new column beside the old one, which is struck through and left out of later steps and files.
  Restore brings the old one back with one click.
- Split, Count, Spread over years, Stack, and a Bring over that makes a new card put the new card beside its source, joined by a thin line.
  A new card starts from its source as it is when you make it, so later steps on the source do not reach it.
- Each card lists its steps in order: remove any of them, or press Undo for the last.
- Everything works from the keyboard too: focus a column row, move with the arrow keys, and press Enter to use the tool in hand on it.
  Link and Bring over then open a list to choose the other column or card from.

## Make the files

The Files pane at the right edge holds one output card for each file the canvas makes, and none until you make one.
Pick up the Output tool and click a column, or press New file in the pane.

- A file is made from one card's rows, set by the first column you put on it.
  A column from another card opens the Bring over dialog, which brings it onto the file's card first.
  When the file's card already has one Bring over from that card, and it does not count partners, a further column joins it in one click, with no dialog, when no column of that name is there from where that Bring over runs or on a card made from it afterwards, so nothing already made changes.
  The offline page leaves a Bring over that runs only online unchanged and opens the dialog.
  The dialog lists a link first and chooses it when it is the only link joining the two cards, it is accepted, and it runs on this page; with two or more links it lists the link choice first and chooses none.
- Each output card shows the file's name and format (CSV, Excel workbook, or Stata), its columns in order, and in plain words what one row is.
  Rename a column for the file with F2, move it with Alt and an arrow, and remove it with Delete.
  Choose the order of the file's rows under its columns.
- Anything an assistant proposes is dashed until you accept it.
  Run stays off, and says why, until the plan has no problems and nothing is left to accept.

## Run the plan

Before a run, See sample pairs on a link, a Bring over step, a card a Bring over made, or in the Bring over dialog has `crosswalk` write up to 20 pairs those rows would make, drawn at random from your files, to `sample-pairs/` in the canvas's folder and open the file on your computer.
It needs no AI key, and the plan does not change.
When a cell begins like a spreadsheet formula, such as `=HYPERLINK(...)`, the file is the same CSV named `.txt`, and `crosswalk` opens it in a known text editor (TextEdit on a Mac, and on Linux GNOME Text Editor, gedit, Kate, KWrite, Mousepad, Xed or Pluma), never a spreadsheet, so every value shows as written; when it cannot confirm one started, it leaves the file in the folder and says to open it in a text editor.
The browser sends the plan and which pairing to draw, the same as when it counts how rows pair; the pairs' values stay on your computer, and only the file's name and counts come back.

Leave `crosswalk` running in the folder, and press Run in the Files pane.

1. Run asks the command for an estimate first, and nothing is written.
   The pane shows each file's rows and columns, how many rows each Bring over paired and left unpaired with its pairing rate, the rows left after each Keep, Dedupe, and Sample, and how long the estimate took.
   A run with no AI steps sends no cell value to an AI provider.
   An AI step sends only the columns you approved on the estimate screen, to the provider and model you chose.
2. Press Write the files.
   The pane shows where each file was written.
3. Each run writes every file into one new folder, `crosswalk/<canvas name>/runs/<date and time>/`, beside the `script.py` that made them, `run.json` with the plan and the input files' hashes, and `log.txt`.
   Each name match also writes its row-by-row match decisions to `decisions/<step id>.parquet` there.
   After the run, See examples under a name match in the Files pane asks how many matches, rows with no match, or both you want to see, then `crosswalk` writes them to `examples/` in the run's folder and opens the file on your computer.
   The input files are only read.

While an estimate or run works, the terminal's status box keeps itself up to date with the step, a bar of the steps done, the rows so far, the time so far and the time left, and how much the run has written to disk.
The Files pane shows the same step and figures, updated every few seconds.

Every step's result is kept on your computer while it is needed, keyed by the input files' SHA-256, the part of the plan the step carries out, and the version of Crosswalk.
Estimates keep their steps in `crosswalk/<canvas name>/estimate-cache/`, so changing one file's columns and estimating again does not read and pair the files again.
The run after an estimate takes that cache into its own folder, as `crosswalk/<canvas name>/runs/<date and time>/cache/`, so it only writes the files.
Once every file is written, the run's cache is deleted; an estimate's cache not used for a day is deleted too.
The cache never changes a result, holds only what was read from your own files, and is never sent anywhere.

Press `q` or Ctrl+C in the terminal to stop an estimate or run.
The pane says at once that it was stopped in the terminal, the work stops before its next step, and the command exits.
A stopped run stays stopped: even if its last step finishes meanwhile, `run.json` records it as stopped and the terminal does not say it was written.
Press Ctrl+C a second time to exit without waiting for the step to finish.
A run that stopped or failed keeps its cache in its folder.
Start `crosswalk` again and open the same canvas: it says in one line that the run did not finish, and the pane offers to resume it.
Resuming carries out the plan again in that run's folder, reusing every step it worked out, and deletes the cache once the files are written.
Starting a new run instead deletes the caches of the runs before it.

If you change the plan after an estimate, the estimate no longer describes it: the pane says so, and you estimate again before writing.
When something stops a run, the pane says why in a plain sentence and offers to try again.

A canvas saved before the toolbar arrived opens in the new shape: its main dataset becomes the card its file is made from, its matches become links and Bring over steps, and its row rules become Keep steps.
The old `canvas.json` is kept beside the new one as `canvas.v1.json` until you save a change.
A join that refused several partners has no such choice now, so it comes back as a proposed Bring over taking the first partner, for you to accept or change.

## Chat about the files

The chat uses your own Anthropic key.

1. Open AI keys in the top bar, press Add a key on the Anthropic row, paste the key, and save.
   Crosswalk checks the key with Anthropic before it keeps it.
   The key is stored sealed and is never shown again: the page shows only its last four characters, and you can replace or remove it there.
   A key made inside a workspace in the Claude Console needs nothing more.
   A key that belongs to the whole organization rather than one workspace also needs the ID of the workspace to use.
   Anthropic refuses such a key without one, and the page then says so and offers both fixes: create a key inside a workspace instead, or enter the workspace ID in the field below the key.
   The ID is in the workspace's settings in the Console and starts with `wrkspc_`.
   It is not a secret, so the page shows it beside the key, and every call Crosswalk makes with the key, the check and the chat alike, names that workspace in the `anthropic-workspace-id` header.
2. On the canvas, open the chat at the left edge, or above the Files pane on a phone.
3. Describe the files the way you would in an email, for example "one file of cases with the firm's name from firms.csv, and one with the number of cases per firm".
   The reply streams in, and Stop ends it early.
4. The assistant uses the same tools as the toolbar: links, steps on a card, new cards, confidential marks, files and their columns, and a file's name and format.
   Everything it proposes is dashed on the canvas and in the Files pane until you accept or reject it.
   A Bring over it proposes says how rows pair and what to do with several partners, as settings you see before you accept.
   It can propose Classify and Extract, whose model and columns you choose and agree to on the estimate screen, and it can mark a column confidential but never remove a mark.

The chat runs on the server, with the model `claude-opus-5-5`.
When the model declines a request, the API's server-side fallback tries again on a model suited to it, and a reply that is still declined is shown as declined.
The assistant sees card names, column names, and column profiles, never a cell value.
It cannot change or remove anything you confirmed, and a proposal that would leave the plan with a new problem is refused.
When a reply ends, the server sends it to the command, which saves the conversation in the canvas's `canvas.json`, so closing the tab never loses a reply and the server keeps none of it.

An OpenRouter key is used by AI name matching through Perplexity's Decider V1.3, which is free on OpenRouter for up to 50 requests a day.
It is checked when you save it, by reading the key's own details from OpenRouter, which costs nothing.
OpenRouter passes the values a name match sends on to Perplexity, which makes the model.
The note on a name match goes to Anthropic, through Crosswalk's server and your own Anthropic key, only when you press "Write instructions from this note", so that Claude Opus 5.5 can write the matcher's instructions from it, for that matcher in particular.
It goes with the names and profiles of the matched columns and no cell value.
Those instructions then go to the matcher, and through OpenRouter to its maker, with every question, as your note does when it is sent as written.
A match bigger than the day's free requests stops at the limit; pressing Try again the next day asks only the names still unanswered.
A `crosswalk` command installed before OpenRouter was added cannot run it; install the command again to update it.

A key for OpenAI can be added too, for the AI steps of later versions.
It is checked the first time Crosswalk uses it.

## Develop

```sh
pnpm dev
```

This runs the API on port 8787, in the local Workers runtime, and the web app with live reload on <http://localhost:3210>.
The web app forwards `/api` to the API, so the browser sees one origin.

| Command                       | What it does                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------- |
| `pnpm lint`                   | Biome for TypeScript, Ruff for Python.                                            |
| `pnpm typecheck`              | Type checks every TypeScript package.                                             |
| `pnpm test`                   | Unit tests: Vitest and pytest.                                                    |
| `pnpm e2e`                    | Builds the app and runs the real server, browser, and command line tool together. |
| `pnpm reset-password <email>` | Sets a new password without email, on this computer's server.                     |

`apps/api/bench/README.md` covers the chat test bench, whose scripted replay runs with `pnpm test` and whose live runner needs an Anthropic key and a dollar cap.

`pnpm build:offline-page` builds the AI-free page (`apps/web/scripts/build-offline.mjs`) into `cli/src/crosswalk_cli/page`, which is not committed.
`pnpm install-cli` and the release run it before building the command, so the command's wheel carries the page.

After changing the command line tool, run `pnpm install-cli` again to update the installed `crosswalk` command.
Merging to main releases the command by itself.
Once the checks pass on the merge, the CI workflow publishes a GitHub release with both wheels and the installer, but only when the merge changed what people download: `cli/src`, `runtime/src`, either `pyproject.toml`, or `apps/web/public/install.sh`, or the web app, the shared contract and the offline build that the command's page is made from.
`scripts/release_version.py` picks the version from the merged pull request's title, stepping from the last `vX.Y.Z` tag: `feat:` or a breaking change (`feat!:`, or a `BREAKING CHANGE:` footer) steps the middle number while Crosswalk stays below 1.0, and any other title is a patch.
A pull request titled exactly `chore: release 1.0.0` publishes the version it names.
Each pull request's Release preview check names the version its merge would publish, and fails a title not in `type: summary` form.
The source always says `0.0.0.dev0`; the release writes the real version into both packages while building them, and the command requires that exact runtime.
After changing the database schema in `apps/api/src/db/schema.ts`, run `pnpm --filter @crosswalk/api db:generate`, which writes the next migration into `apps/api/drizzle/`.
`pnpm start` and `pnpm dev` apply the migrations to this computer's database before the server starts, and the deploy applies them to the site's.

The API is a Cloudflare Worker (`apps/api/src/worker.ts`, described by `apps/api/wrangler.jsonc`).
Its accounts are in D1, which is SQLite, and each live session is a Durable Object that the command and the open tabs hold a WebSocket to.
`pnpm test` runs most of the API's tests in Node, with the same session code held in memory, and one test (`apps/api/test/worker.test.ts`) against the real Worker in the local Workers runtime.
`infra/README.md` covers the hosted site.

## Settings

These are the settings of a server on this computer, read by `pnpm start` and `pnpm dev` from the environment.
None are required.
The hosted site's are the Worker's variables and secrets; see `infra/README.md`.

| Variable                       | Default                             | Purpose                                                                                                                                 |
| ------------------------------ | ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `CROSSWALK_PORT`               | `8787`                              | Port of the server.                                                                                                                     |
| `CROSSWALK_HOST`               | `127.0.0.1`                         | The address the server listens on.                                                                                                      |
| `CROSSWALK_DATA_DIR`           | `apps/api/.data`                    | Where the database, the signing secret, and the secret that seals AI keys are kept.                                                     |
| `CROSSWALK_PUBLIC_URL`         | The server's own address            | The address people open in a browser.                                                                                                   |
| `CROSSWALK_AUTH_SECRET`        | Made in the data folder             | The signing secret.                                                                                                                     |
| `CROSSWALK_AI_KEY_SECRET`      | Made in the data folder             | The secret that seals AI keys.                                                                                                          |
| `CROSSWALK_RESEND_API_KEY`     | Not set                             | Sends email through Resend and turns on email verification. Without it, email is printed to the console.                                |
| `CROSSWALK_EMAIL_FROM`         | Not set                             | The address email comes from. Required with `CROSSWALK_RESEND_API_KEY`.                                                                 |
| `GOOGLE_CLIENT_ID`             | Not set                             | Turns on Google sign-in, with the secret below.                                                                                         |
| `GOOGLE_CLIENT_SECRET`         | Not set                             | The Google OAuth client secret.                                                                                                         |
| `CROSSWALK_SERVER`             | `https://crosswalk.nilaygautam.com` | The server the command line tool talks to. `--server` overrides it. Set it to `http://localhost:8787` to use a server you run yourself. |
| `CROSSWALK_MAIL_OUTBOX_URL`    | Not set                             | For tests only: an address on this machine each printed email is also posted to. The end-to-end tests read the links from it.           |
| `CROSSWALK_ANTHROPIC_BASE_URL` | Not set                             | For tests only: the address the server calls the Anthropic API at. The end-to-end tests point it at a stand-in.                         |

For Google sign-in, create an OAuth client in Google Cloud with the redirect address `<public URL>/api/auth/callback/google`.

## Layout

```
apps/api/           Hono server: accounts, linked computers, AI keys, live sessions held in memory, the chat, live events
apps/web/           Next.js web app: the canvas and every other screen
packages/contract/  Types, card geometry, the Plan with its cards and problems, and the formula parser, shared by the server and the web app
cli/                The crosswalk command, in Python
runtime/            The runtime that carries out a Plan, in Python, used by the command
scripts/            The installer for the command line tool
spec/               Mission, Tech, and Roadmap
```

## Data rules

Crosswalk lives inside the Lex Machina project but never reads its data.
Its code and tests do not open `folder1/` or the `data/`, `outputs/`, and `legacy/` links, and every test uses made-up datasets.

## Credits

The canvas is drawn with [React Flow](https://reactflow.dev) (`@xyflow/react`, MIT licence) by xyflow.
The canvas hides React Flow's corner attribution, so the credit is here.
