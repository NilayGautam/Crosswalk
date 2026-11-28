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
output-area:
backgroundColor: "{colors.leaf}"
textColor: "{colors.ink}"
rounded: "{rounded.none}"
width: "376px"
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
They are data, not accents: they appear only on match lines, on the connection squares of matched columns, on the rules of match chips, and on output lines.
They never fill a control, and text is never set in them.

### Named Rules

**The Number Rule.** A match colour never stands alone.
Every line, chip, and output column that wears a colour also wears the match's number.

**The Rubric Rule.** Rubric means one of three things: the active column, an error, or a destructive action.
It is never decoration, never a brand accent, and never the focus ring.

**The Live Rule.** Green appears only as the dot of the live connection state.
When the connection drops the dot becomes a hollow Mute ring and the word changes to "Reconnecting", so the state never rests on colour alone.

## Typography

**Display Font:** Libre Franklin (with ui-sans-serif, system-ui, sans-serif)
**Body Font:** Libre Franklin (with ui-sans-serif, system-ui, sans-serif)
**Label/Mono Font:** Courier Prime (with ui-monospace, Courier New, monospace)

**Character:** A plain grotesque for the interface beside a typewriter face for quoted material.
The pairing reads as a typeset report with typed inserts, which is what a codebook is.

### Hierarchy

- **Headline** (700, 1.75rem, 1.333, tracking -0.025em): the one page title on list and form pages.
- **Title** (700, 1.375rem, 1.4): the heading of a bordered panel, such as the log in form and the link steps.
- **Subtitle** (700, 1.0625rem, 1.556): section headings above a double rule, the wordmark, and canvas names in a list.
- **Body** (400, 0.9375rem, 1.5): running text, capped at 62ch.
- **Label** (600, 0.8125rem): buttons and field labels, and at weight 400 or 500 for hints, metadata, and navigation links.
- **Caption** (400, 0.75rem): the row and column counts under a card name, footnotes on the canvas, and the italic type label at the end of a column row.
- **Verbatim Name** (Courier Prime 700, 0.9375rem, 1.5rem): the dataset name in a card header and the column name in its entry.
  Device host names and commands use the same face at their container's size.
- **Verbatim** (Courier Prime 400, 0.8125rem, 30px line): one column name per card row.
- **Verbatim Code** (Courier Prime 700, 1.75rem, tracking 0.2em): the device code shown for confirmation.

### Named Rules

**The Verbatim Rule.** Courier Prime means "copied exactly from the user's files or terminal": dataset names, column names, commands, the device code, and device host names.
Everything else is Libre Franklin, including the wordmark and canvas names.

**The Untouched Name Rule.** Column and dataset names are never uppercased, title-cased, or otherwise altered.
A name too long for its row is truncated with an ellipsis and shown whole in its entry.
A blank name is shown as "(no name)".

**The Italic Type Rule.** A column's type is set in italic Libre Franklin at the end of the leader, in Mute.
Italic is not used for emphasis anywhere else.

## Layout

There are two frames.
The canvas frame fills the window: a top bar, then paper to every edge, with cards placed on it.
The page frame is a single centred column (max 48rem) under the same top bar, with 40px above the title and 32px between the lede and the content.
Forms that stand alone, such as log in, sit in a centred panel (max 24rem).

Card geometry is fixed and shared with the server that places cards: 304px wide, a 68px header, 30px per column row, a 10px foot, at most 12 rows before the list scrolls, and a 44px body for a file with no columns.
Cards are placed on a four-column grid with a 48px gap.
The canvas never fits cards below 0.9 zoom, so column names stay readable.

Gutters are 14px inside a card, 24px inside a panel, and 16px at the page edge, widening to 24px from 640px.
Lists are rows separated by a Hair rule with 16px above and below.
Below 640px a leader row stacks: the label sits above its value and the leader is dropped.
The account email in the top bar appears only from 1024px.

## Elevation & Depth

The system is flat.
Depth is stated by rules and by white on paper, not by shadow.
Shadow is kept for the things that physically sit above the paper: a card that can be picked up, and what opens over the canvas beside it, which is the column entry, the match menu, and the match panel.

### Shadow Vocabulary

- **Leaf** (`box-shadow: 0 1px 0 rgb(27 27 27 / 0.08), 0 14px 28px -18px rgb(27 27 27 / 0.45)`): a dataset card at rest on the canvas.
- **Lifted** (`box-shadow: 0 1px 0 rgb(27 27 27 / 0.1), 0 22px 36px -18px rgb(27 27 27 / 0.55)`): a card while it is dragged, the open column entry, the match menu, and the match panel.

### Named Rules

**The Loose Leaf Rule.** Shadow belongs only to draggable cards and to what opens over the canvas: the column entry, the match menu, and the match panel.
Static panels, the output area, forms, lists, error boxes, and the top bar have none.

## Shapes

Every corner is square (0 radius).
Boxes are drawn with a 1px Ink border.
The top bar closes with a 2px Ink rule.
A heading that opens a panel or a list sits on a 3px double Ink rule.
Dividers inside a panel or between list rows are 1px Hair.
The open column entry has a 3px Rubric top rule over its Ink border.

The only round shape is the 8px live status dot, which is a point, not a corner.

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

### Navigation

The top bar is a Leaf strip at least 56px high, closed by a 2px Ink rule.
It holds the wordmark in Subtitle type with tight tracking, then a Mute slash and the canvas name in bold Body type, then the live status, then the account links in Label size at weight 500.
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

### Connection squares and match lines

- Every column row has a 10px square on each edge of its card, drawn in Ink on Leaf.
  The squares show on the card under the pointer or holding focus, on every card while a line is being drawn, and always on a matched column, where they fill with the match colour.
- A match line is a 2px curve in its match colour between the facing sides of its two cards, always drawn, under the cards.
  A line that would pass behind another card rises over it, 32px above the highest card in the way.
- Its number sits in a match chip at the middle of the line, and the chip is a button that opens the match.
  The open match's line thickens to 3.5px and its chip takes the focus outline.

### Match chip

A square tag: the match number in bold Caption type on Leaf, inside a 2px rule in the match colour, 20px high.
A column from the main dataset wears an empty chip ruled in Hair, a formula column wears an equals sign, and a column whose dataset was removed or is not connected wears a question mark ruled in Rubric.
Under Canvas tools there is no main dataset: a column that was not brought over wears the empty Hair chip, and a brought column wears the chip of the link or Bring over it came through.

### Match panel

The open match, as a compact panel 352px wide at the top corner of the canvas away from the match's cards.
Leaf, 1px Ink border, Lifted shadow, its heading on the double rule with the match chip and the two joined columns in Courier Prime.
It holds the kind, the cleaning steps of a normalized ID, the confirming columns, the note, and the two choices for rows with no match or several, each in plain words.
Escape closes it and returns focus to the chip on the line.
Deleting a match is a two-step, like removing a card.

### Match menu

"Match with", the keyboard path to a match, opens beside the column row like its entry, 288px wide with the Lifted shadow.
A search field narrows a list of the other datasets' columns, each a leader row from column name to dataset name.

### Output area

Replaced by the output pane in the Canvas tools phase, described under Canvas tools below; this section records what is built now.

The one file the canvas leads into, fixed at the right edge from 768px (376px wide, 400px from 1024px) and along the bottom below that.
It is Leaf, set off from the canvas by a 3px double Ink rule, with an 11px Ink arrowhead on that rule pointing into it.
Below 768px the rule runs along its top, the arrowhead points down, and the body opens with a Show button.
Its heading is "The output file" over the file name in Courier Prime.
The body is a column of sections, each heading on the double rule: the plain-words reading, the file, the columns in order, the rows kept, and the order of rows.
The foot, ruled off by the double rule, always holds the problems and the Run button, which is the view's one primary button and says why it is off.

### Output line

Removed in the Canvas tools phase: output cards sit in their own pane, and no line runs from a card to them.

While an output column is pointed at, focused, or selected, one line is drawn over the canvas from its column's row to the output area's edge level with its row, ending in an arrowhead.
It is 2px in the column's match colour, or Ink for the main dataset, on a 6px Paper halo so it reads over other lines.
Its source row on the card takes the active column style, and its output row takes the Wash ground.

### Estimate and run

Under Canvas tools, the estimate and run take the place of the output cards in the output pane and cover every file, with each file's figures under its name.

An estimate or run takes the place of the plan in the output area's body, under a heading on the double rule that says what is happening: "Estimating", "The estimate", "Writing the file", "The file is written", or what stopped.
While the command works, its step is a Mute line over a pulsing Hair bar.
The figures are leader rows: the file's rows, columns, and time, then each match under its chip with its matched and unmatched rows and its match rate, then each row rule with the rows left after it.
The written file's path is quoted in Courier Prime, bold, in a 1px Ink box on Paper.
A stale estimate or a failure is a problem box above the figures.
The foot keeps one primary button, which says the next step: Write the file, Estimate again, Run again, or Try again, beside a Secondary Cancel or Back to the plan.

### Chat panel

The planning chat sits at the left edge of the canvas, 336px wide (360px from 1024px), Leaf with a 1px Ink rule on its right and no shadow, because it does not move.
Its heading "Chat" sits on the double rule with a Hide button, and its foot, ruled off by the double rule, holds the message box and a Secondary Send that becomes Stop while a reply is written.
Folded, it is a 44px Leaf strip holding one button with a drawn speech box and the words "Open the chat" set vertically.
Below 768px it is a bar above the output area, or the output pane under Canvas tools, and opens to at most 46% of the height.
The person's messages hang from a 2px Ink rule on their left; replies are plain.
Each message is labelled "You" or "Crosswalk" in Mute Caption type, with "Declined" or "Stopped" beside the label when that happened.
A reply that stopped after proposing changes keeps its turn and says, in Mute Caption type, how many changes are dashed on the canvas.

### Proposed parts

A part someone else proposed is dashed until it is accepted: a 7 5 dash on its line, a dashed chip rule, and a dashed Ink border around its output row, row rule, or proposed file name, with Accept and Reject beside the word "Proposed".
A proposed file name sits under the file name and format, which keep what the user chose until the proposal is accepted.
A proposed main dataset or row unit sits in a dashed Ink box under its field, read as a sentence that ends "(recommended)", such as "Start from every row of cases.csv (recommended)." or "One row is one case (recommended).", with Accept and Reject below.
While a main dataset is proposed, its field takes a dashed border, and the proposed dataset's option reads "cases.csv (recommended)".
Choosing a value in the field settles the proposal, as accepting it does.
Under Canvas tools the main dataset and row unit fields are gone, and so are these two proposals; a proposed step, derived card, or output card is dashed in the same way, with Accept and Reject.

### Canvas tools (design pass pending)

The Canvas tools phase in `spec/Roadmap.md` adds the parts below.
Their look is chosen in a design pass and recorded here once built; until then these are the constraints the system's rules already set.

- **Toolbar:** one control per tool, each with its one-letter shortcut shown, the active tool marked by a shape or word as well as by fill, and a cursor that shows the active tool.
  It does not move, so it has no shadow.
- **Step list:** each card lists its steps in order, each with undo and remove; removing a step is a two-step, like removing a card.
- **Derivation line:** a thin Ink line from a derived card to its source, distinct from match lines, which alone wear the match palette.
- **Changed columns:** the new column sits directly after the old one.
  The cue for "going away" and the cue for "new" each pair a shape or word with any colour, per the Do's below.
  Neither may use Rubric, which means the active column, an error, or a destructive action, nor green, which means only the live connection.
  A pulsing cue would read as the loading placeholder, so the cues are still: the old name struck through in Mute grey, and a "New" tag on the new column, with their final form set in the design pass.
- **Output pane:** fixed beside the canvas, where the output area is now, with output cards in it that have the dataset card's shape and none of its shadow, since they cannot be picked up.
  What marks a card as output is chosen in the design pass, and must be a shape or word as well as any colour.
  The pane holds a "New file" control, and its foot holds the problems and the one primary Run button.
- **Output strip:** with the Output tool, a strip above a card's column headers, wider than one row, picks every column at once.
- **Bring over dialog:** opens over the canvas with the Lifted shadow, asks how rows pair and what to do with several matches, and shows no recommendation.
  When every partner is kept, it offers a new card or growing the card in place, each with a small picture of the rows before and after, designed in the design pass, and leader rows of measured counts: rows now, rows after, rows with more than one partner, and rows with none.
  Growing in place carries a warning, in the problem box's style with Ink text, that later steps and outputs will count one row per pair.
- **Name match settings:** a panel with the Lifted shadow that opens when a name match is chosen, in Bring over or as a Link's kind, and again when a name match's line is clicked.
  It asks, in plain words, whether exact matches are expected, whether to clean the names first and with which cleanings (case, punctuation, legal suffixes such as Inc, Corp, and LLC, extra spaces), and which other identifiers in both datasets, such as state, ticker, or CUSIP, confirm a match, with a column picked on each side.
  It then asks how the name and identifiers combine, as four choices with the default (name agrees, no identifier disagrees) chosen first, each with leader rows of measured counts: pairs found, rows with several partners, and rows with none.
- **Classify, switched off:** its toolbar control is shown at 55% opacity, like a disabled button, and says it comes with AI steps in v3.
- **Your computers:** the account page now called Linked devices, and its top-bar link, are renamed "Your computers".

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
