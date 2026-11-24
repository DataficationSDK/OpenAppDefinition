# Capabilities and grants

A capability is the app's access to something outside it: notifications, a web service, a schedule, the camera. The definition names a contract, such as `core:http`, never a provider: the host connects one. Nothing happens outside the app unless a grant request covers it and someone entitled to answer said yes. A first web read needs the next two sections and the sourced entries of `state`; look up the rest in the reference at the end.

## A capability and its grant request

```json example=weather#/capabilities
{
  "weather": {
    "contract": "core:http",
    "description": "The weather service the forecast comes from.",
    "config": { "origin": "https://weather.example.com" }
  }
}
```

```json example=weather#/grants
{
  "readForecast": {
    "capability": "weather",
    "scopes": ["http.read"],
    "reason": "Read the forecast for the city you choose. Only the city's name is sent.",
    "where": "input.path == '/v1/forecast'",
    "rate": { "count": 48, "per": "P1D" }
  }
}
```

The key of a capability (`weather`) is its alias: steps call `weather.get`, and grant requests name `weather`.

| Capability field | What it is |
| --- | --- |
| `contract` | Required. `core:` and the contract's name. |
| `description` | Required. Why the app uses it, in the person's words. |
| `config` | The contract's settings, such as the `origin` of a web service. May read only `env`. |
| `required` | Default `true`. With `false` the app opens without it, and `capabilities.<alias>.available` says whether it is there. |

| Grant request field | What it is |
| --- | --- |
| `capability` | The alias it covers. |
| `scopes` | The contract's scopes it asks for; each operation needs one. Ask for the fewest. |
| `operations` | Optional: only these operations within the scopes. |
| `reason` | Required. Shown to the person before they answer: say what is read or done, and what is not. |
| `where` | An expression over `input` (the operation's input) and `env`: a call is allowed only when it holds. |
| `rate` | At most `count` calls `per` duration. |
| `duration` | The longest the permission lasts, such as `P90D`. |
| `required` | Default `true`. With `false` the app opens without it (see below). |

Every operation the app uses must be covered by a request for its scope (`grant.uncovered` without one), and a scope the contract lacks is `grant.unknownScope`.

## Web services and web images

A `core:http` capability reaches exactly one `origin`, an https address such as `https://weather.example.com`, and paths under it. Narrow the request with `where` on `input.path`. A response is a `core:HttpResponse`: a read that the service answers with an error status still succeeds, so test `status`.

A web address in a remote prop, such as an image's `source`, makes the host fetch it. That needs an `http.read` grant on a capability whose `origin` is that address's origin: the check reports `egress.ungranted` for a literal address with no such grant, and `egress.originMismatch` for one on another origin. A file a person gave the app needs none.

## When the person is asked

| The request | Is asked |
| --- | --- |
| Every scope "given by use" (choosing a file, taking a photo, sharing) | Never: the person's own act each time is the consent. |
| `"required": true` (the default) | When the app is first opened, before it opens. |
| `"required": false` | When something the person does first needs it. When several people share the app, the reference host asks the owner as the app opens instead, for every request the owner answers. |

With one person, an optional request that nothing a person does needs is never asked. A call made by a rule that time or an event started asks nobody: it fails with `grant.denied`, so what depends on the permission never happens, and nobody sees an error. A host may ask sooner; never count on it.

So:

- **Leave a request required unless the app is useful without it.**
- **When it is optional, give the person a control whose action uses it**, shown only while the request is unanswered. The plant care app asks for its schedule when the first plant is added (`addPlant` calls `wakeAt`), and for notifications when the person presses "Turn on reminders", whose action sends a first notification. No step asks for a permission on its own: the question comes with a call that needs it.

```json example=plants#/surfaces/visual/views/home/body/children/1
{
  "control": "core:button",
  "when": "!grants.reminders.held && !grants.reminders.declined",
  "props": { "label": "Turn on reminders", "icon": "notification" },
  "on": { "press": { "run": "turnOnReminders" } }
}
```

When the point of the app is its reminders, say on the screen that they are off until the person turns them on. A rule that runs by itself asks nobody, so a person who never pressed the button is never reminded, and nothing else tells them:

```json example=plants#/surfaces/visual/views/home/body/children/2
{ "control": "core:text", "when": "!grants.reminders.held", "props": { "value": "=grants.reminders.declined ? 'Reminders are off. You can turn them on in the permissions of the app.' : 'Reminders are off until you turn them on.'", "style": "caption" } }
```

- **A call can be refused.** When the person says no, the call fails with `grant.denied`. Give such a `call` an `onError` so the action still does the rest.
- `grants.<name>.held` is `true` while the permission is in force; `grants.<name>.declined` while a no stands.
- **Ask for few permissions, and say why.** One capability per request, the fewest scopes, `where` and `rate` to narrow it, and a `reason` the person reads before they answer.

## Who answers

Most capabilities act for the app as a whole: the owner answers once, for everyone who uses it. Capabilities marked "personal" below (files, media, location, clipboard, share) act for one person, and each person answers for themselves.

## Working while nobody has the app open

`every` rules, flow timers (`after`) and timed refreshes run only while a person has the app open, unless the app holds a grant on a capability with the `background` trait: in the core catalog, `core:scheduler`. An `every` rule without one is warned about (`trigger.noBackground`) unless it says `"foreground": true`, meaning it is meant to run only while the app is open. The scheduler also lets the app wake itself at a time it chooses (`wakeAt`), and a rule follows the `wake` event: see the plant care example.

The grant must be held before the app is closed. Make its request required, or have an act of the person's call the scheduler first, as adding a plant does. An optional scheduler request that nothing calls may never be asked, and then the work never runs while the app is closed.

## Notifications

`notify.send` notifies the person on whose behalf the work runs: the one who pressed the button, or the person a rule acts for. `notify.sendTo` notifies someone else, by id, and needs the scope `notify.others`. Give `view` to open a view when the notification is opened.

## Using an operation

An operation is used by a `call` step (see `actions`) or, when it only reads, by a sourced state entry (see `state`). Its `with` must give the input the reference below lists: an unknown field is `field.unknown`, a missing required one `field.missing`, and an operation the contract lacks `operation.unknown`.

## Every core capability

<!-- generated: capability-index -->

<!-- generated: capabilities -->

## Next

- `sample-data` to run an app that uses a service without one.
- `actions` for `call`, `onError` and `once`.
- `rules` for following capability events.
