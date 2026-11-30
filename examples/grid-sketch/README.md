# Grid Sketch

> "Make me a little pixel art editor: a grid I can paint on, a few tools, a palette, layers and undo, and a way to save what I drew."

## What it does

A picture of 16 by 16 squares (24 or 32 for a new picture) painted with the pointer or the keyboard. It opens on a flowering cactus in a pot, drawn on three layers: the pot, the cactus, and the flowers and spines over it.

- **Tools:** Pencil paints the squares pressed or dragged over, with no gaps however fast the drag; Eraser clears them on the layer being painted, so the layers under show; Fill paints the touching area of one colour on that layer; Pick colour takes the colour that shows in a square and returns to the pencil.
- **Colours:** a palette of thirty-two, chosen with the pointer or with the arrow keys on the palette.
- **Layers:** up to six, drawn top to bottom. Each has a switch that shows or hides it; pressing a layer paints on it. Layers are added, moved up and down, renamed, cleared and removed (clearing and removing ask first).
- **Undo and redo:** thirty steps. A stroke from press to release is one step, and so are a fill, a cleared layer, a new picture and each change of the layers. Showing or hiding a layer is not a step.
- **New picture:** asks first, starts empty on three layers, and Undo brings the old picture back. The lines between squares can be turned off.
- **Saving:** Save as SVG hands the picture as it shows (hidden layers left out) to the host, which asks the person only for the file's name and place.
- **Keyboard:** on the picture, the arrow keys move a cursor and Space or Enter uses the tool; holding Space while moving draws a line.

The picture stays as it was between visits. An agent gets nineteen tools to do the same by column and row, and reads the picture as one line of text per row.

On a wide window the picture stands at the left with the palette, the layers and the picture's settings beside it; on a narrow one they follow it in that order. The tools sit in the picture's header, Undo, Redo and Save as SVG under it, with a line that says what a press does now.

## What it asks for

Nothing when it opens. Saving a file is given by use: pressing Save as SVG and naming the file is the consent, so no permission is asked.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/grid-sketch/grid-sketch.oad.json
```

Open the address it prints. It is also among the samples of the playground of `packages/web`.

## What it exercises

- **A canvas as the app.** The picture is a `core:canvas` whose `scene` is derived from state: a faint checker for empty squares, the painted squares as runs of one colour along each row, the lines between squares and the keyboard cursor. Every colour on it is a design token.
- **Pointer and key events.** `pointer` runs the internal action `pointAt`, which paints, erases, fills or picks by the tool, and fills in the squares between two reported points of a drag; `key` runs `pressKey` for the cursor. A second canvas, the palette, reports which swatch was pressed through a shape's `id`.
- **A choice in a canvas's `actions` slot** for the tools, so they stand in the picture's own header, and `iconOnly` buttons for the layer actions.
- **A design system of its own,** `com.example.gridsketch.colours`, in [`../catalogs/com.example.gridsketch.colours.oaddesign.json`](../catalogs/com.example.gridsketch.colours.oaddesign.json): the default look, with thirty-two paint tokens and the sheet behind the squares, in a light and a dark mode. The paint colours are the same in both modes, so a picture looks the same in each. The definition names it in `uses.design`; hosts find it in the `catalogs` folder beside the example folders.
- **Work done in expressions alone.** The flood fill is an `each` step that repeats until nothing changes, marking whole runs of the colour down each column and then along each row; drawing a line, undo snapshots and writing the SVG are expressions too. No code module, and so no grant for one.
- **A capability given by use,** `core:files` `save` under `files.save`, with the person choosing the name in the host's own sheet.
- **Confirmation** on clearing a layer, removing a layer and starting a new picture, put to the person at the button that was pressed.
- **View state** for the size of a new picture and the new name of a layer.
- **An agent surface** with nineteen tools that take squares by column and row, colours by name and layers by name or id, and refuse in words, such as "x runs from 0 to 15."

## Notes

- The definition is about 80 KB, among the largest of the examples. It holds twenty-five actions, nineteen of them offered to an agent with a description for every input and a message for every refusal, and the long expressions of the fill, the line and the drawing of the scene. Written without indentation it is about 49 KB. The opening drawing costs nothing in size: each layer is a text of 256 characters, one for each square, whether it is painted or empty.
- The hex codes of the palette are repeated in the definition, because expressions cannot read a token's value and the saved SVG needs them; they must be kept in step with the design system.
- The only capability operation, `files.save`, is answered by the person in the host's sheet, so `sample-data.json` is empty.
- It opens at 16 by 16 so that a square can be hit with a finger: across a phone's width a square is about 22 pixels, and across half of a window of 900 pixels about 25. The squares of a picture of 32 by 32 are half that size.
