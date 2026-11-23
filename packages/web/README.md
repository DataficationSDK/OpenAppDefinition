# @openappdefinition/web

The browser side of the OAD reference host. It provides:

- the foundation browser interfaces are built on: an element helper that never inserts markup, design system tokens as CSS custom properties, one static base stylesheet, and a host root that keeps an app's view and the host's own dialogs apart;
- the painter (`src/paint/`), which draws an app's own views from the presenter's resolved tree, and renderers for the 29 controls of the core catalog (`src/controls/`);
- the host's own interface: the permission sheet (an `Approver`), the confirmation dialog for `confirm` actions, and views of an explanation, a resolution report and audit records;
- a `CodeRunner` that runs the sandbox in a Web Worker;
- a build that bundles all of it for browsers, a gallery that shows the host's interface with data from the example apps, a playground that runs the examples entirely in the browser, and a look page that draws hand-built views of every control with no runtime at all.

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

`createApprover(root, options)` returns an `Approver` whose `decide` shows the permission sheet and resolves with decisions keyed by part path and request name joined with dots. `describeApp(appRef)` supplies the app's own name and description; without it the sheet uses the `meta` the runtime passes in the approver's context; `activationDelayMs` (default 500) is how long the approving button ignores activation after the sheet appears. `dispose()` declines everything open or queued.

`createConfirm(root, options)` returns the function the runtime takes as `InvokeContext.confirm`. The runtime passes who is invoking in the prompt's `principal`; the `principal` option is used only for a prompt that does not carry one. With `signal`, the host can withdraw the question: when the signal aborts, an open or waiting dialog closes as any dismissal does (focus returns where it was) and the answer is `false`; a signal that has already aborted answers `false` without showing anything.

`createWorkerCodeRunner(options)` returns a `CodeRunner`. By default it starts a module worker from `code-worker.js` beside the page, which loads `quickjs.wasm` beside itself. `createWorker` replaces the worker factory (anything with `postMessage`, `onmessage`, `onerror` and `terminate`), `graceMs` (default 1000) is the time allowed beyond a run's limit, `startTimeoutMs` (default 30000) the longest wait for a new worker, and `maxLimits` caps the limits a module may ask for. The worker's entry module is exported as `@openappdefinition/web/worker`: its `serve(scope, load?)` answers the runner's messages on any worker scope, so a host that bundles its own worker (or runs one in another environment) can build it from that module instead of using `code-worker.js`.

`explanationView(explanation)`, `reportView(report)` and `auditView(records, { why })` take plain data and return an element, so the data may come from the same page or from a host process. Pass `document` in their options when there is no global document.

## Drawing an app's views

The presenter (`@openappdefinition/view`) turns a running app's current view into a resolved tree and offers a `ViewSession`. The painter only draws that tree and reports what the person did; it never evaluates anything, never touches the runtime `App`, and works the same with a local session or one connected to a session served from another process.

```ts
import { createSession } from '@openappdefinition/view';
import { createConfirm, createHostRoot, mount, webControls } from '@openappdefinition/web';

const host = new Host({ registry, providers, approver, codeRunner, controls: webControls });
const app = (await host.load(definition, { principal })).app;
await app.open('visual');
const session = createSession(app, { principal, controls: webControls, confirm: createConfirm(root) });
const mounted = mount(session, root, { files, locale: 'en-GB', timeZone: 'Europe/London' });
// later
mounted.dispose();
```

`mount(session, root, options)` draws into `root.app` and returns `{ simplified, dispose() }`, where `simplified` is the list `onSimplified` last received. Options:

| Option | Meaning |
| --- | --- |
| `renderers` | Extra or replacement renderers, by fully qualified control name (`<catalog id>:<name>`). |
| `files` | `FileAccess`: how host-issued file references become addresses the page may load, and how chosen files become references (below). |
| `locale`, `timeZone` | For `Intl` formatting of numbers, money, percentages and dates. Default: the browser's locale and time zone. |
| `currency` | The currency used when a control asks for money without naming one. Default `USD`. |
| `onError` | Called with `{ code, message }` when a request the person made was refused or failed. Default: a dismissible message at the top of the view, shown as text. |
| `onRenderError` | Called once per node whose renderer threw. Default: `console.warn`. |
| `inputDelayMs` | How long a text field waits after the last keystroke before it sends its value. Default 300. |
| `assets` | Where the host serves this package's assets (the `fonts/` folder of the build), as an address on the page's own origin, such as `/oad/`. The typefaces of the default design (Inter and Space Grotesk) are then declared for the document with `font-display: swap`. An address on another origin, with credentials, a query or a fragment, or not http or https, is refused (`assetsBase` returns `undefined`) and nothing is loaded. Without it the families fall back to system fonts. A Content Security Policy needs `font-src 'self'` for them. |
| `onSimplified` | Called with the parts of the view shown in a simpler form (`{ key, label, note }` each, the same facts the host used to print in the view) whenever that list changes, and with an empty list once there are none. The painter says nothing about them inside the app's view; the host shows them in its own interface. |

`webControls(catalogId, contract)` answers `full` for the core controls this package draws and `none` for everything else. Pass it as the runtime's `HostConfig.controls` and the presenter's `controls`, so a control of another catalog falls back to the node's `fallback`, the contract's `degradeTo` or a placeholder, as core.md section 14 describes.

What the painter does:

- **Reconciles.** Every node is drawn once per `key` and updated in place for each new tree. A container's elements are moved only when the order changed, and focus, the caret and the selection of a text field are put back if a move disturbed them. Scroll positions are kept because nothing is rebuilt. A node whose control changes is drawn anew.
- **Sends only what the tree offers.** An event is sent only when the node lists it and is neither hidden nor disabled, a prop only when the node lists it in `writable`, always with the node's own key and the payload its model asks for (a list, table or chart pick is a position). Requests are not blocked while one is pending; the control shows `data-oad-pending`. Waiting text input is always sent before any other request of the view.
- **Shows the node's state.** `hidden`, `disabled`, `problems` (under the input, tied to it with `aria-describedby`, shown once the field was touched, after its form tried to submit, or at once for the author's own `error`), `blocked` remote props (the image's alternative text) and placeholders (a quiet note with the accessible label). Nodes that are `replaced` or `degraded` are not described inside the app's view: they are handed to the mounter through `onSimplified` and `simplified`.
- **Keeps host words out of the app's content.** Help for a control, such as how the keys of a chart work, is given to assistive technology with `aria-describedby` and shown only while the control has keyboard focus.
- **Title and way back.** The view's title is the page's `h1`; a back button appears when `canGoBack` is true. When the view changes and focus was in it, focus moves to the new title.
- **Design.** The tree's tokens are applied to the drawing's own element with `applyTokens`, so the app's design system styles the app and the host's dialogs keep the host's. When the root's mode changes (`root.setMode`, or the person's colour scheme under `auto`), the painter asks the session for the same mode.
- **Contains failures.** A renderer that throws is drawn as a placeholder for that node only and reported once. A node of the wrong shape, a repeated key or nesting deeper than 200 levels is drawn as a placeholder. A refused request is shown as text.
- **Never uses the top layer.** A `dialog` control is drawn in a layer inside the app region; while it is open the rest of the view is `inert` and focus stays inside it. Nothing in the app region calls `showModal`, opens a popover or goes fullscreen, so nothing the app draws can cover a host dialog.

### Fields being typed in

A text or number field sends its value after a pause in typing (`inputDelayMs`), and at once on blur, on Enter, and before any other request of the view, so the last value is never lost. While one value of a field is on its way, newer typing waits and only the newest is sent once the answer arrives, so a slow link sees one request per pause, not one per keystroke.

The rule for trees that arrive meanwhile: **while a field has a typed value waiting to be sent, or a sent value not yet answered, the tree's value is not written into it.** A tree that merely echoes an earlier value therefore cannot undo typing. Once every value it sent has been answered, the field shows the tree's value again (with the caret kept at the same distance from the end), so an app that clears or rewrites a field is seen, focused or not. Discrete inputs (toggle, choice, multi-choice, date, file) send at once and, when a request is refused, go back to the tree's value.

### Renderers for controls of other catalogs

A renderer draws one control. It is a function from a `RenderContext` to a `ControlView`:

```ts
import type { ControlRenderer } from '@openappdefinition/web';

const gauge: ControlRenderer = (ctx) => {
  const value = ctx.e.h('span', { class: 'oad-figure' });
  const element = ctx.e.h('div', { attrs: { role: 'meter' } }, value);
  element.addEventListener('click', () => void ctx.event('press', {}));
  return {
    element,
    update(node) {
      value.textContent = ctx.format.number(Number(node.props['value']), 'percent');
    },
    dispose() {},
  };
};
mount(session, root, { renderers: { 'com.example.gauges:gauge': gauge } });
```

`update` is called right after creation and for every tree that holds the node; `dispose` when the node leaves the tree. The context offers the element helper (`e.h`, and `e.s` for SVG), `node()`, `can(event)`, `canWrite(prop)`, `handles(event)`, `event(name, payload)` and `input(prop, value)` (which resolve with the session's answer, or `undefined` when nothing was sent), `pacer(send)` for paced text, `children(container, nodes)` to draw child or slot nodes with the same reconciliation, `ancestor(control)` and `depth(control)`, `format` (Intl number and date formatting), `files`, `colorVar(token)` and `colorValue(token, fallback)` for design colours, `fontFamily(token)`, `icon(name, label)`, `id(prefix)`, `overlays` and `modal(overlay)` for in-region dialogs, `afterPaint(fn)`, `direction()` and `notify(error)`. A renderer must create elements only with the element helper, must not open top-layer elements, and must treat every value in the node as untrusted text. Remember to register a control model in the presenter (`createSession(app, { models })`) when the control's events carry data the presenter holds.

### File access

```ts
const files: FileAccess = {
  url: (uri) => blobUrlFor(store.resolve(uri, app.ref)),   // an address the page may load, or undefined
  add: async (chosen) => chosen.map((f) => store.add(...)),  // references the host issued for chosen files
};
```

An `image` source, or a canvas `image` shape source, that is an `http` or `https` address (the presenter already asked the runtime's egress check) is loaded with `referrerpolicy="no-referrer"`. Anything else is passed to `files.url`, and whatever comes back must pass `safeUrl` (`http`, `https`, `blob` or a base64 raster `data:` address) before it becomes a `src`. A blocked or unresolvable source shows the alternative text. A `fileInput` stores chosen files with `files.add` and sends the references it returns; without `add` it can only remove files. The presenter's `acceptFiles` option decides whether a reference was issued by the host.

### The look

The default look is a calm data workspace: a cool ground behind white surfaces, dark ink, one deep teal accent, pill buttons 44 pixels high, inputs with radius 8, badges as tinted pills, generous radii, and hierarchy made with type (Inter for text, Space Grotesk for headings and figures) and space rather than boxes. What it needs beyond a design system's tokens is derived from them in the base stylesheet through the `--oad-ui-*` custom properties: the ground behind cards from `surfaceSunken` (or `surface` mixed towards `text`), hairlines from `border` or `outline`, the accent tint and the ink on it from `accent`, tone tints and inks from each tone, and shadows, so an app's own design system gets a coherent result.

One rule holds everywhere: nothing bordered sits directly inside something bordered. A `group` of high emphasis is one card on the ground; a group that asks for high emphasis inside such a card (at any depth) or inside an in-app dialog is drawn as a section instead. `groupEmphasis(requested, ancestors)` is the one place that decides it, and the drawn emphasis is the element's `data-emphasis` (with `data-asked="high"` when a card was turned into a section). Tables, lists, charts and drawings have a box of their own on the ground and drop it inside a card or a dialog.

Class names a host may build on: `.oad-surface` (the app's ground, carrying the app's tokens), `.oad-surface-main` (the column the view is drawn in), `.oad-surface-title` (the view's `h1`), `.oad-c-group[data-emphasis]`, `.oad-c-table[data-main]` (a table that is the main content of its view), and the `--oad-ui-*` properties listed at the top of `src/styles.ts`.

### The core controls

| Control | Drawn as |
| --- | --- |
| `stack`, `grid`, `group` | Flex and grid layout with `Spacing` tokens; a grid shows up to its intended column count and fewer when columns would get narrower than 15rem (9rem for figures). In a row, the first piece of content takes the room and what follows keeps its width; fields side by side line up by their labels. A group is a `section` named by its title (headings `h2` to `h4` by nesting): a card for high emphasis, a titled section for medium, plain for low, and never a card inside a card (above). Buttons, badges and links keep their natural width in stretched layouts. |
| `tabs` | The WAI-ARIA tabs pattern with roving focus; arrow keys (mirrored right to left), Home and End move and select. |
| `dialog` | An overlay inside the app region with a focus trap there; Escape dismisses when dismissible. |
| `divider` | A separator, labelled when it has a label. |
| `text`, `heading` | A paragraph by style; headings `h2` to `h4` for levels 1 to 3, since the view's title is the `h1`. |
| `image`, `icon` | See file access; icons are a fixed SVG set of the 47 names the contract lists, drawn from static path data; an unknown name draws nothing and keeps its label. |
| `badge`, `alert` | A badge is a pill 24 high: a tint of its tone with dark ink of the same hue, and a solid fill for `danger`, so tones differ in lightness as well as hue; the tone is given in words as `aria-description`. An alert is a tinted panel with the tone's icon; it is `status`, or `alert` for warning and danger, with a dismiss button only when dismissible. |
| `stat`, `progress` | A stat is a figure over a small muted label with no box of its own; its size follows where it stands (a row of figures reads as one band, a card gives it more room). `Intl` formatting by `format` and `currency` (whole amounts of money without cents); trends as an arrow and in words. A native `progress` element on a quiet track, amounts formatted by `format` and `currency`, and a static stripe when the amount is unknown. |
| `textInput`, `dateInput`, `toggle`, `choice`, `multiChoice`, `slider` | Native fields with a visible label, hint and problems. A choice of up to four options is a radio group, more a drop-down. Date and time values are shown in the person's time zone and sent in UTC. A slider's range carries `min`, `max` and `step`, and a moved value is snapped to a step counted from `min` before it is sent. |
| `numberInput` | A text field with the spinbutton role, so the value can be shown formatted for the locale with a currency symbol or percent sign; arrow keys step; percent values are fractions (25 % is sent as 0.25); typed text is read in the locale. With a `step`, a typed value is rounded to the nearest step counted from `min` (or 0), and arrow keys stop at the last step inside `min` and `max`, because the presenter refuses a value between steps. |
| `fileInput` | A button that opens the system chooser (with the camera or microphone hint, and `accept` turned into the chooser's file types), and the chosen files with a remove button each. The presenter refuses a file of a kind `accept` excludes, and the refusal is shown like any other. |
| `form` | Never a native `form`. Submit and cancel buttons; Enter in a single-line field submits. Pressing submit while the form is not valid shows how many fields need attention and moves focus to the first. |
| `button`, `link` | A native button by emphasis (destructive buttons in the danger colour). A view link sends `activate`; an address link is a real link opened in a new tab with `rel="noopener noreferrer"` and its host (or email address or phone number) shown next to the label. |
| `list` | Rows and order come from `display`. Items can be picked by pointer and keyboard when the author handles `select`. A box with hairline separators on the ground, flush inside a card. |
| `table` | A data grid that stays a real table: one box with a pinned 40 high header of small labels, 48 high rows with hairline separators, hover, and the selection in the accent tint. Sortable headings are buttons inside headers carrying `aria-sort`, with an arrow for the direction. When rows can be picked (the author handles `select`, binds the selection or allows several) the table has the grid role and rows carry `aria-selected`: with single selection the whole row is the target and takes focus (one row at a time; Enter or Space picks it, arrows, Home and End move); with multiple selection a slim column of checkboxes is added and the table is `aria-multiselectable`. Cells by `format`: numbers, money and percentages right-aligned in tabular figures, dates and times compact (`Nov 22`, the year only when it is not this year, the full date in a `time` element's title), booleans as a check mark with the word for assistive technology, long text on at most two lines with the whole text as a title, and `custom` cells drawn by the cell slot. A table that is the main content of its view (not inside a card, a dialog, a list or another table) scrolls inside its own box. One compact paging line under the grid (`1 to 25 of 64`, previous, next). On a narrow screen the grid scrolls sideways inside its box with the first column pinned. An empty table shows the app's `empty` text inside the same box. The caption is the table's label, for assistive technology only. |
| `chart` | SVG for bar, line, area, pie and scatter, with colours from the category tokens, a marker shape per series, quiet gridlines, `Intl` axis labels in tabular figures, a legend for two series or more, a focusable plot whose arrow keys move between values and whose Enter picks, and the data as a table below. How the keys work is read with the plot and shown only while it has keyboard focus. |
| `canvas` | An HTML canvas drawn through its 2D context, keeping `aspect`; pointer events report fractions of the canvas and the topmost named shape, and key events only for listed keys, never Tab; label and summary for assistive technology. |

## The permission sheet

For each request the sheet shows, as facts the host knows: what it gives access to (the capability's contract and each scope's description and sensitivity from its catalog), the limits (the `where` condition in words through the inspect package, the rate and the requested duration), whether the app opens without it, which provider serves it and that provider's pricing with a link to its terms, and which included part asked. A code request says the app wants to run its own code in a sandbox with no network or file access and a time limit.

What the app says about itself is kept apart. The app's name, its description and each request's reason are written by its author and may be misleading, so they appear only inside a block labelled as the app's own words, in quotation marks, in italics, with direction isolated. They never appear in a heading, a button, a label of the host's or the status line. Identifiers chosen by the app (request names, capability aliases, part names) are shown as code.

Decisions:

- Low and medium sensitivity requests start allowed and can be declined one by one. A request of high sensitivity (or unknown sensitivity), one served by a provider that is paid, metered or whose pricing is not recognised, or one the runtime marks `changed: true` (an earlier grant for it was withdrawn because what the app asks for changed), starts with no choice made; the sheet is not accepted until each such request has its own explicit choice, and pressing the approving button moves focus to the first one still open. A changed request carries the badge "Changed since you allowed it" and says inside its card: "You allowed an earlier form of this request. The app now asks for something different, so your earlier answer no longer applies." Any value of `changed` other than `true` is ignored.
- Where a request has several scopes, any can be left out; leaving out all of them declines it. A shorter duration can be chosen from a fixed list, filtered to durations that are certainly shorter. Every decision is checked with `isNarrowing`, which uses the grants package's `durationNoLonger` and `rateNoLooser`, and a decision that fails the check is a decline.
- Declining a request the app needs shows a warning on that request and in the status line, and the approving button reads "Continue, the app will not open".
- Closing the sheet, Escape, the browser closing the dialog, disposing the approver or the root, a malformed request, two requests with the same key, and any error all decline. An agent is never offered approval of a code request. A second `decide` while one is open waits its turn.
- The sheet is a modal dialog labelled by its heading. Focus moves to the heading when it opens, never to the approving button, stays inside while it is open, and returns to where it was afterwards. The app region is `inert` meanwhile.

## Security rules this package holds itself to

- **No markup from strings.** Everything is built with `elements(document).h`, which creates elements from a fixed list, sets attributes from a fixed list (no `on*`, no `style`, no `href` or `src` except as below) and turns every string into a text node. Nothing in the package uses `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, inline event handler attributes, `eval` or `new Function`; `test/source.test.ts` scans the source for them.
- **Addresses go through one filter.** `safeUrl(value, schemes)` accepts only absolute addresses whose scheme the caller lists (`http`, `https`, `mailto`, `tel`, `blob`, and for images base64 `data:` of raster types), and refuses credentials in the address, control and invisible characters and everything else. Links open in a new browsing context with `rel="noopener noreferrer"` and show their host.
- **Fonts come only from the page's own origin.** The typefaces are declared only for an `assets` address on the document's own origin, over http or https, with no credentials, query or fragment, and only after the parsed address passed a strict character check, so nothing reaches outside the `url()`. The base stylesheet itself loads nothing.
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
| `playground.html`, `playground.css`, `playground.js` | The playground. `playground.js` imports `host.js`. |
| `look.html`, `look.css`, `look.js` | The look page (below). `look.js` imports `host.js`. It is built before the gallery and the playground and needs nothing from the runtime. |
| `fonts/` | `InterVariable.woff2` and `SpaceGrotesk-Variable.woff2` with their licences, copied from `assets/fonts/`. A host serves this folder from its own origin and names its parent in the `assets` option. |
| `examples/<name>.json` | For each example with a visual surface: its definition, the registry documents it needs (catalogs, design system, part definitions) and its sample data, read from the repository at build time. |
| `build-report.txt`, `meta.json` | Sizes, what each bundle needs from a Content Security Policy, and esbuild's metafiles. |

The build fails if a Node built-in module would end up in a browser bundle.

What the bundles need from a Content Security Policy:

- `host.js` compiles no code from strings and needs nothing beyond `script-src` for its own origin, and `font-src 'self'` when the `assets` option is given. The font faces are declared in a constructable stylesheet adopted by the document (or through the font loading interface where those are missing), so they need nothing from `style-src`. Constructable stylesheets and `style.setProperty` are not restricted by `style-src`; the `<style>` fallback needs a nonce (the `nonce` option) or `'unsafe-inline'`.
- `code-worker.js` compiles the engine with `WebAssembly.compile`, so it needs `'wasm-unsafe-eval'`, plus `worker-src` and `connect-src` for the worker and the binary.
- The gallery also runs `check` from the core package in the page, whose JSON Schema validation (Ajv) compiles validators with `new Function`, so the gallery page needs `'unsafe-eval'`. A host that validates definitions in the page has the same need; one that validates elsewhere does not.
- The playground's policy is `default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'none'; object-src 'none'`. It permits `'unsafe-eval'` because the runtime's `Host.load` validates the definition in the page with that same JSON Schema validator, `'wasm-unsafe-eval'`, `worker-src` and `connect-src 'self'` for the code worker, its engine binary and the example files, and `img-src blob:` because files the host holds are shown through blob addresses. Remote images are not allowed by this policy, so an image at a web address shows its alternative text in the playground even when the app holds an egress grant. Styles need nothing beyond `'self'`: the base styles are a constructable stylesheet and tokens are set through the CSS object model. The page also sets `referrer` to `no-referrer`.

## Playground

`dist/playground.html` runs any example with a visual surface entirely in the page: the runtime's `Host`, `providersFor` from the providers package with the example's sample data (scripted where the sample covers a capability, the reference providers otherwise), the worker code runner, the permission sheet as approver, the confirmation dialog, the presenter's `createSession` and `mount`. There is no server-side logic; the build only writes static files. State lives in memory and is gone when the page closes.

A bar above the app region, outside the host root, chooses the example (`?example=<name>`), switches light and dark (`?mode=dark`), and opens the explanation, the resolution report and the audit log in host dialogs. Files a person chooses go into the providers' file store for that app instance and are shown through blob addresses.

## Look page

`dist/look.html` mounts the real painter on hand-built trees through a small session written in the page (`look/session.ts`), with no runtime, no providers and no network. Every scene uses only props, slots and events the core catalog's contracts declare, and the session answers what a person does locally: picking a row, sorting, paging, typing, toggling, opening a dialog.

| Scene (`?scene=`) | What it shows |
| --- | --- |
| `workspace` | A data workspace: a title, a band of four figures, filters and a data grid of 64 support tickets with a status badge through the cell slot, numbers, money, dates and booleans, single selection, sorting and paging. |
| `cards` | Cards with one large value each, a progress bar, a short list and a row of buttons. |
| `form` | A long form with every input kind, help text, required marks and two fields showing a problem. |
| `nested` | Groups nested three deep at mixed emphasis, with a table and a chart inside a card. |
| `controls` | Every core control in its states: default, disabled, invalid, empty, loading, a control drawn in a simpler form and one that failed to draw. |
| `charts` | Each chart kind with one, three and eight series. |
| `tables` | An empty table, multiple selection, fourteen columns, long text in cells and three rows. |

`?mode=dark` or `?mode=light` choose the colour mode (the system's otherwise), and `?design=brand` uses a second design system (`packages/view/test/fixtures/brand.oaddesign.json`) to show that an app's own tokens still give a coherent result. The page passes `assets: './'`, so it uses the bundled typefaces.

## Gallery and browser check

`dist/gallery.html` shows the permission sheet for every example (loaded with the runtime in the page and stand-in providers), a sheet built from hostile requests, a confirmation dialog, the explanation, report and audit views, and code runs through the worker. `?view=<section>` shows one section with real modal dialogs, `?mode=dark` the dark mode.

```
node scripts/shoot.ts --out <folder> --profile <throwaway folder>
```

serves `dist/`, drives headless Chrome over the DevTools protocol on a pipe, takes screenshots of each section in both modes and at 320 CSS pixels wide, and checks in the real browser that each dialog is modal and labelled, the app region is inert, focus starts away from the approving button and stays inside the sheet under Tab, Escape closes it, no unsafe element or address appears, the page does not scroll sideways at 320 pixels, and the worker returns its results. It does not use `--virtual-time-budget`, because virtual time runs the page's timers ahead of the worker, which works in real time.

`--only look` runs only the look page: every scene in light and dark at 1280 pixels and in light at 390, the `workspace`, `cards`, `controls` and `form` scenes with the second design system in both modes, the workspace with a row selected and on its second page, and keyboard focus on a button, a field, a table row and a chart. Each is checked in the browser for something drawn, no control that failed to draw (apart from the one the controls scene breaks on purpose), no sideways scrolling at 390 pixels, text contrast of at least 4.5 to 1 against what is behind it (computed from the styles of every text node and field value, with the worst pairs in the log; for the second design system they are reported, since its colours are its author's), and every pointer target at least 44 pixels in one dimension.

It then opens the playground for each of the seven examples with a visual surface, approves the permission sheet after its activation delay, and captures the app in light and dark at 1280 pixels and in light at 320 pixels (also the first screen at its real size). It checks that something was drawn, that no unsafe element, address, dialog or popover is in the app region, that no control failed, and that the page does not scroll sideways at 320 pixels. In the light desktop run it drives one real interaction per example through the protocol (clicks and typed text: setting the approval limit, saving inspector details, searching tickets, adding a cost, adding cash, playing a word), checks that the view changed as expected, and for the word game that its code ran through the worker. `--only <text>` limits the run to shots whose name contains the text.

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. The tests use `happy-dom` for the DOM and run the real sandbox through the worker entry module with a stand-in for the worker boundary.

The painter's tests cover the typefaces (`test/fonts.test.ts`: only the page's own origin, `font-display: swap`) and each of the 29 renderers against hand-built nodes (`test/controls-*.test.ts`: what is drawn, role and name, every event and write with its exact key, name and payload, disabled and hidden states, problems, blocked sources), the painter itself (`test/paint.test.ts`: keyed reconciliation, focus and typing across updates, pacing, pending and refused requests, placeholders, a throwing renderer, modes, dispose), hostile trees (`test/paint-hostile.test.ts`: markup, script addresses and style injection in every string prop of every control) and the seven examples with a visual surface (`test/paint-examples.test.ts`: loaded with the runtime and scripted providers, every node drawn, every button pressed and every form filled and submitted, navigation followed and undone, and no request refused as malformed; `OAD_WALK_LOG=1` prints each walk).

## Known limits

- `contained` dialogs are for previews: they do not make the rest of the page inert.
- The sheet does not offer lowering a rate or adding a condition; a person can decline, leave scopes out or shorten the duration.
- Scope descriptions and contract names come from catalogs in the host's registry and are shown as facts; a host that loads catalogs it does not trust should check them first.
- Runs share one worker and are sent to it one at a time. A run that outlives its time limit plus the grace period costs a new worker.
- Text is English only.
- happy-dom does not implement the browser's top layer, `inert`, layout or a canvas context; those are checked in Chrome by `scripts/shoot.ts`, not by the unit tests. Canvas drawing itself is only checked by looking at screenshots.
- The chart draws at most 2000 records and 24 series, and does not thin out labels beyond skipping category names that would overlap. Its keyboard model is one focus stop with `aria-activedescendant` on SVG marks, which some screen readers announce less well than the data table below it.
- The number field is a text field with the spinbutton role. It reads digits, the locale's group and decimal marks and a leading minus sign, not other numbering systems or exponents.
- Date and time fields are the browser's own; how they look and how their pickers work differs between browsers.
- A grid that scrolls sideways on a narrow screen shows no shadow at its edges; the cut-off column is the only sign that there is more.
- Compact dates leave out the year when it is the current one, by the clock of the device.
- A renderer that throws while it is created leaves no partial drawing, but one that adds listeners to elements outside its own element before throwing is not undone.
- The playground keeps everything in memory, uses one person (`Pat Example`) and cannot show remote images (see the Content Security Policy above).
