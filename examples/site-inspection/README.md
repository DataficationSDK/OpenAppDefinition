# Site Inspection

> "A checklist for site inspections that works with no signal."

## What it does

An inspector starts an inspection of a site; the device records where they are. They answer each checklist item pass, fail or not applicable, write notes, photograph problems (a photo is required for failures on items that ask for one) and attach permits or drawings. Finishing files the report at once when there is a connection; otherwise it waits on the device and is sent as soon as the connection returns, with a retry every 15 minutes, even if the app is closed. Reports sent from any of the inspector's devices are listed together. The checklist itself can be extended, and edits are shared across the inspector's devices.

## What it exercises

- **Device-scoped state:** `inspections`, `answers` and `currentId` stay on the device, because their photo handles are only meaningful there.
- **User-scoped state with conflict policies:** `profile` (`lastWrite`), `sent` (`merge` by `id`) and `checklist` (`reject`, so an edit based on an old checklist is refused rather than overwriting a newer one).
- **Capturing photos and files:** `camera.capturePhoto` (interactive) when the camera capability is present, `core:fileInput` with `capture: camera` when it is not, and `core:fileInput` for documents.
- **Location:** `location.current` with precise positions, recorded when an inspection starts and on request.
- **Queued submission when `env.online` returns:** `sendWhenOnline` is a `becomes: env.online` rule; `retryWaiting` is an `every` rule backed by a background grant; failures stay queued with their error and attempt count.
- **Optional capabilities:** `location`, `camera` and `scheduler` are all `required: false`. Without location the address becomes required; without a camera the photo button becomes a file picker; without the scheduler, sending waits until the app is open.

## Notes

- The reference validator reports `egress.ungranted` on the photo thumbnails' `source`, although they show host file references, which core section 6.3 says are not egress. See the friction log; the app does not request network access to silence it.
- `sample-data.json` gives a filed report, a precise position and one captured photo.
