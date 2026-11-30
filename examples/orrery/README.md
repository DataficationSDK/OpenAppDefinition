# Orrery

> "Make a little moving model of the Solar System, where I can speed time up and tap a planet to learn about it."

## What it does

An orrery is the old word for a mechanical model of the planets. This one is drawn on a canvas: the Sun glows in the middle and the eight planets go round it, each at its true pace against the others. While the Earth goes round once, Mercury goes round a little more than four times and Neptune hardly moves. The orbits and the planets are not drawn to scale, so that all eight fit a phone, and a line under the model says so.

The model opens on today, playing at 7 days a second. It is as wide as the card, and at 1280 by 800 the whole model, the date it shows and every control are in view. The date stands in the model's top right corner, its clock. Pause and play are in the model's head, with Today, which sets the planets back to roughly where they are on the day the app is opened. Under the model, a slider sets the speed from 1 to 30 days a second (at 30, a year passes in about 12 seconds), and under those settings stands how many days the date is from today.

Pressing a planet, or its orbit, rings it, writes its name in the model's top left corner and opens a small card under the model with its name, its place from the Sun, the length of its year and of its day, its width, its moons and one line that makes it memorable. The arrow keys go from planet to planet while the model has the focus, Space plays and pauses, and Escape closes the card. A list beside the speed names every planet, for a person who would rather choose one by name or cannot see the canvas.

## What it asks for

Nothing. It calls no capability, so its `sample-data.json` is empty, and its timer runs only while the app is open (`"foreground": true`).

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/orrery/orrery.oad.json
```

Open the address it prints.

## What it exercises

- **Motion at the pace of the scene.** One rule, `step`, fires about once a second while the model plays and moves the model's day on by the time that passed at the chosen speed, counting time, not firings. The canvas glides each planet the rest of the way with `{ "over": "PT1.2S", "ease": "linear" }`: a glide a little longer than the rule's second, so that a step that arrives late takes over from where the planet is drawn instead of leaving it standing. A step is held to 1.1 seconds of time, so that a long gap (the page in the background, a slow machine) moves the model on by at most one step.
- **Turning instead of placing.** Expressions have no sine or cosine, and none are needed: each planet is a `group` at the Sun, turned by its longitude, with the planet drawn at its orbit's radius. The canvas glides a rotation the shorter way round, so a planet follows its orbit, never a chord across it. That is also why the fastest speed is 30 days a second: Mercury then turns 123 degrees a step, and at most 135 for a late one, under half a circle even with the glide's lag.
- **A canvas wider than tall.** The model is a square scaled to the canvas's height by one `group` without an id, which neither takes a press nor changes which shapes glide; the sky on either side keeps the stars. The speed and the list of planets are the canvas's `tools`, settings drawn in a bar under it.
- **A symbol for every planet.** `planet` is a plain disc in the placement's color, with a clean edge on a light sky and on a dark one alike. Saturn's ring is two halves of an ellipse made of curved paths, one behind the disc and one in front, in groups turned back as far as Saturn's is turned, so the ring keeps its tilt.
- **Gradients for light.** The Sun is a radial gradient that softens at its edge, inside a larger glow that fades to nothing. Each planet sits in a soft halo of its own color, which is also what a press finds.
- **Words that stand clear.** The picked planet's name stands in the top left corner, beside a dot of its color, and the date in the top right corner, where no orbit reaches, so neither ever lies over a planet, Saturn's ring or the Sun, wherever they stand. No star is drawn behind them.
- **Pressing a moving shape.** A pointer finds a shape where the scene puts it, which runs ahead of where a gliding planet is drawn. So each orbit is an `arc` with an id of its own, and a press on a planet where it is drawn lands on its orbit and opens its card.
- **Words for what the canvas shows.** The canvas's `summary` says whether the model plays, at what speed, and which planet is picked, and when it is paused, the date it shows. It does not change as the model moves, so a screen reader is not interrupted every second.
- **Light and dark.** The sky is `surfaceSunken`: in dark mode it is night, and in light mode it is a pale page, like a plate of the Solar System in an atlas. The planets are flat discs of their colors, which read the same on either sky.

## The facts

Every number on a card is rounded and said so that it stays true: a count of moons that grows as new ones are found is said as "over". Days and years are Earth's, and a line under the card says so. A day is from one sunrise to the next, which is why Mercury's (176 days) is twice its year and Venus's (117 days) is shorter than its turn on its axis. Widths are at the equator. The pace of each planet, and where Today puts it, come from each planet's mean longitude at the start of 2000 and its mean motion, as published in the approximate elements of the major planets for the years 1800 to 2050. Today ignores how far each orbit is from a circle, so a planet can be some degrees from where it really is, Mercury the most.

## Notes

- The model's state belongs to each person, so it is where they left it the next time they open the app.
- Today is the person's own date, `env.today`, which is the date in the time zone the host gives the app: the model opens on it and Today sets it back to it, so late in the evening west of Greenwich it is still that evening's date, not the next day's in UTC.
- Each step sends a scene of about 4.7 KB, 41 shapes as written: the glow, the eight orbits, the Sun, eight planet groups inside the group that scales the model, and the date, with the stars placed once as a symbol. A picked planet adds its ring, its dot and its name, a few hundred bytes.
