# Golden files

Each definition under `conformance/0.2/semantic/valid/`, each definition under `conformance/0.2/definitions/valid/` except those `LEFT_OUT` in `test/load.ts` names with a reason, and each example app under `examples/` has two golden files here:

- `<name>.txt`: its explanation, rendered as plain text.
- `<name>.manifest.json`: its agent manifest. An app with no agent surface has one too, with no tools, resources or events.

`test/golden.test.ts` fails when the output differs. After an intended change, regenerate them from `packages/inspect`:

```
OAD_UPDATE_GOLDEN=1 node --test test/golden.test.ts
```

Then read every changed file as the person who will rely on it would, before committing it.
