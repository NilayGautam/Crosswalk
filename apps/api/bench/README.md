# The chat test bench

The bench measures how well the planning chat turns a request into a plan.
Each case is a made-up request with a known answer.
Every chat turn on a case is merged into an empty canvas the way the browser merges a reply, and gets five measures:

| Measure     | Right when                                                                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| valid       | The turn finished, the model answered, no tool call was turned down, the merge kept every proposal, and the local runner accepted the plan.        |
| tool        | Each part the answer names was proposed with its settings, each by a part of its own.                                                              |
| asked       | When the answer needs a question, one question in the reply names every choice, and the reply proposes none of what waits for the answer.          |
| rows        | Once every proposal is accepted with the canvas's own Accept, the runner makes each expected file, row for row, as a file of its own.              |
| unrequested | A count of proposed parts that no named part accounts for, other than the kinds the answer allows and one file per expected file. Lower is better. |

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
    A part is `link`, `mark`, `step` with its `tool`, or `card` with its `tool`; any other key must match the part's setting.
    An object matches when each key it names matches, `{ "oneOf": [...] }` matches any of its items, `{ "matches": "pattern" }` matches text the regular expression finds, ignoring case, and a Bring over's link is followed to the columns it pairs.
  - `ask`: `null`, or the choices the question must name, with `a|b` taking either word, and the part kinds the reply must hold back until the researcher answers.
  - `allow`: part kinds the chat may add without counting as unrequested, such as `link` before a Bring over, or `file` when a file is asked for but its rows cannot be known ahead.
  - `files`: each output file's expected columns and rows, compared by value in any row and column order, whatever the file's format.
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
Before each request it counts that request's most possible cost: every token of the conversation so far as the dearest kind of input, the chat's whole reply allowance, and, since the chat allows a fallback model, the same again at the dearest listed rates.
It sends nothing that could pass the cap.
Once a reply's final usage is read it counts what the reply cost instead; a reply whose usage cannot be read keeps its most possible cost counted and stops the run.
Since that bound is far above what a reply usually costs, a $5 cap covers a few dozen requests at most.

It prints the score table, then each turn's tokens, dollars and time.
A turn that fails stays in the table as failed.
A run cut short by the cap, or with a failed turn, says it is incomplete and exits with an error, and is not a baseline to compare against.

Run it with the key already in the environment, for example put there by your secret manager, never typed on the command line:

```sh
pnpm --filter @crosswalk/api bench:live --cap 2
```

| Option          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `--cap <usd>`   | Required. The most the run may spend, above 0 and at most 5.                         |
| `--runs <n>`    | Runs every case n times, since the model does not answer alike each time. Default 1. |
| `--case <id>`   | Runs only this case; give it more than once for several.                             |
| `--cases <dir>` | Runs the cases in another folder instead of `cases/`.                                |
| `--out <file>`  | Also writes every score, reply and cost as JSON.                                     |

`ANTHROPIC_API_KEY` holds the key, and `ANTHROPIC_WORKSPACE_ID` the workspace for a key that belongs to a whole organization.
Only the chat's client reads them: the local runner starts without them.

### Held-out cases

To tell whether a change to the chat generalises, keep a second set of cases outside this project, where whoever changes the chat cannot read them.
Run them with `--cases <dir>` and pass back only the score table, never the cases or replies.
The scorer and the case format are frozen while such a comparison runs: change them in a change of their own, and score the old and the new chat again.
