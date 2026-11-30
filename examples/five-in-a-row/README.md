# Five in a row

> "The old game of five in a row against the computer: a board, stones that look like stones, and a computer that plays well enough to beat me sometimes."

## What it does

Two sides take turns placing a stone where the lines of an 11 by 11 board cross; the first with an unbroken line of five, across, down or diagonally, wins. You play black, the computer white.

- **Playing:** press a crossing and your stone moves there from its place under the board; while the press lasts it stands there, lighter, and follows the finger from crossing to crossing, so a stone goes where the press ends. A moment later the computer answers.
- **The board:** the last stone carries a red dot, and a red line runs through the winning five. Columns are lettered A to K and rows numbered 1 to 11 from the bottom, so every crossing has a name, such as F6.
- **Keyboard:** on the board, the arrow keys move a marker and Enter or Space places the stone. The first key shows the marker in the middle.
- **Around the board:** a line above it says whose turn it is, or how the game ended, beside the games won, lost and drawn. **New game** and **Take back**, an arrow that turns back, are in the card's head: Take back removes your last move and the computer's answer to it, and New game clears the board. Under the board, **Computer moves first** makes the computer open the next game, and the current one when you have not played yet.
- **In words:** each move is said ("Black at F6. The computer is thinking.", "White at F7. Your turn."), and so are the end of the game with the games won, lost and drawn, a press on a taken crossing ("F6 is taken. Your turn.") and, as the marker moves, what is under it ("G7, your black stone."). The line above the board says the same in fewer words, so that it fits one line on a phone.

The games won, lost and drawn are kept between visits, and so is a game left half played.

## What it asks for

Nothing. The computer's player is a code module, which runs in a sandbox with no network and no access to anything, so its permission is given without asking.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/five-in-a-row/five-in-a-row.oad.json
```

Open the address it prints.

## What it exercises

- **A canvas that is the card.** The view's body is the board alone, so the host draws it as the app's card and fits it to the window: at 1280 by 800 the whole board and every button are in view without scrolling. New game and Take back are the canvas's `actions`, in the card's head, and the switch is in its `tools` slot, a setting drawn under the board.
- **A board as a scaled group.** The whole drawing is one `group` scaled to the distance between two crossings, so lines, stones, labels and the words above the board are placed by column and row. The board keeps the same margin round its outer lines on all four sides, so a stone on any edge stands as clear of the board's edge as on any other.
- **Symbols with light and shade.** A black and a white stone are each a symbol drawn once, with a gradient that runs from the light side to the shaded one and, on the black stone, a shine that fades to nothing; every stone is a `use` of one of them with a low shadow.
- **Motion with ids.** The next stone to be played always waits under the board with the id it will keep, so when it is played it glides to its crossing, and a stone taken back glides home. The keyboard marker glides from crossing to crossing.
- **A canvas kept in one mode.** The stones are black and white and the board is wood in a dark page too, so the canvas says `"mode": "light"`; the card, its words and its controls follow the page.
- **A code module** for the computer's move: a pure function from the board to a crossing, which completes its own five, blocks yours, makes or stops a four and an open three, and otherwise builds its own lines. It weighs each of your lines on its own, so a move of yours that makes two threats at once, such as a four and an open three, can beat it, and it would rather build an open three of its own than stop one of yours. Against a stand-in player that takes its own five, blocks every four and most open threes, and otherwise builds on its own stones, it loses about a third of 200 games. On a crowded board of 15 by 15 it answers in well under a millisecond, and in under 20 milliseconds on its first run, against a limit of 100. When it cannot run, the computer plays the free crossing next to the last stone.
- **A rule at the pace of the game.** The computer answers from a rule checked five times a second that acts only on the computer's turn, once 0.4 seconds have passed since your move, so its stone arrives after yours has landed. Each answer changes the state once and sends one scene: about 60 shapes on an empty board and about 360 on a full one, counting the shapes inside each stone.
- **Pointer and key events** handled by internal actions that work out the crossing from where the board was pressed, and **the canvas's `summary`**, which the host reads out politely, for everything a person who cannot see the board needs.

## Notes

- The board has 11 crossings a side so that at a phone's width a crossing is about 27 pixels from the next, enough for a fingertip, and a press is taken by the nearest crossing. There the letters and numbers along the board are drawn about 12 pixels high.
- The game is a public action, `play`, with a column and a row, so an agent or another surface could play too; the app offers no agent surface.
- `sample-data.json` is empty: the app calls no capability.
