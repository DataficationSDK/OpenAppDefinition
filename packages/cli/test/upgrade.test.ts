import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, digest, link, replayHistory } from '@openappdefinition/core';
import { explainChange } from '@openappdefinition/inspect';
import { CORE_CHANGES_NOT_WIDER, CORE_SCOPES_WIDER } from '../src/reach.ts';
import { upgradeDocument } from '../src/upgrade.ts';
import { readJson, repo, run, tempDir, writeJson } from './helpers.ts';

type Def = Record<string, any>;

const CORE = 'org.openappdefinition.core';
const DESIGN = 'org.openappdefinition.design.default';
const fixtures = join(repo, 'packages/cli/test/fixtures/upgrade');
// What upgrading each 0.1 definition under `fixtures` gives, one folder per app, so a folder can serve as a registry.
const upgraded = join(fixtures, 'upgraded');
// The 0.2 definition the premium dashboard derives from.
const origin = join(fixtures, 'origin/support-dashboard.oad.json');
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A small OAD 0.1 definition; `edit` adds what a test needs. */
function app01(edit: (d: Def) => void = () => {}): Def {
  const d: Def = {
    $schema: 'https://openappdefinition.org/schema/0.1/definition.schema.json',
    oad: '0.1', id: 'com.example.upgrade', version: '1.0.0', meta: { name: 'Upgrade', description: 'An app to upgrade.' },
    uses: { catalogs: { core: { id: CORE, version: '^0.1.0' } }, design: { id: DESIGN, version: '^0.1.0' } },
    state: { count: { type: 'number', initial: 0 } },
    actions: { add: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
  };
  edit(d);
  return d;
}

const TICKETS = (d: Def): void => {
  d.capabilities = { tickets: { contract: 'core:records', description: 'Tickets.', config: { collection: 'tickets' } } };
  d.grants = {
    work: { capability: 'tickets', scopes: ['records.read', 'records.write'], reason: 'Read and change tickets.' },
    clear: { capability: 'tickets', scopes: ['records.delete'], reason: 'Delete tickets.' },
  };
};

interface Result {
  code: number;
  stdout: string;
  stderr: string;
  json: Def;
}

/** Writes `doc` into a fresh folder and upgrades it, once as text and once as JSON. */
async function upgrade(doc: unknown, extra: string[] = [], name = 'app.oad.json'): Promise<Result & { dir: string; file: string; done: () => void }> {
  const t = tempDir();
  const file = join(t.dir, name);
  writeJson(file, doc);
  const r = await run(['upgrade', file, ...extra]);
  const j = await run(['upgrade', file, '--json', ...extra.filter((a) => a !== '--in-place')]);
  return { ...r, json: JSON.parse(j.stdout), dir: t.dir, file, done: t.done };
}

test('the version marker, $schema and the core catalog and design system ranges are rewritten, and the result is printed', async () => {
  const r = await upgrade(app01());
  try {
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out, app01((d) => {
      d.$schema = 'https://openappdefinition.org/schema/0.2/definition.schema.json';
      d.oad = '0.2';
      d.uses.catalogs.core.version = '^0.2.0';
      d.uses.design.version = '^0.2.0';
    }));
    assert.match(r.stderr, /Rewritten:\n  - \/oad: the version marker oad is now "0\.2"/);
    assert.match(r.stderr, /\/uses\/catalogs\/core\/version: the core catalog is used at version \^0\.2\.0 \(it was \^0\.1\.0\)/);
    assert.match(r.stderr, /the upgraded definition passes its 0\.2 checks \(0 errors, 0 warnings\)/);
    assert.deepEqual(r.json.decisions, []);
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.rewrites.map((x: Def) => x.code), ['version', 'schema', 'coreRange', 'coreRange']);
    assert.deepEqual(readdirSync(r.dir), ['app.oad.json'], 'printing writes nothing');
  } finally {
    r.done();
  }
});

test('a records request is limited to what its scopes covered in 0.1, so the upgrade does not widen it', async () => {
  const r = await upgrade(app01(TICKETS));
  try {
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.grants.work.operations, ['list', 'get', 'changed', 'create', 'update']);
    assert.equal(out.grants.clear.operations, undefined, 'a request whose scopes gained nothing is left as it was');
    assert.match(r.stderr, /the request work is limited to list, get, changed, create, update, what its scopes covered in 0\.1/);
    assert.deepEqual(r.json.wider, [], 'a request the rewrite keeps to what it covered is not wider');
    // Asked of the 0.2 change report, the upgraded request covers nothing the 0.1 request did not.
    const naive = clone(out);
    delete naive.grants.work.operations;
    const d = await run(['diff', '--json', writeTo(r.dir, 'compensated.oad.json', out), writeTo(r.dir, 'naive.oad.json', naive)]);
    const change = JSON.parse(d.stdout);
    assert.ok(change.permissions.some((c: Def) => c.widens), 'without operations the request would cover more');
  } finally {
    r.done();
  }
});

function writeTo(dir: string, name: string, doc: unknown): string {
  const path = join(dir, name);
  writeJson(path, doc);
  return path;
}

test('a catalog names a core contract through the core catalog it now uses, and a design system and a history are upgraded', async () => {
  const catalog = readJson(join(fixtures, 'premium-charts.oadcatalog.json'));
  const c = await upgrade(catalog, [], 'charts.oadcatalog.json');
  try {
    assert.equal(c.code, 0, c.stderr);
    const out = JSON.parse(c.stdout);
    assert.equal(out.oadCatalog, '0.2');
    assert.deepEqual(out.uses, { catalogs: { core: { id: CORE, version: '^0.2.0' } } });
    assert.deepEqual(Object.keys(out).slice(0, Object.keys(out).indexOf('uses') + 1).at(-2), 'meta', 'uses follows meta');
    assert.equal(out.contracts.breakdownChart.requires[0].contract, 'core:files');
    assert.equal(out.contracts.breakdownChart.conformance[0].version, '0.1.0', 'a recorded conformance result is not claimed for 0.2');
    assert.ok(c.json.notes.some((n: Def) => n.code === 'conformance'));
  } finally {
    c.done();
  }
  const design = await upgrade(readJson(join(fixtures, 'default.oaddesign.json')), [], 'default.oaddesign.json');
  try {
    assert.equal(design.code, 0, design.stderr);
    assert.equal(JSON.parse(design.stdout).oadDesign, '0.2');
  } finally {
    design.done();
  }
  const doc = app01();
  const history = { oadHistory: '0.1', id: doc.id, entries: [{ version: '1.0.0', at: '2026-01-01T00:00:00Z', by: { kind: 'person', id: 'ana' }, intent: 'Start', patch: [{ op: 'add', path: '', value: doc }], digest: await digest(doc) }] };
  const h = await upgrade(history, [], 'app.oad.history.json');
  try {
    assert.equal(h.code, 0, h.stderr);
    const out = JSON.parse(h.stdout);
    assert.equal(out.oadHistory, '0.2');
    assert.deepEqual(out.entries, history.entries, 'the entries record what was, and are kept');
  } finally {
    h.done();
  }
});

/** Each kind of decision the upgrade itself finds, with the pointer it names. */
const DECISIONS: [string, Def, string, string][] = [
  ['a core catalog range that cannot be rewritten', app01((d) => { d.uses.catalogs.core.version = '<0.2.0'; }), 'coreRange', '/uses/catalogs/core/version'],
  ['a schedule that says nothing of open and change', app01((d) => { TICKETS(d); d.state.tickets = { type: 'any', source: { call: 'tickets.list', with: {}, refresh: { every: 'PT1H' } } }; }), 'refreshOn', '/state/tickets/source/refresh'],
  ['a patch whose with reads the outer index', app01((d) => {
    d.state.list = { type: 'any[]', initial: [] };
    d.actions.renumber = { description: 'Renumber.', steps: [{ each: 'state.list', as: 'row', do: [{ patch: 'state.list', where: 'item.id == row.id', with: { pos: '=index', label: "='index'" } }] }] };
  }), 'patchScope', '/actions/renumber/steps/0/do/0/with'],
  ['an included definition pinned by digest', app01((d) => { d.uses.definitions = { part: { id: 'com.example.part', version: '^1.0.0', digest: 'sha256-0Kww2dABHeGdyVIPBidFzO-3dWsFFBAgSCXf8_jCC7M' } }; }), 'partDigest', '/uses/definitions/part/digest'],
  ['a local name that is now a root', app01((d) => { d.actions.add.steps.push({ each: '[1, 2]', as: 'grants', do: [{ set: 'state.count', to: '=grants' }] }); }), 'name.shadowsRoot', '/actions/add/steps/1/as'],
];

for (const [what, doc, code, pointer] of DECISIONS) {
  test(`a decision is listed, not made: ${what}`, async () => {
    const r = await upgrade(doc);
    try {
      assert.equal(r.code, 1);
      const found = r.json.decisions.find((d: Def) => d.code === code);
      assert.ok(found !== undefined, JSON.stringify(r.json.decisions));
      assert.equal(found.pointer, pointer);
      assert.ok(found.choices.length > 0);
      assert.match(r.stderr, /Needs a decision:/);
      assert.ok(r.stderr.includes(`  - ${pointer}: `), r.stderr);
      assert.match(r.stderr, /decisions? open/);
    } finally {
      r.done();
    }
  });
}

test('a catalog that requires a contract of another catalog by id needs a decision, since its version cannot be known', async () => {
  const catalog = readJson(join(fixtures, 'premium-charts.oadcatalog.json'));
  catalog.contracts.breakdownChart.requires[0].contract = 'com.example.other:thing';
  const r = await upgrade(catalog, [], 'charts.oadcatalog.json');
  try {
    assert.equal(r.code, 1);
    assert.deepEqual(r.json.decisions.map((d: Def) => [d.code, d.pointer]), [['requiresCatalog', '/contracts/breakdownChart/requires/0/contract']]);
    assert.equal(JSON.parse(r.stdout).contracts.breakdownChart.requires[0].contract, 'com.example.other:thing', 'it is left as it was');
  } finally {
    r.done();
  }
});

test('rules 0.2 made stricter are decisions with choices, at the pointer the check reports', async () => {
  const manifest = readJson(join(repo, 'conformance/0.2/semantic/invalid/manifest.json')) as { file: string; code: string; pointer: string }[];
  const codes = ['write.sharedDirect', 'view.handlerStep', 'action.confirmBypassed', 'flow.fieldWrite', 'state.readonly'];
  for (const code of codes) {
    const entry = manifest.find((m) => m.code === code)!;
    const doc = readJson(join(repo, 'conformance/0.2/semantic/invalid', entry.file));
    doc.oad = '0.1';
    for (const ref of Object.values(doc.uses?.catalogs ?? {}) as Def[]) if (ref.id === CORE) ref.version = '^0.1.0';
    const r = await upgrade(doc, ['--registry', join(repo, 'conformance/0.2/semantic/registry')]);
    try {
      assert.equal(r.code, 1, code);
      const found = r.json.decisions.find((d: Def) => d.code === code && d.pointer === entry.pointer);
      assert.ok(found !== undefined, `${code}: ${JSON.stringify(r.json.decisions)}`);
      assert.ok(found.choices.length > 0);
      assert.ok(r.json.diagnostics.some((d: Def) => d.code === code), 'the diagnostic is printed as well');
    } finally {
      r.done();
    }
  }
});

test('notes say what 0.2 states differently without changing the exit status', async () => {
  const r = await upgrade(app01((d) => {
    d.state.secret = { type: 'number', initial: 0, sensitive: true };
    d.state.double = { type: 'number', derive: 'state.secret * 2' };
    d.actions.add.allow = 'user.id == "x" || user.id != "y"';
  }));
  try {
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.json.notes.map((n: Def) => n.code).sort(), ['derivedSensitive', 'userId']);
    assert.match(r.stderr, /Good to know:/);
    assert.equal(JSON.parse(r.stdout).state.double.sensitive, undefined, 'nothing is exposed to keep old behaviour');
  } finally {
    r.done();
  }
});

test('upgrading the 0.1 examples gives their 0.2 forms, or lists exactly the decisions they need', async () => {
  const registry = ['--registry', join(repo, 'examples/catalogs')];
  // Approval travels on the command line of the examples whose requests cover more under the 0.2 core catalog.
  const approval: Record<string, string[]> = { 'purchase-approval': ['--approved-by', 'person:ana'] };
  for (const name of ['trip-savings', 'purchase-approval']) {
    const r = await run(['upgrade', join(fixtures, name, `${name}.oad.json`), ...registry, ...(approval[name] ?? [])]);
    assert.equal(r.code, 0, `${name}: ${r.stderr}`);
    assert.deepEqual(JSON.parse(r.stdout), readJson(join(upgraded, name, `${name}.oad.json`)), name);
  }
  // Without the approval, the escalation's background scope, which covers more in 0.2, holds the upgrade back.
  const unapproved = await run(['upgrade', '--json', join(fixtures, 'purchase-approval/purchase-approval.oad.json'), ...registry]);
  assert.equal(unapproved.code, 3);
  assert.deepEqual(JSON.parse(unapproved.stdout).wider.map((w: Def) => [w.code, w.pointer, w.subject]), [['description', '/grants/escalateUnattended', 'scheduler.background']]);
  assert.equal(JSON.parse(unapproved.stdout).document, undefined);
  // A records request is kept to what it covered, and the origin it derives from is named by its 0.1 digest.
  const premiumFile = join(fixtures, 'support-dashboard-premium/support-dashboard-premium.oad.json');
  const premiumHeld = JSON.parse((await run(['upgrade', '--json', premiumFile, ...registry])).stdout);
  assert.deepEqual(premiumHeld.wider.map((w: Def) => [w.code, w.pointer]), [['givenByUse', '/grants/chartExport']], 'saving a chart is no longer asked in advance');
  const premium = await run(['upgrade', '--json', premiumFile, ...registry, '--approved-by', 'person:ana']);
  assert.equal(premium.code, 1, premium.stderr);
  const pr = JSON.parse(premium.stdout);
  assert.deepEqual(pr.decisions.map((d: Def) => [d.code, d.pointer]), [['derivedFromDigest', '/meta/derivedFrom/digest']]);
  assert.deepEqual(pr.diagnostics, []);
  const p = pr.document;
  assert.deepEqual(p.grants.readTickets.operations, ['list', 'get', 'changed']);
  delete p.grants.readTickets.operations;
  p.meta.derivedFrom.digest = await digest(readJson(origin));
  assert.deepEqual(p, readJson(join(upgraded, 'support-dashboard-premium/support-dashboard-premium.oad.json')));
  // The part is pinned to its 0.1 content, and the file its source hint names holds its 0.2 form.
  const t = tempDir();
  let planner: Awaited<ReturnType<typeof run>>;
  try {
    writeJson(join(t.dir, 'trip-planner', 'trip-planner.oad.json'), readJson(join(fixtures, 'trip-planner/trip-planner.oad.json')));
    writeJson(join(t.dir, 'trip-savings', 'trip-savings.oad.json'), readJson(join(upgraded, 'trip-savings/trip-savings.oad.json')));
    planner = await run(['upgrade', '--json', join(t.dir, 'trip-planner', 'trip-planner.oad.json'), ...registry]);
  } finally {
    t.done();
  }
  const pj = JSON.parse(planner.stdout);
  assert.equal(planner.code, 1);
  assert.deepEqual(pj.decisions.map((d: Def) => [d.code, d.pointer]), [['partDigest', '/uses/definitions/tripSavings/digest']]);
  assert.deepEqual(pj.diagnostics.map((d: Def) => d.code), ['uses.digestMismatch']);
  pj.document.uses.definitions.tripSavings.digest = await digest(readJson(join(upgraded, 'trip-savings/trip-savings.oad.json')));
  assert.deepEqual(pj.document, readJson(join(upgraded, 'trip-planner/trip-planner.oad.json')), 'with the choice made, it is the 0.2 form');
  // The shuffle numbers tiles by the outer position, which 0.2 reads as the tile's own.
  const game = await run(['upgrade', '--json', join(fixtures, 'word-game/word-game.oad.json'), ...registry]);
  assert.equal(game.code, 1);
  assert.deepEqual(JSON.parse(game.stdout).decisions.map((d: Def) => [d.code, d.pointer]), [['patchScope', '/actions/shuffleTiles/steps/0/do/0/with']]);
});

test('upgrading twice changes nothing the second time', async () => {
  const t = tempDir();
  try {
    for (const name of ['trip-savings', 'purchase-approval', 'word-game']) {
      const file = join(t.dir, `${name}.oad.json`);
      writeFileSync(file, readFileSync(join(fixtures, name, `${name}.oad.json`)));
      const first = await run(['upgrade', file, '--out', file.replace('.oad.json', '.up.oad.json'), '--registry', join(repo, 'examples/catalogs'), '--approved-by', 'person:ana']);
      assert.ok(first.code === 0 || first.code === 1, first.stderr);
      const upgraded = file.replace('.oad.json', '.up.oad.json');
      const before = readFileSync(upgraded, 'utf8');
      for (const extra of [[], ['--in-place'], ['--json']]) {
        const again = await run(['upgrade', upgraded, ...extra]);
        assert.equal(again.code, 0, name);
        if (extra[0] === '--json') assert.equal(JSON.parse(again.stdout).status, 'current');
        else assert.equal(again.stdout, '');
        assert.match(again.stderr + again.stdout, /already OAD 0\.2, so it is left alone/);
      }
      assert.equal(readFileSync(upgraded, 'utf8'), before);
    }
  } finally {
    t.done();
  }
});

test('--in-place replaces the file only when the result passes with no decision open; --out and --dry-run work either way', async () => {
  const t = tempDir();
  try {
    const clean = join(t.dir, 'clean.oad.json');
    writeJson(clean, app01());
    const dry = await run(['upgrade', clean, '--in-place', '--dry-run']);
    assert.equal(dry.code, 0, dry.stderr);
    assert.match(dry.stdout, /Dry run: nothing was written\./);
    assert.equal(readJson(clean).oad, '0.1');
    const ok = await run(['upgrade', clean, '--in-place']);
    assert.equal(ok.code, 0, ok.stderr);
    assert.match(ok.stdout, /Wrote .*clean\.oad\.json\./);
    assert.equal(readJson(clean).oad, '0.2');

    const open = join(t.dir, 'open.oad.json');
    writeJson(open, DECISIONS[1]![1]);
    const original = readFileSync(open, 'utf8');
    const refused = await run(['upgrade', open, '--in-place']);
    assert.equal(refused.code, 1);
    assert.match(refused.stdout, /Nothing was written: 1 decision remain.*the 0\.1 file is kept until they are made; write the result elsewhere with --out/);
    assert.equal(readFileSync(open, 'utf8'), original);
    const out = join(t.dir, 'open-0.2.oad.json');
    const elsewhere = await run(['upgrade', open, '--out', out]);
    assert.equal(elsewhere.code, 1, 'a decision is still open');
    assert.equal(readJson(out).oad, '0.2');
    assert.deepEqual(readdirSync(t.dir).sort(), ['clean.oad.json', 'open-0.2.oad.json', 'open.oad.json'], 'no other file is written');
  } finally {
    t.done();
  }
});

test('a history beside a file upgraded in place records the upgrade, so it still reproduces the file', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'app.oad.json');
    const doc = app01();
    writeJson(file, doc);
    const sidecar = join(t.dir, 'app.oad.history.json');
    writeJson(sidecar, { oadHistory: '0.1', id: doc.id, entries: [{ version: '1.0.0', at: '2026-01-01T00:00:00Z', by: { kind: 'person', id: 'ana' }, intent: 'Start', patch: [{ op: 'add', path: '', value: doc }], digest: await digest(doc) }] });
    const without = await run(['upgrade', file, '--in-place']);
    assert.equal(without.code, 2);
    assert.match(without.stderr, /a history is beside the file .*; give --by person:<id> or --by agent:<id>/);
    assert.equal(readJson(file).oad, '0.1');
    const r = await run(['upgrade', file, '--in-place', '--by', 'person:ana']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Recorded the upgrade in the history .*app\.oad\.history\.json \(2 entries\)\./);
    const history = readJson(sidecar);
    assert.equal(history.oadHistory, '0.2');
    assert.equal(history.entries[1].intent, 'Upgraded from OAD 0.1 to 0.2');
    assert.deepEqual(history.entries[1].by, { kind: 'person', id: 'ana' });
    assert.deepEqual((await replayHistory(history)).document, readJson(file));
    const usage = await run(['upgrade', file, '--by', 'person:ana']);
    assert.equal(usage.code, 2);
    assert.match(usage.stderr, /used only with --in-place/);
  } finally {
    t.done();
  }
});

test('documents that are not OAD 0.1 are refused, and a signature cannot be upgraded', async () => {
  for (const [doc, pattern] of [
    [{ ...app01(), oad: '0.3' }, /it is written for OAD 0\.3; upgrade rewrites OAD 0\.1 documents as 0\.2/],
    [{ name: 'not oad' }, /it has no OAD version marker/],
    [{ oadSignature: '0.1', digest: 'sha256-x' }, /a signature covers the exact content it signed, so it cannot be upgraded/],
  ] as const) {
    const r = await upgrade(doc);
    try {
      assert.equal(r.code, 1);
      assert.match(r.stderr, pattern);
      assert.equal(r.stdout, '');
      assert.equal(r.json.status, 'refused');
    } finally {
      r.done();
    }
  }
});

test('an upgraded file with a signature beside it is noted, since the signature no longer matches', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'app.oad.json');
    writeJson(file, app01());
    writeJson(join(t.dir, 'app.oad.sig.json'), { oadSignature: '0.1' });
    const r = await run(['upgrade', file, '--in-place']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /a signature is beside the file, and it no longer matches the upgraded content: sign the file again/);
  } finally {
    t.done();
  }
});

test('upgrade option rules are enforced', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'app.oad.json');
    writeJson(file, app01());
    for (const [argv, pattern] of [
      [['upgrade'], /missing <file>/],
      [['upgrade', file, '--out', 'x.json', '--in-place'], /not both/],
      [['upgrade', file, '--out', '-'], /--out names a file/],
      [['upgrade', '-'], /not standard input/],
      [['upgrade', file, '--in-place', '--by', 'robot:x'], /--by must be person:<id> or agent:<id>/],
    ] as const) {
      const r = await run([...argv]);
      assert.equal(r.code, 2, argv.join(' '));
      assert.match(r.stderr, pattern);
    }
  } finally {
    t.done();
  }
});

/** Requests on the two core scopes whose reach grew in 0.2. */
const REACH = (d: Def): void => {
  d.capabilities = { timer: { contract: 'core:scheduler', description: 'Timers.' }, files: { contract: 'core:files', description: 'Files.' } };
  d.grants = {
    tick: { capability: 'timer', scopes: ['scheduler.background'], reason: 'Remind even when the app is closed.' },
    open: { capability: 'files', scopes: ['files.read'], reason: 'Read a file.' },
  };
};

test('a request that covers more under the 0.2 core catalog holds the upgrade back until a person approves', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'app.oad.json');
    writeJson(file, app01(REACH));
    const original = readFileSync(file, 'utf8');
    const out = join(t.dir, 'out.oad.json');
    for (const extra of [[], ['--out', out], ['--in-place'], ['--dry-run'], ['--in-place', '--dry-run']]) {
      const r = await run(['upgrade', file, ...extra]);
      assert.equal(r.code, 3, extra.join(' '));
      assert.match(r.stdout, /\nWider than before:\n  - \/grants\/tick: under the scope scheduler\.background the app now also refreshes its data on a schedule/);
      assert.match(r.stdout, /  - \/grants\/open: the scope files\.read now also covers photos and recordings the person takes, files the app saved/);
      assert.match(r.stdout, /  - \/grants\/open: nobody is asked for this request any more: in 0\.2 its scope files\.read is given by use/);
      assert.match(r.stdout, /Nothing was written: .*run the command again with --approved-by person:<id>/);
      assert.ok(!r.stdout.includes('"oad"'), 'the upgraded document is not printed');
      assert.equal(readFileSync(file, 'utf8'), original);
      assert.deepEqual(readdirSync(t.dir), ['app.oad.json'], 'nothing is written anywhere');
    }
    const j = await run(['upgrade', file, '--json']);
    assert.equal(j.code, 3);
    const outcome = JSON.parse(j.stdout);
    assert.equal(outcome.document, undefined);
    assert.deepEqual(outcome.consent, { needed: true });
    assert.deepEqual(outcome.wider.map((w: Def) => [w.code, w.pointer, w.subject]), [
      ['description', '/grants/tick', 'scheduler.background'],
      ['givenByUse', '/grants/open', undefined],
      ['description', '/grants/open', 'files.read'],
    ]);
    for (const w of outcome.wider) assert.ok(!/[.]$/.test(w.message) && w.message.split('; ').length <= 2, 'one sentence each');

    const agent = await run(['upgrade', file, '--approved-by', 'agent:helper']);
    assert.equal(agent.code, 2);
    assert.match(agent.stderr, /--approved-by must be person:<id>: only a person can agree to a change/);

    const approved = await run(['upgrade', file, '--out', out, '--approved-by', 'person:ana']);
    assert.equal(approved.code, 0, approved.stderr);
    assert.match(approved.stdout, /Approved by person:ana: the upgraded app may do more, as listed under "Wider than before"\./);
    assert.equal(readJson(out).oad, '0.2');
    const printed = await run(['upgrade', file, '--approved-by', 'person:ana', '--json']);
    assert.equal(printed.code, 0);
    assert.deepEqual(JSON.parse(printed.stdout).consent, { needed: true, approvedBy: { kind: 'person', id: 'ana' } });
    assert.equal(JSON.parse(printed.stdout).document.oad, '0.2');
  } finally {
    t.done();
  }
});

test('an approved upgrade in place records the approver in the history', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'app.oad.json');
    const doc = app01(REACH);
    writeJson(file, doc);
    const sidecar = join(t.dir, 'app.oad.history.json');
    writeJson(sidecar, { oadHistory: '0.1', id: doc.id, entries: [{ version: '1.0.0', at: '2026-01-01T00:00:00Z', by: { kind: 'person', id: 'ana' }, intent: 'Start', patch: [{ op: 'add', path: '', value: doc }], digest: await digest(doc) }] });
    const history = readFileSync(sidecar, 'utf8');
    const held = await run(['upgrade', file, '--in-place', '--by', 'agent:upgrader']);
    assert.equal(held.code, 3);
    assert.equal(readFileSync(sidecar, 'utf8'), history, 'the history is not touched');
    assert.equal(readJson(file).oad, '0.1');
    const r = await run(['upgrade', file, '--in-place', '--by', 'agent:upgrader', '--approved-by', 'person:ana']);
    assert.equal(r.code, 0, r.stderr);
    const h = readJson(sidecar);
    assert.deepEqual(h.entries[1].by, { kind: 'agent', id: 'upgrader' });
    assert.deepEqual(h.entries[1].approvedBy, { kind: 'person', id: 'ana' });
    assert.deepEqual((await replayHistory(h)).document, readJson(file));
  } finally {
    t.done();
  }
});

/** The 0.1 core catalog kept with this package, and the 0.2 one. */
const CORE01 = readJson(join(repo, 'packages/cli/data/core-catalog-0.1.json'));
const CORE02 = readJson(join(repo, 'catalogs/core/core.oadcatalog.json'));

/**
 * Every difference between the two core catalogs that can bear on a 0.1
 * request, found here independently of the upgrade, as [key, contract,
 * scope, code, subject]. The key is the one CORE_CHANGES_NOT_WIDER uses.
 */
function catalogDifferences(): [string, string, string, string, string | undefined][] {
  const out: [string, string, string, string, string | undefined][] = [];
  for (const [name, before] of Object.entries(CORE01.contracts) as [string, Def][]) {
    const after = CORE02.contracts[name] as Def | undefined;
    if (before.kind !== 'capability' || after === undefined) continue;
    const bi = before.interface;
    const ai = after.interface;
    const first = Object.keys(bi.scopes)[0]!;
    for (const tr of ai.traits ?? []) if (!(bi.traits ?? []).includes(tr)) out.push([`trait ${name} ${tr}`, name, first, tr === 'personal' ? 'personal' : 'trait', tr]);
    for (const tr of bi.traits ?? []) if (!(ai.traits ?? []).includes(tr)) out.push([`trait ${name} ${tr} removed`, name, first, tr === 'personal' ? 'personal' : 'trait', tr]);
    if (JSON.stringify(before.distribution?.pricing ?? null) !== JSON.stringify(after.distribution?.pricing ?? null)) out.push([`pricing ${name}`, name, first, 'pricing', after.distribution?.pricing?.model]);
    for (const [scope, bs] of Object.entries(bi.scopes) as [string, Def][]) {
      const as = ai.scopes?.[scope] as Def | undefined;
      if (as === undefined) continue;
      if (bs.description !== as.description) out.push([`description ${scope}`, name, scope, 'description', scope]);
      if (bs.sensitivity !== as.sensitivity) out.push([`sensitivity ${scope}`, name, scope, 'sensitivity', scope]);
      if ((bs.consent ?? 'asked') !== (as.consent ?? 'asked')) out.push([`consent ${scope}`, name, scope, 'givenByUse', undefined]);
      for (const kind of ['operation', 'event'] as const) {
        for (const [op, a] of Object.entries(ai[`${kind}s`] ?? {}) as [string, Def][]) {
          if (a.scope !== scope) continue;
          const b = bi[`${kind}s`]?.[op] as Def | undefined;
          if (b?.scope !== scope) out.push([`${kind} ${scope} ${op}`, name, scope, kind, op]);
          else if (b.effect !== a.effect) out.push([`effect ${name} ${op}`, name, scope, 'operation', op]);
          else if ((b.interactive ?? false) !== (a.interactive ?? false)) out.push([`interactive ${name} ${op}`, name, scope, 'interactive', op]);
        }
      }
    }
  }
  return out;
}

test('every difference between the 0.1 and 0.2 core catalogs is reported by the upgrade or listed with the reason it gives no request more reach', () => {
  const differences = catalogDifferences();
  assert.ok(differences.length > 0);
  const listed = new Set<string>();
  for (const [key, contract, scope, code, subject] of differences) {
    const doc = app01((d) => {
      d.capabilities = { cap: { contract: `core:${contract}`, description: 'A capability.' } };
      d.grants = { r: { capability: 'cap', scopes: [scope], reason: 'A request.' } };
    });
    const reported = upgradeDocument(doc, new MemoryRegistry().add(CORE02)).wider.some((w) => w.pointer === '/grants/r' && w.code === code && w.subject === subject);
    const reason = CORE_CHANGES_NOT_WIDER[key];
    assert.ok(reported !== (reason !== undefined), `${key}: ${reported ? 'reported, and also listed as not wider' : 'neither reported nor listed with a reason'}`);
    if (reason !== undefined) {
      assert.ok(reason.length > 20, key);
      listed.add(key);
    }
    if (code === 'description' && reported) assert.ok(CORE_SCOPES_WIDER[scope] !== undefined, `${scope} has its own sentence`);
  }
  assert.deepEqual(Object.keys(CORE_CHANGES_NOT_WIDER).filter((k) => !listed.has(k)), [], 'every listed difference exists');
  assert.deepEqual(Object.keys(CORE_SCOPES_WIDER).filter((s) => !differences.some(([key]) => key === `description ${s}`)), [], 'every sentence is for a description that changed');
});

test('what the upgrade reports as wider agrees with the change report between the 0.1 and 0.2 core catalogs', () => {
  // The 0.1 catalog under a 0.2 marker, so the linker reads it; nothing else about it changes.
  const old = upgradeDocument(CORE01).document as Def;
  const registry = new MemoryRegistry().add(CORE02 as never).add(old as never);
  for (const [name, contract] of Object.entries(CORE01.contracts) as [string, Def][]) {
    if (contract.kind !== 'capability' || CORE02.contracts[name] === undefined) continue;
    for (const scope of Object.keys(contract.interface.scopes)) {
      const doc = app01((d) => {
        delete d.uses.design;
        d.capabilities = { cap: { contract: `core:${name}`, description: 'A capability.' } };
        d.grants = { r: { capability: 'cap', scopes: [scope], reason: 'A request.' } };
      });
      const up = upgradeDocument(doc, registry);
      const after = up.document as Def;
      const before = clone(after);
      before.uses.catalogs.core.version = '0.1.0';
      const change = explainChange(link(before as never, registry).linked!, link(after as never, registry).linked!);
      const widens = change.permissions.some((c) => c.widens);
      assert.equal(up.wider.length > 0, widens, `${scope}: upgrade ${JSON.stringify(up.wider.map((w) => w.code))}, change report ${widens}`);
    }
  }
});

/** Patches whose with reads an outer name in forms text matching missed or took for a read. */
const WITH_CASES: [string, unknown, boolean][] = [
  ['a conditional', { score: '=input.top ? index : 0' }, true],
  ['a template with a quotation mark on each side', { label: "=`It's ${index}'s turn`" }, true],
  ['a template', { label: '=`${item.id}`' }, true],
  ['a nested value', { meta: { rows: [{ at: '=index + 1' }] } }, true],
  ['the whole with as one expression', '={"score": index}', true],
  ['a macro variable named index', { label: '=string(state.players.map(index, index.score).size())' }, false],
  ['a let named item', { label: '=let(item, 1, string(item))' }, false],
  ['a map key', { label: '=string({index: 1})' }, false],
  ['a string', { label: "='index'" }, false],
];

for (const [what, withValue, reads] of WITH_CASES) {
  test(`the with of a patch is parsed: ${what}`, async () => {
    const r = await upgrade(app01((d) => {
      d.state.players = { type: 'any[]', initial: [] };
      d.actions.bump = { description: 'Bump.', input: { top: { type: 'boolean' } }, steps: [{ each: 'state.players', do: [{ patch: 'state.players', where: 'item.id == "x"', with: withValue }] }] };
    }), ['--dry-run']);
    try {
      const found = r.json.decisions.filter((d: Def) => d.code === 'patchScope').map((d: Def) => d.pointer);
      assert.deepEqual(found, reads ? ['/actions/bump/steps/0/do/0/with'] : [], JSON.stringify(r.json.decisions));
    } finally {
      r.done();
    }
  });
}

test('an expression in the with of a patch that does not parse is a decision that says it could not be read', async () => {
  const r = await upgrade(app01((d) => {
    d.state.players = { type: 'any[]', initial: [] };
    d.actions.bump = { description: 'Bump.', steps: [{ patch: 'state.players', where: 'item.id == "x"', with: { score: { deep: '=index +' } } }] };
  }), ['--dry-run']);
  try {
    assert.equal(r.code, 1);
    const found = r.json.decisions.find((d: Def) => d.code === 'expressionUnreadable');
    assert.ok(found !== undefined, JSON.stringify(r.json.decisions));
    assert.equal(found.pointer, '/actions/bump/steps/0/with/score/deep');
    assert.match(found.message, /could not be read .*whether it reads item or index/);
  } finally {
    r.done();
  }
});

test('the user.id note comes from parsing every expression, so a name in a string or a bound name is not a read', async () => {
  const r = await upgrade(app01((d) => {
    d.state.owner = { type: 'string', initial: '' };
    d.actions.add.allow = '"user.id" != state.owner && [1].all(user, user.id == 1) == false';
    d.actions.other = { description: 'Other.', allow: 'state.owner == user.id', steps: [] };
    d.actions.third = { description: 'Third.', steps: [{ set: 'state.owner', to: '=`${user.id}`' }] };
  }));
  try {
    const note = r.json.notes.find((n: Def) => n.code === 'userId');
    assert.ok(note !== undefined, JSON.stringify(r.json.notes));
    assert.equal(note.pointer, '/actions/other/allow');
    assert.match(note.message, /as does 1 other place \(\/actions\/third\/steps\/0\/to\)/);
  } finally {
    r.done();
  }
  const broken = await upgrade(app01((d) => { d.actions.add.allow = 'user.id =='; }));
  try {
    assert.deepEqual(broken.json.notes.map((n: Def) => [n.code, n.pointer]), [['userIdUnreadable', '/actions/add/allow']]);
    assert.match(broken.json.notes[0].message, /could not be read, so whether it reads user\.id cannot be told/);
  } finally {
    broken.done();
  }
});

test('a value computed from a sensitive one through another computed value or a quoted name is noted as sensitive in 0.2', async () => {
  const r = await upgrade(app01((d) => {
    d.state.secret = { type: 'number', initial: 0, sensitive: true };
    d.state.a = { type: 'number', derive: 'state.secret + 1' };
    d.state.b = { type: 'number', derive: 'state.a * 2' };
    d.state.c = { type: 'number', derive: 'state["secret"] * 2' };
    d.state.shown = { type: 'number', derive: 'state.secret * 3', sensitive: false };
    d.state.plain = { type: 'number', derive: 'state.count + 1' };
  }));
  try {
    assert.deepEqual(r.json.notes.filter((n: Def) => n.code === 'derivedSensitive').map((n: Def) => n.pointer), ['/state/a', '/state/b', '/state/c']);
    assert.match(r.json.notes.find((n: Def) => n.pointer === '/state/b').message, /^b is computed from sensitive values \(a\), so in 0\.2 it is sensitive too/);
  } finally {
    r.done();
  }
});

test('--out that names the input file under another spelling is held to the rules of --in-place', async () => {
  const t = tempDir();
  try {
    const dir = join(t.dir, 'real');
    mkdirSync(dir);
    const file = join(dir, 'open.oad.json');
    writeJson(file, DECISIONS[1]![1]);
    const original = readFileSync(file, 'utf8');
    symlinkSync(dir, join(t.dir, 'via'));
    linkSync(file, join(t.dir, 'hard.oad.json'));
    const spellings = [join(t.dir, 'via', 'open.oad.json'), join(t.dir, 'hard.oad.json'), `${dir}/./sub/../open.oad.json`];
    // On a file system that ignores letter case, the name in capitals is the same file.
    if (existsSync(join(dir, 'OPEN.oad.json'))) spellings.push(join(dir, 'OPEN.oad.json'));
    mkdirSync(join(dir, 'sub'));
    for (const out of spellings) {
      const r = await run(['upgrade', file, '--out', out]);
      assert.equal(r.code, 1, out);
      assert.match(r.stdout, /Nothing was written: 1 decision remain.*the 0\.1 file is kept until they are made/, out);
      assert.equal(readFileSync(file, 'utf8'), original, out);
    }
    // A result with nothing open replaces the file itself, as --in-place does.
    const clean = join(dir, 'clean.oad.json');
    writeJson(clean, app01());
    const r = await run(['upgrade', clean, '--out', join(t.dir, 'via', 'clean.oad.json')]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readJson(clean).oad, '0.2');
  } finally {
    t.done();
  }
});
