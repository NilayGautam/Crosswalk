---

name: Crosswalk
description: A researcher's datasets set out as pages of a codebook on a paper canvas.
colors:
rubric: "#b3261e"
rubric-deep: "#8c1c16"
rubric-wash: "#fbe9e7"
live: "#2a6a3c"
paper: "#f7f6f2"
leaf: "#ffffff"
ink: "#1b1b1b"
ink-hover: "#3a3a3a"
mute: "#5f646b"
hair: "#d6d3c9"
wash: "#efede6"
match-0: "#0b4f9c"
match-1: "#d55e00"
match-2: "#b04fc0"
match-3: "#00857a"
match-4: "#c2185b"
match-5: "#7a5c00"
match-6: "#3d8bd6"
match-7: "#5b3a1e"
typography:
headline:
fontFamily: "Libre Franklin, ui-sans-serif, system-ui, sans-serif"
fontSize: "1.75rem"
fontWeight: 700
lineHeight: 1.333
letterSpacing: "-0.025em"
title:
fontFamily: "Libre Franklin, ui-sans-serif, system-ui, sans-serif"
fontSize: "1.375rem"
fontWeight: 700
lineHeight: 1.4
subtitle:
fontFamily: "Libre Franklin, ui-sans-serif, system-ui, sans-serif"
fontSize: "1.0625rem"
fontWeight: 700
lineHeight: 1.556
body:
fontFamily: "Libre Franklin, ui-sans-serif, system-ui, sans-serif"
fontSize: "0.9375rem"
fontWeight: 400
lineHeight: 1.5
label:
fontFamily: "Libre Franklin, ui-sans-serif, system-ui, sans-serif"
fontSize: "0.8125rem"
fontWeight: 600
lineHeight: 1.429
caption:
fontFamily: "Libre Franklin, ui-sans-serif, system-ui, sans-serif"
fontSize: "0.75rem"
fontWeight: 400
lineHeight: 1.333
verbatim-name:
fontFamily: "Courier Prime, ui-monospace, Courier New, monospace"
fontSize: "0.9375rem"
fontWeight: 700
lineHeight: "1.5rem"
verbatim:
fontFamily: "Courier Prime, ui-monospace, Courier New, monospace"
fontSize: "0.8125rem"
fontWeight: 400
lineHeight: "30px"
verbatim-code:
fontFamily: "Courier Prime, ui-monospace, Courier New, monospace"
fontSize: "1.75rem"
fontWeight: 700
letterSpacing: "0.2em"
rounded:
none: "0"
spacing:
leader-gap: "8px"
card-gutter: "14px"
page-gutter: "16px"
panel-gutter: "24px"
row-height: "30px"
card-gap: "48px"
components:
button-primary:
backgroundColor: "{colors.ink}"
textColor: "{colors.leaf}"
typography: "{typography.label}"
rounded: "{rounded.none}"
padding: "0 16px"
height: "40px"
button-primary-hover:
backgroundColor: "{colors.ink-hover}"
button-secondary:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
typography: "{typography.label}"
rounded: "{rounded.none}"
padding: "0 16px"
height: "40px"
button-secondary-hover:
backgroundColor: "{colors.wash}"
button-secondary-active:
backgroundColor: "{colors.hair}"
button-danger:
backgroundColor: "{colors.rubric}"
textColor: "{colors.leaf}"
typography: "{typography.label}"
rounded: "{rounded.none}"
padding: "0 16px"
height: "40px"
button-danger-hover:
backgroundColor: "{colors.rubric-deep}"
button-quiet:
textColor: "{colors.ink}"
typography: "{typography.label}"
padding: "0 8px"
height: "32px"
button-quiet-hover:
textColor: "{colors.rubric-deep}"
input:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
typography: "{typography.body}"
rounded: "{rounded.none}"
padding: "0 12px"
height: "44px"
problem:
backgroundColor: "{colors.rubric-wash}"
textColor: "{colors.rubric-deep}"
typography: "{typography.label}"
rounded: "{rounded.none}"
padding: "10px 12px"
dataset-card:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
rounded: "{rounded.none}"
width: "304px"
column-row:
textColor: "{colors.ink}"
typography: "{typography.verbatim}"
padding: "0 14px"
height: "30px"
column-row-active:
backgroundColor: "{colors.rubric-wash}"
textColor: "{colors.rubric-deep}"
column-entry:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
rounded: "{rounded.none}"
padding: "10px 14px 12px"
width: "256px"
command:
backgroundColor: "{colors.paper}"
textColor: "{colors.ink}"
typography: "{typography.verbatim-name}"
rounded: "{rounded.none}"
padding: "8px 12px"
top-bar:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
padding: "8px 24px"
height: "56px"
match-chip:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
typography: "{typography.caption}"
rounded: "{rounded.none}"
height: "20px"
output-pane:
backgroundColor: "{colors.paper}"
textColor: "{colors.ink}"
rounded: "{rounded.none}"
width: "376px"
output-card:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
rounded: "{rounded.none}"
toolbar:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
height: "52px"
tool-button:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
height: "44px"
tool-button-active:
backgroundColor: "{colors.ink}"
textColor: "{colors.leaf}"
new-tag:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
typography: "{typography.caption}"
rounded: "{rounded.none}"
---

# Design System: Crosswalk

## Overview

**Creative North Star: "The Codebook"**

A dataset card is a page of a codebook: variable name, dotted leader, type.
The whole interface is set the way printed data documentation is set, on warm paper, in ink, with one red rubric.
It is flat, ruled, and square, and it reads as a document a researcher already knows how to read.

The system is quiet and dense where the data is, and plain and roomy where the instructions are.
Two typefaces split the world in two: Courier Prime is the user's own material quoted exactly, and Libre Franklin is Crosswalk speaking.
That split is how the interface shows what was read from the user's machine and what was not.

The system refuses the grey dotted node-editor canvas with rounded cards and a blue accent.
The canvas is unmarked paper, cards are white leaves with ink borders, and nothing is blue.

**Key Characteristics:**

- Paper ground, white leaves, ink rules, one red rubric.
- Square corners everywhere, 1px ink borders, a 3px double rule under every heading that opens a list or a panel.
- A dotted leader wherever a label meets its value.
- Courier Prime for anything verbatim from the user's files or terminal, Libre Franklin for everything else.
- Shadow only on things that move or open above the paper.
- Tabular numerals throughout.

## Colors

Warm paper and near-black ink carry almost everything, and a single printer's red marks the one thing being read or the one thing going wrong.

### Primary

- **Rubric** (#b3261e): the fill of destructive buttons, the border of error boxes and invalid fields, the 3px top rule of the open column entry, and the text caret.
- **Rubric Deep** (#8c1c16): rubric as text, used for the active column row, error messages, and the hover colour of text links.
- **Rubric Wash** (#fbe9e7): the ground behind the active column row, error boxes, and delete confirmations.

### Secondary

- **Live Green** (#2a6a3c): the 8px dot beside the word "Live" in the top bar, and nothing else.

### Neutral

- **Paper** (#f7f6f2): the page and canvas ground, and the inset ground of a command line inside a white panel.
- **Leaf** (#ffffff): cards, panels, the top bar, inputs, and text on ink or rubric fills.
- **Ink** (#1b1b1b): text, 1px borders, the double rule, the primary button fill, the focus ring, and the text selection ground.
- **Ink Hover** (#3a3a3a): the hover fill of the primary button only.
- **Mute** (#5f646b): secondary text, type labels, placeholders, and the dotted leader.
- **Hair** (#d6d3c9): light dividers between list rows and inside panels, loading placeholders, and the pressed state of the secondary button.
- **Wash** (#efede6): the hover ground of secondary buttons, icon buttons, and canvas controls.

### Match palette

Eight colours tell matches apart, in turn by match number: Navy (#0b4f9c), Vermilion (#d55e00), Orchid (#b04fc0), Teal (#00857a), Raspberry (#c2185b), Ochre (#7a5c00), Sky (#3d8bd6), and Umber (#5b3a1e).
Each is at least 3:1 against Leaf and Paper.
Under simulated protanopia, deuteranopia, and tritanopia every pair stays at least 10 CIELAB units apart.
They are data, not accents: they appear only on link lines, on the connection squares of linked columns, and on the rules of match chips, which a brought-over column wears on its card, on an output card, and in the run's figures.
They never fill a control, and text is never set in them.

### Named Rules

**The Number Rule.** A match colour never stands alone.
Every line, chip, and column that wears a colour also wears the number of its link or Bring over.

**The Rubric Rule.** Rubric means one of three things: the active column, an error, or a destructive action.
The warning that growing a card in place changes what one row is borrows the problem box's Rubric border and Wash with Ink text, as a destructive confirmation does.
It is never decoration, never a brand accent, and never the focus ring.

**The Live Rule.** Green appears only as the dot of the live connection state.
When the connection drops the dot becomes a hollow Mute ring and the word changes to "Reconnecting", so the state never rests on colour alone.

## Typography

**Display Font:** Libre Franklin (with ui-sans-serif, system-ui, sans-serif)
**Body Font:** Libre Franklin (with ui-sans-serif, system-ui, sans-serif)
**Label/Mono Font:** Courier Prime (with ui-monospace, Courier New, monospace)
**Brand Font:** Overpass ExtraBold 800 (with Libre Franklin), for the wordmark and the home page's headlines only.

**Character:** A plain grotesque for the interface beside a typewriter face for quoted material.
The pairing reads as a typeset report with typed inserts, which is what a codebook is.
Overpass, drawn from the US highway sign face, is the name on the street sign: it sets the word Crosswalk and the home page's headlines, and never interface text.

### Hierarchy

- **Headline** (700, 1.75rem, 1.333, tracking -0.025em): the one page title on list and form pages.
- **Title** (700, 1.375rem, 1.4): the heading of a bordered panel, such as the log in form and the link steps.
- **Subtitle** (700, 1.0625rem, 1.556): section headings above a double rule and canvas names in a list.
- **Body** (400, 0.9375rem, 1.5): running text, capped at 62ch.
- **Label** (600, 0.8125rem): buttons and field labels, and at weight 400 or 500 for hints, metadata, and navigation links.
- **Caption** (400, 0.75rem): the row and column counts under a card name, footnotes on the canvas, and the italic type label at the end of a column row.
- **Verbatim Name** (Courier Prime 700, 0.9375rem, 1.5rem): the dataset name in a card header and the column name in its entry.
  Device host names and commands use the same face at their container's size.
- **Verbatim** (Courier Prime 400, 0.8125rem, 30px line): one column name per card row.
- **Verbatim Code** (Courier Prime 700, 1.75rem, tracking 0.2em): the device code shown for confirmation.

### Named Rules

**The Verbatim Rule.** Courier Prime means "copied exactly from the user's files or terminal": dataset names, column names, commands, the device code, and device host names.
Everything else is Libre Franklin, including canvas names, except the wordmark and the home page's headlines, which are Overpass.

**The Untouched Name Rule.** Column and dataset names are never uppercased, title-cased, or otherwise altered.
A name too long for its row is truncated with an ellipsis and shown whole in its entry.
A blank name is shown as "(no name)".

**The Italic Type Rule.** A column's type is set in italic Libre Franklin at the end of the leader, in Mute.
Italic is not used for emphasis anywhere else.

## Layout

There are two frames.
The canvas frame fills the window: a top bar, then the chat at the left edge, the toolbar over paper to the output pane at the right edge, with cards placed on the paper.
The page frame is a single centred column (max 48rem) under the same top bar, with 40px above the title and 32px between the lede and the content.
Forms that stand alone, such as log in, sit in a centred panel (max 24rem).

Card geometry is fixed and shared with the server that places cards: 304px wide, a 68px header, 30px per column row, a 10px foot, at most 12 rows before the list scrolls, and a 44px body for a file with no columns.
A card's step list, a proposal band, and the Output strip add to its height below or above the rows.
A new derived card is placed beside its source, or beside the rightmost of its sources, and lower until it covers no other card.
The canvas then moves, if it must, so the new card is wholly in view, with its source when both fit, and 72px from the edges where there is room, so a strip added later does not push it out.
Cards are placed on a four-column grid with a 48px gap.
The canvas never fits cards below 0.9 zoom, so column names stay readable.

Gutters are 14px inside a card, 24px inside a panel, and 16px at the page edge, widening to 24px from 640px.
Lists are rows separated by a Hair rule with 16px above and below.
Below 640px a leader row stacks: the label sits above its value and the leader is dropped.
The account email in the top bar appears only from 1024px.

## Elevation & Depth

The system is flat.
Depth is stated by rules and by white on paper, not by shadow.
Shadow is kept for the things that physically sit above the paper: a card that can be picked up, and what opens over the canvas, which is the column entry, a tool's panel, the Bring over dialog, and a link's panel.

### Shadow Vocabulary

- **Leaf** (`box-shadow: 0 1px 0 rgb(27 27 27 / 0.08), 0 14px 28px -18px rgb(27 27 27 / 0.45)`): a dataset card at rest on the canvas.
- **Lifted** (`box-shadow: 0 1px 0 rgb(27 27 27 / 0.1), 0 22px 36px -18px rgb(27 27 27 / 0.55)`): a card while it is dragged, the open column entry, a tool's panel, the Bring over dialog, a link's panel, and a column being carried by Bring over.

### Named Rules

**The Loose Leaf Rule.** Shadow belongs only to draggable cards and to what opens over the canvas: the column entry, tool panels, the Bring over dialog, and a link's panel.
Static panels, the toolbar, the output pane and its output cards, forms, lists, error boxes, and the top bar have none.

## Shapes

Every corner is square (0 radius).
Boxes are drawn with a 1px Ink border.
The top bar closes with a 2px Ink rule.
A heading that opens a panel or a list sits on a 3px double Ink rule.
Dividers inside a panel or between list rows are 1px Hair.
The open column entry has a 3px Rubric top rule over its Ink border.

The only round shapes are the 8px live status dot and the ring of a single choice, which are a point and a mark, not corners.

The dotted leader is a 1px dotted Mute line that fills the space between a label and its value, with 8px either side and a 24px minimum length, lifted 0.28em so it sits on the baseline.

**The Double Rule Rule.** A card header, a panel heading, and a section heading that opens a list all end in the same 3px double Ink rule.
A single Hair rule is for divisions inside what the double rule opened.

**The Leader Rule.** Wherever a label meets a value on one line they are joined by a dotted leader: column name to type, measure to figure, canvas to its data folder.

## Components

### Buttons

Plain ruled rectangles that say what they do.

- **Shape:** square, 1px border, 40px minimum height, 16px side padding, Label type.
  Buttons that close a form are 44px high.
- **Primary:** Ink fill with Leaf text.
  One per view.
- **Secondary:** Leaf fill, Ink border and text.
  This is the default.
- **Danger:** Rubric fill with Leaf text, used only to carry out a deletion or unlinking that has already been asked for.
- **Quiet:** no border or fill, underlined Ink text, 32px high, for dismissals.
- **Hover / Focus:** fills shift one step (Ink to Ink Hover, Leaf to Wash, Rubric to Rubric Deep) over 150ms.
  Focus is a 2px Ink outline offset 2px.
  Disabled and busy buttons drop to 55% opacity, and a busy button swaps its label for what is happening ("Creating", "Removing").
- **Small:** inside a card header, buttons are 28px high in Caption size at weight 600.

### Text links

- Ink, underlined at 1px with a 0.2em offset, turning Rubric Deep on hover.
- Navigation links in the top bar are not underlined at rest and gain an underline on hover and on the current page.
- Row actions such as Rename, Delete, and Unlink are text links in Label size, not buttons.

### Cards / Containers

- **Corner Style:** square.
- **Background:** Leaf on Paper.
- **Shadow Strategy:** none for panels; see Elevation & Depth for cards on the canvas.
- **Border:** 1px Ink.
- **Internal Padding:** 24px sides, with the heading on a double rule and any closing note above a Hair rule.

### Inputs / Fields

- **Style:** Leaf ground, 1px Ink border, square, 44px high, 12px side padding, Body type, Mute placeholder.
  The label sits above in Label type and a hint sits below in Mute.
- **Focus:** the 2px Ink outline, with a Rubric caret.
- **Error:** the border turns Rubric and the hint is replaced by the message in Rubric Deep at weight 500.
- **Code entry:** the field for the device code is set in Courier Prime, because the code is copied from the terminal.

### Problem box

A message that says what went wrong and what to do.
Rubric border, Rubric Wash ground, Rubric Deep text in Label size at weight 500, 12px by 10px padding.
A confirmation for a destructive action uses the same box with Ink text and a Danger button beside a Secondary one that keeps things as they are.

### Logo

The mark is a square Ink tile holding two Leaf connection squares joined by a Leaf link curve: the canvas's own sign for two columns that name the same thing.
It has no colour beyond Ink and Leaf, so it never borrows the match palette, and it is the favicon (`src/app/icon.svg`).
Beside it the wordmark is set in Overpass ExtraBold with -0.01em tracking, 8px from the mark.

### Navigation

The top bar is a Leaf strip at least 56px high, closed by a 2px Ink rule.
It holds the logo (the 24px mark and the Overpass wordmark at 1.1875rem), then a Mute slash and the canvas name in bold Body type, then the live status, then the account links in Label size at weight 500.
It wraps onto a second line on narrow windows.

### Dataset card

The signature component: one page of the codebook.

- **Leaf:** 304px wide, Leaf ground, 1px Ink border, Leaf shadow at rest and Lifted shadow while dragged.
- **Header:** 68px, ending in the double rule.
  The file name in Verbatim Name type, truncated, with the full path as its title.
  Under it, in Mute Caption type, the row count, the column count, a slash, and the format.
  A 28px remove button with a drawn 14px cross sits at the right, Mute at rest and Ink on Wash on hover.
- **Rows:** 30px each.
  The column name in Verbatim type, a leader, then the type in italic Mute Caption type.
- **Active row:** the hovered or focused row takes a Rubric Wash ground and Rubric Deep text, type label included.
  Arrow keys, Home, and End move through the rows.
  The focus outline is drawn inside the row.
- **Removing:** the header's content is replaced in place by the question and two small buttons, Remove (Rubric) and Keep.
- **Arrival:** a card sent from the terminal while the canvas is open is revealed from its top edge over 420ms on an exponential ease-out, and not at all under reduced motion.

### Column entry

The codebook entry for the active column, opened 12px to the right of its card and level with its row.
256px wide, Leaf ground, 1px Ink border, 3px Rubric top rule, Lifted shadow.
It states the column's position in the file, its name in Verbatim Name type broken across lines rather than truncated, one sentence on what the values look like, and then, above a Hair rule, leader rows for the share of empty cells and the number of different values.
It never shows a cell value.

### Toolbar

A Leaf strip across the top of the canvas, closed by a 1px Ink rule, with no shadow, since it does not move.

- One 44px high button per tool, grouped by what the tools do and divided by Hair rules: Move; Link and Bring over; Clean, Formula, and Classify; Keep, Dedupe, Sample, Split, Count, Spread over years, and Stack; Confidential and Output.
- Each button holds the tool's drawn 16px mark, one 1.5px stroke with square ends, over its name in 11px Libre Franklin at weight 500, so every tool can be told apart at a glance.
- Pointing at a tool, or reaching it with the keyboard, shows its tip under the toolbar: an Ink box with Leaf text, flat, holding the name in bold, its key in a small ruled box, and the sentence of what it does.
  The tip waits 350ms for the pointer, shows at once for the keyboard, and follows the pointer from tool to tool without waiting again.
- The tool in hand is filled with Ink, with the mark and name in Leaf, and is named in bold beside the toolbar with one sentence of what to do with it, so it never rests on fill alone.
  A two-column tool that has its first column says what to click next.
- The state changes at once, with no transition.
- The toolbar is one stop for Tab, on the tool in hand; the arrow keys, Home, and End move between the tools.
- Classify is shown at 55% opacity, cannot be picked up, and its tip says it comes with AI steps in v3.
- The strip wraps: when the buttons leave too little room, the sentence moves to its own line under them, and on a phone the buttons scroll sideways and the tool in hand is kept in sight.
- Every tool's letter picks it up, wherever focus is but a field being typed in, and Escape puts it down for Move.

### Cursors

Each tool but Move has its own cursor: the system pointer in Ink with a Leaf edge, and beside its tip the tool's mark in a 17px Leaf square ruled in Ink.
It shows over the paper, over cards, and over every column row while that tool is in hand.
A column carried by Bring over follows the pointer as a small Leaf tag with the column's name in Courier Prime and the Lifted shadow.

### Cards and steps

Every card, made from a dataset or from other cards, is the dataset card above.

- A derived card's header shows its tool's mark beside its name, set in Libre Franklin since Crosswalk named it, and under it which tool made it from which card.
- A dataset card whose steps remove rows says its row count is the file's ("5 rows in the file").
- A column a step made wears, in place of a type, the italic word for what made it: cleaned, formula, brought over, summary, by year, card name.
- A brought column wears the chip of its link or Bring over before its name.
- A confidential column, or card, wears the drawn lock beside its type, or beside its name.
- The steps sit under the columns, above a 1px Ink rule, headed "Steps" with an Undo text button that removes the last one.
  Each step is a numbered line of plain words, with a drawn cross that asks "Remove this step?" in a Rubric Wash band with Remove and Keep.
- A proposed card, step, or mark is dashed, with Accept and Reject; a proposed card's band sits under its header.
- With a tool in hand, a click on a column row, or Enter on a focused one, uses the tool on it; a click on the header uses it on the card, as Stack, Sample, and Confidential do.
  A column a panel has gathered, such as the group columns of a Count, takes the Wash ground and weight 600.

### Changed columns

The new column sits directly after the old one, which stays in place.

- **Going away:** the old name is struck through in Mute, its row cannot be used, and in place of its type it has a "Restore" text button, which brings it back with one click.
  A screen reader hears "going away".
- **New:** the new column wears a "New" tag before its type: Caption at weight 600, Ink on Leaf, in a 1px Ink box, square.
- Neither cue is Rubric or green, and neither moves: both are still, so they never read as the loading placeholder.
- A restored column comes back under its own name, and the new one is named with " (cleaned)" or " (brought over)".

### The Output strip

With the Output tool in hand, every card shows a 40px strip between its header and its columns, wider than a row, reading "Put all 4 columns into cases_by_firm" beside the Output mark.
It is Wash at rest, Hair with its words underlined under the pointer, and takes the focus outline inside its edge, so it stays light in every state and never reads as switched off.
One click puts every live column of the card on the current file.

### Derivation lines

A 1px Ink line from the middle of a source card's header to the middle of the new card's, ending in an open Ink arrowhead at the new card.
It runs with square corners: out of the source into the gap beside it, along that gap, and into the new card, and over the cards between when one is in the way.
The tool that made the card is named on it in Mute Caption on Paper.
A proposed card's line is dashed.
It never wears the match palette.

### Connection squares and link lines

- Every column row has a 10px square on each edge of its card, drawn in Ink on Leaf.
  The squares show on every card while the Link tool is in hand, and always on a linked column, where they fill with the link's colour.
- A link line is a 2px curve in its colour between the facing sides of its two cards, always drawn, under the cards.
  A line that would pass behind another card rises over it, 32px above the highest card in the way.
- Its number sits in a match chip at the middle of the line, and the chip is a button that opens the link's panel.
  The open link's line thickens to 3.5px and its chip takes the focus outline.

### Match chip

A square tag: the number in bold Caption type on Leaf, inside a 2px rule in the colour of its link or Bring over, 20px high.
On an output card a column of the card itself wears an empty chip ruled in Hair, a formula column an equals sign, and a column its card no longer has a question mark ruled in Rubric.

### Panels and dialogs

A tool's panel, the Bring over dialog, a link's panel, and the keyboard's list share one shell: Leaf, 1px Ink border, the Lifted shadow, a heading in Title weight on the double rule with a Mute line under it, a Close cross, and a foot above a 1px Ink rule holding Cancel and the one primary button, which says what it will do and stays off, saying why, until the panel is answered.
A tool's panel opens at the canvas's top right, 352px wide, and the canvas moves the cards it is about out from under it, zooming out no further than 0.9; the Bring over dialog opens at the top middle, up to 640px wide.
Every panel opens scrolled to its top.
Escape closes any of them.

- **Questions** are bold Label sentences, each with a Mute hint, answered by choices.
- **Choices** are full-width boxes ruled in Hair, turning Ink when chosen, with a 14px Ink ring that takes a 6px Ink dot, and their own settings opening inside them.
  They are radios: one per question can be chosen, and the arrow keys move between them.
  Check boxes, where several can be chosen, are a 14px square with a drawn Ink tick, so the two never read alike.
- **Chosen columns:** a tool that takes several columns of its card (Dedupe, Count, Split, Classify, Extract) lists only the ones chosen, each a compact row ruled in Hair with its name in Courier Prime and a drawn cross labelled "Remove" and the name, then an "Add another column" select of the rest with a small Add button.
  The column a Split splits has no cross.
- **Counts** are leader rows in Caption: the figure set right, measured by the folder's command, with "Measured on your computer by the crosswalk command. Only these counts left it." under them, a Hair bar while they are measured, and a Rubric Deep sentence when they cannot be.

### Bring over dialog

It asks, in order: which columns come over, how the rows pair, and what to do when several match, with nothing chosen first and nothing recommended.
Each way of pairing opens its own settings inside its choice: the two key columns, a cleaned identifier's cleaning, the name match settings, or a date window.
When every partner is kept it asks where the extra rows go, a new card or the card grown in place, each with its picture and its counts: rows now, rows after, rows with more than one partner, and rows with none.

- **The picture:** 240 by 72, in Ink, Hair, and Wash only.
  "Now" is a small ruled table of three rows, A, B, and C; an arrow; then "After".
  For a new card, the card is drawn unchanged and a new table beside it has one row per pair; growing in place draws the card itself longer.
  The pair tables have a second column of partners, 1, 2, 3, and "blank", and the row repeated for a second partner sits on Wash.
- **The warning:** growing in place shows, in the problem box's Rubric border and Wash with Ink text, that later steps and output files built on the card will count one row per pair.
  Choosing it scrolls the warning fully into view above the foot.

### Name match settings

The questions follow the order matching runs in.
First, how far matching goes: a ladder of four choices, Same name only, Also after cleaning, Also close names, and Also ask an AI, each also doing the ones above it.
Then the settings of the rungs chosen: which cleanings to apply (case, punctuation, legal suffixes such as Inc, Corp, and LLC, and extra spaces) with the match evidence, the similarity for close names with what it would add, and the matcher for an AI.
With an AI the cleaning stays on and folds under Advanced, with the names close ones are found among and how many are offered.
A saved plan that fits no rung shows the closest one with a note and a small button that makes it fit.
Then which identifiers in both cards confirm a match, each a pair of column pickers in Courier Prime with Remove, and how the name and the identifiers combine.
Reviewed pairs and where each row's decision is kept fold under More options.
A fold is a summary in bold Label type with a drawn chevron and a Mute line, above a Hair rule.
The four ways of combining are choices, the default first, each with its pairs found, rows with several partners, and rows with none.
With no identifier there is one count box instead.
The same settings open in the Bring over dialog and in a link's panel, opened from its line.

### Link panel

Its title is the link's chip and number, with the two columns in Courier Prime under it.
It holds the kind as four choices, the settings that kind needs, the counts of keys that find a partner, and the note; its foot holds Delete the link, which asks again in a Rubric Wash band, and Done.

### Choose list

The keyboard path of Link and Bring over: Enter on a column row opens a panel with a search field and a list of the other cards' columns, or of the other cards, each a leader row from name to card.

### Output pane

Fixed beside the canvas, where the old output area was: 376px wide at the right edge from 768px (400px from 1024px), and along the bottom below that, where it opens with Show.
It is set off from the canvas by a 3px double Ink rule with an 11px Ink arrowhead pointing into it, level with its heading.
Its heading is "Files", with how many files there are, all written in one run, and a small New file button.
Its body is Paper, so the output cards stand off it as Leaf.
With no file it says how to make one, with a larger New file button.
Its foot, ruled off by the double rule, holds the problems, each in a small problem box, and the one primary Run button, with why it is off beside it.
An estimate or run takes the place of the cards, with its own buttons in the foot.

### Output card

A file of the canvas, in the dataset card's shape, with none of its shadow, since it cannot be picked up.
Three cues mark it as a file, none of them a colour:

- A drawn page with a folded corner beside the file name.
- Its top edge is the 3px double Ink rule, where a dataset card has a 1px border.
- The format is shown as the extension, in Courier Prime, such as ".csv".

The name and format are fields in its header, with the card it is made from and the format named under them.
The current card, which the Output tool fills, wears an Ink tag reading "Current".
Its columns are 30px rows in Courier Prime, each with its chip, renamed for the file with F2 or a double click, moved with Alt and an arrow, and removed with Delete; their buttons show on hover and focus.
Under them it says in plain words what one row is, then the order of its rows.
It never shows a value.
A proposed file or column is dashed, with Accept and Reject, and a proposed name sits in a dashed box under the name.

### Estimate and run

The estimate and run cover every file: for each file its name in Courier Prime, the card it is made from, its rows and columns, and once written its path; then the time; then under "How rows paired" each Bring over with its chip, its paired and unpaired rows, more than one partner, and its pairing rate; then under "Rows kept" the rows left after each Keep, Dedupe, and Sample.
While the command works, its step is a Mute line over a pulsing Hair bar.
The run's folder is quoted in Courier Prime, bold, in a 1px Ink box on Paper.
A stale estimate or a failure is a problem box above the figures.
The foot keeps one primary button, which says the next step: Write the files, Estimate again, Run again, or Try again, beside a Secondary Cancel or Back to the files.

### Chat panel

The planning chat sits at the left edge of the canvas, 336px wide (360px from 1024px), Leaf with a 1px Ink rule on its right and no shadow, because it does not move.
Its heading "Chat" sits on the double rule with a Hide button, and its foot, ruled off by the double rule, holds the message box and a Secondary Send that becomes Stop while a reply is written.
Folded, it is a 44px Leaf strip holding one button with a drawn speech box and the words "Open the chat" set vertically.
Below 768px it is a bar above the output pane, and opens to at most 46% of the height.
The person's messages hang from a 2px Ink rule on their left; replies are plain.
Each message is labelled "You" or "Crosswalk" in Mute Caption type, with "Declined" or "Stopped" beside the label when that happened.
A reply that stopped after proposing changes keeps its turn and says, in Mute Caption type, how many changes are dashed on the canvas.

### Proposed parts

A part someone else proposed is dashed until it is accepted: a 7 5 dash on its line, a dashed chip rule, a dashed border around its card, step, output card, or output column, and a dashed box around a proposed file name, each with Accept and Reject beside the word "Proposed".

### Your computers

The account page that lists linked computers, and its link in the top bar, are called "Your computers".

### Read-only canvas

While the canvas's command is not connected, a Leaf notice with a 1px Ink border sits at the top of the canvas and says that nothing can be changed until crosswalk is started again.
Cards cannot be dragged or removed, and the chat's foot says what it waits for instead of showing the message box.
The top bar's status reads "Command not connected" in Mute.

### Command

A line to copy into a terminal.
A 1px Ink box with the command in Courier Prime on the ground that contrasts with its surroundings (Paper inside a Leaf panel, Leaf on a Paper page), and a Copy button divided from it by a 1px Ink rule that reads "Copied" for a moment after use.

### Canvas controls

Zoom in, zoom out, and fit, stacked at the bottom left in a 1px Ink box.
Each is a 36px Leaf square divided by Hair rules, with Wash on hover.
Below 768px they lie in a row, so they cover less of a short canvas, and the canvas footnote is left out.

### Loading placeholder

A Hair bar the height of the line it stands in for, pulsing, and still under reduced motion.

## Do's and Don'ts

### Do:

- **Do** set anything copied from the user's files or terminal in Courier Prime, exactly as it was written.
- **Do** join a label to its value with the dotted leader whenever they share a line.
- **Do** close every card header, panel heading, and list heading with the 3px double Ink rule.
- **Do** keep every box square with a 1px Ink border.
- **Do** use the 2px Ink outline, offset 2px, for focus on every control.
- **Do** keep row height at 30px and card width at 304px, taken from the shared layout constants.
- **Do** make a destructive action a two-step: a text link or icon first, then a Rubric button beside a button that keeps things as they are.
- **Do** write copy in plain sentences with no em dashes.
- **Do** pair every colour state with a word or shape change.

### Don't:

- **Don't** use Rubric for anything except the active column, an error, or a destructive action.
- **Don't** use green for anything except the live status dot.
- **Don't** uppercase, title-case, or otherwise alter a column or dataset name.
- **Don't** set the wordmark, canvas names, or interface text in Courier Prime.
- **Don't** round a corner.
  The live status dot is the only round shape.
- **Don't** put a shadow on a static panel, form, list, or message.
- **Don't** draw a grid, dots, or any pattern on the canvas.
  It is plain Paper.
- **Don't** add a blue accent or a second accent colour.
- **Don't** show a cell value anywhere.
  Cards and entries hold names and profiles only.
