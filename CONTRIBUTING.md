# Contributing

## Layout

| Path | Holds |
| --- | --- |
| `spec/0.2/` | The specification: prose chapters and JSON Schemas under `schema/`. |
| `conformance/0.2/` | Language-neutral fixtures and test vectors any host can run. |
| `catalogs/` | Published catalogs, starting with the core catalog. |
| `examples/` | Example app definitions that pressure-test the spec. |
| `packages/` | The TypeScript reference implementation. |

## Getting started

You need git and Node 24.3 or later. From the root of a clone:

```sh
npm ci
npm run typecheck
npm test
```

There is no build step. Both checks pass on a fresh clone; `npm test` takes about fifteen minutes on a recent machine (see [Running the tests](#running-the-tests)).

## Code conventions

- Node 24.3 or later. Packages are ES modules written in TypeScript and run directly from source with Node's built-in type stripping. There is no build step during development.
- Because of that, use only erasable TypeScript syntax: no `enum`, no `namespace`, no constructor parameter properties. Import siblings with an explicit `.ts` extension and use `import type` for types.
- Each package exposes `src/index.ts` through `exports` in its `package.json`, and has scripts `test` and `typecheck` (`tsc --noEmit -p .`). Every package's `test` script is `node --test --test-timeout=<ms> "test/*.test.ts"`: it runs only the files of `test/` named `*.test.ts`, so `test/` can also hold helpers and scripts that tests start, which are never run as tests. The time limit is 60 seconds a test, and 300 seconds in `authoring`, whose tests start real processes and browsers; a test that needs longer sets its own `timeout`. In `web`, `host` and `authoring`, and for `examples/`, whose test files each start browsers, servers or other processes, `node --test` is started through `scripts/test.ts` at the root, with the same arguments, which runs at most 6 files at a time, or fewer where node's own default (one less than the processors) is smaller.
- Tests use `node:test` and `node:assert/strict`, live in `test/` beside `src/`, and are named `*.test.ts`. A test that waits for something waits for that thing to happen, with a time limit only to stop a hang, never a fixed pause that a busy machine can outlast.
- Keep runtime dependencies to a minimum. Add one only when writing it ourselves would be unreasonable.
- Errors that cross a package boundary carry a stable `code`. Codes for failures a running app can observe come from the spec's error list; library errors use their own documented codes.

## Running the tests

- `npm test` at the root runs every package's tests, one package after another, then the tests of `examples/`. `npm test` in a package's folder runs that package's tests alone, and `node --test test/<file>.test.ts` there runs one file.
- On a machine that is busy with other work, `OAD_TEST_CONCURRENCY=<n>` sets how many test files the suites that start browsers and servers run at once.
- Tests that drive a real browser are skipped unless `OAD_CHROME` holds the path of a Chrome or Chromium binary. Each starts its own browser with a profile of its own in the system's temporary folder, and ends it when the test ends. Whatever a page downloads is saved inside that profile, never in the Downloads folder of whoever runs the tests, because every test, helper and script starts its browser through `startChrome` in `packages/host/test/start-chrome.ts`, and `test/start-chrome-sources.test.ts` in that package fails for any file that starts one another way.
- Tests write only to the system's temporary folder (`TMPDIR` where it is set), never into the checkout.

## A good change

- It does one thing, and says what in its commit messages. The first line of a commit names the part it changes and says what changed, as a sentence: for example `Web: the picture script searches for a word as a person would type it`.
- It comes with tests. A fix comes with a test that fails without it; new behaviour comes with tests that show it working and refusing what it should refuse.
- `npm run typecheck` and `npm test` pass at the root. A pull request runs both, as well as the sign-off check below.
- The README of each package it changes still describes what the package does. Documentation follows the writing conventions below.
- Every commit is signed off (see [Sign your work](#sign-your-work)).

## Writing conventions

- Spec text uses RFC 2119 key words and stands alone: it never refers to planning notes, internal milestones or private documents.
- Use plain punctuation. Do not use em dashes.
- Every example in the spec must validate against the schema.

## Sign your work

Contributions are taken under the [Developer Certificate of Origin 1.1](https://developercertificate.org/), with no contributor license agreement. Read the certificate's full text there. In short, by signing off a commit you certify that:

- (a) you created the contribution, in whole or in part, and have the right to submit it under the project's open source license;
- (b) or it is based on earlier work that, as far as you know, is under a suitable open source license that lets you submit it, with your changes, under the project's license;
- (c) or it was given to you directly by someone who certified (a), (b) or (c), and you have not changed it;
- (d) and you understand that the project and your contribution are public, and that a record of the contribution, your sign-off and the personal details in it included, is kept indefinitely and may be passed on with the project.

You sign off by ending the commit message with a line of this form:

```text
Signed-off-by: Your Name <you@example.org>
```

`git commit -s` (or `--signoff`) adds that line for you, from your `user.name` and `user.email`.

To sign off afterwards:

- The last commit: `git commit --amend --signoff --no-edit`.
- Several commits, for instance every commit of your branch since it left `main`: `git rebase --signoff main`. To sign off only the last three: `git rebase --signoff HEAD~3`.
- Then update the pull request with `git push --force-with-lease`.

A check on every pull request reads each commit that is not a merge and fails when:

- the commit has no `Signed-off-by:` line, or one that is not of the form `Name <address>`;
- a sign-off's address is neither the commit's author's nor its committer's address (letter case aside), since each person signs off for themselves;
- the author's or a sign-off's address is a no-reply address of the git host. The certificate is a record of who submitted the work, so the address must be one that reaches you. Set it with `git config user.email` before you commit.

The check makes no exception for commits made by tools or bots.

Contributions are licensed under the Apache License 2.0, the license in [LICENSE](LICENSE) (see its section 5, "Submission of Contributions").
