# The Plan: meaning

`src/plan.ts` defines the shape of a Plan.
`plan.schema.json` is that shape as JSON Schema, written from it by `pnpm --filter @crosswalk/contract schema`.
`examples/` holds three Plans written by hand, each with the dataset cards it uses: an exact match with a text date, a normalized ID match with a second pair of columns, and a subset kept by row rules alone.
This file defines what a Plan means, so the web app, the server, and the runtime agree.
The runtime is the only place a Plan is carried out, and it must follow this file exactly.

## Which parts run

Only parts with status `confirmed` run.
A Plan with any `proposed` part cannot be run: the canvas asks the user to accept or reject the dashed parts first.
A file name and format someone else proposed, such as the chat, is held apart in `output.proposedFile`, and the file keeps its `fileName` and `format` until the user accepts it.
Accepting it writes it into `fileName` and `format` and removes it; rejecting it removes it.
While it is there it is a proposed part like the others, so the Plan cannot be run.
A main dataset or a row unit someone else proposed while the user had chosen none is held apart the same way, in `output.proposedMainDataset` and `output.proposedRowUnit`.
Accepting one writes it into `mainDatasetId` or `rowUnit` and removes it, rejecting it removes it, and choosing a value directly settles it too.
While either is there, the Plan cannot be run.
A Plan with any problem from `planProblems` cannot be run.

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

## Joining

The output starts from the rows of the main dataset.
Other datasets are joined to it one match at a time.

Every match has its own number, and no two matches join the same pair of columns, in either direction; `planProblems` reports a plan that breaks either rule.

1. Order the confirmed matches by their number.
2. Repeat until no match can be applied: take the lowest-numbered unapplied match that has exactly one side in the datasets already joined, and apply it.
   The side already joined is the **near** side and the other is the **far** side.
3. When no match can be applied, every confirmed match whose two sides are both joined is a **check**, applied in number order: rows where the two columns do not agree, by the match's own rules, are dropped.
   This is how a cycle of matches is read.
4. A confirmed match whose sides are both unreachable is ignored; `planProblems` reports any column that needs it.

Applying a match:

- **exact**: a near row and a far row agree when their key cells are equal as text.
  Blank never agrees with anything, including blank.
- **normalized_id**: both keys are cleaned with `normalize`, in this order: trim, strip punctuation, change case, pad with zeros to the given width.
  Padding never shortens a key.
  A key with nothing left after stripping is blank, and padding does not turn it into zeros.
  They agree when the cleaned keys are equal and not blank.
  When `confirmWith` is set, the two confirming cells must also be equal after the same cleaning, and not blank; a pair whose keys agree but whose confirming cells differ is not a partner.
  The confirming columns are on the two datasets the match joins: `confirmWith.left` on the left key's dataset and `confirmWith.right` on the right key's.
- `unmatched: keep` keeps a near row that has no partner, with blanks for the far dataset's columns.
  `unmatched: drop` removes it.
- `multiple: all` keeps one output row per partner, in the far dataset's file order.
  `multiple: first` keeps only the first partner.
  `multiple: refuse` stops the run with an error that names the near dataset and the row number, in file order, of the first row with more than one partner.
  The key itself is a cell value, so it is written only to the run's log in the output folder, never sent to the server.
- A dataset is joined at most once.
  Its columns, brought across that join, are what every reference to that dataset means.
- A run reports the counts of every match it applied, joins and then checks, in the order they were applied.

## Row rules

Row rules apply after all joins, in list order, each to the rows the previous one kept.

- `where` keeps a row when its formula is true.
  False and blank both drop the row.
  Output columns are made after the row rules, so a `where` formula uses only source columns, `[dataset].[column]`.
- `in_dataset` keeps a row when the row's `column` value, as text, appears among the values of `listedIn`.
  `negate` keeps the rows that do not appear instead.
  A blank value never appears.

## Output columns

After the row rules, output columns are made in list order.

- A `column` source copies the joined column's text.
- A `formula` source evaluates its formula on each row.
  It may use source columns and output columns that come earlier in the list.
  An output column is found by its name trimmed and ignoring case, as output column names are unique that way.
  Trimmed means without the whitespace JavaScript's `trim()` removes at either end, in both the canvas and the runtime.
  A source column is named exactly.

Then, when `removeDuplicates` is true, rows that are equal in every output column are reduced to the first.
Then the rows are sorted by `order`, a stable sort, with blanks last in both directions.
A column made only of text that all reads as numbers sorts as numbers.
When every one of those numbers is a whole number written as plain digits, with an optional leading minus, they are compared exactly by value at any length, so long identifiers such as `9007199254740992` and `9007199254740993` sort in order.

The file is written with the output column names as its header, in the chosen format.
Every cell is written as text, so identifiers keep their leading zeros in every format.
A formula's value is written as `text()` writes it, true and false as `true` and `false`, and blank as an empty cell.
For `.dta` only, column names are changed to names Stata accepts, and the run record lists every change.

## Caching

Every step of an estimate or run is cached on the user's machine while it is needed, and caching never changes a result.
The same Plan and the same input files give byte-identical output with or without the cache, and with any entries in it.

- The steps are: reading each dataset, each join or check, each row rule, and making the output columns, which also removes duplicates and sorts.
  Writing the file is never cached, since every run writes a new folder.
- A step's key is the SHA-256 of the runtime's fingerprint, the part of the Plan the step carries out, and its inputs, as canonical JSON (keys sorted, no spaces).
  The fingerprint covers the runtime's version, every one of its source files, and the versions of the libraries that read the files, so a step cached by other code is never reused.
- A read's inputs are the SHA-256 of the dataset's file, and its part is the file's path, sheet, and format.
- Every later step's inputs are the keys of the steps it starts from, and of the reads of any dataset it brings in, so a key covers everything upstream of it.
  A join's part is the match as it is applied, with which side is near; a row rule's part is its formula in canonical form or its `in_dataset` settings, with every dataset's name, which formulas use; the columns' part is every output column, the dataset names, `removeDuplicates`, and `order`.
- A step whose key is in the cache is not carried out again, so changing one output column does not read or join the files again, and changing a file redoes only the steps that depend on it.
- An entry is written in a folder of its own and then renamed into place, so it is either whole or absent.
  An entry that does not read back exactly as it was written, by the SHA-256 of its table, is removed and the step is carried out again.
- Estimates share one cache, `crosswalk/<canvas-name>/estimate-cache/`, which is emptied when it has not been used for a day.
- A run's cache is the `cache/` folder in its own folder, `crosswalk/<canvas-name>/runs/<timestamp>/cache/`.
  A new run starts it from the estimates' cache, which it takes over, and deletes the cache of every run before it.
  It is deleted once the output file is written, and kept when the run stops or fails, so that run can be resumed.
- Resuming a run carries it out again in its own folder, with the Plan as it is now, reusing its cache.
  Only the most recent run that did not finish and still holds its cache can be resumed, and not while a command is carrying it out: a run holds a lock file in its folder while it works, which the operating system lets go of if the command dies.
- A run asked to stop stays stopped: when its last step finishes anyway, `run.json` has state `stopped` and the error "Stopped in the terminal.", and no result is reported.
- The cache holds only what was read from the user's own files, and it is never sent anywhere.
  Deleting a cache folder removes it, and the step is worked out again.

## Formulas

Formulas are a small spreadsheet-like language.
They are parsed and evaluated by Crosswalk.
They are never run as code: a formula cannot open a file, reach the network, loop, or define anything.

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
column      := "[" name "]"                       an output column
             | "[" name "]" "." "[" name "]"      a source column: [dataset].[column]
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
- In `[dataset].[column]`, the dataset is named as the canvas shows it, for example `[cases_2010.xls / Sheet1].[Filed On]`.
  When two datasets have that name, the reference is an error, because it could mean either.
  The dataset must be joined to the main one through confirmed matches.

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

A date is written to the output as `YYYY-MM-DD`.
Unknown functions, the wrong number of arguments, and unknown columns are errors found when the formula is checked, not when it runs.

### Canonical form

Both parsers write the same canonical form, which the shared tests in `fixtures/formulas.json` compare:

| Formula part  | Canonical form                                                                        |
| ------------- | ------------------------------------------------------------------------------------- |
| number        | `(num 12)`, `(num 1.5)`: whole numbers without a point, others in their shortest form |
| text          | `(str "a")`, with JSON string escaping                                                |
| true, false   | `(bool true)`, `(bool false)`                                                         |
| blank         | `(blank)`                                                                             |
| output column | `(col "name")`                                                                        |
| source column | `(src "dataset" "column")`                                                            |
| operator      | `(+ a b)`, with `<>` for both `<>` and `!=`, and `and`, `or`                          |
| negation      | `(neg a)` and `(not a)`                                                               |
| call          | `(call upper a)`, the name in lower case                                              |

Operators of the same level group from the left: `a - b - c` is `(- (- a b) c)`.
