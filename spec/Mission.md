# Mission

## Why this exists

Crosswalk exists to replace the routine part of a research assistant's job.
A researcher describes the file they want, confirms a plan they can see, and gets that file, without writing code and without waiting on an RA.

The name comes from the field itself.
A crosswalk is the table that maps one dataset's identifiers onto another's, and building those is most of the job.

## The job being replaced

A research assistant receives tabular datasets and is asked to do one of four things.

| Task      | What it means                                                                                   |
| --------- | ----------------------------------------------------------------------------------------------- |
| Join      | Link two datasets on a shared key.                                                              |
| Enrich    | Add columns to one dataset from another, or from an AI model, without changing its rows.        |
| Analyze   | Summary tables, panels and reshaping, regressions and statistics, charts.                       |
| Construct | Build a new dataset by filtering, sampling, cherry-picking, or combining the three tasks above. |

Each job is done on the canvas with the toolbar's tools, described under Core ideas.

- **Join.**
  Clean the key columns so they agree, and draw a Link between them to see how many keys find a partner.
  Then Bring over the wanted columns from one card onto the other; the dialog starts with the Link chosen when it is the only one between the cards, accepted, and runs on the page, and later columns put on a file join that Bring over.
  Keep removes the rows that found no partner, when only matched rows are wanted.
- **Enrich.**
  Bring over columns from another card, compute new ones with Formula, or, once AI steps arrive, put each row into categories with Classify.
  None of these changes which rows a card has.
- **Analyze.**
  Count makes a summary table with one row per group.
  Spread over years makes a panel with one row per year.
  Split turns a cell of several values into one row per value.
  Regressions, statistics, and charts come later, in tools of their own.
- **Construct.**
  Keep, Dedupe, and Sample choose rows, and Stack puts cards with the same columns on top of each other.
  Output picks the columns of each file, and any of the tools above can come first.

The syntax of these tasks is easy.
The judgment is what takes an RA's time, and it is what Crosswalk has to carry:

- Keys rarely match exactly.
  Identifiers lose leading zeros, come in two lengths, or collide across exchanges, and names are spelled a dozen ways.
- Some cells hold several values, and every derived column must stay aligned with them.
- Relationships are only valid in certain years.
- Paid AI calls must be cached, resumable, and estimated before any money is spent.
- Nobody should trust an AI match until its accuracy has been measured on a sample.
- Some data is licensed or private, and must not be sent anywhere without the user saying so.
- Raw inputs are never overwritten, and every output can say exactly how it was made.

## Who it is for

- **First:** my professor and me.
  The goal is reached when my professor finishes a real request without contacting me.
- **Then:** our research group.
- **Finally:** any researcher, as a paid product.
  What people pay for is the simplicity: no code, no API plumbing, one command.

Users range from people who have never opened a terminal to people who want to read every line of the script.
Crosswalk must serve both without asking either to configure anything.

## How it works

1. **Install once and make an account, or work offline with none.**
   The account only keeps the user's AI keys and the computers they linked.
   The account is only needed Online: Offline, which the command offers at every start, uses no account, no internet and no AI.
   At every start the command first looks up the newest release number on GitHub, and when a newer release is out it asks whether to update, with nothing for the person to run; saying no leaves Offline on the installed version, and choosing Online updates first; `--offline` skips the look-up, and `crosswalk update` updates at any time.
2. **Put the input files in a folder, open a terminal there, and run `crosswalk`.**
   The command first asks Online or Offline, starting on the answer last used in that folder; `--offline` and `--online` answer it as the requested mode, except that with a newer release out `--online` still asks whether to update first, and No, or another crosswalk running, returns to the Online or Offline question.
   If the folder already holds saved canvases, the command first lists them by name, newest first, with "Start a new canvas" at the end.
   Pressing Enter picks up the newest one where the user left off.
   The command then lists every file it found, with a warning beside any it cannot read, and every readable file starts out chosen.
   For a canvas being picked up again, files that changed or went missing since it was saved are marked.
   The user moves through the list with the arrow keys, unticks anything they do not want sent, and presses Enter.
   Pressing Enter at once sends everything readable, so the shortest path is still one command and a key or two.
   The command then stays running and does the rest of its work when the page asks it to: the website Online, its own local page Offline.
3. **The browser opens.**
   Online, the user logs in if needed and the page is the website; Offline, the page is served by the command on this computer, with no AI and no login.
   A new canvas first asks for a name, with the folder's name filled in.
   The page shows the chosen files with every column name, and nothing goes onto the canvas until the user sends it.
   A canvas picked up again whose files have not changed opens straight away.
4. **The datasets appear as cards on the canvas.**
5. **The user shapes the cards with the toolbar's tools, or by chatting, in any order.**
   Each tool adds a step to a card, or makes a new card beside it.
6. **The user makes an output card for each file they want**, with the Output tool or a "New file" control in the output pane.
7. **The user confirms the plan.**
   Anything the AI proposed is dashed until it is accepted.
8. **The user reviews the estimate.**
   Run time, AI cost, exactly which columns each AI step would send, and which accuracy audit to run, for every output file of the canvas.
9. **Run.**
   The waiting command builds the files on the user's own machine.
10. **The output files appear in the canvas's folder, inside `crosswalk`**, with a record of how they were made and, when AI matching was used, their accuracy.

## Core ideas

### The folder is the project

Everything Crosswalk keeps about the work lives in the data folder itself, in a visible folder named `crosswalk`.
Each canvas has its own folder in there, holding its cards, its plan, its chat, and every run.
Running `crosswalk` again in the same folder picks up where the user left off.
Deleting the `crosswalk` folder forgets everything.

### The account holds keys, not work

The account exists so the user can sign in, link their computers, and keep their AI keys from one session to the next.
Later it will also hold credits bought from us, and what they were spent on.
It holds no canvases, datasets, plans, chats, or runs, and the website has no list of past work.
Signing in on the website without the command running shows the account, and says to open a terminal in a data folder and run `crosswalk`.

### No main dataset

There is no base file to choose and no single output the whole canvas leads into.
Many tasks have no base file at all, and a canvas can make several files.
What one row of a file is follows from the tools used, because each tool states what it does to rows.

### Cards and steps

A card shows a dataset as it stands after the steps applied to it.
The raw file is never changed.
Each step is recorded in the plan, in order, and carried out by a tested template when the files are built.
The same plan always gives the same files.

- Tools that keep a card's rows change the card in place: Clean, Formula, Bring over, Classify, Keep, Dedupe, and Sample.
  The one exception is a Bring over that keeps every partner, when the user chooses to grow the card in place to one row per pair.
  Keep, Dedupe, and Sample only ever remove rows.
- Tools that change what one row is make a new card beside the source, joined to it by a thin derivation line: Split (one row per value), Count (one row per group), Spread over years (one row per year), and Stack (all the rows of two or more cards with matching columns).
- Every step can be undone, or removed from the card's list of steps.

### The toolbar

A toolbar switches the cursor between tools.
Each tool has a one-letter shortcut and a cursor that shows which tool is active.
The names below are working names, to be refined in the design pass.

| Tool              | Key | What it does                                                                                                           |
| ----------------- | --- | ---------------------------------------------------------------------------------------------------------------------- |
| Move              | V   | Drag and select cards; the default tool.                                                                               |
| Link              | L   | Draw a match line saying two columns identify the same thing, with its kind.                                           |
| Bring over        | B   | Drag a column from one card onto another, and choose how rows pair.                                                    |
| Clean             | E   | Click a column to fix it: trim, change case, pad with zeros, parse dates, standardize names, take the year, or rename. |
| Split             | S   | A cell holding several values becomes one row per value, with the other per-value columns kept aligned.                |
| Stack             | A   | Put cards with the same columns on top of each other.                                                                  |
| Keep              | K   | Click a column to set a rule for which rows stay.                                                                      |
| Formula           | F   | Build a computed column from the columns clicked.                                                                      |
| Count             | G   | One row per group, with counts, sums, or other summaries.                                                              |
| Spread over years | Y   | A row with a start and an end date becomes one row per year.                                                           |
| Dedupe            | D   | Keep one row per value of a column.                                                                                    |
| Sample            | R   | A random set of rows, with a fixed seed.                                                                               |
| Classify          | I   | An AI step that puts each row into categories the user names.                                                          |
| Extract           | X   | An AI step that reads one field the user describes out of the columns chosen, as text, a number, or a date.            |
| Confidential      | C   | Mark a column, or a whole card, as confidential.                                                                       |
| Output            | O   | Click columns, or the wider strip above a card's column headers to pick them all, to put them in a file.               |

Bring over asks how the rows of the two cards pair: exactly, by a cleaned identifier, by the built-in name match, within a date window, or through a Link already drawn.
The dialog lists a Link first and chooses it when it is the only Link joining the two cards, it is accepted, and it runs on this page, and the user can still choose another way; with two or more Links it lists the Link choice first and chooses none.
It asks once per Bring over: a later column of the same card put on a file joins the Bring over that file's card already has from that card, without asking again (see Output files).
It also asks what to do when several rows match: take the first, keep them all as extra rows, count them, or list them in one cell.
A Link asks the first of these once, on its own panel: "When a row of the left card has more than one partner, what comes over?", with the first partner or every partner listed in one cell, and neither recommended.
Answering it settles the Link's several-partners warning.
A Bring over through an answered Link, from the Link's left card, takes that answer, and changing the answer changes the first and list Bring overs through the Link.
Keeping them all changes what one row is, so the dialog then asks, every time, whether to make a new card with one row per pair beside the card the columns were dragged onto, or to grow that card in place to one row per pair.
Growing it in place warns that later steps and outputs built on that card will now count one row per pair.
Each choice shows a small picture of the rows before and after, and counts the command measured on the user's machine: the card's rows now, the rows it would have, the rows with more than one partner, and the rows with none.
Only counts are measured and sent, never a key or a cell.
Crosswalk offers no recommendation for the pairing, because a guess here would too often be wrong.
Counting partners leaves a row with no partner blank, never 0.
A row missing from the other card is not the same as a row with nothing to count, and Crosswalk never turns one into the other.

Classify and Extract go through every rule for AI steps below: the columns they would send are shown, the user agrees, confidential columns are refused or sent only as tokens, the cost is estimated, and their accuracy is audited.
Extract reads text, so it never takes a column sent as tokens.

### Changed columns

A tool that changes a column, such as Clean, or Bring over replacing a column, adds the new column beside the old one.
The old column is marked as going away and the new one as new, with still cues: the old name struck through in grey and a "New" tag on the new column, in a final form set in the design pass.
The old column is left out of later steps and of every file, and one click restores it.
Nothing is edited in place where the user cannot see what it was before.

### Output files

A canvas can make several files.
A second deliverable can be a second output card on the same canvas, or a second canvas in the same folder.

- Output cards live in a fixed pane beside the canvas, not on the canvas, and cannot be moved.
  They have the same shape as dataset cards and are styled so they read clearly as output.
- No output card exists until the user makes one, with the Output tool or a "New file" control in the pane.
- An output card is a file made from one card's rows.
  The first column put on it sets which card that is.
  A column from another card brings up the Bring over dialog, which asks how its rows pair.
  When the file's card already has exactly one accepted Bring over from that card that brings columns, first, list, or every partner but never a count, and the column's name is not one that the file's card has from where that Bring over runs, or that a card made from it after the Bring over has, so no existing column or file changes, the column joins that Bring over in one click and the dialog does not open.
  When there is no such Bring over, a column of another card comes through the Link in one click, with no dialog, when exactly one accepted Link joins the two cards, is drawn from the file's card to the column's card, has an answer to several partners, and runs on this page, the file's card has no Bring over from that card that brings columns, and no column's name is one the file's card already has; this makes a Bring over with the Link's answer.
  A counting Bring over is not one of those that bring columns.
  Otherwise the dialog opens, and a new Bring over is added.
- An output card shows the file's name and format, its columns in order, and, in plain words, what one row is.
  It shows no preview of values.
- The estimate and the run cover every output file of the canvas.

### Lines

Lines are drawn only between cards on the canvas.

| Line            | Connects                                    | Says                                       |
| --------------- | ------------------------------------------- | ------------------------------------------ |
| Match line      | A column on one card to a column on another | These two columns identify the same thing. |
| Derivation line | A card to the card it was made from         | This card's rows were made from that one.  |

Each match line gets a number and a colour, and a column brought over through it wears that number and colour wherever it appears, on a card or on an output card.
Lines and steps the AI proposes are dashed until the user accepts them.

### One plan, two editors

The canvas and the chat both edit the same plan.
The plan is structured data, not a picture, so the canvas never has to be interpreted by an AI.
The chat can use every tool, always as proposals the user accepts.
A user who never wants to use a tool can describe every file in words.

### Match kinds

Every match line has a kind, chosen first, and an optional note describing the nuance.
The same kinds are the ways Bring over can pair rows.

| Match kind    | When to use it                                                                                |
| ------------- | --------------------------------------------------------------------------------------------- |
| Exact         | The two columns hold the same values in the same format.                                      |
| Normalized ID | The same identifier in different formats, checked against a second field to catch collisions. |
| Name match    | Company, person, or organization names that are written differently.                          |
| Time-aware    | The link only holds in certain years or within a window around a date.                        |

### Name match settings

Using a name match, in Bring over or as a Link's kind, opens a settings panel that asks in plain words, in the order matching runs:

- **How far should matching go?**
  A ladder where each choice also does the ones above it: same name only; also after cleaning; also close names; also ask an AI.
  Each step only sees the rows the steps before it left without a partner.
- **Which cleanings?**
  For a match that cleans: case, punctuation, legal suffixes such as Inc, Corp, and LLC, and extra spaces.
  With an AI, cleaning stays on and is folded under Advanced, since it still decides which rows reach the AI and which close names it is offered.
- **What kind of names are these?** and **How are close names scored?** for close names.
  The kind, people, companies and organizations, drugs, places, or something else, is filled in with Crosswalk's guess from the column names, and decides the rules each kind needs, such as reading Last, First for people or setting Inc aside for companies.
  Each way two names can agree, by accents, word order, initials, nicknames, or typos, has a switch and a weight; rarer words count for more, and names whose numbers, Jr. and Sr., or North and South differ never match.
  A name that agrees only by an acronym, or in part by an initial, never makes a match: it only offers the name, to an AI step or to you in the examples.
- **How similar is close enough?** for close names, or **Which matcher?** for an AI.
  A close name matches only when it is clearly ahead of the next one, and its reason says what the score rests on, such as a nickname and word order.
- **Are there other identifiers in both datasets that can confirm a match?**
  For example state, ticker, or CUSIP, with the columns picked on each side.
- **How should the name and the identifiers combine?**
  The name and the identifiers must all agree; or the name or any identifier agrees; or the name must agree and the identifiers must not disagree, with the most agreeing identifiers breaking ties, which is the default; or the identifiers alone, with no name match.
  A blank identifier never disagrees.
- Folded under **More options**: pairs the user has already checked, and where each row's match decision is kept.

Each option shows counts the command measured on the user's machine, so the user can compare them before choosing: the pairs found, the rows with several partners, and the rows with none.
In v2 the name match is rules only: rows are paired by the names cleaned as asked and the identifiers combined as chosen.
Later, an AI matcher chooses among close candidates for the names left over, and uses the same identifiers.
Later still, a name match can also take a list of reviewed pairs the user already trusts, such as an alias table, brought as a card.
The listed pairs are taken first, a pair the list says is wrong is never made, and only the names the list does not settle go on to the rules and the AI.
Clicking the line of a name match opens the same settings, to change them.

### Matches backed by evidence

A line between two columns is a claim that they identify the same thing.
Crosswalk checks that claim against the files before anyone relies on it.
The command reads the two columns on the user's machine and measures how many keys on each side find a partner, under each way of cleaning the keys.
A suggested match shows that evidence, for example "92% of gvkey in cases.csv found in firms.xlsx after padding to 6 digits".
Only the counts and percentages leave the machine, never a key.

### Definitions you can reuse

Research groups use the same ideas again and again: an S&P 500 firm, a filing year, the link from Compustat to CRSP.
A confirmed match, formula, or Keep rule can be saved as a named definition, with a plain description, who reviewed it, and when.
A saved definition can be added to any canvas in one step and shows where it came from.
Changing a definition never changes a plan that already used it; the plan keeps the version it was built with.
Definitions are saved on the user's own computer, not on the account, and are shared by sending the file.

### Runs you can watch, stop, and resume

While a run works, the command shows where it is: the step, rows done, time so far and time left, the size on disk of what it has written, and, once AI steps exist, the cost so far.
Every step's result is cached on the user's machine, keyed by the input files, the part of the plan it carries out, and the runtime's version.
Crosswalk is used once per task, so the cache lives in the run's own folder and is deleted as soon as every file is written.
Stopping a run with Ctrl+C means it stays stopped, and its folder keeps the cache.
The next time that canvas is opened, the command says the run did not finish, and the canvas offers to resume it, reusing every cached step instead of redoing it.
Ending a run for good is as simple as deleting its folder.

### Templates, not generated code

Crosswalk is deterministic.
Every step of a plan is carried out by a tested template, and no code written by an AI is ever run.

An AI may shape a plan in exactly three ways:

- **Settings.**
  Which template, which columns, which match kind, which rule.
- **Formulas.**
  A computed column is written as a formula, like one in a spreadsheet, that the user can read.
- **Prompts.**
  The instructions an AI matching or classifying step is given, including the user's nuance note.
  For an AI name match the user can have Claude Opus 5.5 write the matcher's instructions from the note, for that matcher in particular, and read them before anything runs.

The same plan always produces the same script.
When no template fits a request, Crosswalk says so plainly, does the part it can, and records the request so a template can be added.
The request is kept with the canvas, in the data folder, and is never sent to the website.

### Every row gets an answer

A match ends with one of two answers for each row: a match, or no match.
There is no uncertain pile and no approval step.
The AI's confidence is kept as a column, so a user can filter on it later, but it holds nothing back.

### Accuracy audits

Trust comes from measuring, not from approving.
When a run that used AI matching finishes, an audit checks a random sample of the results and reports the accuracy.
The user chooses the audit each time, on the estimate screen, with its cost shown.

| Audit   | Sample                          | Checked by                             |
| ------- | ------------------------------- | -------------------------------------- |
| Deep    | 10% of the matches, up to 100   | A strong AI model                      |
| Wide    | 20% of the matches, up to 1,000 | A fast, cheap AI model                 |
| Custom  | A share and a cap the user sets | A model the user picks                 |
| By hand | A sample size the user picks    | The user, filling in a verdict per row |
| None    | None                            | Nobody                                 |

- The sample is random with a fixed seed, so the same audit can be drawn again.
- It is drawn from separate groups: matches the AI chose, matches made by exact rules, and rows left unmatched.
  Sampling the unmatched rows is what catches matches the AI missed.
- The AI judge is a different model from the one that made the matches whenever possible.
- The result is called accuracy, and the report always says which audit produced it.
- Audit results are never fed back into the run that was audited.
- In Crosswalk, users do not train sample matches to improve matches in the current product.
  Labeled sample pairs (a person answering yes or no on a few pairs before the AI step) are allowed later only as a planned roadmap item, built once the captain approves its plan.

### See examples

A match that is not exact, and any step an AI decides, is a judgment, so the user should be able to look at some of them.
After such a step has run, a "See examples" control asks how many examples to show, and which kind: matches, rows left unmatched, or both.
It shows that many, drawn at random with a fixed seed, each with the row, what it was paired with, and why: the cleaning or identifier that made the pair, or the AI's answer and the candidates it chose from.
Asking again draws new ones, and the same seed draws the same ones.
Examples are shown on the user's machine, opened by the command from the run's folder, and never pass through the website.
Seeing examples is for looking, not approving.
Nothing the user sees changes the output, and there is still no review queue; an accuracy audit is what scores the step.

### Confidential data

The files stay on the user's machine.
The website only ever receives file names, column names, a profile of each column, and counts.
It holds them only while the command is running, to show the canvas and to help plan, and keeps none of it afterwards.

Cell values go to exactly one place, and only when the user says so: an AI provider, during an AI step.
OpenRouter, a provider that reaches other makers' models, passes them on to the model's maker, and Crosswalk names that maker before anything is sent.
Before any AI step runs, Crosswalk shows exactly which columns it would send and asks.

The note on a name match goes to Anthropic, through Crosswalk's server and the user's own Anthropic key, only when the user presses the button that writes the matcher's instructions from it, with the names and profiles of the matched columns and no cell value.
The written instructions then go to the matcher, and through OpenRouter to the model's maker, with every question, as the note does when it is sent as written.
The note is not a cell value, so the send screen's column choices do not change.

- **Confidential** is about cell values: a confidential column's values never leave the user's machine, for any AI step.
  An AI step that needs them cannot run until the user removes the mark.
- A confidential column's name and profile are not cell values, so they are shared like any other column's: on the canvas, and with the planning chat.
- A dataset can be marked confidential when it is added, which marks every one of its columns.
  On the canvas, the Confidential tool marks a column or a whole card.
- A column can be sent **as tokens** instead of as values, when a step only needs to know which rows are the same.
  The key that turns tokens back into values stays on the user's machine, in the `crosswalk` folder.
  It is the same for every canvas in that folder, so a value gets the same token in each of them.

### AI keys live on the account

A user adds their own key for each AI provider once, in their account, and it works on every canvas.
Crosswalk only offers the models of providers the user has added a key for.
Later, users will be able to buy credits instead and never handle a key.

### Language is inferred, not asked

Scripts can be produced for more than one language.
Crosswalk infers the right one from how the user talks and what they ask for.
A non-technical user is never asked and never told, and gets the default.

## Principles

- **One command, then the browser.**
  Open the folder, run `crosswalk`, choose a canvas and the files with the arrow keys or press Enter to take what is offered, and do everything else in the browser.
- **The files stay on the user's machine.**
  Values leave only for an AI step, only for the columns shown, and only after the user agrees.
- **The work stays on the user's machine too.**
  Canvases, plans, chats, and runs are saved in the data folder.
  The website forgets them once the command stops.
- **Deterministic.**
  Templates, settings, formulas, and prompts.
  Never generated code.
- **Confirm before run.**
  No step executes that the user has not seen and accepted.
- **Deterministic before fuzzy before AI.**
  Exact matches come first.
  AI chooses from candidates it is shown and never invents an identifier.
- **Measure, do not approve.**
  No human approval queues.
  The user can always see examples of a judgment, but looking never changes the output.
- **Missing is never zero.**
  A value that was not found stays blank, so a row outside another file's coverage never reads as a count of 0.
- **Raw inputs are never overwritten.**
  Every output goes to a new file in a new folder.
- **No surprise spending.**
  Time, cost, and storage are estimated from real counts before a run, shown as it goes, and every step is cached so an interrupted run resumes without redoing work or paying twice.
- **Reproducible.**
  Every run has a record with input hashes, the plan, template versions, the models used, and the cost, covering every file it wrote.
- **Simple for the least technical user.**
  If my professor needs me to explain a screen, the screen is wrong.

## Non-goals

- Not a data warehouse or a hosting service for datasets.
- Not a place to store work: the account keeps no canvases, plans, or chats.
- Not a spreadsheet or a general notebook.
- Not a place to edit cell values: a tool changes a whole column by a rule, never one cell by hand.
- No code written by an AI at run time.
- No uncertain piles, review queues, or approval columns.
- No scraping or crawling of external sources.

## Success looks like

- My professor completes a real join, enrichment, or panel request from start to finish without contacting me.
- A plan that reproduces a task I have already done by hand gives the same output as my hand-written pipeline.
- The same plan run twice produces the same script and the same files.
- No cell value ever leaves the user's machine except for an AI step the user approved, column by column.
- Nothing about a canvas is ever found in the server's database or logs.
- A user who closes the terminal and runs `crosswalk` in the same folder the next day picks up exactly where they left off.
- The cost estimate shown before a run is within a small margin of the actual cost.
- A new user goes from install to a first output file in under fifteen minutes.
