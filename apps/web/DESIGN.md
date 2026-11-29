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

<!-- impeccable:design-map -->
Name: Crosswalk
Colors: primary: rubric #b3261e; secondary: live #2a6a3c; neutral: paper #f7f6f2; primary: rubric-deep #8c1c16; primary: rubric-wash #fbe9e7; neutral: leaf #ffffff; neutral: ink #1b1b1b (+4 more in the sidecar)
North Star: "The Codebook"
Rules:
- The Number Rule. A match colour never stands alone.
- The Rubric Rule. Rubric means one of three things: the active column, an error, or a destructive action.
- The Live Rule. Green appears only as the dot of the live connection state.
- The Verbatim Rule. Courier Prime means "copied exactly from the user's files or terminal": dataset names, column names, commands, the device code, and device host names.
- The Untouched Name Rule. Column and dataset names are never uppercased, title-cased, or otherwise altered.
- The Italic Type Rule. A column's type is set in italic Libre Franklin at the end of the leader, in Mute.
- The Loose Leaf Rule. Shadow belongs only to draggable cards and to what opens over the canvas: the column entry, tool panels, the Bring over dialog, and a link's panel.
- The Double Rule Rule. A card header, a panel heading, and a section heading that opens a list all end in the same 3px double Ink rule.
- The Leader Rule. Wherever a label meets a value on one line they are joined by a dotted leader: column name to type, measure to figure, canvas to its data folder.
Elevation:
- Leaf: 0 1px 0 rgb(27 27 27 / 0.08), 0 14px 28px -18px rgb(27 27 27 / 0.45)
- Lifted: 0 1px 0 rgb(27 27 27 / 0.1), 0 22px 36px -18px rgb(27 27 27 / 0.55)
Don't:
- Don't use Rubric for anything except the active column, an error, or a destructive action.
- Don't use green for anything except the live status dot.
- Don't uppercase, title-case, or otherwise alter a column or dataset name.
- Don't set the wordmark, canvas names, or interface text in Courier Prime.
- Don't round a corner.
- Don't put a shadow on a static panel, form, list, or message.
- Don't draw a grid, dots, or any pattern on the canvas.
- Don't add a blue accent or a second accent colour.
- Don't show a cell value anywhere.
Do:
- Do set anything copied from the user's files or terminal in Courier Prime, exactly as it was written.
- Do join a label to its value with the dotted leader whenever they share a line.
- (+7 more)
Map: src/app/icon.svg
Full: .impeccable/design-full.md (read a section when you need its detail)
