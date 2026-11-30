# Slide

> "Make me the sliding tile puzzle: tiles in a frame with one gap, three by three or four by four, and count my moves."

## What it does

The traditional sliding puzzle. Square tiles sit in a frame with one gap; a tile in the gap's row or column slides toward it, and every tile between slides with it. Put the tiles back in order, 1 first and the gap last, in as few moves as you can.

- **Playing:** press a tile, or use the arrow keys on the board. An arrow points the way a tile goes: the left arrow slides the tile right of the gap into it. A press on a tile out of line with the gap moves nothing, and the line under the board says why.
- **The tiles** run in one sweep of color from the top left corner to the bottom right, so the order shows in the colors as well as the numbers. When the puzzle is solved, one picture of the whole board fades in over the tiles: the same sweep as a single surface, its corners following the frame's, with a quiet check mark that settles a moment later. New game becomes the main button, and the line under the board says how many moves it took.
- **New game** deals another board of the same size; the size, three by three or four by four, deals one of the new size. A deal is the solved board mixed by random legal moves, so every game can be solved.
- **Moves** are counted one per tile slid, so a slide of three tiles at once is three moves. The fewest moves for each size are kept, and so is the game in play, between visits.

Nothing else is on the screen: the count of moves, the best for the size, the board, and one quiet line under it.

For a person who cannot see the board, the canvas describes it and says each change politely: "Tile 7 moved left. 12 moves. The gap is in row 2, column 3." followed by the board row by row, and at the end that it is solved and how it compares with the best.

An agent gets two tools: `slide` takes a tile's number, and `newGame` takes a size and, if it likes, a seed. The same seed and size always deal the same game, so a game can be dealt again or shared by its number.

## What it asks for

Nothing.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/slide/slide.oad.json
```

Open the address it prints.

## What it exercises

- **Motion on a canvas.** The board is a `core:canvas` with `"motion": "standard"`. Each tile is a `group` with an `id` (`tile7`), so when a move changes the state the host glides it to its new place; tiles that slide together glide together. A deal glides at the slower `slow` pace, set on each tile's own `motion`. Nothing fires on a timer: the only rule deals the first game when the app is set up.
- **Groups.** The whole scene is one `group` at scale 1, so that both axes count in widths, and each tile is a group scaled to one cell, holding its face, its share of the sweep and its number. Over the tiles lies one more group, `whole`: the sweep drawn once across the board, see-through while the game is played and solid once it is solved, its `opacity` fading in at the `slow` pace. As one shape it has no seams, and its corners are rounded to share the frame's center, at an even margin all round. A group drawn fully transparent is not under the pointer, so it never takes a press meant for a tile.
- **A gradient that runs across many shapes.** Each tile has a plain `accent` face and over it a linear gradient of `category7` at 45 degrees whose opacity runs from where the tile's home sits on the board's diagonal to two cells further on. Side by side in order, the overlays join into one sweep from teal to violet. Both colors are design tokens, so the sweep follows light and dark.
- **A shadow** on the tiles, the one kind of thing a person picks up, left off once the puzzle is solved, so none shows past the picture that covers them.
- **Pointer and key events.** `pointer` runs the internal action `pressBoard`, which reads the tile from the shape's `id`; `key` runs `pressKey` for the four arrows, and a held key moves one tile, not one for every repeat.
- **The canvas's `summary`** as the board in words, which the host reads politely as it changes.
- **A choice and a button in the canvas's `actions` slot**, so the size and New game stand in the card's own header.
- **Work done in steps alone.** A deal is an `each` step that walks the gap from the solved board, drawing each move from a small generator kept in the state (`luck`, multiplied by 48271 modulo 2147483647), until the board is mixed enough. No code module, and so no grant for one.
- **An agent surface** with `slide` and `newGame`, whose refusals say what to change, such as "There is no tile 16: the tiles are 1 to 15."

## Notes

- A deal mixes `mix`, an entry nothing on the screen reads, and writes the board once at the end. The board itself is read by the scene, which is worked out again whenever the board changes, and mixing it in place would work the scene out at every one of the up to 1000 moves of a deal.
- Three by three is mixed by at least 120 random moves and four by four by at least 400, and further until the tiles' distances from home, in rows and columns, add up to at least 12 and 30. Dealt this way a three by three board is about 20 moves from solved by the shortest way.
- The canvas cannot cut a drawing to the shape of a tile, so the tiles carry numbers and a sweep of color rather than the pieces of a picture.
