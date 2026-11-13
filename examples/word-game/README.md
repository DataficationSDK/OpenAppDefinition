# Word Builder

> "Make a quick word game for my kids' car rides."

## What it does

Each round deals the letters of a hidden six-letter word in random order. Players find as many words as they can in those letters before a 90-second clock runs out (the length is adjustable), by tapping letter tiles, typing, or saying words out loud. Longer words score more and the hidden word earns a bonus. Hints cost a point. At the end of the round the game lists the words that were missed and keeps the best score on the device.

## What it exercises

- **A canvas with a scene derived from state.** `scene` is a derived `core:Shape[]`: timer bar, score, the word being built, the message, a row of tiles and three drawn buttons, plus an overlay when not playing.
- **Pointer and key events.** `pointer` and `key` run the internal actions `tapBoard` and `pressKey`, which dispatch to picking a tile, removing a letter, trying the word, shuffling, starting and resuming.
- **A timer driven by an `every` rule.** `tick` runs every second while the `game` flow is in `playing`; `tenSecondWarning` is edge-triggered.
- **A singleton flow** for the game's phases: `ready`, `playing`, `paused`, `roundOver`.
- **`random()` in steps** to choose the hidden word, deal the tiles and shuffle them.
- **One code module with its grant.** `findWords` scans a built-in list of about 1,400 words for every word the round's letters can make. Expressions could check one guess against a short list, but the same letter-counting scan written as a `filter` over this list measures about 150,000 cost units with the reference evaluator, over the fixed budget of 100,000, and the list would have to live in app state. Everything else, including scoring and shuffling, is expressions.
- **A voice surface** for the car: start, guess, hint, read the letters, shuffle, progress, pause, resume and stop.

## Notes

- The validator warns that `tick` has no background grant. That is deliberate: the clock should stop when nobody is looking at the game.
- The reference validator also reports `egress.ungranted` on the canvas `scene` prop, although no shape loads anything from the network. This is a disagreement between the validation chapter and core section 6.3; see the friction log. The app does not request network access to silence it.
- The app calls no capability operations, so `sample-data.json` is empty.
