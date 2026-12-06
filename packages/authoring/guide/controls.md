# Controls

Controls are the parts a view is built from. They come from the core catalog, which the definition names under `uses.catalogs` (alias `core`), and a node names one as `core:button`. This topic says which control to reach for, then lists every control with its props, events and slots.

## Which control

| You want to | Use |
| --- | --- |
| Lay parts out one after another, or side by side | `core:stack` with `direction` |
| Lay out equal columns, such as figures or cards | `core:grid` with `columns` |
| Gather related parts under a title | `core:group` |
| Show one of several panels | `core:tabs`, each child a `core:group` whose `title` names its tab |
| Ask something on top of the view | `core:dialog`, with `open` bound to view state |
| Show words | `core:text`, `core:heading` |
| Show one key figure | `core:stat` |
| Show progress toward a target | `core:progress` |
| Mark a status or a count | `core:badge` with a `tone` |
| Say that something failed, needs attention, or worked | `core:alert` with a `tone` |
| Show a simple list | `core:list` with an `item` slot |
| Show records to compare, sort and pick | `core:table` with `columns` |
| Show how numbers compare or change | `core:chart` |
| Explain how parts connect: an architecture, a flow, a process | `core:diagram`: give `boxes` and `connections`, never positions; the host lays them out |
| Let a person type text, a number or a date | `core:textInput`, `core:numberInput`, `core:dateInput` |
| Let a person pick | `core:toggle` (on or off), `core:choice` (one option), `core:multiChoice` (several), `core:slider` (a number in a range) |
| Let a person pick a color or a tool | `core:choice` with a `swatch` or an `icon` on every option |
| Let a person attach a file or take a photo | `core:fileInput` (needs no permission) |
| Gather inputs that are sent together | `core:form`, with `submit` and `cancel` |
| Start something | `core:button` |
| Go to another view, or to a web address | `core:link` |
| Draw a game or a custom picture that is not boxes and connections | `core:canvas` |

Things to know:

- **Inputs.** Every input control has a bindable `value` and raises `change` with `event.value`. Bind `value` to view state inside a form, or handle `change` with a `run`.
- **Labels.** Inputs, tables, charts and buttons need a `label`: it is what the person reads and what assistive technology announces.
- **Numbers.** `stat`, `progress`, `numberInput`, `slider` and table columns take a `format` (`plain`, `currency`, `percent`). Percent values are fractions: `0.25` shows as 25%.
- **Money.** Give `"format": "currency"` and leave `currency` out: the host uses the person's currency, `env.currency`, and shows a plain number when it knows none (the reference host never guesses one). Name a code only when the person named their currency, and never write `"=env.currency"` in a table column (see `mistakes`).
- **Choices.** `options` is a list of maps with `value` and `label`. The bound value is the picked option's `value`, with its own type. Make the options from a list with `map`:

```json quiet=groceries#/surfaces/visual/views/home/body/children/3
{ "control": "core:choice", "props": { "label": "Item", "options": "=state.items.map(i, {value: i.id, label: i.name})" } }
```

- **Colors and tools.** A choice of colors or of tools is a `core:choice` whose options all carry `swatch` (a color name, as a canvas shape's `fill` takes) or `icon`: the host draws up to 12 as small color dots or tool buttons, one picked. A look says "color palette" or "symbol palette" with each option's color or symbol in parentheses, or "not a palette" and why. Never draw a picker on a canvas (see `mistakes`). A canvas's own tools go in its `tools` slot, in a vertical stack: such choices and icon-only buttons are drawn in a strip beside the surface, and a slider or another input placed there (a pen size) in a bar under it.

```json quiet=groceries#/surfaces/visual/views/home/body/children/3
{ "control": "core:choice", "props": { "label": "Pen", "options": [ { "value": "black", "label": "Black", "swatch": "text" }, { "value": "teal", "label": "Teal", "swatch": "accent" } ] } }
```

- **Drawing along a drag.** A canvas's `pointer` event has a `phase`: `down` at the press, `move` for each move while pressed, then `up`, or `cancel` when the gesture is lost. A pen stroke is one `path` shape. At `down` start a stroke in view state with an `id` (`uuid()`) and one point, `{x: event.x, y: event.y}`; at each `move` append the point to it; at `up` or `cancel` add the stroke to the list and clear it. Let the scene draw each stroke, and the one in progress, as one path, so the line shows while it is drawn and a press alone leaves a dot. An eraser takes away the stroke whose `id` is `event.target`, the named shape under the pointer. Never build a stroke from one `line` per move: a canvas draws at most 5000 shapes and 50000 path points and an expression has a budget, and such a stroke meets them within a minute of drawing.

```expr
(state.ink + (view.stroke == null ? [] : [view.stroke])).map(s, {kind: 'path', id: s.id, points: s.points, stroke: s.color, strokeWidth: 0.006})
```

- **Keys for a game.** A canvas hears the keys in its `keys` once the person presses it or tabs to it, and when it gives way to another canvas with `keys` (by `when`, as a part's view or in the next view) the keys follow, so a game needs no "click to continue" between its screens.
- **Round and curved shapes.** Draw a shape as what it is: a tile with rounded corners is a `rect` with `radius`, a stretched circle an `ellipse`, a gauge or a ring of progress an `arc` (`from` and `to` in degrees clockwise from pointing right, so a ring of progress runs from `-90` to `-90 + 360` times the share done), and a piece of a pie an `arc` with a `fill`. A smooth line or outline is a `path` whose points carry control points: `cx` and `cy` for a gentle bend, `c1x`, `c1y`, `c2x` and `c2y` for an S or a precise curve. Every line takes `dash` (`dashed`, `dotted`), `cap` and `join`; a text takes `"weight": "emphasis"` to stand out.
- **Colors on a canvas.** A color is named by its role, such as `text` for ink: the host draws it in the page's light or dark mode. A color is a name of the design's (surface, surfaceRaised, surfaceSunken, text, textMuted, border, outline, accent, onAccent, focus, neutral, info, success, warning, danger, category1 to category8); a hex value or a CSS name such as "red" or "none" is not one: the host paints another color in its place, and the look names it. No fill or no stroke is a `fill` or `stroke` left out. Give the canvas a `mode` only when its colors must never change, as in a drawing that is printed.
- **Symbols and motion.** A figure a scene shows many times (a block of a game with its light and shade, a playing piece, a marker) is a symbol: write it once in the canvas's `symbols`, around its origin, in units of the width, with `"fill": "given"` on the part that takes a color, and place it with a `use` of its own `x`, `y`, `scale`, `rotation` and `color`. A `group` moves, turns and scales shapes as one: a board of cells is a group scaled to one cell, its blocks placed at their column and row. For motion, give the canvas `"motion": "standard"` and each shape that moves an `id`: when the state changes, the host glides it to its new place. A piece a rule moves step by step keeps an even pace with `{ "over": "PT0.3S", "ease": "linear" }` at the rule's interval. A scene paints in order, so draw a label after the piece it stands on: the look names texts later shapes may cut.

```expr
{kind: 'group', x: 0.3, y: 0.05, scale: 0.04, shapes: state.cells.map(c, {kind: 'use', symbol: 'block', x: c.col, y: c.row, color: c.color})}
```

- **Gradients and shadows.** A `fill` may run between colors, `{gradient: 'linear', stops: ['category1', 'accent']}` (top to bottom; `angle` 0 runs left to right) or `radial` from the middle out, and a stop `{color: 'surface', opacity: 0}` fades to nothing, so a shine is a second shape over a plain one. A `shadow` of `'low'`, `'medium'` or `'high'` lifts a shape, a group or a placement. They serve the few things a person picks up or that catch the light, one level for things of one kind; on every shape, or between unrelated colors, they spoil a drawing. A host that draws neither shows the first stop and no shadow, so put the main color first.
- **Charts.** Say what the numbers are: `unit` for what they count (`"hours"`, `"kg"`; money and percentages take `format` instead) and `valueLabel` for what they are, with `categoryLabel` for the categories. For a ranking or long category names, lay bars on their side with `"orientation": "horizontal"`. Show a target on a bar, line or area chart with `"goal": { "value": 40, "label": "Weekly target" }`. A pressed bar, point or slice is kept in `selected` as `{ "item": "Mar", "series": "hours" }`, the record named by its `category` or by `itemKey`: bind it to view state, and set that to `null` when the app forgets the pick, so the outline goes with the words. In a `select` handler `event.selected` is `null` when the press or Escape cleared the selection, so words about the pick check it first.
- **Tables.** With `complete` true (the default) the host sorts and pages `items` itself. `selected` holds the `itemKey` values of picked rows. A column shows its field as it is. For a stored code in words, give each element the words in a field of their own (see `flows`), or draw them in the `cell` slot of a `"format": "custom"` column, as the reading list does.
- **Items that move between lists.** When a person moves items from list to list, such as the cards of a board between its columns, give the lists one `moveGroup` and each a `label`, and handle `move` on each by changing the field the lists filter on to that list's own (made with `each`, the column's). When a person keeps items in an order of their own, such as priorities or the cards of a column, make the list `reorderable` and keep the order `move` gives: `{ "set": "state.books", "to": "=state.books.sortBy(b, indexOf(event.order, b.id))" }`. Shared state is set in an action passed `event.order`. Such a list shows its items in the order the app keeps them, so sort them by nothing else. The host gives every item its own Move control, so draw no buttons that move an item between those lists or up and down.
- **Images.** `core:image` `source` and a canvas `image` shape are remote props. A picture that is part of the app (a header photo, a logo, the sprites of a game) is added first with the tool add_asset, then named as `"asset:<name>"` (an asset nothing names yet is only a warning): the app carries it, so it shows in the chat too and asks nothing. A picture that differs for each record stays a web address, which needs a grant (see `capabilities`) and does not show in a chat. At most 64 pictures, each a PNG, JPEG, WebP or GIF of at most 768 KB and 4096 pixels a side, 1.875 MB in all; a picture from the web is not shrunk, so where a library's page offers smaller sizes (Wikimedia Commons, Unsplash, Pexels, Pixabay), take one, and give `credit` when the license asks. A person's own photo given by path that is too large, or a HEIC, is made smaller on a Mac; elsewhere, ask the person to save it at 2048 pixels on its longer side first. add_asset removes the place where a photo was taken.
- **Formatted text.** Text that arrives formatted, such as a model's reply, notes people write or a description from a service, often uses Markdown. Give its `core:text` `"format": "markdown"`: the host draws its headings, lists, tables, code and links, the same on every host, and shows anything else, HTML included, as its characters. Keep the app's own labels and sentences plain, and never join strings to put marks such as two asterisks or a hash around your own words: `style`, `core:heading`, `core:badge` and `core:group` do that. A link in it is followed as a `core:link` with a `url` is.

```json quiet=weather#/surfaces/visual/views/home/body/children/4/slots/item
{ "control": "core:text", "props": { "value": "=item.summary", "format": "markdown" } }
```

- **Variants.** `variant` names a preset of props from the design system. You can always set the props themselves instead, which works with every design system.

<!-- generated: icons -->

## Every control

<!-- generated: controls -->

## Next

- `views` for nodes, bindings and handlers.
- `capabilities` for what the app uses outside the screen.
