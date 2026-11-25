# @openappdefinition/web

The browser side of the OAD reference host. It provides:

- the shell (`src/shell.ts`): the whole window an app runs in, where the app owns the window (its icon and name, its own sections, its views and the panels opened from them) and the host keeps one button, App info, and draws everything of its own in a layer the app cannot draw over;
- the foundation browser interfaces are built on: an element helper that never inserts markup, design system tokens as CSS custom properties, one static base stylesheet, and a host root that keeps an app's view and the host's own dialogs apart;
- the painter (`src/paint/`), which draws the presenter's resolved surface, and renderers for the 29 controls of the core catalog (`src/controls/`);
- the host's own interface: the permission sheet and the prompt for a request asked later (an `Approver`), confirmations, the App info panel, the browser's side of interactive operations (an `InteractionHost`), and views of an explanation, a resolution report and audit records;
- a `CodeRunner` that runs the sandbox in a Web Worker;
- a build that bundles all of it for browsers, a gallery that shows the host's interface with data from the example apps, a playground that runs the examples entirely in the browser in the shell, and a look page that draws hand-built views of every control with no runtime at all.

## Mounting an app: the shell

The shell is the whole window an app runs in. The app owns it: its icon (`meta.icon`, white on an accent rounded square) and name, its own main sections when the definition lists them (`surfaces.visual.navigation`: a sidebar on a wide window with the current section in the accent tint, a compact bar on a narrow one; with no list there is no navigation, only a slim top area), its views, and a panel beside a view for what was opened from it. There is no host bar. The host keeps one button, **App info**, at the foot of the sidebar or at the right of the top area, and draws everything of its own in the host layer, above the app, where the app cannot draw: the App info panel, the permission sheet, the prompt for a request asked later, a confirmation an agent asks for, the person's own steps (choosing a file, saving, a capture, sharing), the dialog for copying or pasting where the browser does that only from a press, a slim banner while the connection is lost, and the notice that the app is no longer available. The colour mode follows the system; the shell has no toggle. The frame is the app's from the first moment: while the sheet is up and while the app loads it already has the app's sections (from `sections`, which `mountLocalApp` reads from the definition's `surfaces.visual.navigation`), so nothing jumps when the app opens, and the main area shows a quiet placeholder of a view (`role="status"`, "Opening the app…" for assistive technology) instead of blank ground. Without sections, the slim top area keeps the edges of what is shown: the app's icon and name stand over the left edge of the content and App info at the right edge, also when a panel beside a view takes the whole width. `sectionsOf` gives the first frame only what is certain: a section that carries a `when` is left out until the app's own tree says whether this person sees it, as a label written as an expression is left to the app. On a narrow window the section bar scrolls sideways and fades at the side that has more. A long app name is cut with an ellipsis (on two lines in the sidebar); its whole is the name's title and is in App info. The app's region is clipped to its own box (`contain: layout paint`), so nothing it draws covers the shell's sections or the App info button, and it is inert while a host dialog is open.

There are two ways in.

**A runtime in the page** (the playground uses this one):

```ts
import { Host } from '@openappdefinition/runtime';
import { providersFor } from '@openappdefinition/providers';
import { createShellRouter, mountLocalApp, webControls } from '@openappdefinition/web';

const router = createShellRouter();
const set = providersFor(linked, { sample, interactions: router.interactions });
const host = new Host({ registry, providers: set.providers, approver: router.approver, codeRunner, controls: webControls, isHostReference: set.isHostReference });
const opened = await mountLocalApp(document.getElementById('app')!, {
  host, router, definition,
  load: { principal: pat, instance: 'team', device: 'browser' },
  files: set.files, registry, paint: { assets: '/oad/' },
});
// A second person on the same instance, in a second shell beside the first:
host.admit(opened.app!.ref, sam);
const second = await mountLocalApp(otherContainer, { host, router, definition, load: { principal: sam, instance: 'team' }, files: set.files, registry });
```

`mountLocalApp(container, options)` creates a shell (with the definition's main sections, `sectionsOf(definition)`, unless `options.sections` says otherwise), routes what the host asks this person to it, loads the definition with `options.load` (the sheet appears in the shell while it loads), opens the visual surface, creates the presenter's session (`webControls`, the registry, `acceptFiles` from the file store) and draws it. It resolves with `{ shell, loaded, app, session, dispose() }`; when the load fails, `app` and `session` are `undefined` and the shell says in the host's words that the app stays closed and nothing was allowed (after "Not now") or why it did not open.

When it did not open because a required request stands declined (turned off in App info, or answered no), the shell reads what the failed load says of it (`LoadResult.declined`: `requests`, those this person may answer, each as the sheet would ask it, and `others`, whether a request someone else answers was declined too). It says that the app did not open because something it needs is turned off, names each request this person may turn on as the sheet titles it (`permissionTitle`), and offers "Turn it on and open" beside "Keep it off". When `others` is true it adds, naming nothing, that something else it needs was turned off by the person who answers for it; when that is all, it says only that and offers nothing. The press is the person's own act in the host's interface: it follows the rules for approving buttons (it ignores its first half second and focus starts on "Keep it off"), and it loads again with `LoadOptions.allow` naming those requests. `loaded`, `app` and `session` then follow the new load. When a request is still off after that, the shell says it could not be turned on here and offers nothing more. `declinedPermissions(declined)` gives what the notice shows (`{ needed, others }`) from a failed load's `declined`.

Options are those of `createShell` and:

| Option | Meaning |
| --- | --- |
| `host` | The runtime `Host`. Give it `router.approver` as its approver and `router.interactions` to the providers, so the sheet and the person's steps reach the right shell. |
| `definition`, `load` | What to load, and `LoadOptions` (principal, instance, device, environment). |
| `router` | The `ShellRouter` that sends each approval and interaction to the shell of the person it is for (by the person at the end of the principal's chain). A request for a person with no shell stays unanswered; an interaction is cancelled. |
| `files` | The providers' `FileStore`: images the app shows become blob addresses (`fileAccessFor`), files a person chooses are added as handed over by that person (`via: "pick"`), and the presenter accepts only references the store issued to the instance. |
| `registry` | For the presenter's default design system. |
| `session` | Further presenter options (control models, limits). |
| `nameOf(id)` | A person's name by id, in place of the name the session gives for who allowed a permission in App info. It is asked only of ids the session itself names (People shows the names the session gives). |

`appInfoFromApp(app, host, { nameOf, developer })` is what App info reads from a session in the page, through the person's own session handle and nothing around it: the explanation (`explain` from the inspect package), the requests with where each stands (`App.grants()`, with when each held one was allowed and, when the session says, who: the person themselves or the owner), turning a permission off (`App.revoke`) or on again (`App.allow` for a declined request, `App.ask` for one not answered yet, which shows the sheet), who uses the instance (`App.people`), what happened (`App.audit` newest first, a page at a time) and the resolution report as it stands now (`App.currentReport()`). With `developer` (which `mountLocalApp` passes from the shell's `developer` option) it also gives the host's own view of the log (`records`, every record in full from the host's `AuditLog`), which nobody using the app reads.

`fileAccessFor(store, app, { maxFileBytes })` is the painter's file access for one instance: blob addresses for images the store holds, and chosen files added as handed over by the person. A choice holding a file larger than `maxFileBytes` (default and most 25 MiB, the interaction host's bound) is refused before anything is read.

**A runtime on a server** (the host package uses this one): the host process serves the presenter's session with `serveSession`, and the page connects to it.

```ts
import { mountRemoteApp } from '@openappdefinition/web';

const shell = mountRemoteApp(document.body, { transport, info, app: { name, icon }, paint: { assets: '/oad/', files } });
document.title = shell.identity.name;
// Over the host's own channel:
onApprovalRequest(async (requests, ctx) => reply(await shell.approver.decide(requests, ctx)));
onInteraction(async (request) => reply(await shell.interactions.ask(request)));
onConnection((online) => shell.setConnection(online));
```

`mountRemoteApp(container, { transport, info, declined, reopen, ...shellOptions })` creates a shell (pass `sections`, the app's main sections, so the frame has them before the session arrives) and connects it to the session with `connectSession(transport)`. `info` is an `AppInfoSource` the host implements over its own channel (every member is optional; a part with nothing to read is left out). Each member answers with what the person's session on the server gives, unchanged:

| Member | What the host answers with |
| --- | --- |
| `you` | The id of the person whose App info this is. |
| `explanation()` | `explain(app.linked)` from the inspect package. |
| `permissions()`, `setPermission(key, on)` | `App.grants()` unchanged: each `RequestView` is a `PermissionEntry`, `allowedAt` and `allowedBy` included (the panel shows `allowedBy.name`, or "you" when `allowedBy.you`). `App.revoke`, `App.allow` or `App.ask`. |
| `people(after?)` | `App.people({ after })`: `{ people, next }`. The panel reads the first page and follows `next` (handed back as `after`) up to 200 people. |
| `activity(after?)` | `App.audit({ order: 'newest', after })`: `{ records, next, error? }`, records in full or in outline, newest first. The panel reads the first page (no `after`) to draw, and one more page each time the person presses "Show earlier", with the `next` of the page before it handed back as `after`. A cursor is handed back exactly as it came and never built or read; a page with `error` reads as nothing, and when it is an earlier page the panel says that earlier activity could not be read. |
| `report()` | `App.currentReport()`. |
| `records()` | Only with the developer option: the host's own view of the log. Leave it out otherwise. |

When the load on the server failed because required requests stand declined, the host passes no `transport` but `declined`: the failed load's `LoadResult.declined` as the runtime gave it (`{ requests, others }`). The shell names the requests this person may turn on as the sheet titles them, says without naming anything when something else was declined by the person who answers for it, and, when the host gives `reopen(allow)` and there is something to turn on, offers to turn it on. `reopen` must load the app again for the same person with `LoadOptions.allow` set to `allow`, and answer with a `RemoteOpen`: `{ transport, info? }` when it opened, `{ declined }` when requests still stand declined (the shell then offers nothing more for requests it already asked to allow), or `{ closed: text }` with the host's own words for any other failure. Approvals and interactions that arrive over the host's channel are answered with `shell.approver.decide(requests, ctx)` and `shell.interactions.ask(request)`; a request's `signal` cannot cross a channel, so the host withdraws an interaction by passing a signal it aborts itself. `shell.setConnection(false)` shows the banner, `true` removes it.

**`createShell(container, options)`** is the shell on its own, for any `ViewSession`; both entry points use it. It returns a `Shell`:

| Member | Meaning |
| --- | --- |
| `root` | The `HostRoot` it created (`root.app` holds the shell, `root.layer` the host's own interface). |
| `approver` | The permission sheet and the prompt for a request asked later (below). |
| `interactions` | The person's own steps, as an `InteractionHost`; a request without the app's name is told the shell's. |
| `device` | The answers to a host's questions to this device, its position and its clipboard (`createDeviceHost`, below). |
| `identity`, `setIdentity(app)` | The app's `{ name, icon }`; `onIdentity` is told each change, so the host can set the page's title and icon. |
| `connect(session, info?, paint?)` | Draws the session's surface in the shell, with what App info reads and options for the painter. |
| `showClosed(text)` | Says, in the host's words, that the app did not open. |
| `showTurnedOff(needed, turnOn?, others?)` | Says that the app did not open because the permissions `needed` (`{ key, title }`) are turned off, and offers one button that calls `turnOn(keys)` after a deliberate press. Without `turnOn`, it says they could not be turned on here. With `others`, it adds, naming nothing, that something else it needs was turned off by the person who answers for it; with `others` and nothing `needed`, it says only that. |
| `showEnded(reason?)` | Says that the session ended and why (`endedWords`), and keeps the app's region inert. The shell calls it itself when the surface ends; a host calls it for a session that ended in a way the surface cannot carry. |
| `setConnection(online)` | The slim banner while the connection is lost. |
| `openInfo(part?)` | Opens App info at one of its parts. |
| `lastPressed()` | The control the person last pressed in the app, which the prompt for a request asked later is drawn next to. |
| `dispose()` | Removes everything; open dialogs decline. |

Options: those of `createHostRoot` (below) except `label`, and `app` (`{ name, icon }` until a connected app says otherwise), `sections` (the app's main sections as `{ view, label?, icon? }` before its surface arrives; the surface's own replace them), `developer` (adds the developer part to App info: the resolution report and the host's own view of the log; default off), `activationDelayMs` (for the sheet, the prompt, an in-place confirmation and the person's steps; default 500), `paint` (painter options, below; `paint.assets` also installs the typefaces before the sheet appears), `onIdentity`, `appInfo` (`false` leaves the App info button out, for a page with nothing behind it to tell about; default true) and `bar` (`always`, the default, or `sections` to draw the frame bar only while the app has main sections). The options of `createHostRoot` include `countFromPointerEntry`, for a shell in a frame of another page.

What the shell draws from the surface:

- **Sections** come from `surface.sections`; the current one carries `aria-current="page"`, and choosing one is `session.chooseSection(view)`. They are native buttons in the tab order.
- **Views of the stack.** The painter asks for two views (`setShown(2)`) once its drawing is at least `panelWidth` wide (900 pixels by default) and one otherwise; three are never asked for, since a third column left the parent and the panel too narrow to read. A view opened from another is a panel beside it (a white card with its title as an `h2`, and a close button that is `session.back()`); on a narrow window it takes the whole window with a back button. The parent stays usable and the shell only draws what the surface says. Focus moves to an opened panel's title and back to the control that opened it when it closes.
- **A node's error** (`node.error`, after a failed handler or a refused write) is drawn right after the node: the app's words (`by: "app"`) in the danger tone, the host's (`by: "host"`) in the host's quiet style with the host's mark (the shield, which an app cannot draw) and "From this computer:" for assistive technology. It is announced once through a polite live region.
- **A confirmation of the person's own event** (`questions`, `kind: "event"`) is asked in place, right after the control that raised it. It is the app's safety net against a slip, drawn in the app's region, and it never looks like the host speaking. Up front: the message (marked `data-by="app"` when it is the app's words, with the host's mark when it is the host's), or with no message the action's description put as the question (as the app's words); a button "Yes, " and the label of the control that asked ("Yes, mark solved"), or just "Yes" when that label is empty, longer than 32 characters or the declining word; and "Cancel". No identifier and no values up front: the person chose the act. The question is a quiet tinted block with the two pill buttons; nothing in it reads as an error. One quiet control, "Details", opens in place and closes again: the action's description as the app's words, the action's name with its part path in small type, and the input as the same box of label and value pairs a confirmation of the host shows (a value that was cut says so and how long the whole text is). The details are drawn only when opened, and opening them answers nothing. Focus starts on "Cancel"; Escape cancels; the approving button ignores its first half second, and starts that again when the question is attached somewhere else, when its box moved or changed size, and when the page becomes visible or the window gains focus. While it waits, everything else in the app's region is `inert` and the sections cannot be chosen: the presenter would refuse those requests anyway, so nothing can be pressed or typed behind the question. A question whose node is not drawn is asked at the top of the top view. When the runtime stops waiting for it, it closes with nothing sent and nothing shown as an error, and focus that was in it goes back to the control that asked; an answer that arrives too late is refused by the presenter (`action.forbidden`) and shows nothing.
- **A confirmation an agent asks for** (`kind: "agent"`) is a dialog of the host (`createConfirm`, below) that says which agent asks and for whom, leads with the action's description as the app's words with the action's name and part path small beneath it, shows the app's message as the app's words and the values as quiet label and value pairs; closing it declines. **A question about the person's own work in another session** (`kind: "person"`, which could not ask there) is the same dialog, saying that the person started this somewhere else and naming no agent. Either is withdrawn when the question leaves the surface: it closes with no answer sent and focus goes back where it was.
- **An ended session** (`surface.ended`): the app's region becomes inert, quietened, and stays so whatever host dialogs open and close afterwards, the host layer says the app is no longer available to the person and why, from `surface.end.reason` in the host's words (`endedWords`), and nothing is sent after it.

**What the host draws is styled only by the host.** The frame keeps the app's design: its tokens style the app's name, icon, sections and views. Everything the host draws (the App info button and its notes mark, the notices that the app did not open or ended, the connection banner, the host's words in the app's region, and every dialog, sheet, prompt and panel of the host layer) carries `oad-hosted`, which takes every custom property the stylesheet reads (colours, borders, type, radii and the focus mark) from `--oad-host-*` copies the root makes from the host's own design for the current colour mode. No token of an app can name or reach those copies. The App info button has an opaque background and a border of its own, so it reads on any frame colour.

### App info

One host button opens a panel of the host next to it, saying that it is shown by this computer and not by the app, with these parts (tabs with roving focus; arrow keys, Home and End):

- **What it does**: a summary a person reads in ten seconds, built from the topics of the explanation's summary lines: what the app is in its author's words (set apart and marked as theirs), what it does on its own and when, and what it reaches (outside services, what it can change or send, cost, the web origins it names). Its id and version, counts of values and actions, what agents can call and everything else are in "The full explanation", one press further (a source whose lines carry no topics shows its summary as it comes). Then what a person needs to know about this computer: parts of the view shown in a simpler form and capabilities that are not available. While there is any, the App info button carries a small mark.
- **Permissions**: each request in the words of its scopes, with when it was allowed and who allowed it when the session says (the person themselves, "by you", or the owner, by name; anyone else is not named), its limits, "You choose each time, so there is nothing to allow" for a permission given by use, or that it is off; "Turn off" and "Turn on" where the person may answer it. Turning off a permission the app needs asks once, in the panel, that the app will not open without it, with focus on "Keep it on". "Turn on" for a request not answered yet closes App info, the sheet is shown, and App info opens again on Permissions once the sheet is answered or left. With nothing to read (the app is not open), the part says that permissions cannot be shown while the app is not open, never that there are none.
- **People**, when the person's session reads more than one person: who, and who owns it, as `App.people` gives them. The owner reads how many have access; anyone else reads the owner and themselves, and the part says that only the owner sees everyone, never a total. No management here.
- **Activity**: the audit log as this person's session reads it (`App.audit`), newest first, in plain words ("You ran `assignToMe`", "The app used `desk.list`"), with identifiers the app chose shown as identifiers. It reads one page of the newest records (`App.audit({ order: 'newest' })`, up to a hundred) and each "Show earlier" reads one more page, of older records, with the `next` of the page before it. A record that stands for several says how many times and until when ("You ran `save`, 12 times until 14:32"). A rule or a read cut short because one change set off too many others (`rule.cascade`), events dropped because too many were waiting, and a change that could not be saved and was discarded each have a line of their own. A record in outline is worded from what an outline holds: it names no one ("`assignToMe` was run") and nothing stands in for the values and messages it leaves out. When an earlier page cannot be read, the part says so.
- **Developer**, with the developer option only: the resolution report as it stands now, and the host's own view of the log, every record in full, saying that nobody using the app reads it like that.

`AppInfoSource`, `ActivityPage`, `PeoplePage`, `PermissionEntry`, `PersonEntry`, `infoPanel`, `activityLine`, `permissionTitle`, `limitPhrases` and `shortTime` are exported for hosts that build the panel's data elsewhere. `auditView` shows a record in outline as one: who acted, values and messages are said to be left out, and its details hold only what the outline holds.

### The person's own steps

`createInteractionHost(root, options)` is the browser's `InteractionHost` (providers package, "Interactive operations"). Each request is a dialog of the host that says in plain words which app asks (its name quoted inside the host's sentence, with its own quotation marks removed) and, when an agent started the work, which agent; it is completed only by the person's own act and declined by cancelling, closing, Escape, an aborted `signal` or disposing the root. The completing button ignores its first half second.

| Request | What the person does |
| --- | --- |
| `pickFiles` | Presses "Choose a file…", which opens the system file chooser with the accepted kinds; only what they choose is read and given (at most `maxFiles`, each at most `maxFileBytes`). |
| `capturePhoto`, `captureAudio` | Presses "Take a photo…" or "Record…", which opens the browser's capture (`capture` with the requested camera). |
| `saveFile` | Sees the name the app suggests (as the app's words, cleaned the way a saved name is, and told when that changed it) and the size of the content, chooses the name, and presses "Save". The content (`bytes`) is handed, exactly as the app offered it, to the browser's own way of saving a file under the name the person confirmed (a download through an object address that is released straight after), and to nothing else: no copy is kept, recorded or sent. The result carries the chosen name. A name is saved only as the person saw it: when the field holds characters a file name cannot have, the field shows the name that would be saved and they press "Save" again. A cancelled save hands nothing to the browser; a request without content, or with more than `maxFileBytes`, is cancelled. |
| `share` | Sees what would be shared (as the app's words) and presses "Share…", which opens the system share sheet where the browser has one (`navigator.share`); without one, "Copy" puts the text on the clipboard. What is shared or copied is exactly the cleaned text shown, character for character; when cleaning shortened it or left characters out, the dialog says so and the person may cancel. Closing the share sheet without sharing leaves the dialog open. |
| `operation` | Sees the service, the step and the values, and presses "Continue". |

Options: `appName` (for a request without one), `activationDelayMs`, `maxFiles` (default 20), `maxFileBytes` (default 25 MiB), `share` and `copy` to replace `navigator.share` and the clipboard (`null` turns them off), and `save` to replace the browser's way of saving a file (it is given a `SavedFile`, `{ name, mediaType, bytes }`).

`askStep(root, { declined, frame, signal?, activationDelayMs?, note? })` is that same dialog for any one step: the host's line and mark, a heading, a lead, what the step shows, Cancel and the completing button, whose `complete` is called within the press itself.

### The device: position and clipboard

`createDeviceHost(root, options)` (the shell's `device`) answers what a host whose app runs elsewhere asks of the device the page is open on. It uses the browser's own interfaces and keeps nothing it read or wrote.

- `can()` says which of `position`, `clipboardWrite` and `clipboardRead` the page can do: each needs a connection the browser treats as secure (`isSecureContext`; a page served from `127.0.0.1` or `localhost` is one, a page over plain `http` from any other name is not) and the browser's interface (`navigator.geolocation.getCurrentPosition`, `navigator.clipboard.writeText`, `navigator.clipboard.readText`). A host's page says this as it connects; a host asks only a page that said it can.
- `answer({ what: 'position', highAccuracy })` measures the position once (`enableHighAccuracy` only when asked, `maximumAge: 0`, so never a position the browser kept from before) and answers `{ latitude, longitude, accuracy }` and nothing else of what the browser gave. The browser asks the person its own question the first time; a refusal there answers `{ failed: 'refused' }`, a browser with no position `{ failed: 'none' }`.
- `answer({ what: 'copy', text })` copies the text at once where the browser allows. Where it refuses (the person pressed nothing on the page, or the page is not in front: Chrome says "Document is not focused"), the shell shows a dialog of the host, built as the dialog of a step of the person's own, with nothing of its own look: `“App” asks to copy text to your clipboard`, that the browser copies only from a press, the beginning of the text as the app's words (cleaned as all of the app's text is, cut at 120 characters with the note that it was shortened), and `Cancel` and `Copy`. `Copy` copies the whole text from within that press, after the usual delay of the completing button. A browser that says it refuses outright (`navigator.permissions` gives `denied`) is not asked and answers `{ failed: 'refused' }`, as does one that still refuses after the press; Cancel, Escape, closing and a withdrawn question answer `{ failed: 'cancelled' }`.
- `answer({ what: 'paste', max })` reads the text the same way, with a dialog that says what is on the clipboard may have come from other apps and nothing of it is shown before `Paste`. A clipboard with no text answers `{ done: true, text: null }`; text longer than `max` is not sent (`{ failed: 'long' }`).

Options, for tests: `appName`, `activationDelayMs`, `secure`, `geolocation`, `clipboard` and `permission` in place of the browser's own. The words of the dialogs are `COPY_STEP_WORDS` and `PASTE_STEP_WORDS`.

### The host root

```ts
const root = createHostRoot(document.getElementById('app')!, { design, mode: 'auto' });
```

`createHostRoot(container, options)` appends one element to `container`. Inside a shadow root (turn it off with `shadow: false`) it holds the base styles, the active tokens, `root.app` (the region where an app is drawn) and `root.layer` (the host's own interface). Options:

| Option | Default | Meaning |
| --- | --- | --- |
| `shadow` | `true` | Mount inside a shadow root, so page styles and the host interface cannot affect each other. Without it every selector is still scoped under `.oad-root`. |
| `design` | the default design system | The active design system document. |
| `tokens` | none | Tokens to use as they are, instead of a design system. |
| `mode` | `auto` | A mode name, `light` for the base tokens, or `auto` to follow `prefers-color-scheme` and `prefers-contrast` where the design system offers `dark` or `highContrast`. |
| `dialogs` | `modal` | `contained` draws dialogs inside the root only and leaves the rest of the page usable; it exists for previews such as the gallery and is not a security boundary. |
| `nonce` | none | Nonce for the `<style>` fallback where constructable stylesheets are missing. |
| `now` | `performance.now` | The clock activation delays are measured with: a test's, or one a page shares with checks of its own. |
| `countFromPointerEntry` | `false` | For a page in a frame of another page (a chat): a press of the mouse counts only from when that mouse came into the page, whether or not the window had the focus; focus gained by that press does not start the delays again, and a change of the window's size does. The mouse is taken as having come in anew when it presses somewhere other than it was last seen, or is seen elsewhere (in the page or on the screen) after being still for more than 200 ms; it is no longer inside once it leaves the page, the page is hidden, the window loses the focus, or a touch or a pen is used. |

Every activation delay is measured by one mechanism, `root.activation(box)`: the time since the approving control appeared, since the page last became visible (`visibilitychange`) or the window last gained focus, or since its box (`box()`, measured when a press arrives) last moved or changed size, whichever is latest. With `countFromPointerEntry`, a press of the mouse counts from the latest of when the approving control appeared or its box last moved, when the page last became visible, when the window's size last changed, and when that mouse came into the page; focus gained by that press adds nothing, and focus gained any other way (the keyboard, a touch, a pen) starts the delays again as without the option. A host dialog's `shownFor()` uses it with the dialog's box, so the sheet, the prompt for a request asked later, a confirmation and the person's own steps all follow it, as do the question asked in place and the button that turns a needed permission on. `root.holdApp(true)` keeps the app region inert whatever dialogs open and close (an ended session).

`root.openDialog(spec)` shows a host dialog (its builder returns the content, what names it, where focus starts and, optionally, `activationBox`, the box whose moves start the activation delay again, the whole dialog by default); `spec.placement: 'anchor'` with `spec.anchor()` draws a smaller dialog next to a rectangle (below it, or above where there is more room; `anchorPosition` computes where), as App info and the prompt for a request asked later are. The dialog's control measures that box again with `measure()` after the dialog's own content changed in a way that may have moved it (a line added): a box that moved counts from then.

`createConfirm(root, options)` returns the function the runtime takes as `InvokeContext.confirm`, for a host that asks the person in its own way rather than through the surface. The prompt's `principal` says who is invoking; `part` is the path of the part that declares the action, shown with its name; `agent` names an agent asking for the person, `elsewhere` says the question is about the person's own work in another session of theirs (and names no agent), `message` is the action's message (the app's words are shown as such) and `cut` marks values that were cut. A press of the person's own on its approving button that comes too soon to count is answered above its buttons with `Press again to confirm.`, as on the sheet. Options: `appName`, `activationDelayMs`, and `signal` to withdraw the question (an open or waiting dialog closes as any dismissal does and the answer is `false`; one already aborted answers `false` without showing anything).

`createWorkerCodeRunner(options)` returns a `CodeRunner`. By default it starts a module worker from `code-worker.js` beside the page, which loads `quickjs.wasm` beside itself. `createWorker` replaces the worker factory (anything with `postMessage`, `onmessage`, `onerror` and `terminate`), `graceMs` (default 1000) is the time allowed beyond a run's limit, `startTimeoutMs` (default 30000) the longest wait for a new worker, and `maxLimits` caps the limits a module may ask for. The worker's entry module is exported as `@openappdefinition/web/worker`: its `serve(scope, load?)` answers the runner's messages on any worker scope, so a host that bundles its own worker (or runs one in another environment) can build it from that module instead of using `code-worker.js`.

`explanationView(explanation)`, `reportView(report)` and `auditView(records, { why })` take plain data and return an element, so the data may come from the same page or from a host process. Pass `document` in their options when there is no global document.

## Drawing an app's views

The presenter (`@openappdefinition/view`) turns one person's session on a running app into a resolved surface and offers a `ViewSession`. The painter only draws that surface and reports what the person did; it never evaluates anything, never touches the runtime `App`, and works the same with a local session or one connected to a session served from another process. The shell uses it; a host can also use it on its own.

```ts
import { createSession } from '@openappdefinition/view';
import { createConfirm, createHostRoot, mount, webControls } from '@openappdefinition/web';

const host = new Host({ registry, providers, approver, codeRunner, controls: webControls });
const app = (await host.load(definition, { principal })).app;   // this person's session on the instance
await app.open('visual');
const session = createSession(app, { controls: webControls });  // the person comes from app.session
const mounted = mount(session, root, { files, locale: 'en-GB', timeZone: 'Europe/London' });
// later
mounted.dispose();
```

`mount(session, root, options)` draws into `root.app` (or `options.container` inside it) and returns `{ simplified, ended, dispose() }`, where `simplified` is the list `onSimplified` last received and `ended` whether the session has ended. Options:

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
| `maxShown` | The most views of the navigation stack drawn side by side, 1 or 2. Default 2. |
| `panelWidth` | The narrowest drawing, in CSS pixels, that shows a view and the panel opened from it side by side. Default 900. |
| `activationDelayMs` | How long the approving button of a confirmation asked in place ignores activation. Default 500. |
| `onEnded` | Called once when the session has ended, with `surface.end.reason` (or `null`). Nothing is sent after it. With it, the mounter says so in its own interface (with `endedWords`); without it the painter says so at the top of the drawing, in the host's words with the host's mark. |
| `container` | Where to draw, inside `root.app`. |
| `onSimplified` | Called with the parts of the view shown in a simpler form (`{ key, label, note }` each, the same facts the host used to print in the view) whenever that list changes, and with an empty list once there are none. The painter says nothing about them inside the app's view; the host shows them in its own interface. |
| `holdLinks` | For a page that must not leave itself, such as a preview: a link of the app to an address outside it holds no `href` and no `target`, still shows where it would lead, and pressing it in any way calls this function and does nothing else. Links to the app's own views are not changed. Default: such a link is a real link. |
| `holdPictures` | For a page that must load nothing from the internet, such as a page in a sealed frame: a picture the view names by an `http` or `https` address is not loaded (an image shows its alternative text, a canvas leaves the picture out) and this function is called. Pictures the host serves through `files` are not changed. Default: such a picture is loaded. |

`webControls(catalogId, contract)` answers `full` for the core controls this package draws and `none` for everything else. Pass it as the runtime's `HostConfig.controls` and the presenter's `controls`, so a control of another catalog falls back to the node's `fallback`, the contract's `degradeTo` or a placeholder, as core.md section 14 describes.

What the painter does:

- **Reconciles.** Every node is drawn once per `key` and updated in place for each new tree. A container's elements are moved only when the order changed, and focus, the caret and the selection of a text field are put back if a move disturbed them. Scroll positions are kept because nothing is rebuilt. A node whose control changes is drawn anew.
- **Sends only what the tree offers.** An event is sent only when the node lists it and is neither hidden nor disabled, a prop only when the node lists it in `writable`, always with the node's own key and the payload its model asks for (a list, table or chart pick is a position). Requests are not blocked while one is pending; the control shows `data-oad-pending`. Waiting text input is always sent before any other request of the view.
- **Shows the node's state.** `hidden`, `disabled`, `problems` (under the input, tied to it with `aria-describedby`, shown once the field was touched, after its form tried to submit, or at once for the author's own `error`), `blocked` remote props (the image's alternative text) and placeholders (a quiet note with the accessible label). Nodes that are `replaced` or `degraded` are not described inside the app's view: they are handed to the mounter through `onSimplified` and `simplified`.
- **Keeps host words out of the app's content.** Help for a control, such as how the keys of a chart work, is given to assistive technology with `aria-describedby` and shown only while the control has keyboard focus.
- **The shown views.** Each shown view is a column (`section.oad-view`) with its title and its content: the first is the page with its title as the `h1`, a view opened from it is a panel beside it with its title as an `h2` and a close button. It asks the session for two views while its drawing is at least `panelWidth` wide and one otherwise. With one view shown, a back button appears when `canGoBack` is true. Both are `session.back()`. When a view is opened, focus moves to its title; when it closes, focus goes back to the control that opened it.
- **A node's error** is drawn right after the node, the app's words apart from the host's, and announced once (see the shell, above).
- **A question of the person's own event** is asked in place at the control that raised it, and everything else in the drawing is inert until it is answered (see the shell, above).
- **An ended session** makes the drawing inert from then on, whatever opens and closes afterwards, and sends nothing more; `onEnded` is told once, with the reason.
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

An `image` source, or a canvas `image` shape source, that is an `http` or `https` address (the presenter already asked the runtime's egress check) is loaded with `referrerpolicy="no-referrer"`, unless the mount was given `holdPictures`. Anything else is passed to `files.url`, and whatever comes back must pass `safeUrl` (`http`, `https`, `blob` or a base64 raster `data:` address) before it becomes a `src`. A blocked or unresolvable source shows the alternative text. A `fileInput` stores chosen files with `files.add` and sends the references it returns; without `add` it can only remove files. The presenter's `acceptFiles` option decides whether a reference was issued by the host.

### The look

The default look is a calm data workspace: a cool ground behind white surfaces, dark ink, one deep teal accent, pill buttons 44 pixels high, inputs with radius 8, badges as tinted pills, generous radii, and hierarchy made with type (Inter for text, Space Grotesk for headings and figures) and space rather than boxes. What it needs beyond a design system's tokens is derived from them in the base stylesheet through the `--oad-ui-*` custom properties: the ground behind cards from `surfaceSunken` (or `surface` mixed towards `text`), hairlines from `border` or `outline`, the accent tint and the ink on it from `accent`, tone tints and inks from each tone, and shadows, so an app's own design system gets a coherent result.

**A view's leading figures are its summary.** A grid or row made only of figures (two or more `stat`s) that is the first thing in a view (its content, or the first thing in the stack it starts with) is drawn in the band of the view's title, at the end, when the title and the figures side by side fit; otherwise directly under the title in one row, one column per figure while they fit and the rest in balanced rows, so four figures never wrap as three and one (`summaryLayout`, `leadingFigures`). A caption right after them (such as when the view was updated) sits under the title beside them. An author who wants figures drawn this way puts them first. Any other grid or row made only of figures keeps the same rule with at least 9rem a figure: one column each while they fit, then balanced rows.

**Muted text stays readable.** When a design's muted text reaches less than 4.5 to 1 on its surface while its text does (a dark mode that names only text and surface keeps the light mode's muted grey), the muted colour is derived from the text colour (`readableMuted`).

One rule holds everywhere: nothing bordered sits directly inside something bordered. A `group` of high emphasis is one card on the ground; a group that asks for high emphasis inside such a card (at any depth) or inside an in-app dialog is drawn as a section instead. `groupEmphasis(requested, ancestors)` is the one place that decides it, and the drawn emphasis is the element's `data-emphasis` (with `data-asked="high"` when a card was turned into a section). Tables, lists, charts and drawings have a box of their own on the ground and drop it inside a card or a dialog.

Class names a host may build on: `.oad-surface` (the app's ground, carrying the app's tokens), `.oad-surface-main` (the column the view is drawn in), `.oad-surface-title` (the view's `h1`), `.oad-c-group[data-emphasis]`, `.oad-c-table[data-main]` (a table that is the main content of its view), and the `--oad-ui-*` properties listed at the top of `src/styles.ts`.

### The core controls

| Control | Drawn as |
| --- | --- |
| `stack`, `grid`, `group` | Flex and grid layout with `Spacing` tokens; a grid shows up to its intended column count and fewer when columns would get narrower than 15rem (9rem for figures). In a row, the first piece of content takes the room and what follows keeps its width; fields side by side line up by their labels whatever the row's alignment, with hints or without, and a button, switch or link beside them (or a form's submit button beside its field) lines up with their boxes. A caption over one value reads as a label and value pair: the label close to its value, and a grid of pairs keeps two columns down to 9rem each. A group is a `section` named by its title (headings `h2` to `h4` by nesting): a card for high emphasis, a titled section for medium, plain for low, and never a card inside a card (above). Buttons, badges and links keep their natural width in stretched layouts. |
| `tabs` | The WAI-ARIA tabs pattern with roving focus; arrow keys (mirrored right to left), Home and End move and select. |
| `dialog` | An overlay inside the app region with a focus trap there; Escape dismisses when dismissible. |
| `divider` | A separator, labelled when it has a label. |
| `text`, `heading` | A paragraph by style; headings `h2` to `h4` for levels 1 to 3, since the view's title is the `h1`. |
| `image`, `icon` | See file access; icons are a fixed SVG set of the 47 names the contract lists, drawn from static path data; an unknown name draws nothing and keeps its label. |
| `badge`, `alert` | A badge is a pill 24 high: a tint of its tone with dark ink of the same hue, and a solid fill for `danger`, so tones differ in lightness as well as hue; the tone is given in words as `aria-description`. An alert is a tinted panel with the tone's icon; it is `status`, or `alert` for warning and danger, with a dismiss button only when dismissible. |
| `stat`, `progress` | A stat is a figure over a small muted label with no box of its own; its size follows where it stands (a row of figures reads as one band, a card gives it more room). `Intl` formatting by `format` and `currency` (a whole amount shown whole, an amount with cents with them; a date or a date and time given as a string is shown as a date); trends as an arrow and in words. A native `progress` element on a quiet track, amounts formatted by `format` and `currency`, and a static stripe when the amount is unknown. |
| `textInput`, `dateInput`, `toggle`, `choice`, `multiChoice`, `slider` | Native fields with a visible label, hint and problems. A choice of up to four options is a radio group, more a drop-down. Date and time values are shown in the person's time zone and sent in UTC. A slider's range carries `min`, `max` and `step`, and a moved value is snapped to a step counted from `min` before it is sent. |
| `numberInput` | A text field with the spinbutton role, so the value can be shown formatted for the locale with a currency symbol or percent sign; arrow keys step; percent values are fractions (25 % is sent as 0.25); typed text is read in the locale. With a `step`, a typed value is rounded to the nearest step counted from `min` (or 0), and arrow keys stop at the last step inside `min` and `max`, because the presenter refuses a value between steps. |
| `fileInput` | A button that opens the system chooser (with the camera or microphone hint, and `accept` turned into the chooser's file types), and the chosen files with a remove button each. The presenter refuses a file of a kind `accept` excludes, and the refusal is shown like any other. |
| `form` | Never a native `form`. Submit and cancel buttons; Enter in a single-line field submits. Pressing submit while the form is not valid shows how many fields need attention and moves focus to the first. |
| `button`, `link` | A native button by emphasis (destructive buttons in the danger colour). A view link sends `activate`; an address link is a real link opened in a new tab with `rel="noopener noreferrer"` and its host (or email address or phone number) shown next to the label, or, with `holdLinks`, one that cannot be followed. |
| `list` | Rows and order come from `display`. Items can be picked by pointer and keyboard when the author handles `select`. A box with hairline separators on the ground, flush inside a card. |
| `table` | A data grid that stays a real table: one box with a pinned 40 high header of small labels, 48 high rows with hairline separators, hover, and the selection in the accent tint. Sortable headings are buttons inside headers carrying `aria-sort`, with an arrow for the direction. When rows can be picked (the author handles `select`, binds the selection or allows several) the table has the grid role and rows carry `aria-selected`: with single selection the whole row is the target and takes focus (one row at a time; Enter or Space picks it, arrows, Home and End move); with multiple selection a slim column of checkboxes is added and the table is `aria-multiselectable`. Cells by `format`: numbers, money and percentages right-aligned in tabular figures, the numbers of one column sharing their decimals (money keeps two decimals in a column where any amount has cents, also when the presenter shows it as plain numbers because no currency is named, and is whole where none has; `columnDigits`), dates and times compact (`Nov 22`, the year only when it is not this year, the full date in a `time` element's title), booleans as a check mark with the word for assistive technology, long text on at most two lines with the whole text as a title, and `custom` cells drawn by the cell slot. A table that is the main content of its view (not inside a card, a dialog, a list or another table) scrolls inside its own box. One compact paging line under the grid (`1 to 25 of 64`, previous, next). The first column has room (at least 15rem; 9rem on a narrow screen, pinned). A grid that scrolls sideways shows a soft shadow at the end that has more, and the pinned column a shadow once it was scrolled. In a cell under a header, a switch shows no label of its own and a button with an icon shows the icon alone; their labels stay for assistive technology, so cells do not repeat the row's name. An empty table shows the app's `empty` text inside the same box, as an empty list and an empty chart do. The caption is the table's label, for assistive technology only. |
| `chart` | SVG for bar, line, area, pie and scatter, with colours from the category tokens (each at least 3 to 1 on the surface in the default design, both modes), faint fills when several areas overlap so the lines carry each series, charts side by side at one height, a marker shape per series, quiet gridlines, `Intl` axis labels in tabular figures, a legend for two series or more, a focusable plot whose arrow keys move between values and whose Enter picks, and the data as a table below. How the keys work is read with the plot and shown only while it has keyboard focus. |
| `canvas` | An HTML canvas drawn through its 2D context, keeping `aspect`; pointer events report fractions of the canvas and the topmost named shape, and key events only for listed keys, never Tab; label and summary for assistive technology. |

## The permission sheet

`createApprover(root, options)` returns the `Approver` the runtime asks (`decide(requests, ctx)`, core.md section 6, "When a request is asked"); the shell creates one. It resolves with decisions keyed by each request's `key` (part path and name joined with dots). Beside what the runtime passes, `decide` reads three members of `ctx`: `signal`, which closes the sheet at once when it fires (or never shows it, when it is still waiting its turn or fired already), with nothing answered, so that `decide` settles as for a sheet closed without an answer; `shown`, called once, when the sheet is put on the screen, before its activation delay starts; and `appInfoInBrowser`, as the option of that name, for this sheet only.

**One short sheet.** Everything asked at one moment is one sheet answered by one act. It starts with the host's mark (the shield) and a line saying this computer is asking, not the app, and a heading with the app's name as a name inside the host's own sentence, in quotation marks, on one line, cut with an ellipsis when it is long ("Open “Trip planner”?"; "Allow more for “Trip planner”?" when the person turned something on in App info); the whole name is the heading's title and, when it may be cut, in each request's details. The heading and the buttons stay put while the requests scroll between them, so the approving button is in view at any window size; on a narrow window the sheet sits at the bottom. Each request leads with:

- a short title: its scope's description up to the first colon or full stop, cut at a word to about 60 characters if it is still longer ("Read records in the collection"; a code request: "Run its own code", with "In a sandbox, with no network and no access to your files." under it) (`shortTitle`, `requestWords`);
- what it is about as the definition calls it, marked as the app's word ("“Helpdesk”, as the app calls it");
- a mark where it deserves a closer look (`requestTags`), from facts the app cannot word away: that it changed since the person last allowed it (`replaces: true`, and only the literal `true`), "Sensitive permission" (high sensitivity), "Sends data to https://bank.example.com" (the `egress` trait, with the place exactly as the request names it in `origin`, cleaned and set apart as an identifier; "Sends data out of this computer" when it names none), "Can cost money" (a provider that is paid, metered or whose pricing is not recognised) and "Runs while the app is closed" (the `background` trait); and "With limits" when a `where` condition makes it narrower than its title says. The mark of a changed request says what changed in one short line from `ApprovalRequest.changes` (`changeWords`): "Your earlier answer ran out" (`expired`), "It asks for something different" (`scopes`, `operations`, `contract`), "Its code changed" (`module`), "It goes to a different place" (`origin`), "It goes through a different provider" (`provider`), "What it may cost changed" (`pricing`), "Its limits changed" (`where`, `rate`, `duration`), "Whether the app needs it changed" (`required`), "Its settings changed" (`config`), "The app’s reason changed" (`reason`) or "Its description changed" (`catalog`), the most important first with ", and more" when there are several; the whole list is under "What changed" in its details. Without `changes`, or with no member this host knows, the mark reads "Changed since you last allowed it" (`CHANGED_MARK`).

The only request on a sheet is a card with the rest up front: the rest of its description in one or two plain lines, its marks and limits ("Ends after 9 months", "At most 8 times a day"), the app's reason as the app's own words, the provider it goes through ("Through", with the name the host gives it, `provider.name`, cleaned and isolated for direction, and its identifier in the details; its identifier where it has no name) with its pricing, and a choice of a shorter duration (from `durations`, only ones certainly shorter than asked); "Details and limits" opens its condition in the inspect package's words, a link to the pricing terms and identifiers in small type. Several requests are compact rows (icon, short title, the app's word, one line of marks), each opening in place to the same content. The footnote that nothing else is asked now and that extras are offered when first needed appears only when nothing optional is on the sheet.

No separate choice per request is demanded. Required requests are allowed together by the one primary button ("Allow and open" at load, "Allow" otherwise); an optional request on the sheet (a host that asks optional requests at load) is a switch that starts off. "Not now", closing, Escape, disposing and a `signal` that fires allow nothing and remember nothing: the requests stay unanswered, so a required one keeps the app closed (the shell says it stays closed and that nothing was allowed) and the sheet is shown again the next time the app is opened. A footnote says that nothing else is asked now and that answers can be changed in App info (`in App info, in your browser` with `appInfoInBrowser`).

**A request asked later.** An optional request is asked the first time this person's own act needs it (`moment: "call"`): a small prompt next to the control they pressed (`options.anchor`), with its short title, the app's word, its marks and limits, the rest one press away, "Allow" and "No thanks". "No thanks" declines it, so it is not asked again until the person turns it on in App info; closing it leaves it unanswered. A permission given by use is never asked: the runtime issues it, and App info says "You choose each time". An update that widens nothing asks nothing; one that changes a request shows the sheet with the change tagged.

Protections, which cost a person nothing:

- Nothing is allowed without a press of the approving button, which ignores activation for its first half second (`activationDelayMs`). A press of the person's own (one the browser marks as trusted) that comes too soon is answered in the sheet or the prompt with one line, `Press again to confirm.`, announced politely, which stays until it closes. The sheet and the prompt measure the approving button's own box for that delay (`DialogContent.activationBox`), so opening a request does not start it again while moving the button does; every other host dialog measures the whole dialog. Focus moves to the heading when the sheet opens, never to the approving button, stays inside while it is open, and returns afterwards. The app region is `inert` meanwhile.
- A decision only ever narrows what was asked: it may shorten the duration, and is checked with `isNarrowing` (the grants package's `durationNoLonger` and `rateNoLooser`); one that fails the check is a decline.
- A malformed request and two requests with the same key are declined and not shown; if one of them, or a code request answered by an agent (an agent is never offered approval of code), is required, the sheet says the app will stay closed and nothing will be allowed, and the approving button reads "Continue, the app will not open".
- Text written by the app (its name, each request's reason) is only ever a quoted name inside the host's sentence or a labelled quotation with its direction isolated; it is never a heading of its own, a button or an instruction. Identifiers chosen by the app are shown as code.
- A second `decide` while one is open waits its turn. `dispose()` declines everything open or queued.

Options: `describeApp(appRef)` (the app's own name; without it the `meta` the runtime passes), `durations` (default `DEFAULT_DURATIONS`), `activationDelayMs` (default 500), `anchor()` (where the person last pressed) and `appInfoInBrowser` (the sheet and the prompt then say that answers can be changed `in App info, in your browser`, for a page that shows the sheet but not App info; default false).

## Security rules this package holds itself to

- **No markup from strings.** Everything is built with `elements(document).h`, which creates elements from a fixed list, sets attributes from a fixed list (no `on*`, no `style`, no `href` or `src` except as below) and turns every string into a text node. Nothing in the package uses `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, inline event handler attributes, `eval` or `new Function`; `test/source.test.ts` scans the source for them.
- **Addresses go through one filter.** `safeUrl(value, schemes)` accepts only absolute addresses whose scheme the caller lists (`http`, `https`, `mailto`, `tel`, `blob`, and for images base64 `data:` of raster types), and refuses credentials in the address, control and invisible characters and everything else. Links open in a new browsing context with `rel="noopener noreferrer"` and show their host.
- **Fonts come only from the page's own origin.** The typefaces are declared only for an `assets` address on the document's own origin, over http or https, with no credentials, query or fragment, and only after the parsed address passed a strict character check, so nothing reaches outside the `url()`. The base stylesheet itself loads nothing.
- **Tokens cannot inject CSS.** `applyTokens` validates every value (colours `#rrggbb` or `#rrggbbaa`, finite non-negative numbers, weights 1 to 1000, a generic family or a plain name written as a quoted CSS string) and sets each as a custom property through `style.setProperty`; nothing is skipped silently. Inline styles through the helper are limited to an allowlist of properties and values that cannot fetch anything.
- **Untrusted text is cleaned for display.** Direction overrides and invisible characters are removed, controls become spaces and lengths are capped. Wherever the host quotes text of an app, an agent or a person inside a sentence of its own (an app's name, an author's words in an explanation, a value in an audit record), every quotation mark and every character that looks like one is removed first (`unquoted`; an apostrophe inside a word stays), so the text cannot close the host's quotation and seem to go on in the host's words. A value a person is asked to confirm is never inside a sentence of the host: it is shown apart, in its own box as a label and value pair, exactly as it is, cleaned only of invisible, direction and control characters, with a note when cleaning changed it (`exactText`). What is shared, copied or saved is exactly the cleaned text the person saw.
- **Host dialogs cannot be covered by the app.** The app region is its own stacking context with `contain: layout paint`, the dialog layer sits after it, modal dialogs use the browser's top layer, and the app region is inert while a dialog is open. Code that draws in the app region must not open top-layer elements (`showModal`, popovers, fullscreen), since those could stack above a host dialog.
- **Approving needs a deliberate press.** Approving buttons (the sheet, the prompt for a request asked later, a confirmation in a dialog or in place, the completing button of the person's own steps, and the button that turns a needed permission on) ignore activation for `ACTIVATION_DELAY_MS` (500 ms) after they appear, after the page becomes visible or the window gains focus, and after they moved or changed size, so a click or key press aimed at what was there before cannot approve. A page in a frame of another page that sets `countFromPointerEntry` counts a press of the mouse from when that mouse came into the page instead of from the focus its press gave, and starts the delays again when the window's size changes (see the host root, above). The sheet, the prompt and a confirmation in a dialog say `Press again to confirm.` to a press of the person's own that came too soon. Confirmations start with focus on the declining button. Nothing is allowed, confirmed, shared or saved without a press by the person, and closing declines.
- **The shell's own controls cannot be covered or restyled by the app.** The app's drawing inside the shell is its own stacking context, clipped to its box (`contain: layout paint`), so nothing it draws reaches the sections, the App info button or the host layer. What the host draws takes its colours, borders, type and focus mark only from the host's own values (`oad-hosted` and `--oad-host-*`, above), which no token of an app can reach. App info, the sheet, the prompt and every host dialog are drawn in the host layer and say that they are shown by this computer; text written by the app is always marked as the app's wherever the host shows it.
- **An ended session stays inert.** The painter keeps its drawing inert and the shell keeps the app's region inert from the end on, whatever opens and closes afterwards.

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
- The playground's policy is `default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' blob:; font-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'`. It permits `'unsafe-eval'` because the runtime's `Host.load` validates the definition in the page with that same JSON Schema validator, `'wasm-unsafe-eval'`, `worker-src` and `connect-src 'self'` for the code worker, its engine binary and the example files, and `img-src blob:` because files the host holds are shown through blob addresses. Remote images are not allowed by this policy, so an image at a web address shows its alternative text in the playground even when the app holds an egress grant. `font-src 'self'` serves the bundled typefaces. Styles need nothing beyond `'self'`: the base styles are a constructable stylesheet and tokens are set through the CSS object model. The page also sets `referrer` to `no-referrer`.

## Playground

`dist/playground.html` runs any example with a visual surface entirely in the page, in the shell a person would use: the runtime's `Host`, `providersFor` from the providers package with the example's sample data (scripted where the sample covers a capability, the reference providers otherwise) and the shell's interaction host, the worker code runner, and `mountLocalApp` with a `ShellRouter` as the approver. There is no server-side logic; the build only writes static files. State lives in memory and is gone when the page closes.

The page has no bar of its own: a small "Playground" control in the page under the shells, outside every shell and never over one, chooses the example (`?example=<name>`, including `support-desk`, this package's own copy of the support dashboard with its main sections listed in `navigation`, in `fixtures/support-desk/`), opens a second person's session on the same instance beside the first (`?people=2`: Pat owns the instance and admits Sam as a member, each in their own shell, so what one does reaches the other), adds the developer part to App info (`?developer=1`) and sets the colour mode (`?mode=light` or `?mode=dark`; the system's otherwise). Files a person chooses go into the providers' file store for that app instance, handed over by that person, and are shown through blob addresses.

## Look page

`dist/look.html` mounts the real painter on hand-built trees through a small session written in the page (`look/session.ts`), with no runtime, no providers and no network. Every scene uses only props, slots and events the core catalog's contracts declare, and the session answers what a person does locally: picking a row, sorting, paging, typing, toggling, opening a dialog.

| Scene (`?scene=`) | What it shows |
| --- | --- |
| `workspace` | A data workspace: a title with its four figures in its band and the caption under it, filters and a data grid of 64 support tickets with a status badge through the cell slot, numbers, money, dates and booleans, single selection, sorting and paging. |
| `record` | The workspace in the shell, with the app's sections, a ticket opened in a panel beside it, "Mark solved" asking for confirmation in place, "Assign to me" failing with the app's words at the button, and App info with its parts. |
| `cards` | Cards with one large value each, a progress bar, a short list and a row of buttons. |
| `form` | A long form with every input kind, help text, required marks and two fields showing a problem. |
| `nested` | Groups nested three deep at mixed emphasis, with a table and a chart inside a card. |
| `controls` | Every core control in its states: default, disabled, invalid, empty, loading, a control drawn in a simpler form and one that failed to draw. |
| `charts` | Each chart kind with one, three and eight series. |
| `tables` | An empty table, multiple selection, fourteen columns, long text in cells and three rows. |

The `record` scene also shows the frame's states nobody reaches on purpose: `&state=loading` (before the app is drawn), `offline` (the connection lost), `ended&reason=<reason>` (the session ended, for each reason the presenter gives), `closed` (an app that did not open) and `turned-off` (something it needs is turned off); `&sections=many` gives it nine sections and `&name=long` a name of sixty characters.

`?mode=dark` or `?mode=light` choose the colour mode (the system's otherwise), and `?design=brand` uses a second design system (`packages/view/test/fixtures/brand.oaddesign.json`) to show that an app's own tokens still give a coherent result. The page passes `assets: './'`, so it uses the bundled typefaces.

## Gallery and browser check

`dist/gallery.html` shows the permission sheet for every example (loaded with the runtime in the page and stand-in providers), a sheet built from hostile requests, the sheet after an update that changed a request (with an optional one as a switch), the prompt for a request asked later, the person's own steps (choosing files, and sharing where the browser has no share sheet), a confirmation an agent asks for, the explanation, report and audit views, and code runs through the worker. `?view=<section>` shows one section with real modal dialogs, `?mode=dark` the dark mode.

```
node scripts/shoot.ts --out <folder> --profile <throwaway folder>
```

serves `dist/`, drives headless Chrome over the DevTools protocol on a pipe, takes screenshots of each section in both modes and at 390 CSS pixels wide, and checks in the real browser that each dialog is modal and labelled, the app region is inert, focus starts away from the approving button and stays inside the sheet under Tab, Escape closes it, no unsafe element or address appears, the page does not scroll sideways at 390 pixels, and the worker returns its results. It does not use `--virtual-time-budget`, because virtual time runs the page's timers ahead of the worker, which works in real time.

`--only look` runs only the look page: every scene in light and dark at 1280 pixels and in light at 390, the `record` scene with its confirmation asked in place (light and dark), its node error and App info, the `workspace`, `cards`, `controls` and `form` scenes with the second design system in both modes, the workspace with a row selected and on its second page, and keyboard focus on a button, a field, a table row and a chart. It also captures the frame's states (`look-frame-*`: loading, offline, each way a session ends, closed, turned off, many sections and a long name, in light at 1280 and 390 pixels and a few in dark) and text at 200 percent (`*-zoom200-light`: the page at twice its size, so 1280 pixels are 640). Each is checked in the browser for something drawn, no control that failed to draw (apart from the one the controls scene breaks on purpose), no sideways scrolling at 390 pixels, text contrast of at least 4.5 to 1 against what is behind it (computed from the styles of every text node and field value, with the worst pairs in the log; for the second design system they are reported, since its colours are its author's), and every pointer target at least 44 pixels in one dimension.

It then opens the playground for each of the eight examples with a visual surface and the support desk fixture, captures the permission sheet as it first appears (light, desktop and 390 pixels), approves it after its activation delay, and captures the app in light and dark at 1280 pixels and in light at 390 pixels (also the first screen at its real size). It checks that something was drawn, that no unsafe element, address, dialog or popover is in the app's region, that no control failed, and that the page does not scroll sideways at 390 pixels. In the light desktop run it opens App info (a labelled modal panel of the host over an inert app) and captures each of its parts, then drives one real interaction per example through the protocol (clicks and typed text: asking to buy something, filing a receipt, saving inspector details, searching tickets, adding a cost, adding cash, playing a word), checks that the view changed as expected, and for the word game that its code ran through the worker. Last, it captures states a person reaches by hand (`scene-*`): a ticket opened beside its list (support desk in light, dark and at 390 pixels, and the support dashboard), a receipt opened beside its list in an app with one section (the expense agent, where the bar keeps the content's edges), the sections at 390 pixels, a request asked later and a confirmation in place in the site inspection, and two people on one instance. `--only <text>` limits the run to shots whose name contains the text.

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. The tests use `happy-dom` for the DOM and run the real sandbox through the worker entry module with a stand-in for the worker boundary.

The painter's tests cover the typefaces (`test/fonts.test.ts`: only the page's own origin, `font-display: swap`) and each of the 29 renderers against hand-built nodes (`test/controls-*.test.ts`: what is drawn, role and name, every event and write with its exact key, name and payload, disabled and hidden states, problems, blocked sources), the painter itself (`test/paint.test.ts`: keyed reconciliation, focus and typing across updates, pacing, pending and refused requests, placeholders, a throwing renderer, modes, dispose), hostile trees (`test/paint-hostile.test.ts`: markup, script addresses and style injection in every string prop of every control) the shell (`test/shell.test.ts`: the app's icon and name and no host bar, sections and choosing one, a panel beside its parent with focus moving in and back, the narrow back button, a node's error in the app's and the host's words announced once, a confirmation asked in place with the rest of the view inert, cut values and the activation delay, a confirmation an agent asks for, an ended session, the connection banner, App info on each of its parts by keyboard, the person's own steps, and the support desk fixture on a runtime in the page with a second person on the same instance, a question about the person's own work elsewhere, the frame's sections and placeholder before the app is drawn, and the rule for a view's leading figures), what an app, an agent or a hidden page can do to the host's interface (`test/safety.test.ts`: the question in place and its Details, withdrawn questions, the end of a session and its reason, the host's controls under hostile tokens, a needed permission turned off and on again with the support desk fixture, one the owner turned off that a member is not told the name of, what a host on a server passes from a failed load, a question that moves, quotation marks, sharing and saving exactly what was shown, the bytes a save hands to the browser and the object address released, and the delay after the page becomes visible), the device's position and clipboard with the browser played by stand-ins (`test/device.test.ts`: what a page says it can do with and without a secure connection, the accuracy flag and no kept position, only latitude, longitude and accuracy sent, refusals, copying and pasting at once, the dialog where the browser copies or pastes only from a press with the beginning of the text and the copy made within the press, Cancel, Escape and a withdrawn question, a browser that refuses outright, text too long, and the dialog built as the dialog of a step of the person's own), the sheet (`test/approver.test.ts`: short titles and the rest one step away, the app's word, marks, a card for one request and rows that open for several, the buttons outside the requests that scroll, the footnote only with nothing optional, the activation delay watching the approving button, what changed in a request, where data goes and the provider's name with hostile values, and a sheet withdrawn by its signal), the press that came too soon and its line (`test/press-again.test.ts`), the delays counted from when the mouse came in, with `countFromPointerEntry` and without it (`test/pointer-entry.test.ts`), pictures held with `holdPictures` (`test/paint-hold-pictures.test.ts`), App info's People, Activity and Developer parts and the audit view of records in outline (`test/info.test.ts`: paging with the cursor as given, "Show earlier", records that stand for several, cascades cut short, dropped events, discarded writes, outlines, and no total of people for a member), and the eight examples with a visual surface (`test/paint-examples.test.ts`: loaded with the runtime and scripted providers, every node drawn, every button pressed and every form filled and submitted, navigation followed and undone, and no request refused as malformed; `OAD_WALK_LOG=1` prints each walk).

## Known limits

- `contained` dialogs are for previews: they do not make the rest of the page inert.
- The sheet does not offer lowering a rate, adding a condition or leaving scopes out; a person can allow, shorten the duration, or say "Not now".
- The approval request does not say why a request is personal or who else it was asked of, so the sheet does not show either; a scope's reason for a tag comes only from its sensitivity and its capability's traits.
- Scope descriptions and contract names come from catalogs in the host's registry and are shown as facts; a host that loads catalogs it does not trust should check them first.
- Runs share one worker and are sent to it one at a time. A run that outlives its time limit plus the grace period costs a new worker.
- Text is English only.
- happy-dom does not implement the browser's top layer, `inert`, layout or a canvas context; those are checked in Chrome by `scripts/shoot.ts`, not by the unit tests. Canvas drawing itself is only checked by looking at screenshots.
- The chart draws at most 2000 records and 24 series, and does not thin out labels beyond skipping category names that would overlap. Its keyboard model is one focus stop with `aria-activedescendant` on SVG marks, which some screen readers announce less well than the data table below it.
- The number field is a text field with the spinbutton role. It reads digits, the locale's group and decimal marks and a leading minus sign, not other numbering systems or exponents.
- Date and time fields are the browser's own; how they look and how their pickers work differs between browsers.
- Compact dates leave out the year when it is the current one, by the clock of the device.
- A renderer that throws while it is created leaves no partial drawing, but one that adds listeners to elements outside its own element before throwing is not undone.
- The playground keeps everything in memory, uses two people (`Pat Example`, the owner, and `Sam Example` with `?people=2`) and cannot show remote images (see the Content Security Policy above).
- Three views side by side are never asked for: a third column leaves the parent and the panel too narrow to read on common windows.
- A box that moves is noticed when a press arrives, by measuring it then; a move and a press inside the same frame of layout are not told apart.
- With `countFromPointerEntry`, a page that the page around moves away and back to the same place while the mouse rests, without any event reaching it, cannot tell: a press then counts as if nothing moved. A touch in a window that has the focus counts as without the option, so a frame moved under the finger is not seen either.
- What "What it does" leads with depends on the topics of the explanation's summary lines; its sentences are generated from the shape of the definition and read more generally than an author's own would.
- A view's leading figures are placed by measuring after each drawing and on resize; a typeface that arrives later is noticed when the document's fonts are ready.
