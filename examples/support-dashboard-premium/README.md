# Support plus: the support dashboard with a premium chart

> "Use the premium charts from that new catalog in my dashboard."

## What it does

The support dashboard from `../support-dashboard/`, named "Support plus", with the same two sections (Tickets, with the figures, the list and each ticket opened beside it; and Overview), unchanged except for the priority chart on Overview, which is now drawn by `breakdownChart` from a commercial catalog (`../catalogs/com.example.premium-charts.oadcatalog.json`). The vendor chart adds a target reference line, value labels and an export button that saves the chart or its data to a file the user picks. On a host that cannot provide the vendor control, the node's `fallback` draws the same data with the core chart and the dashboard works as before.

## What it asks for

One permission: reading the help desk's tickets, at most 600 reads an hour. A host with a real help desk asks for it when the app first opens; the sample tickets are nobody's, so the reference hosts give it without asking. Saving the chart or its data is never asked ahead: the person picks the place each time, and that choice is the permission (App info says "You choose each time").

## Run it

From the repository's root, with the plain dashboard's folder as a registry, so the host can check the dashboard this one derives from:

```sh
node packages/cli/bin/oad.js run examples/support-dashboard-premium/support-dashboard-premium.oad.json --registry examples/support-dashboard
```

Open the address it prints and allow reading the tickets. The vendor chart's module cannot be fetched (see the notes), so Overview shows the fallback chart.

## What it exercises

- **A second catalog** under the alias `charts`, with a control contract that accepts every core chart prop with the same meaning, plus its own.
- **`fallback`** on the chart node: the core chart with the same props and the same `select` handler.
- **Vendor contract metadata** in the catalog: `distribution` (a commercial license, `paid` pricing with terms, provenance), `conformance` (a partial pass of a conformance suite), `implementations` (a web module with a digest) and `requires` (the chart needs `files.save` from the core `files` capability for its export button).
- **Covering `requires`:** the definition declares `core:files` as an optional capability and requests `files.save` as an optional grant, so declining it costs only the export button.
- **`meta.derivedFrom`** names the plain dashboard and pins its digest (checked by the tests).
- **A signature sidecar.** `com.example.premium-charts.oadcatalog.sig.json` holds an Ed25519 signature over the catalog's digest. The public key is pinned in `../catalogs/keys.json` under its `keyId`, and the tests verify both the digest and the signature.

## Notes

- The vendor, its URLs and its module are fictional. The implementation `digest` is a placeholder in the right format, not the digest of a real file, so a host that tries to fetch the module will fail and use the fallback. That exercises the fallback path, but do not read the digest as meaningful.
- Re-signing after any change to the catalog requires the private key, which is not part of the repository; change the catalog, and the signature test will fail until it is re-signed.
- `sample-data.json` is the same as the plain dashboard's: the vendor chart calls no operation the app can see.
