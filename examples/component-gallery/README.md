# Component gallery

Every built-in control of the core catalog, in one app, each with a live example to try.

## What it does

An overview and eight pages, listed as the app's main sections, each showing a group of the core catalog's 30 controls with data of its own:

- **Overview**: what each page holds, as figures and links to the pages.
- **Words and figures**: headings, text in its styles and a formatted text with every construct it reads, badges in each tone, alerts, icons, figures with trends, progress bars and a slider.
- **Inputs**: every field kind (text, number, date, a choice, several choices, a switch, a slider) and a file input whose chosen pictures are shown as images.
- **Forms and actions**: a form that adds a note to a list, buttons by emphasis, links to a view and to a web address, and a dialog.
- **Lists and tables**: a team as a list and as a sortable table with dates, money, percentages and a status drawn as a badge in its cell, and a small board of three lists (To do, Doing, Done) whose cards move between them by dragging or by each card's Move control. The table has an action of its own at the end of its header.
- **Charts**: bar, line, area, pie and scatter charts over sales, traffic and study data, and a ranking of bars on their side with a unit and named axes. The first chart has an action of its own at the end of its header, and the line chart shows a monthly target as a goal.
- **Diagrams**: a web shop drawn by layer, with a choice in its header that shows one path strongly and boxes that can be picked, and a flow without groups. The app gives boxes and connections; the host lays them out.
- **Layout**: stacks, grids, groups at each emphasis, tabs and dividers.
- **Canvas**: a scene of shapes drawn from state, which answers the pointer and a few keys, three cards drawn with curves (a gauge, a ring of slices and a smooth line over a dashed goal), five pieces placed from one symbol in five colors beside a marker that glides to the next stop when Next stop is pressed, three tiles lifted to the three levels of shadow beside a block and a bar whose fills run between two colors, and a sketch drawn by dragging the pointer, with its tools and inks in a strip beside the surface and the settings of the chosen tool (a pen size, a text size) in a bar under it.

## What it asks for

Nothing. The app calls no capability and runs no code of its own, so it opens without asking for any permission.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/component-gallery/component-gallery.oad.json
```

Or open it in the web package's playground (`packages/web`, after `node scripts/build.ts`): `dist/playground.html?example=component-gallery`.

## What it exercises

- **Every core control.** Each of the 30 controls of `org.openappdefinition.core` appears at least once, in the states a person reaches by using it.
- **Main sections.** `navigation` lists the overview and the eight pages, so a host draws them as the app's own sections.
- **Actions of one control.** A chart, a table and a diagram each hold what a person does with that one control in their `actions` slot, which the host draws at the end of the control's header.
- **State bound to controls.** Fields write their values to state through `bind`, and the figures and badges beside them follow.
- **One action with a guard.** `addNote` checks with `require` that the note has a title and says so in the app's words when it does not; `clearNotes` empties the list.
- **Items a person puts in order.** "Priorities" is one `reorderable` list whose `move` handler keeps the order the move gives: `{ "set": "state.priorities", "to": "=state.priorities.sortBy(g, indexOf(event.order, g.id))" }`.
- **Items that move between lists.** The board's three lists are one titled group holding a `core:list`, repeated with `each`; the lists share a `moveGroup` and are `reorderable`, so a card stands where it is let go, and the list a card lands in handles `move` in two steps: it runs `moveTask`, which sets the card's stage, and then keeps the order the move gives.
- **Files a person chooses.** The pictures chosen in the file input are kept in state as references the host issued, and shown with `image`.

## Notes

- The app calls no capability operations, so `sample-data.json` is empty.
- The link to a web address is a real link on a host that follows links; a host that keeps a preview to itself, such as the playground, holds it.
