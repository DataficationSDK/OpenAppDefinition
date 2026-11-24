# Sample data

A sample document answers for a service, so that an app that reads from one can run without it: to try the app, to show it, and to test it. The host's scripted providers return the sample's answers as if the service had given them. The definition does not change: the same file runs against the real service when the host connects one.

## The shape

```json sample=weather
{
  "weather": {
    "get": {
      "status": 200,
      "headers": { "content-type": "application/json" },
      "body": {
        "city": "Lisbon",
        "now": 18,
        "days": [
          { "date": "2026-11-13", "high": 19, "low": 12, "summary": "Sunny" },
          { "date": "2026-11-14", "high": 17, "low": 11, "summary": "Showers" },
          { "date": "2026-11-15", "high": 16, "low": 10, "summary": "Cloudy" }
        ]
      }
    }
  }
}
```

- Each top-level key is a capability alias of the definition, here `weather`.
- Under it, each key is an operation of that capability's contract, here `get`.
- The value is the operation's output, exactly as the contract types it: a `core:http` `get` returns a `core:HttpResponse` with `status`, `headers` and `body`. Every call returns a copy of the same value, whatever its input.
- An operation with no answer in the sample fails when it is called, with a message that names the alias and the operation. Give an answer for every operation the app calls on that capability.

Run the app with it:

```sh
oad run weather.oad.json --sample weather.sample.json
```

A look at the app, and `oad run` without `--sample`, read a `sample-data.json` beside the definition when there is one. When an answer does not fit the operation's output type, the host warns as the app starts, naming the path in the sample.

## Which capabilities need one

Write sample answers for capabilities that reach a service: `core:http` and contracts from other catalogs. A core capability the sample does not name is served by the host's own implementation: notifications, the schedule, records, files and the device capabilities work on the reference host without a sample. A `core:http` capability the sample does not name reaches the real address in its `origin`.

## Writing good answers

- **Make the answer look like the real service.** The app's expressions read the answer's fields (`state.forecast.body.days` above), so name the fields as the service does.
- **Use the dates the app expects.** An app that filters by date shows nothing if every sample date is in the past. Pick dates near the day you run it, or let the app's own logic cope.
- **Keep it small.** Three rows show a list; twenty show paging.
- **Answers per person.** Under the top-level key `$person`, each key is a person's id and holds answers for that person only, in the same shape as the whole document. Everyone else gets the answers at the top level.
- **Errors.** A sample cannot make a call fail; an app's error handling is tried by leaving the operation out of the sample, which makes its calls fail.

## What a sample does not do

It does not deliver capability events (such as a record changing), and it does not remember what the app wrote: a write operation returns its sample answer and changes nothing that a later read returns.

## Next

- `capabilities` for the operations and their output types.
- `state` for sourced entries that read them.
- `start` for how to work: write, check, look, change.
