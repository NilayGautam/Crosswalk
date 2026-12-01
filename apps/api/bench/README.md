# The chat test bench

The bench measures how well the planning chat turns a request into a plan.
Each case is a made-up request with a known answer, and every turn the chat takes on it gets five measures:

| Measure     | Right when                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------- |
| valid       | No tool call was turned down, and the local runner accepted the plan.                                      |
| tool        | Every part the answer names was proposed, with its settings.                                               |
| asked       | When the answer needs a question, the reply asks it, names each candidate and proposes none of what waits. |
| rows        | Once every proposal is accepted, as Accept does on the canvas, the runner makes the expected rows.         |
| unrequested | A count of proposed parts of a kind the answer neither names nor allows. Lower is better.                  |

`asked` is `-` for a case with nothing to ask, and `rows` is `-` for one with no file to make.

## A case

A case is a folder in `cases/` holding made-up CSV files and a `case.json`:

- `about`: what the case tests, in one sentence.
- `request`: the researcher's message, in plain words.
- `datasets`: each CSV's card id, file, and columns with their type and a word on their shape.
  The CSV header must list the same columns; the profile the chat sees is worked out from the file.
- `answer`: the known answer.
  - `parts`: a matcher for each part the chat should propose.
    A part is `link`, `mark`, `step` with its `tool`, or `card` with its `tool`; any other key must match the part's setting.
    An object matches when each key it names matches, `{ "oneOf": [...] }` matches any of its items, and a Bring over's link is followed to the columns it pairs.
  - `ask`: `null`, or the words the reply must name and the part kinds it must hold back until the researcher answers.
  - `allow`: part kinds the chat may add without counting as unrequested.
  - `files`: each output file's expected columns and rows, compared by value in any row and column order.
- `replays`: scripted chat turns, each a list of tool calls per model message and a reply, with the score it must get.
  `{{n}}` stands for the id the nth call's result named, and `{{n:column}}` for the id of the column of that name.

The cases here are development cases: the chat may be improved against them, so they cannot show whether a change generalises.

## The scripted replay

`replay.test.ts` runs with the API's tests on every change.
Each scripted reply goes through the real chat tools and plan checks, Accept, and the local runner, with no model and no key, and must score as it records.
A change that moves a score, in the checks, the runner or the scorer, fails here.

## The live runner

The live runner sends each case to the real model, through the same chat code, on your own Anthropic key.
It will not start without a dollar cap of at most $5, and it stops before any request the cap could not cover.
It prints the score table, then each run's tokens, dollars and time.

```sh
ANTHROPIC_API_KEY=... pnpm --filter @crosswalk/api bench:live --cap 2
```

| Option          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `--cap <usd>`   | Required. The most the run may spend, above 0 and at most 5.                         |
| `--runs <n>`    | Runs every case n times, since the model does not answer alike each time. Default 1. |
| `--case <id>`   | Runs only this case; give it more than once for several.                             |
| `--cases <dir>` | Runs the cases in another folder instead of `cases/`.                                |
| `--out <file>`  | Also writes every score, reply and cost as JSON.                                     |

Set `ANTHROPIC_WORKSPACE_ID` as well for a key that belongs to a whole organization.

### Held-out cases

To tell whether a change to the chat generalises, keep a second set of cases outside this project, where whoever changes the chat cannot read them.
Run them with `--cases <dir>` and pass back only the score table, never the cases or replies.
The scorer and the case format are frozen while such a comparison runs: change them in a change of their own, and score the old and the new chat again.
