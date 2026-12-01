# Table for two

> "Make me a little card for booking a table at a restaurant, with a photo of the food at the top."

## What it does

One card asks a made-up restaurant, Trattoria Esempio, for a table. A photo of a plate of spaghetti alla carbonara runs across the top, under the restaurant's name, with one line about the place. A person chooses a day (today to 60 days ahead), a time (every half hour from 6:00 to 9:30 PM) and how many people (1 to 6), and presses "Ask for the table". The card then says in one sentence what was asked for, such as "A table for 4 people on Saturday, December 5, 2026, at 8:30 PM." A new request takes the place of the one before, and the last one is kept for the person between visits.

Nothing leaves the app: the request is kept in the app's own state, and no restaurant is told. It is a sample of a card with a picture, not a booking service.

## What it asks for

Nothing. It calls no capability and names no web address, so it opens with no permission question and `sample-data.json` is empty. Showing a picture the app carries is not a request to the web and needs no grant.

## The photo

The photo travels inside the definition: the asset `hero` at the end of the file holds the JPEG (1280 by 720 pixels, 133,557 bytes) as base64 in its `data`, with its digest, its size, a `credit` and the `source` it came from. The image control names it as `"source": "asset:hero"`. The photo is by Mattes Boch, who released it into the public domain; it comes from Wikimedia Commons (https://commons.wikimedia.org/wiki/File:Spaghetti_alla_Carbonara.jpg). A host shows the credit where it tells about the app.

The entry was made with the command line, never by hand:

```sh
node packages/cli/bin/oad.js asset add examples/table-for-two/table-for-two.oad.json hero carbonara-1280.jpg \
  --credit "Photo: Mattes Boch, public domain, via Wikimedia Commons" \
  --source "https://commons.wikimedia.org/wiki/File:Spaghetti_alla_Carbonara.jpg"
```

The digest of the definition leaves `data` out, so the file with the photo inside and the same file without it are one definition with one digest. `oad asset unpack` and `oad asset pack` take the photo out to a folder and put it back.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/table-for-two/table-for-two.oad.json
```

Open the address it prints.

## What it exercises

- **A picture carried in the file.** An `assets` entry with `data`, shown by a `core:image` through `asset:hero` with a real alternative text, with no grant and no request to anything but the host.
- **An app of one view.** One view and no navigation, so a host draws it as one card headed by the view's title, the restaurant's name.
- **A form of three choices.** A `core:dateInput` with `min` and `max` worked out from `env.today`, and two `core:choice` controls, bound to session state; the form's submit runs `askForTable`, which checks the day, the time and the number of people again, so that another surface or an agent is held to the same rules.
- **Words worked out from state.** The confirming sentence is derived: the weekday from `datePart`, the date from `formatDate`, the number of people with `plural`, and the time's label from the list of seatings.
