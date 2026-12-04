# The Plan: meaning

`src/plan.ts` defines the shape of a Plan.
`plan.schema.json` is that shape as JSON Schema, written from it by `pnpm --filter @crosswalk/contract schema`.
`examples/` holds Plans written by hand, each with the dataset cards it uses.
This file defines what a Plan means, so the web app, the server, and the runtime agree.
The runtime is the only place a Plan is carried out, and it must follow this file exactly.

This file describes the Plan of the Canvas tools phase in `spec/Roadmap.md`: cards with steps, derived cards, links, and several output files, with no main dataset.
`src/cards.ts` works out, from the Plan alone, which columns each card has after each step, and what is wrong; the runtime follows the same rules on the files.
`fixtures/tools.json` holds shared cases for every tool, which the runtime carries out and the contract reads for the columns each makes.

## What a Plan records

- **Datasets**: the files sent from the folder, with their columns, types, profiles, and confidential marks.
- **Cards**: each card either starts from one dataset, or is a **derived card** made from other cards by Split, Count, Spread over years, Stack, or a Bring over that keeps every partner.
  A derived card names its source card or cards, the step of each source it starts after, the tool that made it, and that tool's settings.
- **Steps**: each card has an ordered list of steps.
  A step names its tool, its settings, the columns it reads, and the columns it adds or replaces.
  The tools whose steps sit on a card are Clean, Formula, Bring over, Classify, Extract, Keep, Dedupe, and Sample.
- **Links**: each says that a column on one card and a column on another identify the same thing, with a number, a colour, a match kind, its cleaning settings, and a nuance note.
  A link changes no rows by itself; it is measured for evidence and can be chosen as the pairing of a Bring over.
  It also holds `several`, `first`, `list` or null until answered: what a Bring over through it takes when a row of the link's left card has more than one partner. The runtime does not read it.
- **Output files**: an ordered list.
  Each has a file name, a format, the one card its rows come from, its columns in order (each a column of that card, with an optional name for the file), and the order of its rows.
- **Marks**: confidential marks, each on a whole card or on one of its columns.
- **Run choices**: the audit, the models, and which columns each AI step may send.

Card positions on the canvas are kept in `canvas.json` beside the Plan, not in it, because they change no file.

A dataset's card has the dataset's id.
It is listed in the Plan's cards only once a step is added to it, so a dataset sent onto the canvas has a card without a change to the Plan.

Columns are referred to by a stable id within their card, so a renamed column keeps every step that uses it.
A step sees a card's columns as they stand after the steps before it.

- A dataset's column has its name in the file as its id.
- A column a step makes has the step's id: a Clean's or a Formula's new column is the step's id, a Bring over's brought columns are `<step id>:0`, `<step id>:1`, and so on in the order brought, and its count of partners is `<step id>:count`.
  Classify makes `<step id>:category` and Extract `<step id>:value`, and either, when it keeps its decisions in the output, `<step id>:confidence` and `<step id>:reason` after it.
- A derived card keeps the ids of the columns it carries from its source, except Stack, whose columns are `<card id>:name:<name>` for each name its sources' columns pair by, then `<card id>:restored:<name>` for each name of a restored column, each in the order the names first appear, and `<card id>:source`.
- A column a derived card makes has the card's id with a suffix: Spread over years makes `<card id>:year` and `<card id>:open`, a Bring over that makes a card numbers its brought columns as a step does, and a Count's summaries have their own ids.
- Names on a card are compared trimmed and ignoring case, and two columns of one card with the same name are a problem, except for one going away beside its new column.
- A derived card carries only its source's columns that are not going away, and none of the source's redirects, so a step on the derived card names a changed column by its new id.
- `[card].[column]` names a derived card by its name, or by the name of its tool followed by `card` when it has none.

## The same Plan gives the same files

- Each step, each derived card, and each output file maps to one template, with the settings the Plan gives it.
- The same Plan, the same input files, and the same runtime version give the same script, byte for byte, and the same files.
- No step depends on anything outside the Plan and the input files: no clock, no randomness without its seed, and no order other than file order.
- An AI step, Classify, Extract, or the AI step of a name match, gives the same answers on a second run because its answers are cached by model, prompt text, template version, and row.
- The chat never changes a confirmed part.
  It only adds `proposed` parts, which do nothing until the user accepts them.

## Which parts run

Only parts with status `confirmed` run.
A Plan with any `proposed` part cannot be run: the canvas asks the user to accept or reject the dashed parts first.
A file name and format someone else proposed, such as the chat, is held apart on its output file in `proposedFile`, and the file keeps its `fileName` and `format` until the user accepts it.
Accepting it writes it into `fileName` and `format` and removes it; rejecting it removes it.
While it is there it is a proposed part like the others, so the Plan cannot be run.
A Plan with any problem from `planProblems` cannot be run.
A Plan with no output file cannot be run, since it would write nothing.

Only what some output file needs is worked out.
A card that no output file is made from, directly or through a card or Bring over that uses it, is not read or carried out.

## Reading datasets

- Every dataset is read with every cell as text, exactly as the CLI reads it for profiling, so identifiers keep their leading zeros.
- Text is trimmed.
  A cell that is empty after trimming is blank (null).
- A cell a file stores as a number, a date, or true or false is read as the text `text()` would write: `2019`, `12.5`, `1e+21`, `2019-03-01`, `true`.
  This holds in every format, and in a workbook it holds for each cell by what that cell holds, since one workbook column can mix numbers, dates, and text.
  A decimal a Parquet file stores exactly keeps its digits, written by the same rules: `12.50` reads as `12.5` and `3.00` as `3`.
  A number a file stores in 32 or 16 bits, such as a Stata `float` or a Parquet Float32 or Float16, is written with the fewest digits that read back as that number at its own width, so a stored `0.1` reads as `0.1`.
- A date with a time is read as `2019-03-01 13:05:00`, to the second.
  A column's dates are all written the same way: as dates alone when every one of them is at midnight, and otherwise all with their times, so `2019-03-02` beside `2019-03-01 13:05:00` reads as `2019-03-02 00:00:00`.
- A cell a file stores as text is read as it is written, even when it looks like a number or a date: `007`, `1e5`, and `2019-03-01 00:00:00` stay as they are.
- A number a file stores that is not finite, infinity or not a number, is blank, because text has no way to write it.
- The `read` cases in `fixtures/formulas.json` hold every format to these rules.
- A dataset's rows keep their file order.
  "First" always means first in file order, and row 1 is the first row under the header.
- A card that starts from a dataset starts with that dataset's rows and columns, before any of its steps.

## Order of work

- A card is worked out by starting from its dataset, or from its derived card's sources, and applying its steps in list order, each to the rows and columns the step before left.
- A derived card reads each source as it stood just after the step it names, so a step added to the source later does not reach it.
- A Bring over reads the card the columns come from as it stands after all of that card's steps.
- A card can never depend on itself, through derived cards and Bring over steps in any combination; `planProblems` reports a Plan where one would.
- A card's rows keep their order through every step, unless the step says otherwise below.

## Changed columns

- A step that changes a column, Clean or a Bring over onto a column of the same name, adds the new column directly after the old one, and marks the old one as going away.
- The new column takes the old column's name, and the old one keeps its own id so the step can restore it.
- A column marked as going away is left out of every later step and every output file.
  A later step or output column that named it now names the new column.
- Restoring it is a setting of the step that replaced it: the old column comes back under its own name, and the new one is named with ` (cleaned)` or ` (brought over)` added, with a number after that when the name is taken.
- Removing the step removes the new column and brings the old one back as it was.

## Links

Every link has its own number, and no two links join the same pair of columns, in either direction; `planProblems` reports a Plan that breaks either rule.

Two cells agree through a link by the link's kind:

- **exact**: the key cells are equal as text.
  Blank never agrees with anything, including blank.
- **normalized_id**: both keys are cleaned with `normalize`, in this order: trim, strip punctuation, change case, pad with zeros to the given width.
  Padding never shortens a key.
  A key with nothing left after stripping is blank, and padding does not turn it into zeros.
  They agree when the cleaned keys are equal and not blank.
  When `confirmWith` is set, the two confirming cells must also be equal after the same cleaning, and not blank; a pair whose keys agree but whose confirming cells differ is not a partner.
  The confirming columns are on the two cards the link joins: `confirmWith.left` on the left key's card and `confirmWith.right` on the right key's.
- **name_match**: rules only in v2, set by the name match settings the user answers when choosing it.
  - `expectExact`: when true, names are compared as read, trimmed, with no further cleaning.
  - `clean`: otherwise, the cleanings to apply to both names, in this order: change case, strip punctuation, strip legal suffixes (such as Inc, Corp, and LLC), and collapse extra spaces.
  - Two names agree when they are equal after cleaning and not blank.
  - `identifiers`: a list of pairs of columns, one on each card, such as state, ticker, or CUSIP, each cleaned with `normalize` set to trim, strip punctuation, and change to upper case, with no padding.
    Two identifier cells agree when they are equal after cleaning and neither is blank, and disagree when both are present and differ; a blank never agrees and never disagrees.
  - `identifierMode`: how the name and the identifiers combine, chosen by the user, used only when `identifiers` is not empty.
    - `all_agree`: a pair of rows is a partner when the names agree and every identifier pair agrees.
    - `any_agrees`: a pair of rows is a partner when the names agree or any identifier pair agrees.
    - `name_no_conflict`, the default: a pair of rows is a partner when the names agree and no identifier pair disagrees; among a near row's partners, only those that agree on the most identifier pairs are kept, which breaks ties.
    - `identifiers_only`: names are not compared, and a pair of rows is a partner when every identifier pair agrees.
  - With no identifiers, every mode is the same: the names agree.
  - The several-partners choice of the Bring over applies to the partners left after these rules.
  - Every near row ends as a decision: `match` when it has a partner and `no_match` when it has none, with the source and a short plain reason.
    The source is `exact` when the trimmed names of the row and its first partner are equal, `cleaned` when they are equal only after the chosen cleaning, `identifier` when the first partner was paired by an identifier alone (under `any_agrees` with names that differ, or under `identifiers_only`), and `none` for no match.
    A reviewed pair gives the source `reviewed`, below.
    A fuzzy step gives the source `fuzzy`, and an AI step the source `ai`, below.
    Later phases may add sources of their own, so a source is not limited to these.
    A reason names columns by their names on the near card, never a cell, such as "equal after case, punctuation, and legal suffixes", "the ticker disagrees", or "no name equal after cleaning".
  - `keepDecisions` says where the decisions are kept: `run_folder`, the default and what a plan without it means, keeps them only in the run's folder; `output` also brings two columns onto the near card through the Bring over, the match source and the match reason.
    They come after the brought columns, with ids `<Bring over id>:match_source` and `<Bring over id>:match_reason`, and are named `Bring over <number> match source` and `Bring over <number> match reason`, the number being the one the Bring over wears, with a number after it when the card has the name already.
    With `all`, each row of a pair carries its near row's decision; with `count`, they come after the count.
    The choice changes no partner and no decision.
  - `reviewed`, optional, says which card holds pairs the user already checked, applied before any rule; null or left out, as in a plan saved before it, there are none.
    `cardId` is any card on the canvas, read as it stands after all its steps; `nearColumn` holds names like the near card's (a link's left card), `farColumn` names like the far card's, and `verdictColumn`, or null, the verdict.
    A verdict of `same`, `yes`, `true`, or `1` says the two names are the same entity, and `never`, `no`, `false`, or `0` says they never are, read trimmed and ignoring case; a blank verdict, or no verdict column, means same.
    Any other verdict stops the work with a sentence that names its row and column, never the cell.
    Both reviewed names are cleaned as the data's names are, by `expectExact` and `clean`, also under `identifiers_only`; a pair with a blank name is skipped.
    A near row whose name has a `same` pair is a match with every far row whose name is one of its same names, with source `reviewed` and reason "a reviewed pair", and no rule is asked; a `never` pair for the same two names wins over a `same` pair.
    Otherwise the rules decide, and then every partner whose name has a `never` pair with the near name is taken away; a row left with none is `no_match` with source `reviewed` and reason "a reviewed pair says these are different".
    Turned about, a link's reviewed columns swap, as its identifiers do.
  - `depth`, optional, says how far matching goes after the rules: `{ fuzzy, ai }`; left out, as in a plan saved before it, or with `fuzzy` null, it is rules only.
    Reviewed pairs and the rules, exact names among them, always decide first, and a fuzzy step comes only after them and never changes a row they matched.
    `fuzzy` is `{ on, candidates, matchAt, lexical }`: each near row left with no match, and with a name, gets the `candidates` (1 to 10) far names closest to its own, compared as written and trimmed (`raw`) or cleaned by `expectExact` and `clean` (`cleaned`).
    How alike two names are is the Sorensen-Dice coefficient of their sets of three-letter pieces, each name padded with a space at each end, from 0 to 1; a far name less than 0.6 alike, or less than `matchAt` when that is lower, or sharing no piece, is no candidate.
    A far name a `never` pair rules out for the near name is no candidate, and the identifiers hold as for the rules: under `name_no_conflict` a far row with a disagreeing identifier is left out and those agreeing on the most are kept, under `all_agree` every identifier must agree, and under `any_agrees` the name is enough.
    Candidates are ordered by similarity, then by the far name's text, and each names the first far row of its name, so they are the same on every run and in any order of the rows.
    With no AI step, `matchAt` must be set, and the closest name at least that similar is a match with every far row of that name, with source `fuzzy`, its `score`, and a reason such as "closest name, 0.93 similar", the score shown to two decimals rounded down; two names equally close at the top make no match, with source `none` and reason "two names are equally close", and a closest name under `matchAt` makes no match, with reason such as "the closest name is 0.82 similar, under the 0.9 asked for".
    With an AI step, `matchAt` must be null: the fuzzy step only finds candidates and makes no match, and the row stays `no_match` with source `none` and the reason "3 candidates found for the AI step" until the AI step decides it.
    A row with no candidate keeps its decision, its reason followed by ", and no name is close".
    `lexical`, optional, is `{ version, kind, scorers }`: left out or null, as in a fuzzy step saved before it, close names are scored by the similarity above alone, as just described.
    `version` must be the one this version of Crosswalk knows ("1"), or the plan has the problem "<label> scores close names in a way this version of Crosswalk does not know. Choose close names again."; `kind` is `people`, `organizations`, `drugs`, `places`, or `other`; `scorers` has `accents`, `wordOrder`, `initials`, `nicknames`, and `typos`, each `{ on, weight }` with a weight from 0 to 1.
    With it, the lexical stage (Match decisions in `spec/Tech.md`) also offers far names that share a rare word, a nickname, or the near name's acronym, and scores each by its words for the kind, never below the similarity above; a far name written several ways is scored by its best way.
    Its candidates are ordered by that score, then by the similarity above, then by the far name's text.
    A match must also be at least 0.04 ahead of the next candidate, or 0.1 ahead of it by the similarity above, and rest on more than an acronym and on no initial; otherwise the row is `no_match` with source `none` and the reason "the closest name is not clearly ahead of the next", "the closest name only shares an acronym", or "the closest name agrees in part by an initial".
    A match's reason says what it rests on, such as "closest name, 0.97 similar, by word order and a nickname"; far names whose numbers, Jr. and Sr., or North and South differ are never candidates, and a row left with none of them says so, such as ", and the close names were ruled out: numbers differ".
    `ai` is null for no AI step, or `{ promptVersion, written? }`, the version of the AI matcher's fixed prompt, which must be the one this version of Crosswalk asks, and optionally instructions Claude wrote from the link's note, by `provider/model` of the matcher that reads them: `{ writerVersion, model, audience, note, sameWhen, notSame, identifiers, unsure }`, where `note` is the note they were written from, so a link whose note has since changed has the problem "<label> has matcher instructions that were written from an earlier note. Write them again, or put the note back." and one with another `writerVersion` than "1" has "<label> has matcher instructions written in a way this version of Crosswalk does not know. Write them again."; an AI step needs a fuzzy step to find its candidates, and a name match by identifiers only cannot have a fuzzy step.
    The AI step asks about every row still `no_match` that has candidates, with its name, its identifier columns, and its candidates, numbered in their order, through the outbound gate; the model and how each column is sent are the Bring over's run choices.
    The model answers a candidate's number or none: a number is a match with every far row of that candidate's name, with source `ai`, the candidate's `score`, the model's `confidence` and reason, and the `model`; none is `no_match` with source `ai` and the model's reason; any other answer is `no_match` with source `ai` and the reason "the model's answer was not one of the candidates", so the AI never pairs a row with a far row that is not one of its candidates.
    The AI step never changes a row the reviewed pairs or the rules decided.
  - A decision also has a `score`, the similarity of a fuzzy or AI match and null otherwise, and `candidates`, the close names a fuzzy step found, each its far row, its far name as written, and its score; they are cells of the user's files and never leave the machine.
- **time_aware**: the keys agree, exactly or, when `normalize` is set, after that cleaning, and a date on the card the columns come from falls within a window around a date on the card that receives them, with both ends of the window and whether they are included given as settings.
  The window is from `daysBefore` days before the left date to `daysAfter` days after it, and `includeEnds` says whether a date on either end is inside.
  Dates are read as `YYYY-MM-DD`, and a date with a time by its date alone; a blank date, or one that does not read, never agrees.
  For a link, left and right are its two ends; used by a Bring over whose near card is the link's right end, the window is mirrored, so it is always around the near card's date.

## Bring over

A Bring over step sits on the card that receives the columns, called the **near** card here.
The card the columns come from is the **far** card.

- Its settings are the far card, the columns brought over, the pairing, and what to do with several partners.
- The pairing is chosen by the user for each Bring over, and nothing is recommended, except that a column put on a file comes through the one accepted link that has an answer (below) with no dialog.
  A first or list Bring over through a link, onto its left card, takes the link's `several` as its `multiple`, and one made in the dialog sets it.
  It is one of: exact, cleaned ID (`normalized_id`), the built-in name match (`name_match`), within a date window (`time_aware`), or a link already drawn between the two cards, whose kind and settings are then used.
  The canvas starts the dialog with a link chosen only when it is the only link joining the two cards, it is accepted, and it runs on the page.
  It may add a column to the existing accepted Bring over of the same far card, a step or the Bring over that made the card, instead of making another (see Output files); it never changes the pairing.
- A near row's partners are the far rows that agree with it, in the far card's order.
- A near row with no partner keeps its place, with blanks in the brought columns.
  Keep removes such rows when they are not wanted.
- With several partners:
  - `first` brings the first partner's cells.
  - `count` adds one column holding the number of partners instead of the partners' cells, named `partners in <far card>`.
    A near row with no partner is blank, never `0`, so a row not found in the far card never reads as one with no records there.
  - `list` puts every partner's cell in one cell, in the far card's order, separated by line feeds, so every brought column has the same number of slots.
    A blank partner cell is an empty slot, and a near row with no partner is blank.
  - `all` keeps one row per partner: one row per near row and partner, in near order and then far order, and a near row with no partner keeps one row with blanks.
    The user chooses, each time, where those rows go, and the Plan records the choice by where the Bring over sits:
    - A new card is a derived card beside the near card, whose origin is the Bring over, always with `all`, and the near card is unchanged.
    - Growing in place is a Bring over step with `all` on the near card itself, which grows it to one row per pair, and every later step and output file built on the near card then counts one row per pair.
- Before the user chooses, the dialog shows counts measured by the folder's command for each option, never a key or a cell: the near card's rows now, the rows it would have, the near rows with more than one partner, and the near rows with none.
- A brought column keeps its far card's name, and a name already on the near card is the changed-column case above.
- A brought column wears the number and colour of the link it was paired through, and a Bring over that paired by its own settings gets a number and colour of its own from the same sequence.
- An estimate or run reports, for every Bring over it carried out, the near rows that found a partner, the rows that found none, and the rows that found more than one.
  For a name match it also reports how many near rows each source decided, in counts only.
- A run writes each name match's decisions to `decisions/<Bring over id>.parquet` in its folder, one row per near row, and lists them in `run.json`; an estimate writes none.

## Steps on a card

These keep the card's rows, or only remove some of them.

- **Clean** applies its operations to one column in the order listed: trim, change case, pad with zeros to a width, strip punctuation, strip legal suffixes, standardize names, parse a date with a pattern (written as `YYYY-MM-DD`, or blank when it does not fit), take the year, and rename.
  Stripping punctuation keeps letters, digits, and spaces.
  Stripping legal suffixes removes, at the end of the text and ignoring case, one or more of Inc, Incorporated, Corp, Corporation, Co, Company, Ltd, Limited, LLC, LLP, LP, PLC, and SA, each with or without a full stop and after a space or a comma.
  Standardizing names cleans as the name match does with every cleaning chosen: upper case, punctuation stripped, legal suffixes stripped, and extra spaces collapsed.
  Taking the year of a value that is not a date gives the year of its text read as `YYYY-MM-DD`, with or without a time after it, or blank.
  A blank cell stays blank, padding never fills a blank, and a cleaning that leaves nothing gives a blank.
  A Clean whose only operation is rename changes the column's name in place, without the old column beside it.
- **Formula** adds one column, named by the user, whose value on each row is its formula, written as `text()` writes it.
  Empty text is a blank, as an empty cell of a file is, so later steps treat the two alike.
- **Classify** adds one column, named by the user, holding one of the user's categories for each row, as an AI model chose it from the columns the step reads.
  With `allowUnsure` the model may answer `Unsure` for a row that does not show enough to tell, and with `allowOther`, `Other` for a row that fits no category; these are written as they are.
  An answer that is not one of these, or that does not read, leaves the row blank, so the step never invents a category.
- **Extract** adds one column, named by the user, holding the field the user described as the model found it in each row: text, a number written in plain digits as `text()` writes one, or a date written `YYYY-MM-DD`.
  A row that does not hold the field is blank, and so is a number or a date that does not read as one; thousands separators in their usual places are read, and nothing else.
- Both read only the columns they name, as the card stands just before them, and send each row on its own through the outbound gate with the columns the user agreed to; Extract reads text, so it takes no column as tokens and no confidential column.
  A row whose columns are all blank is not asked about and stays blank, and rows that would send the same thing are asked once.
  Each row's decision, its confidence, and its reason are kept in the run's folder as `decisions/<step id>.parquet`, and, with `keepDecisions` set to `output`, also as the columns `<name> confidence` and `<name> reason`.
  Their columns are confidential when any column they read is.
  The prompt is fixed and versioned, and its only part the user writes is the note at its end.
  An estimate asks nothing and leaves the column blank.
- **Keep** removes rows by one rule:
  - `where` keeps a row when its formula is true; false and blank both drop the row.
  - `in_card` keeps a row when its column's value, as text, appears among the values of a column on another card, as that card stands after all its steps; `negate` keeps the rows that do not appear instead.
    A blank value never appears.
- **Dedupe** keeps the first row for each value of the chosen columns taken together, and removes the rest.
  Cells are compared as text, and two blanks are the same.
  With every column chosen, it removes rows equal in every column.
- **Sample** keeps a seeded random set of rows, either a number of rows or a share of them, chosen without replacement, and keeps them in their order.
  A share takes the share of the rows, worked out in decimal as the share is written, rounded half up, and a number larger than the card's rows keeps every row.
  The rows are chosen by Python's `random.Random(seed).sample` over the row positions, so the same seed always draws the same rows.
  The seed is part of the step, shown to the user, so the same sample can be drawn again.

## Derived cards

These change what one row is, so each makes a new card.

- **Split** turns each row into one row per value of the chosen column, whose values are separated by line feeds unless another separator is given.
  Each value is trimmed, and a value that is empty after trimming is blank.
  A blank per-value cell is blank on every new row of its row, rather than a misalignment, and when the chosen column's cell is blank the other per-value columns set how many rows it gives.
  Other columns chosen as per-value columns are split with it, slot by slot.
  A row whose per-value columns have different numbers of slots stops the run with an error naming the card and the row number, since they cannot be aligned.
  Columns not chosen are repeated on every new row.
  A blank cell gives one row with a blank value.
- **Count** has one row per distinct combination of the group columns, in the order each combination first appears, and two blanks are the same.
  With no group columns it has one row.
  Each summary is one column: the number of rows, the number of distinct values of a column that are not blank, or the sum, mean, smallest, or largest of a column read as numbers as formulas read them, skipping cells that are not numbers.
  A summary with no number to work from is blank.
  The smallest and largest are compared exactly as written and are the cell as the column holds it; the other summaries are written as `text()` writes them.
- **Spread over years** turns each row into one row per calendar year from the year of its start date to the year of its end date, both included, and adds a `year` column.
  Both dates are read with the step's pattern, as a Clean parses a date.
  A start or end that does not read with the pattern gives no rows, as a blank start does, and so does an open row whose `openEndYear` is before its start.
  A blank end date runs to a year given as a setting, and a `still open` column says `true` on those rows and `false` on the rest.
  A row whose end is before its start, or whose start date is blank, gives no rows and is counted in the run record.
- **Stack** puts the rows of two or more cards one after another, in the order the cards are listed.
  Columns are paired by name, exactly, in the order the names first appear; a column missing from one card is blank on its rows, and the run's log lists each such column.
  A column pairs by the name it would have if no column had been restored, so restoring a column on one card never changes a Stack column's values or moves a part on it.
  The restored column itself pairs only with restored columns of the same name, after the other columns, named `<name> (restored)` and blank on the rows of cards without it.
  A card with two columns that pair by the same name is refused, since the Stack could not tell which to stack.
  A `source card` column holding the name of the card each row came from is added.

## Confidential

- A confidential mark is on a dataset's column, or on a whole card, which marks every column it has.
- A column made from a confidential column, by any step, on the same card, on a card derived from it, or brought over onto another card, is confidential too.
- The marks change no file, and are enforced by the CLI's outbound gate for every AI step.
- A Count summary of a confidential column is confidential, and a count of rows is not.
- A Stack's column is confidential when the column it stacks from any of its cards is.
- `runChoices.aiSteps` says, for each AI step by its id, its provider and model and how each column it reads is sent: as values, or as tokens, a keyed hash of each trimmed value.
  A column left out is not sent, and a step that needs it cannot run.
  A confidential column is never sent as values.

## Output files

- An output file is made from exactly one card, set by the first column put on it.
  Its rows are that card's rows, as the card stands after all its steps.
- A column from another card cannot be put on it directly: the canvas opens the Bring over dialog, and the confirmed result is a Bring over step on the file's card whose columns then go on the file.
  When the file's card already has exactly one accepted Bring over from that card, a step on it or the Bring over that made it, that does not count partners, and the column's name is not a name the card has from the state the Bring over runs on through its last step, or that any card made from the card after the Bring over has (following the cards made from those), the canvas instead appends the column to that Bring over's `columns` and puts it on the file, with no dialog and no new step.
  A Bring over that runs only online is left as it is on the offline page, and the dialog opens.
  When the file's card has no Bring over from that card that brings columns, exactly one accepted link joins the two cards, drawn from the file's card, has `several`, runs on the page, and no column's name is on the file's card, the column comes through the link as a new Bring over with the link's answer, with no dialog; otherwise the dialog opens.
- Its columns are the card's columns it lists, in its order, each under the card's name for it or under a name given for this file only.
  File column names must be unique, trimmed and ignoring case.
- Its rows are sorted by its `order`, a stable sort, with blanks last in both directions.
  A column made only of text that all reads as numbers sorts as numbers.
  When every one of those numbers is a whole number written as plain digits, with an optional leading minus, they are compared exactly by value at any length, so long identifiers such as `9007199254740992` and `9007199254740993` sort in order.
- The output card states in plain words what one row is, worked out from the card's dataset and steps, for example "one row per case" or "one row per firm per year".
- The file is written with its column names as its header, in the chosen format.
  Every cell is written as text, so identifiers keep their leading zeros in every format.
  A formula's value is written as `text()` writes it, true and false as `true` and `false`, and blank as an empty cell.
  For `.dta` only, column names are changed to names Stata accepts, and the run record lists every change.
- File names must be unique within the canvas, ignoring case, since every file of a run is written to the same folder.
- A run writes every output file of the canvas, and its record lists each file with its rows, columns, and the card it was made from.

## Measuring

The Bring over dialog and the name match settings show counts the folder's command measured on the real files.

- The command works out the near and far cards as they stand after all their steps, as an estimate does, with the cache of the estimates.
- For each pairing option it counts the near rows, the far rows, the pairs of a near row and a far row that agree, the near rows with a partner, with more than one, and with none, and the rows the near card would have keeping every partner.
- It sends back only those counts, never a key or a cell, and an option that cannot be measured gets a plain sentence instead.
- Measuring uses no AI and changes nothing.

## Caching

Every step of an estimate or run is cached on the user's machine while it is needed, and caching never changes a result.
The same Plan and the same input files give byte-identical files with or without the cache, and with any entries in it.

- The steps are: reading each dataset, each step of each card, making each derived card, and making each output file's table, which also selects, names, and sorts its columns.
  Writing a file is never cached, since every run writes a new folder.
- A step's key is the SHA-256 of the runtime's fingerprint, the part of the Plan the step carries out, and its inputs, as canonical JSON (keys sorted, no spaces).
  The fingerprint covers the runtime's version, every one of its source files, and the versions of the libraries that read the files, so a step cached by other code is never reused.
- A read's inputs are the SHA-256 of the dataset's file, and its part is the file's path, sheet, and format.
- Every later step's inputs are the keys of the steps it starts from, and of the last step of every card it reads, such as a Bring over's far card or a Keep rule's other card, so a key covers everything upstream of it.
  A step's part is its tool and settings, with every formula in canonical form and every card it names by its id.
- A name match's decisions are a step of their own, worked out before its Bring over, keyed by the pairing and its two cards, so a Bring over taken from the cache still has them for the run's folder.
  A name match with reviewed pairs also reads its reviewed card, whose last step is an input of both the decisions and the Bring over, so a change to the pairs is worked out again.
  Where they are kept is not part of their key, since it changes no decision, and a depth of rules only is left out of it, as a plan saved before depths has none.
- A card that several output files or steps read is worked out once and shared by them.
- A step whose key is in the cache is not carried out again, so changing one output file's columns does not read or join the files again, and changing a file redoes only the steps that depend on it.
- An entry is written in a folder of its own and then renamed into place, so it is either whole or absent.
  An entry that does not read back exactly as it was written, by the SHA-256 of its table, is removed and the step is carried out again.
- Estimates share one cache, `crosswalk/<canvas-name>/estimate-cache/`, which is emptied when it has not been used for a day.
- A run's cache is the `cache/` folder in its own folder, `crosswalk/<canvas-name>/runs/<timestamp>/cache/`.
  A new run starts it from the estimates' cache, which it takes over, and deletes the cache of every run before it.
  It is deleted once every output file is written, and kept when the run stops or fails, so that run can be resumed.
- Resuming a run carries it out again in its own folder, with the Plan as it is now, reusing its cache.
  Only the most recent run that did not finish and still holds its cache can be resumed, and not while a command is carrying it out: a run holds a lock file in its folder while it works, which the operating system lets go of if the command dies.
- A run asked to stop stays stopped: when its last step finishes anyway, `run.json` has state `stopped` and the error "Stopped in the terminal.", and no result is reported.
- The cache holds only what was read from the user's own files, and it is never sent anywhere.
  Deleting a cache folder removes it, and the step is worked out again.

## Formulas

Formulas are a small spreadsheet-like language.
They are parsed and evaluated by Crosswalk.
They are never run as code: a formula cannot open a file, reach the network, loop, or define anything.
A formula belongs to one step on one card, a Formula or a Keep `where`, and sees that card's columns as they stand before the step.

### Grammar

```
formula     := or
or          := and ( "or" and )*
and         := not ( "and" not )*
not         := "not" not | compare
compare     := concat ( ( "=" | "<>" | "!=" | "<" | "<=" | ">" | ">=" ) concat )?
concat      := sum ( "&" sum )*
sum         := product ( ( "+" | "-" ) product )*
product     := unary ( ( "*" | "/" ) unary )*
unary       := "-" unary | primary
primary     := number | string | "true" | "false" | "blank"
             | column | call | "(" formula ")"
number      := digits ( "." digits )?  |  "." digits
string      := '"' ( any character but '"', or '""' for one quote )* '"'
column      := "[" name "]"                       a column of the step's card
             | "[" name "]" "." "[" name "]"      [card].[column], naming the step's own card
name        := any characters, with "]]" for one "]"
call        := function "(" ( formula ( "," formula )* )? ")"
```

- Keywords and function names are case-insensitive.
- A number too large to hold, past about 1.8e308, is an error.
- Whitespace between tokens is ignored.
  Whitespace is a space, a tab, a line feed, or a carriage return; any other character outside text and names, such as a non-breaking space, is an error.
- A comparison does not chain: `a < b < c` is an error.
- A formula nests at most 50 levels deep, and a deeper one is an error.
  A value or a column is one level, and `not`, `-`, a function call, or a pair of brackets is one level more than the deepest part it holds.
  Operators do not add a level, so a chain of them as long as a formula can hold is allowed.
  So `1 + 2 * 3` is one level, `(((1)))` is four, `upper(trim([a]))` is three, and `[q1] + [q2] + ... + [q200]` is one.
- `!=` means the same as `<>`.
- `[name]` is a column of the step's card, found by its name trimmed and ignoring case.
  Trimmed means without the whitespace JavaScript's `trim()` removes at either end, in both the canvas and the runtime.
  When two columns of the card have that name, the reference is an error, because it could mean either.
- `[card].[column]` is kept so formulas written before Canvas tools still read.
  The card is named as the canvas shows it, for example `[cases_2010.xls / Sheet1].[Filed On]`, and must be the step's own card; any other card is an error, since its columns are brought over first.
- A column marked as going away cannot be named.

### Values

There are five kinds of value: number, text, true or false, date, and blank.

- Every source cell is text.
  Arithmetic and `<`, `>` read text as a number when it is one, and give blank otherwise.
  Text is a number when it is written in plain decimal form, such as `12`, `-3.5`, `+2`, or `007`: no spaces, thousands separators, or exponent, so an identifier like `12E4` stays text.
- Two dates compare by `<`, `>`, `<=`, and `>=` as dates.
- `=` and `<>` compare two numbers as numbers, and anything else as text.
- Blank in arithmetic or a comparison gives blank.
  `&` treats blank as empty text.
- `and`, `or`, and `not` follow three-valued logic: `false and blank` is false, `true or blank` is true, and the rest with a blank give blank.
  In logic, and as the test of `if`, a value that is not true or false counts as blank.
- Dividing by zero gives blank.

### Functions

| Function                                                        | Gives                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `if(test, then, else)`                                          | `then` when `test` is true, otherwise `else`.                                   |
| `isblank(x)`                                                    | True when `x` is blank.                                                         |
| `coalesce(x, y, ...)`                                           | The first value that is not blank. At least two arguments.                      |
| `upper(t)`, `lower(t)`, `trim(t)`                               | The text changed.                                                               |
| `len(t)`                                                        | The number of characters.                                                       |
| `left(t, n)`, `right(t, n)`                                     | The first or last `n` characters.                                               |
| `mid(t, start, n)`                                              | `n` characters from position `start`, counting from 1.                          |
| `contains(t, part)`, `startswith(t, part)`, `endswith(t, part)` | True or false, comparing exact text.                                            |
| `replace(t, find, with)`                                        | Every `find` replaced.                                                          |
| `padleft(t, n, fill)`                                           | `t` padded on the left with `fill` to `n` characters. Never shortens.           |
| `number(t)`                                                     | `t` as a number, or blank.                                                      |
| `text(x)`                                                       | `x` as text. Whole numbers have no decimal point.                               |
| `round(x, places)`, `abs(x)`                                    | Arithmetic.                                                                     |
| `min(x, y, ...)`, `max(x, y, ...)`                              | The smallest or largest, skipping blanks. At least two arguments.               |
| `date(t, pattern)`                                              | A date read with a pattern made of `YYYY`, `MM`, `DD` and separators, or blank. |
| `year(d)`, `month(d)`, `day(d)`                                 | Numbers from a date. A date given as text is read as `YYYY-MM-DD` first.        |

- A function other than `if`, `isblank`, `coalesce`, `min`, and `max` gives blank when an argument it needs is blank.
- Counts and positions (`n`, `start`, `places`) are cut to whole numbers.
  A negative count `n`, in `left`, `right`, `mid`, or `padleft`, or a start before 1, gives blank.
  `places` may be negative: `round(1234, -2)` is 1200.
- `min` and `max` skip values that are not numbers, as they skip blanks.
- `round` rounds halves away from zero: `round(2.5, 0)` is 3 and `round(-2.5, 0)` is -3.
- `replace` with an empty `find` gives `t` as it is.
  `padleft` repeats a `fill` of several characters and cuts it to fit, and an empty `fill` gives `t` as it is.
- `padleft` pads to at most 1000 characters, and a wider `n` gives blank.
  A wider `n` written as a number in the formula is an error.
- In a `date` pattern, `YYYY` is four digits and `MM` and `DD` are one or two, each used once; every other character must be a separator, not a letter.
  A pattern that breaks this is an error when it is written as text in the formula, and gives blank otherwise.

A date is written to a file as `YYYY-MM-DD`.
Unknown functions, the wrong number of arguments, and unknown columns are errors found when the formula is checked, not when it runs.

### Canonical form

Both parsers write the same canonical form, which the shared tests in `fixtures/formulas.json` compare:

| Formula part | Canonical form                                                                        |
| ------------ | ------------------------------------------------------------------------------------- |
| number       | `(num 12)`, `(num 1.5)`: whole numbers without a point, others in their shortest form |
| text         | `(str "a")`, with JSON string escaping                                                |
| true, false  | `(bool true)`, `(bool false)`                                                         |
| blank        | `(blank)`                                                                             |
| column       | `(col "name")`                                                                        |
| card column  | `(src "card" "column")`                                                               |
| operator     | `(+ a b)`, with `<>` for both `<>` and `!=`, and `and`, `or`                          |
| negation     | `(neg a)` and `(not a)`                                                               |
| call         | `(call upper a)`, the name in lower case                                              |

Operators of the same level group from the left: `a - b - c` is `(- (- a b) c)`.
