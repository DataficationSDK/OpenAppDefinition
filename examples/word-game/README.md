# Word builder

> "Make a quick word game for my kids' car rides."

## What it does

Each round deals the letters of a hidden six-letter word in random order. Players find as many words as they can in those letters before a 90-second clock runs out (the length is adjustable), by tapping letter tiles, typing, or saying words out loud. Longer words score more and the hidden word earns a bonus. Hints cost a point. At the end of the round the game lists the words that were missed and keeps the best score on the device.

The page, titled "Play", leads with the score, the words found and the best score on this device in its title band. Below them is the board, drawn on a canvas: while a round is played it shows the clock, the score, the word being built, the tiles and three drawn buttons; before a round, while paused and after it, it shows only a short screen with what to do next, so no text of the board shows through. Under the board are the field for typing a word, the buttons, the words found, the words missed once the round is over, and the round length.

## What it asks for

One permission: running its own word-list code in a sandbox, with no network or file access, at most 120 times an hour. The code can reach nothing, so the host gives it without asking; App info lists it, and it can be turned off there. Nothing is asked, then or later.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/word-game/word-game.oad.json
```

Open the address it prints and allow the word-list code. The reference host serves no voice surface, so words are tapped or typed there.

## What it exercises

- **A canvas with a scene derived from state.** `scene` is a derived `core:Shape[]`: timer bar, score, the word being built, the message, a row of tiles and three drawn buttons, or, when no round is being played, only an opaque start, pause or end screen.
- **Pointer and key events.** `pointer` and `key` run the internal actions `tapBoard` and `pressKey`, which dispatch to picking a tile, removing a letter, trying the word, shuffling, starting and resuming.
- **A timer driven by an `every` rule.** `tick` runs every second while the `game` flow is in `playing`, and says `"foreground": true`: the clock runs only while someone has the game open. `tenSecondWarning` is edge-triggered.
- **A singleton flow** for the game's phases: `ready`, `playing`, `paused`, `roundOver`.
- **`random()` in steps** to choose the hidden word, deal the tiles and shuffle them.
- **One code module with its grant.** `findWords` scans a built-in list of about 1,400 words for every word the round's letters can make. Expressions could check one guess against a short list, but the same letter-counting scan written as a `filter` over this list measures about 150,000 cost units with the reference evaluator, over the fixed budget of 100,000, and the list would have to live in app state. Everything else, including scoring and shuffling, is expressions.
- **A voice surface** for the car: start, guess, hint, read the letters, shuffle, progress, pause, resume and stop.

## Notes

- The app calls no capability operations, so `sample-data.json` is empty.
