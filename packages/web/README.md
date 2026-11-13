# @openappdefinition/web

The browser side of the OAD reference host. It provides:

- the foundation browser interfaces are built on: an element helper that never inserts markup, design system tokens as CSS custom properties, one static base stylesheet, and a host root that keeps an app's view and the host's own dialogs apart;
- the host's own interface: the permission sheet (an `Approver`), the confirmation dialog for `confirm` actions, and views of an explanation, a resolution report and audit records;
- a `CodeRunner` that runs the sandbox in a Web Worker;
- a build that bundles all of it for browsers, and a gallery that shows it with data from the example apps.

**Drawing an app's own views is not covered by anything described here.** The painter that draws a resolved view tree and the renderers of individual controls live under `src/paint/` and `src/controls/` and are built on this foundation; this document does not describe them.

## Mounting the root and wiring a host

```ts
import { Host } from '@openappdefinition/runtime';
import { createApprover, createConfirm, createHostRoot, createWorkerCodeRunner } from '@openappdefinition/web';

const root = createHostRoot(document.getElementById('app')!, { design, mode: 'auto' });
const approver = createApprover(root, { describeApp: () => ({ name: definition.meta.name, description: definition.meta.description }) });
const codeRunner = createWorkerCodeRunner({ workerUrl: new URL('code-worker.js', import.meta.url) });

const host = new Host({ registry, providers, approver, codeRunner });
const loaded = await host.load(definition, { principal });
if (loaded.ok) {
  const result = await loaded.app.invoke('submitClaim', input, {
    principal,
    surface: 'visual',
    confirm: createConfirm(root, { principal, appName: definition.meta.name }),
  });
}
```

`createHostRoot(container, options)` appends one element to `container`. Inside a shadow root (turn it off with `shadow: false`) it holds the base styles, the active tokens, `root.app` (the region where an app's view is drawn) and `root.layer` (host dialogs). Options:

| Option | Default | Meaning |
| --- | --- | --- |
| `shadow` | `true` | Mount inside a shadow root, so page styles and the host interface cannot affect each other. Without it every selector is still scoped under `.oad-root`. |
| `design` | the default design system | The active design system document. |
| `tokens` | none | Tokens to use as they are, instead of a design system. |
| `mode` | `auto` | A mode name, `light` for the base tokens, or `auto` to follow `prefers-color-scheme` and `prefers-contrast` where the design system offers `dark` or `highContrast`. |
| `dialogs` | `modal` | `contained` draws dialogs inside the root only and leaves the rest of the page usable; it exists for previews such as the gallery and is not a security boundary. |
| `nonce` | none | Nonce for the `<style>` fallback where constructable stylesheets are missing. |

`createApprover(root, options)` returns an `Approver` whose `decide` shows the permission sheet and resolves with decisions keyed by part path and request name joined with dots. `describeApp(appRef)` supplies the app's own name and description; `activationDelayMs` (default 500) is how long the approving button ignores activation after the sheet appears. `dispose()` declines everything open or queued.

`createConfirm(root, options)` returns the function the runtime takes as `InvokeContext.confirm`. The runtime's prompt does not say who is invoking, so create one per invocation context with `principal` set.

`createWorkerCodeRunner(options)` returns a `CodeRunner`. By default it starts a module worker from `code-worker.js` beside the page, which loads `quickjs.wasm` beside itself. `createWorker` replaces the worker factory (anything with `postMessage`, `onmessage`, `onerror` and `terminate`), `graceMs` (default 1000) is the time allowed beyond a run's limit, `startTimeoutMs` (default 30000) the longest wait for a new worker, and `maxLimits` caps the limits a module may ask for.

`explanationView(explanation)`, `reportView(report)` and `auditView(records, { why })` take plain data and return an element, so the data may come from the same page or from a host process. Pass `document` in their options when there is no global document.

## The permission sheet

For each request the sheet shows, as facts the host knows: what it gives access to (the capability's contract and each scope's description and sensitivity from its catalog), the limits (the `where` condition in words through the inspect package, the rate and the requested duration), whether the app opens without it, which provider serves it and that provider's pricing with a link to its terms, and which included part asked. A code request says the app wants to run its own code in a sandbox with no network or file access and a time limit.

What the app says about itself is kept apart. The app's name, its description and each request's reason are written by its author and may be misleading, so they appear only inside a block labelled as the app's own words, in quotation marks, in italics, with direction isolated. They never appear in a heading, a button, a label of the host's or the status line. Identifiers chosen by the app (request names, capability aliases, part names) are shown as code.

Decisions:

- Low and medium sensitivity requests start allowed and can be declined one by one. A request of high sensitivity (or unknown sensitivity), or one served by a provider that is paid, metered or whose pricing is not recognised, starts with no choice made; the sheet is not accepted until each such request has its own explicit choice, and pressing the approving button moves focus to the first one still open.
- Where a request has several scopes, any can be left out; leaving out all of them declines it. A shorter duration can be chosen from a fixed list, filtered to durations that are certainly shorter. Every decision is checked with `isNarrowing`, which uses the grants package's `durationNoLonger` and `rateNoLooser`, and a decision that fails the check is a decline.
- Declining a request the app needs shows a warning on that request and in the status line, and the approving button reads "Continue, the app will not open".
- Closing the sheet, Escape, the browser closing the dialog, disposing the approver or the root, a malformed request, two requests with the same key, and any error all decline. An agent is never offered approval of a code request. A second `decide` while one is open waits its turn.
- The sheet is a modal dialog labelled by its heading. Focus moves to the heading when it opens, never to the approving button, stays inside while it is open, and returns to where it was afterwards. The app region is `inert` meanwhile.

## Security rules this package holds itself to

- **No markup from strings.** Everything is built with `elements(document).h`, which creates elements from a fixed list, sets attributes from a fixed list (no `on*`, no `style`, no `href` or `src` except as below) and turns every string into a text node. Nothing in the package uses `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, inline event handler attributes, `eval` or `new Function`; `test/source.test.ts` scans the source for them.
- **Addresses go through one filter.** `safeUrl(value, schemes)` accepts only absolute addresses whose scheme the caller lists (`http`, `https`, `mailto`, `tel`, `blob`, and for images base64 `data:` of raster types), and refuses credentials in the address, control and invisible characters and everything else. Links open in a new browsing context with `rel="noopener noreferrer"` and show their host.
- **Tokens cannot inject CSS.** `applyTokens` validates every value (colours `#rrggbb` or `#rrggbbaa`, finite non-negative numbers, weights 1 to 1000, a generic family or a plain name written as a quoted CSS string) and sets each as a custom property through `style.setProperty`; nothing is skipped silently. Inline styles through the helper are limited to an allowlist of properties and values that cannot fetch anything.
- **Untrusted text is cleaned for display.** Direction overrides and invisible characters are removed, controls become spaces and lengths are capped.
- **Host dialogs cannot be covered by the app.** The app region is its own stacking context with `contain: layout paint`, the dialog layer sits after it, modal dialogs use the browser's top layer, and the app region is inert while a dialog is open. Code that draws in the app region must not open top-layer elements (`showModal`, popovers, fullscreen), since those could stack above a host dialog.
- **Approving needs a deliberate press.** Approving buttons ignore activation for `ACTIVATION_DELAY_MS` (500 ms) after a dialog appears, so a click or key press aimed at what was there before cannot approve. Confirmation dialogs start with focus on the declining button.

## Build

```
node scripts/build.ts
```

writes to `dist/` (which git ignores), with sourcemaps:

| File | What it is |
| --- | --- |
| `host.js` | ES module of everything `src/index.ts` exports, with the workspace packages it needs. |
| `code-worker.js` | The code worker, with the sandbox. |
| `quickjs.wasm` | The sandbox's engine binary, loaded by the worker. |
| `gallery.html`, `gallery.css`, `gallery.js` | The gallery. `gallery.js` imports `host.js`. |
| `build-report.txt`, `meta.json` | Sizes, what each bundle needs from a Content Security Policy, and esbuild's metafiles. |

The build fails if a Node built-in module would end up in a browser bundle.

What the bundles need from a Content Security Policy:

- `host.js` compiles no code from strings and needs nothing beyond `script-src` for its own origin. Constructable stylesheets and `style.setProperty` are not restricted by `style-src`; the `<style>` fallback needs a nonce (the `nonce` option) or `'unsafe-inline'`.
- `code-worker.js` compiles the engine with `WebAssembly.compile`, so it needs `'wasm-unsafe-eval'`, plus `worker-src` and `connect-src` for the worker and the binary.
- The gallery also runs `check` from the core package in the page, whose JSON Schema validation (Ajv) compiles validators with `new Function`, so the gallery page needs `'unsafe-eval'`. A host that validates definitions in the page has the same need; one that validates elsewhere does not.

## Gallery and browser check

`dist/gallery.html` shows the permission sheet for every example (loaded with the runtime in the page and stand-in providers), a sheet built from hostile requests, a confirmation dialog, the explanation, report and audit views, and code runs through the worker. `?view=<section>` shows one section with real modal dialogs, `?mode=dark` the dark mode.

```
node scripts/shoot.ts --out <folder> --profile <throwaway folder>
```

serves `dist/`, drives headless Chrome over the DevTools protocol on a pipe, takes screenshots of each section in both modes and at 320 CSS pixels wide, and checks in the real browser that each dialog is modal and labelled, the app region is inert, focus starts away from the approving button and stays inside the sheet under Tab, Escape closes it, no unsafe element or address appears, the page does not scroll sideways at 320 pixels, and the worker returns its results. It does not use `--virtual-time-budget`, because virtual time runs the page's timers ahead of the worker, which works in real time.

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. The tests use `happy-dom` for the DOM and run the real sandbox through the worker entry module with a stand-in for the worker boundary.

## Known limits

- `contained` dialogs are for previews: they do not make the rest of the page inert.
- The sheet does not offer lowering a rate or adding a condition; a person can decline, leave scopes out or shorten the duration.
- Scope descriptions and contract names come from catalogs in the host's registry and are shown as facts; a host that loads catalogs it does not trust should check them first.
- Runs share one worker and are sent to it one at a time. A run that outlives its time limit plus the grace period costs a new worker.
- Text is English only.
- happy-dom does not implement the browser's top layer or `inert`; those are checked in Chrome by `scripts/shoot.ts`, not by the unit tests.
