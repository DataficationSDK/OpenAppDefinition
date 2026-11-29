# Site inspection

> "A checklist for site inspections that works with no signal."

## What it does

An inspector starts an inspection of a site; the device records where they are. They answer each checklist item pass, fail or not applicable, write notes, photograph problems (a photo is required for failures on items that ask for one) and attach permits or drawings. An inspection in progress, with its answers and photos, stays on the device where it is filled in. Finishing turns it into a whole report that waits with the inspector, not on the device: it is filed at once when there is a connection, and otherwise as soon as the connection returns, when the app opens with one, on Send now, and every 15 minutes while it waits, also while the app is closed once that is allowed. Any of the inspector's devices lists the reports waiting and the reports sent. Finishing says whether the report was sent or is waiting, and a report is filed once, even if the record of sending it was lost.

What a person sees, in two sections:

- **Inspections** leads with three figures in its title band (in progress, waiting to send, sent) and whether the device is online. Below them: a card to start an inspection (or to add your details first), the inspections in progress on this device as a table (site, how many items are answered, when it started), the ones waiting to send with a badge for any that failed, and the reports sent from any device with the problems found as a badge. Picking an inspection in progress opens it beside the list, titled by the site, with when it started, the address and the recorded location, the checklist by section, the documents, and the buttons to finish it or discard it (which asks first).
- **Your details**: the inspector's name, company and license number printed on every report.

## What it asks for

One permission: filing new inspection reports, at most 60 a day; the app cannot read, change or delete existing reports. A host with a real report service asks for it when the app first opens; with the sample's reports, kept for this app alone, the reference hosts give it without asking, and the same holds for the location the sample gives.

On a host that reads the device's location, it is asked the first time an inspection is started, in a small prompt beside the Start button. Declined, it is not tried when an inspection starts: the start form asks for the site's address instead, and you turn the location on in App info. Taking a photo is the person's own act and asks nothing.

Sending waiting reports while the app is closed is optional. It is asked of you when something you do first needs it: finishing an inspection whose report could not be sent, when the app asks to be woken in 15 minutes to try again. Finish waits for your answer and then goes on. Allowed, the app wakes every 15 minutes while a report waits, also when it is closed, until the report is sent; declined, no wake is set and you are not asked again; closed without an answer, no wake is set this time and you are asked again the next time a report is left waiting. The retry every 15 minutes while the app is open needs no permission and asks nobody. Until you allow it, a waiting report is sent only while the app is open, and the page lists it as waiting; turned on in App info, it takes effect at the next retry.

On a host that several people share, the owner answers this permission when the app first opens. Each wake belongs to the person whose Finish asked for it, so with nobody present it sends that person's waiting reports, not the owner's.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/site-inspection/site-inspection.oad.json
```

Open the address it prints, allow filing reports, add your details and start an inspection. Add `--offline` to start with no connection and see a finished report wait, or `--without camera` to attach photos from files instead.

## What it exercises

- **Device-scoped state:** `inspections`, `answers` and `currentId` hold the inspections in progress and stay on the device where they are filled in.
- **User-scoped state with conflict policies:** `profile` (`lastWrite`), and `queued` and `sent` (`merge` by `id`). `queued` holds each finished inspection's whole report, so the retry, sending in the background and any device of the inspector find it. `reportsFiled` is `shared` with `reject`, so a count written from a value that changed meanwhile is refused rather than giving a number twice; the report then stays waiting and is sent again.
- **Capturing photos and files:** `camera.capturePhoto` (interactive) when the camera capability is present, `core:fileInput` with `capture: camera` when it is not, and `core:fileInput` for documents.
- **Location:** `location.current` with precise positions, recorded when an inspection starts and on request.
- **Queued submission when `env.online` returns:** `sendWhenOnline` is a `becomes: env.online` rule with `initial: true`, so it also fires when the app opens with a connection; `retryWaiting` is an `every` rule with `foreground: true`, so it needs no permission and runs only while the app is open. While it is closed, a wake does the retry: `wakeForWaiting` calls `scheduler.wakeAt` with a key per person, so each person has one wake at a time, and `sendOnWake` sends on the wake, which asks for the next one while anything still waits. A session entry set by a `lifecycle: open` rule lets a wake that comes while the app is open leave the sending to the retry and only ask for the next wake, so a report that waits always has a wake ahead of it; failures stay queued with their error and attempt count.
- **An effect done once:** `fileReport` calls `reports.create` with `once` keyed to the inspection, so a retry after a lost write repeats the recorded filing instead of filing the report again.
- **Asking about a permission:** the start form makes the address required, and `startInspection` refuses to start without one, when `grants.siteLocation.declined` is true or the device cannot record a location.
- **Optional capabilities:** `location`, `camera` and `scheduler` are all `required: false`. Without location the address becomes required; without a camera the photo button becomes a file picker ("Attach photos"); without the scheduler, sending waits until the app is open.

The checklist is the same on every inspection; it is part of the definition and cannot be edited from the app.

## Notes

- `sample-data.json` gives the reports service as a collection that starts empty (`$records`), a precise position and one captured photo. The host's records provider keeps each filed report under an id of its own. The app numbers the reports filed from it 1, 2, 3 and on, counted in `reportsFiled`, which every person of the app shares, so a number is never given twice; the Sent list shows that number, short enough to read aloud. `scheduler` has no sample: the host's own scheduler keeps the wakes and delivers them.
