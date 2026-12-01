# The chat test bench

The bench measures how well the planning chat turns a request into a plan.
Each case is a made-up request with a known answer.
Every chat turn on a case is merged into an empty canvas the way the browser merges a reply, and gets five measures:

| Measure     | Right when                                                                                                                                                                  |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| valid       | The turn finished, the model answered, no tool call was turned down, the merge kept every proposal, and the local runner accepted the plan.                                 |
| tool        | Each part the answer names was proposed with its settings, each by a part of its own.                                                                                       |
| asked       | When the answer needs a question, one question in the reply names every choice, and the reply proposes none of what waits for the answer.                                   |
| rows        | Once every proposal is accepted with the canvas's own Accept, the runner makes each expected file, row for row, as a file of its own.                                       |
| unrequested | A count of proposed parts that no named part accounts for, other than the kinds the answer allows and one file per expected file that no named part takes. Lower is better. |

`asked` is `-` for a case with nothing to ask, and `rows` is `-` for one with no file to know ahead.

## A case

A case is a folder in `cases/` holding made-up CSV files and a `case.json`.
The bench reads only plain files directly in the case's folder and never follows a link.

- `about`: what the case tests, in one sentence.
- `request`: the researcher's message, in plain words.
- `datasets`: each CSV's card id, file name, and columns with their type and a word on their shape.
  The CSV header must list the same columns; the profile the chat sees is worked out from the file.
- `answer`: the known answer.
  - `parts`: a matcher for each part the chat should propose.
    A part is `link`, `mark`, `file` with its card, columns, `fileName` and `format`, `step` with its `tool`, or `card` with its `tool`; any other key must match the part's setting.
    A file's name and format are the ones accepting it would give, so a later proposal to rename it replaces the first.
    An object matches when each key it names matches, `{ "oneOf": [...] }` matches any of its items, `{ "formula": "source" }` matches a formula that reads the same, whatever its spacing and the case of its function and column names, `{ "flag": "source" }` matches that formula or `IF(source, yes, no)` with yes and no written as true and false, 1 and 0, or "yes" and "no", `{ "matches": "pattern" }` matches text the regular expression finds, ignoring case, and a Bring over's link is followed to the columns it pairs.
    A derived card's `groupBy` lists each column by its `name` and `madeBy`, the tool that made it, or `null` for one its card started with, as the column stands where the derived card starts.
    Name every reading of a right answer with `oneOf`, and prefer `formula` to `matches`, which also takes wrong text that holds the right words.
  - `ask`: `null`, or the choices the question must name, with `a|b` taking either phrase, and the part kinds the reply must hold back until the researcher answers.
    Its optional `choice`, such as `which|either`, holds single words only a question asking for a choice uses: when a choice is named only in the list beside the question, one of them must be a whole word of the question's own sentence.
    Name each choice by words only a question about it would use, such as `first firm` rather than `first`.
    A question takes in the rest of its paragraph when a list of choices follows in it, such as a sentence and then the choices as bullets, or else the list that opens the next paragraph; and the list directly above the question's line, in its paragraph or the one before, with the line that introduces that list.
    So a question beside an unrelated list takes in the list's words too: give such a case a `choice`.
  - `allow`: part kinds the chat may add without counting as unrequested, such as `link` before a Bring over, or `file` when a file is asked for but its rows cannot be known ahead.
  - `files`: each output file's expected columns and rows, compared by value in any row and column order, whatever the file's format, with every cell as written, spaces and all.
    A file with `"flags": true` holds yes/no columns written as `true` and `false`; a made column written wholly as 1 and 0, or yes and no, reads the same.
    A file whose columns are so alike that the bench cannot settle their order within its limit stops the scoring with an error instead of a score.
- `replays`: scripted chat turns, each a list of tool calls per model message and a reply, with the score it must get and any template requests it must record.
  `{{n}}` stands for the id the nth call's result named, and `{{n:column}}` for the id of the column of that name.

The cases here are development cases: the chat may be improved against them, so they cannot show whether a change generalises.

## The scripted replay

`replay.test.ts` runs with the API's tests on every change.
Each scripted reply goes through the real chat tools and plan checks, the canvas's merge and Accept, and the local runner, with no model and no key, and must score as it records.
A change that moves a score, in the checks, the merge, the runner or the scorer, fails here, and so does deleting a replay the test lists.

## The live runner

The live runner sends each case to the real model, through the same chat code, on your own Anthropic key.
It will not start without a dollar cap of at most $5.
Before each request it works out the request's ceiling: Anthropic's count of its prompt tokens at twice the input rate, the dearest way a token can be read, plus the chat's whole reply allowance.
It counts the prompt of a new conversation with Anthropic's token count, which is free; a continued conversation sends only its new messages, so its prompt is the last reply's reported prompt and reply plus the count of what is new.
It sends no request whose ceiling would take the counted total past the cap, and nothing whose prompt it could not count.
The token count is Anthropic's estimate, so the ceiling is not a guarantee: a count far enough below the billed prompt can take one reply past its ceiling, and past the cap by that much.
It sends nothing more while an earlier reply's cost is still unknown, such as a reply whose stream broke off, and it stops the run after the first reply that reports more than its ceiling.
It sends only to Anthropic's own address, follows no redirect, and sends the key and workspace from the run's own settings, with no other header the environment adds.
It takes the chat's server-side fallback off every request, since a fallback may answer again on another model at a cost no request can name ahead: a refusal the fallback would have answered scores as the model refusing.
Once a reply's usage at its start, its final output count and its end have all been read, it counts what the reply cost instead.
A reply without all three, or answered by a fallback, keeps its ceiling held and stops the run; the printout says how much is held, and Anthropic's console shows what those replies cost.
Since a request's ceiling is far above what it usually costs, $0.64 for the chat's reply allowance alone, a $5 cap may stop a run of every case before the end.

It prints the score table, then each turn's tokens, dollars and time.
A turn that fails stays in the table as failed.
A run cut short by the cap, with a failed turn, with a reply whose cost is still unknown, or whose turns could not be scored, says it is incomplete and exits with an error, and is not a baseline to compare against.
It still prints and writes what it spent.
Run fewer cases with `--case` until a run completes.

Run it with the key already in the environment, for example put there by your secret manager, never typed on the command line:

```sh
pnpm --filter @crosswalk/api bench:live --cap 5
```

| Option          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `--cap <usd>`   | Required. The most the run may spend, above 0 and at most 5.                         |
| `--runs <n>`    | Runs every case n times, since the model does not answer alike each time. Default 1. |
| `--case <id>`   | Runs only this case; give it more than once for several. Each must be in the folder. |
| `--cases <dir>` | Runs the cases in another folder instead of `cases/`.                                |
| `--out <file>`  | Also writes as JSON each turn's score, reply, plan and file rows, and the costs.     |

`ANTHROPIC_API_KEY` holds the key, and `ANTHROPIC_WORKSPACE_ID` the workspace for a key that belongs to a whole organization.
Only the chat's client reads them: the local runner starts without them.
The runner always sends to Anthropic's own address; `ANTHROPIC_BASE_URL` does not move it.

### Scoring a kept run again

A run written with `--out` can be scored again with the scorer as it stands, with no model and no key, so a change to the scorer or a case's answer can be checked against a paid run without paying for another:

```sh
pnpm --filter @crosswalk/api bench:rescore <file>
```

Each turn's kept plan goes through the canvas's Accept and the local runner again.
It prints the score table, then each measure that moved from the score the run recorded.
`--cases <dir>` reads the cases from another folder, as for the live runner.

### Held-out cases

To tell whether a change to the chat generalises, keep a second set of cases outside this project, where whoever changes the chat cannot read them.
Run them with `--cases <dir>` and pass back only the score table, never the cases or replies.
The scorer and the case format are frozen while such a comparison runs: change them in a change of their own, and score the old and the new chat again.

### Keep or revert a change to the chat

A change to the chat's wording is kept only when it beats today's chat on held-out cases.
Run today's chat and the changed chat on the same held-out cases, 3 times each since the model does not answer alike each time, each with `--out`, then compare them:

```sh
pnpm --filter @crosswalk/api bench:compare --cases <dir> --old <file> --new <file>
```

Give `--old` or `--new` more than once when a side took several runs, such as runs kept under the $5 cap each.
It scores every turn of both sides again with the scorer as it stands, so a scorer change between the runs cannot move the verdict, and it refuses a run that is incomplete or two sides that ran different cases.
It prints each measure's old and new share, the gain, and the noise range, then the verdict, and nothing about any single case, so its output is what goes back to whoever changed the chat.

Each case's turns are averaged first and the gain is taken case by case, since a case is as hard for both chats.
The noise range is half the 95% range of the mean gain, from how much the gain varies between cases.
The verdict is keep only when all of these hold:

- right, the share of turns with the right tool and settings and no question missed, rises by more than its noise range;
- the comparison covers at least 20 cases, below which the noise range itself cannot be trusted;
- right final rows do not drop;
- unrequested parts per turn do not rise.

Anything else is revert.
A change describes a behavior and never names a case's columns, subjects or files.
A change whose development scores rise while its held-out verdict is revert has learned the development cases, not the job.
Compare on the held-out cases once per change: trying candidate after candidate against them would teach the chat those cases too.
A held-out case that whoever changes the chat comes to see moves to `cases/` and is replaced.
