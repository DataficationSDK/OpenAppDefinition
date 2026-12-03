# Example apps

Each folder holds one app: its definition (`<name>.oad.json`), the sample data the reference hosts answer its capabilities from (`sample-data.json`) and a README that says what it does, what it asks for and what of the format it exercises. Every app with a visual surface is also in the web playground. `catalogs/` holds the catalogs and the design system some of them use, and `test/` drives each app end to end. [`FRICTION.md`](FRICTION.md) lists what writing them found missing or awkward.

| App | What it shows |
| --- | --- |
| [`component-gallery`](component-gallery) | Every built-in control, page by page: words and figures, inputs, forms, lists and tables, charts, layout and a canvas. |
| [`stackfall`](stackfall) | A falling-blocks game on a canvas: symbols, groups, motion paced by one rule, and keys and touch buttons. |
| [`table-for-two`](table-for-two) | A booking card for a restaurant with a photo across the top, carried inside the app's own file. |
| [`front-desk`](front-desk) | A visitor sign-in book, one document in English, Arabic and Japanese: its own table of texts, plural forms, right to left in Arabic. |
| [`purchase-approval`](purchase-approval) | A flow with approvals: requests over the limit go to the manager, then finance, with roles, shared state and a timed escalation. |
| [`orrery`](orrery) | The Solar System in motion: groups turned by a rule each second, gradients, and planets picked by pointer or keys. |
| [`support-dashboard`](support-dashboard) | Sections, figures in the title band, a searchable table whose tickets open beside it, and a chart by priority. |
| [`five-in-a-row`](five-in-a-row) | Five in a row against a computer whose move is code in a sandbox. |
| [`trip-planner`](trip-planner) | One app inside another: costs, dates and things to do for a trip, with Trip savings included as a part. |
| [`rosette`](rosette) | A pattern studio: sliders and a palette place one petal, drawn once as a symbol, in turned rings. |
| [`word-game`](word-game) | A game drawn on a canvas, with a timer, pointer and key events, and a word list run as code in a sandbox. |
| [`grid-sketch`](grid-sketch) | A pixel editor on a canvas: tools, layers, undo, a design system of its own and pictures saved as files. |
| [`slide`](slide) | The sliding tile puzzle on a canvas: tiles that glide by their ids, and each move in words. |
| [`site-inspection`](site-inspection) | A checklist that works with no signal: photos, files, location, and reports sent once there is a connection. |
| [`expense-agent`](expense-agent) | Built for an agent: typed tools, policy checks and a confirmation, with a small screen of what was filed and paid. |
| [`trip-savings`](trip-savings) | Money arriving in savings accounts toward a goal and a date, with progress, a weekly amount and milestones. |
| [`book-club`](book-club) | One app inside another on the core catalog alone: a reading list whose finished books drive the Goal card it includes, and one file that carries both. |
| [`goal`](goal) | A card made to be included: a count toward a goal, inputs an app can drive, a goal of its own and a value it gives back. |
| [`support-dashboard-premium`](support-dashboard-premium) | A chart from a vendor's catalog with a fallback: a host that cannot draw it shows the core chart. |

The photo in `table-for-two` is a picture of spaghetti alla carbonara by Mattes Boch, taken from Wikimedia Commons and released into the public domain by its author.
