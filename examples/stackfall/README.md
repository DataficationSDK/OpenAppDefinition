# Stackfall

A falling-blocks game drawn on a canvas. Pieces fall into a well nine cells wide and seventeen deep; turn and slide them so that they fill rows. A full row clears, and a star in a cleared row also clears its column above it. The pace rises every eight rows, and the game ends when a new piece has no room to come in.

## What it does

- **The pieces.** Eight, with one, two, three or five blocks, each in a color of its own:
  - the **star**, a single gold block, fills any one-cell hole and carries the game's own rule;
  - the **pair** fills a gap two wide, or a shaft one wide and two deep;
  - the **rod** lies flat in a gap three wide, or stands in a shaft;
  - the **corner** fills a step, the commonest dent in a stack;
  - the **flag**, a square of four with a tail, sits flat on a level stack or fills a step with its tail;
  - the **cup** fits over a single bump, or lies open for a pair or a star to finish;
  - the **hook** runs along a wall or over a three-step;
  - the **pole** clears up to five rows at once, standing in a shaft.

  The small pieces make sure a row can always be finished with patience: any gap takes a star, and any gap of two or more takes pairs and rods. The same piece never comes twice running.
- **The star's rule.** When a row with a star in it clears, everything above the star in its column clears too, and a beam rises from the star. A star buried under a mess is a way out of it.
- **Scoring.** Each piece that clears rows scores every block it takes away (the rows and any star columns), times the number of rows cleared at once, times the stage. One row is 9 points at stage 1; five rows at once with the pole are 225.
- **Pace.** The stage rises every eight rows. A piece falls a row every 0.9 seconds at stage 1, 0.1 seconds faster at each stage, down to 0.2 seconds from stage 8.
- **Help to aim.** A bar in a track under the well marks the columns the falling piece covers. The panel beside the well shows the next piece, the score, the rows, the stage and the best score, which is kept between visits.
- **Start, pause and end.** Before the first game a card shows the eight pieces. While paused and after a game a card says what happened and how to go on.

## How to play

- **Keys,** with the canvas focused: Left and Right arrows slide, Up arrow or X turns a quarter clockwise, Down arrow moves a row down, Space drops the piece, P pauses and carries on, Enter starts a game.
- **Mouse or touch:** the Left, Turn, Right, Down and Drop buttons beside or above the well, and Start, New game, Pause and Carry on at the end of the card's title.
- **Without sight:** the canvas has a summary that is read out when it changes: the score, stage and rows, which piece is falling over which columns and which comes next, and what the last piece cleared, such as "2 rows cleared for 36 points, and the star cleared column 5".

## What it asks for

Nothing. It calls no capability.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/stackfall/stackfall.oad.json
```

Open the address it prints and press Start.

## What it exercises

- **A scene derived from state.** `scene` is a derived `core:Shape[]`: the well with its blocks, the falling piece, the bar under it in its track, the flash of a clear, the panel, and the cards for the start, a pause and the end.
- **Symbols.** A block, its color with a fine edge, is drawn once as the symbol `block`, and the star as `star`; every cell is a `use` of one of them in the piece's color. A block has no shine: no named color of the design is lighter than every block color in both light and dark mode, and a shine in the surface color would darken the top of each block in dark mode.
- **Groups.** The well is a group scaled to one cell, so blocks are placed at their column and row. The falling piece is a group for its row inside it, holding a group for its column and turn.
- **Motion at the pace of the game.** One rule, `fall`, runs every tenth of a second while a game is played, and changes the state only when a step falls due (about once a second at stage 1, five times at the fastest) or a flash is to fade. The piece glides between rows with a linear motion as long as the step, turns and slides with the `quick` motion, and settled blocks glide down when rows under them clear, because each block keeps its own `id`.
- **Shadows.** The falling piece and the cards cast a shadow; nothing else does.
- **A clear that is seen.** A cleared row flashes, a star's column shows a beam, and both fade over the next moment.
- **Keys and buttons on one canvas.** The canvas's `key` event runs the internal `key` action, and the buttons in its `tools` and `actions` slots run the same actions.

## Notes

- `sample-data.json` is empty: the app calls no capability.
