# Rosette

> "Make me a little studio where I move a few sliders and get a rosette, like the ones on tiles and rose windows."

## What it does

The canvas draws a rosette: one petal shape repeated round a middle, in rings that lie one inside the other, each turned against the one outside it. Three sliders set how many petals a ring has (5 to 24), how many rings there are (1 to 5) and how far each ring is turned (0 to 45 degrees), and a list picks the petal's shape by name: round, rounded, almond, pointed or sharp. A row of color dots picks one of five palettes, each made of the design system's named colors, so the rosette is drawn in the page's light or dark mode. Surprise me goes through six chosen patterns in turn, and Start again goes back to the opening one: twelve almond petals in three rings, turned 15 degrees, in the palette Dusk. The last pattern is kept for the person between visits.

The app is one card: its title, Surprise me and Start again in the canvas's header, the palette above the picture, and the sliders and the petal's shape under it. A person who cannot see the picture hears what is drawn, such as "12 petals in 3 rings, almond, turned 15 degrees, in the palette Dusk", each time it changes.

## What it asks for

Nothing. It calls no capability, so `sample-data.json` is empty.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/rosette/rosette.oad.json
```

Open the address it prints.

## What it exercises

- **A symbol placed in turned groups.** The petal is written once in the canvas's `symbols`, as one closed `path` of two points whose curves carry control points, with a fill that runs from the placement's color to a lighter one and a fine line down its middle. Each ring is a `group` turned by its ring's angle and scaled to its size, and places the petal with a `use` of its own `rotation` and `color`. The middle is a group of a circle with a radial fill and a ring of placed seeds.
- **Motion.** The canvas gives `"motion": { "over": "PT0.6S", "ease": "smooth" }`, and every ring, petal and seed has an `id`, so the host glides what the scene changes: a ring turns to its new angle (the shorter way round), the petals of a ring slide round to their new places when their number changes, and the rings grow or shrink when their number changes. A petal's shape, the colors and the petals and rings that appear or go change at once: the symbols are not matched shape by shape between scenes, and a color is not a number that moves.
- **Gradients and one shadow.** The petals and the middle have gradients of one color each; each ring casts one low shadow, as the rings are the things of one kind that lie on each other.
- **A palette.** A `core:choice` whose options carry a `swatch` is drawn as color dots in the canvas's `tools` slot; the sliders and the list of petal shapes there are drawn in a bar under the picture. The shape is a choice of five named steps, so a person reads, and a screen reader says, the step's word.
- **Words for the picture.** The canvas's `summary` says what is drawn.
- **One action for every setting.** The sliders, the petal's shape and the palette run `design`, which refuses a setting outside their range, so an agent or another surface sets the pattern the same way.

## The size of the scene

Each change sends the whole scene. The largest rosette, 24 petals in 5 rings, is 6 shapes at the top of the scene and 415 drawn in all (each placement of the petal counts once and its two shapes again), with 240 path points, about 13 KB of scene and symbols: a tenth of the 5000 shapes a canvas draws at most. Nothing runs on a clock; the scene changes only when a person changes a setting or presses a button.
