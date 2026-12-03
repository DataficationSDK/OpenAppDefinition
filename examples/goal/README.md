# Goal

> "Make me a little card that counts toward a goal, one I can put into my other apps."

## What it does

One card: a count toward a goal. A bar shows how far along it is ("3 of 8 books"), a line says how many are still to go, or "Goal reached." once the count gets there, and a number field sets the goal, the number to reach. On its own it starts at 0 of 8 and the person steps the count with the two buttons beside the field, one more or one less; the count never goes below zero, and the goal is at least 1. The count and the goal are kept between visits, one for everyone who uses the card.

The card is written to be included in other apps. An app that includes it gives it three things: the count, a label for its title and a unit for what is counted. Once the count comes from that app, the two buttons are gone, because the count is not the card's own any more. The goal stays the card's own: the person sets it in the card, inside the other app too. The card gives one value back, whether the goal is reached, which the app that includes it can read. [`book-club`](../book-club) includes it this way.

## What it asks for

Nothing. It calls no capability and names no web address, so `sample-data.json` is empty and the card opens with no permission question. What it keeps is its own state.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/goal/goal.oad.json
```

Open the address it prints.

## What it exercises

- **Exported inputs:** `exports.inputs` maps `count` to `state.given`, `label` to `state.label` and `unit` to `state.unit`. An input is a stored state entry that the including app drives; inside the card it is read-only while driven.
- **A count of its own until one is given:** `state.given` is `integer?` and starts empty, and the count shown is `default(state.given, state.own)`. The buttons are drawn `when` `state.given == null`, and the action `step` refuses with words of its own when a count is given. Opened alone, nothing drives `given`, so the card keeps its own count.
- **State that stays the card's own:** `goal` is not an input, so no app can set it; the person sets it in the card through `setGoal`.
- **Exported state:** `exports.state` lists `reached`, a derived value, the one thing the card gives back.
- **Exported view:** `exports.views` lists `card`, the card's only view, so the app that includes it draws the same card.
- **One card, no sections:** a single view and no navigation, so a host draws it as a card.
