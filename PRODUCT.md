# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Next.js (App Router, React 19, static export), Tailwind CSS v4, React Flow for the canvas, served by a Hono server.
A Python command line tool runs on the user's machine.
The full record is in `spec/Tech.md`.

## Users

Academic researchers and their research assistants who work with tabular datasets.
The first users are one professor and one research assistant.
Later users are a research group, and then any researcher.
They range from people who have never opened a terminal to people who want to read every line of a script.
They use Crosswalk at a desk, on a laptop or a large monitor, in long working sessions next to a terminal and a spreadsheet.

## Product Purpose

Crosswalk replaces the routine part of a research assistant's job.
A researcher shows it their datasets, describes what they want done, confirms a plan they can see, and gets the finished file without writing code.
The four jobs are joining datasets, enriching one with another, analysis, and constructing new datasets.
Success is a professor finishing a real request without contacting their research assistant.

## Positioning

The datasets stay on the user's machine and only what the user allows leaves it.
A command line tool reads the files and sends column names and profiles, and the web app plans against those. Working offline, nothing is sent anywhere; the only requests before that are the update check, which asks GitHub for the newest release number and sends only the command's version, and an update the person chooses there, which downloads the new release.
Matching recipes are tested code, not code an AI writes fresh each time, and every AI matching run ends with an accuracy audit.

## Operating Context

- The user installs the `crosswalk` command and runs it in a folder of datasets; Online they first link it to their account with a short code.
- The command looks for a newer release, then asks Online or Offline; with a newer release out, Online needs it, so the person says yes to the update, which needs nothing to be run, or says no and works Offline on the installed version; choosing Online after no updates first. Offline needs no account, no internet and no AI, and opens the canvas in a browser tab on the user's own computer.
- Each dataset appears on a canvas as a card that lists its columns.
- Datasets are CSV, TSV, Excel, Parquet, and Stata files, often licensed, often with hundreds of columns.
- Column names are the user's own and can be long, cryptic, or duplicated.
- A toolbar switches the cursor between tools that shape the cards: Move, Link, Bring over, Clean, Split, Stack, Keep, Formula, Count, Spread over years, Dedupe, Sample, Classify, Confidential, and Output.
- Each tool adds a step to a card or makes a new card beside it, and a changed column appears beside the old one, which is marked as going away.
- Output cards, one per file, sit in a fixed pane beside the canvas, have the shape of dataset cards, and read clearly as output.

## Capabilities and Constraints

Version 1 has accounts, named projects, linking the command line tool, schema cards with column profiles, and a canvas with draggable cards whose positions are saved.
Version 1 has no arrows, no chat, no scripts, and no AI.
Version 1 runs on one laptop.
Version 2 replaces named projects with canvases saved in the data folder, in a `crosswalk` folder, and the account then holds only sign-in, linked computers, and AI keys.
There is no list of projects or canvases on the website; the user starts and resumes a canvas from the terminal, and names a new one in the browser.
Version 2 also replaces the single output area and its main dataset with the toolbar's tools and an output pane that can hold several files.
A column profile holds a type, the share of empty cells, the number of different values, and a description of what values look like.
A profile never contains a cell value.

Terms that must stay consistent: project, dataset, card, derived card, step, tool, column, profile, link, canvas, output card.
The project is the data folder, and a canvas is one named plan inside it that can make several output files.
There is no main dataset.
A crosswalk is the table that maps one dataset's identifiers onto another's.

## Brand Commitments

The name is Crosswalk.
Copy is plain and direct, written for someone who is not a programmer.
No em dashes anywhere.

## Evidence on Hand

There are no customers, testimonials, benchmarks, or prices, and none may be invented.
Demonstration datasets must be synthetic and must not come from the Lex Machina project's data.

## Product Principles

- The user decides what leaves the machine.
- Confirm before run.
- Deterministic before fuzzy before AI.
- Measure, do not approve.
- Simple for the least technical user: if a screen needs explaining, the screen is wrong.

## Accessibility & Inclusion

WCAG 2.2 AA.
Every canvas action also works from the keyboard.
Reduced motion is respected.
