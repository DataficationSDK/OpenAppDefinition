import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { block, inline, json } from '../src/index.ts';
import { copyExample, hasControl, readJson, repo, run, tempDir, writeJson } from './helpers.ts';

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const CSI8 = String.fromCharCode(0x9b);
const RLO = String.fromCodePoint(0x202e);
const LS = String.fromCodePoint(0x2028);
/** Characters that show as nothing: a soft hyphen, tag characters, invisible operators, Hangul fillers, private use and unassigned code points. */
const INVISIBLE = `\u00ad\u{e0041}\u{e007f}\u2061\u2064\u115f\u1160\u3164\uffa0\ue000\u{f0000}\u0378`;
/** Text that would clear the screen, set the window title, move the cursor, fake a prompt and hide what it holds. */
const NASTY = `Nice${ESC}[2J${ESC}]0;owned${BEL}${ESC}[1A\r\n  error fake.code at /x: forged${CSI8}31m${RLO}txt.exe${LS}$ sudo ${INVISIBLE}`;

function hostile(file: string): void {
  const doc = readJson(file);
  doc.meta.name = `Trip${NASTY}`;
  doc.meta.description = NASTY;
  doc.actions.setGoal.description = NASTY;
  doc.grants.readSavingsDeposits.reason = NASTY;
  doc.state.goal.description = NASTY;
  doc.surfaces.agent.instructions = NASTY;
  writeJson(file, doc);
}

function clean(label: string, text: string): void {
  assert.ok(!hasControl(text), `${label} holds a control character: ${JSON.stringify(text.slice(0, 400))}`);
  assert.ok(!text.includes(ESC), `${label} holds an escape`);
}

test('inline and block make every control character visible', () => {
  assert.equal(inline(`a${ESC}[31mb\nc\td`), 'a\\u001b[31mb\\nc\\td');
  assert.equal(block(`a\n${ESC}b\r`), 'a\n\\u001bb\\r');
  assert.equal(inline(`x${RLO}y`), 'x\\u202ey');
  assert.equal(inline(`a${INVISIBLE}b`), 'a\\u00ad\\u{e0041}\\u{e007f}\\u2061\\u2064\\u115f\\u1160\\u3164\\uffa0\\ue000\\u{f0000}\\u0378b');
  assert.equal(inline('Café 🙂 日本'), 'Café 🙂 日本', 'visible text is kept as it is');
  assert.equal(json('\u{e0041}'), '"\\udb40\\udc41"\n');
  assert.ok(inline('a'.repeat(5000)).endsWith(' [shortened]'));
  const encoded = json({ s: NASTY });
  clean('json', encoded);
  assert.deepEqual(JSON.parse(encoded), { s: NASTY });
});

test('escape sequences in names, descriptions and reasons never reach the terminal from explain, diff, patch or validate', async () => {
  const t = tempDir();
  try {
    const before = copyExample(t.dir, 'trip-savings');
    const after = join(t.dir, 'trip-savings', 'after.oad.json');
    writeJson(after, readJson(before));
    hostile(after);
    for (const argv of [
      ['explain', after],
      ['explain', '--format', 'markdown', '--steps', '--pointers', after],
      ['diff', before, after],
      ['diff', '--pointers', after, before],
      ['validate', after],
      ['patch', after, '--patch', '-'],
      ['patch', after, '--patch', '-', '--dry-run'],
    ]) {
      const r = await run(argv, { stdin: '[{"op":"replace","path":"/version","value":"2.0.0"}]' });
      assert.ok(r.code === 0, `${argv.join(' ')}: ${r.stderr}`);
      clean(`${argv[0]} stdout`, r.stdout);
      clean(`${argv[0]} stderr`, r.stderr);
    }
    // The text is still shown, made visible rather than dropped.
    const e = await run(['explain', after]);
    assert.match(e.stdout, /Trip ?Nice/);
    // JSON output carries the exact text, escaped.
    for (const argv of [['explain', '--json', after], ['diff', '--json', before, after], ['manifest', after]]) {
      const r = await run(argv);
      assert.equal(r.code, 0, argv.join(' '));
      clean(`${argv[0]} --json`, r.stdout);
      assert.doesNotThrow(() => JSON.parse(r.stdout));
    }
    const m = JSON.parse((await run(['manifest', after])).stdout);
    assert.equal(m.instructions, NASTY);
  } finally {
    t.done();
  }
});

test('escape sequences in diagnostic messages and pointers never reach the terminal', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, `bad${ESC}[2J.oad.json`);
    const key = `x${ESC}]0;title${BEL}y`;
    writeJson(file, {
      oad: '0.2', id: 'com.example.bad', version: '1.0.0', meta: { name: NASTY, description: NASTY },
      state: { [key]: { type: 'integer', initial: 0 } },
      actions: { go: { description: NASTY, steps: [{ set: `state.${key}`, to: 1 }, { set: 'state.nope', to: `${ESC}[31m` }] } },
    });
    for (const argv of [['validate', file], ['explain', file], ['patch', file, '--patch', '-'], ['digest', file, '--verify', `sha256-${ESC}[2J`]]) {
      const r = await run(argv, { stdin: '[]' });
      assert.notEqual(r.code, 0, argv[0]);
      clean(`${argv[0]} stdout`, r.stdout);
      clean(`${argv[0]} stderr`, r.stderr);
    }
    const v = await run(['validate', file]);
    assert.match(v.stdout, /\\u001b/, 'the escape is shown as text');
    const j = await run(['validate', '--json', file]);
    clean('validate --json', j.stdout);
    const pointers = JSON.parse(j.stdout).files[0].diagnostics.map((d: { pointer: string }) => d.pointer);
    assert.ok(pointers.some((p: string) => p.includes(ESC)), 'JSON keeps the exact pointer');
  } finally {
    t.done();
  }
});

test('a file that is not JSON, or not UTF-8, is an input problem', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'not.oad.json');
    writeFileSync(file, `{ "oad": "0.2", ${ESC}[2J oops`);
    const v = await run(['validate', file]);
    assert.equal(v.code, 1);
    assert.match(v.stdout, /error document\.invalid at \(root\): .*not JSON/);
    clean('validate', v.stdout + v.stderr);
    for (const command of ['explain', 'manifest', 'digest']) {
      const r = await run([command, file]);
      assert.equal(r.code, 1, command);
      assert.match(r.stderr, /not JSON/, command);
      clean(command, r.stderr);
    }
    const latin = join(t.dir, 'latin.oad.json');
    writeFileSync(latin, Buffer.from([0x22, 0xe9, 0x22]));
    const l = await run(['digest', latin]);
    assert.equal(l.code, 1);
    assert.match(l.stderr, /not valid UTF-8/);
  } finally {
    t.done();
  }
});

test('a very large file is refused before it is parsed', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'huge.oad.json');
    writeFileSync(file, `"${'a'.repeat(17 * 1024 * 1024)}"`);
    for (const command of ['validate', 'explain', 'digest']) {
      const r = await run([command, file]);
      assert.equal(r.code, 1, command);
      assert.match(r.stdout + r.stderr, /huge\.oad\.json: 17\.1 MB, larger than the limit of 16 MB/, command);
    }
    const p = await run(['patch', join(repo, 'examples/trip-savings/trip-savings.oad.json'), '--patch', '-'], { stdin: `[${' '.repeat(17 * 1024 * 1024)}]` });
    assert.equal(p.code, 1);
    assert.match(p.stderr, /standard input: larger than the limit/);
  } finally {
    t.done();
  }
});

test('a document nested deeper than the parser allows is refused', async () => {
  const t = tempDir();
  try {
    const deep = (n: number): string => `${'['.repeat(n)}${']'.repeat(n)}`;
    const def = (n: number): string => `{"oad":"0.2","id":"com.example.deep","version":"1.0.0","meta":{"name":"D","description":"D."},"extensions":{"com.example.x":{"v":${deep(n)}}}}`;
    const file = join(t.dir, 'deep.oad.json');
    writeFileSync(file, def(100000));
    const v = await run(['validate', file]);
    assert.equal(v.code, 1);
    assert.match(v.stdout, /document\.invalid at \(root\): the document is nested more than 256 levels deep/);
    for (const command of ['explain', 'manifest']) {
      const r = await run([command, file]);
      assert.equal(r.code, 1, command);
      assert.match(r.stderr, /nested more than 256 levels deep/);
    }
    const d = await run(['digest', file]);
    assert.equal(d.code, 1);
    assert.match(d.stderr, /nested more than 1000 levels deep/);
    const shallow = join(t.dir, 'shallow.json');
    writeFileSync(shallow, deep(500));
    assert.equal((await run(['digest', shallow])).code, 0, 'a digest allows deeper documents than a definition');
    const p = await run(['patch', join(repo, 'examples/trip-savings/trip-savings.oad.json'), '--patch', '-'], { stdin: `[{"op":"add","path":"/extensions","value":${deep(100000)}}]` });
    assert.equal(p.code, 1);
    assert.match(p.stderr, /nested more than/);
  } finally {
    t.done();
  }
});

test('option values that look like options are usage errors, not values', async () => {
  const f = 'examples/trip-savings/trip-savings.oad.json';
  for (const argv of [['explain', f, '--format', '--json'], ['digest', f, '--verify', '--json'], ['patch', f, '--patch', '--in-place'], ['validate', '--registry', '--strict', f]]) {
    const r = await run(argv);
    assert.equal(r.code, 2, argv.join(' '));
    assert.match(r.stderr, /needs a value/);
  }
  // A file whose name starts with a dash is reached after --.
  const t = tempDir();
  try {
    writeFileSync(join(t.dir, '--strict'), readFileSync(join(repo, f)));
    const r = await run(['digest', '--', '--strict'], { cwd: t.dir });
    assert.equal(r.code, 0, r.stderr);
  } finally {
    t.done();
  }
});

test('paths with .. are resolved against the working directory, and writes land only where named', async () => {
  const t = tempDir();
  try {
    const file = copyExample(t.dir, 'trip-savings');
    mkdirSync(join(t.dir, 'work', 'nested'), { recursive: true });
    writeJson(join(t.dir, 'p.json'), [{ op: 'replace', path: '/version', value: '1.0.1' }]);
    const r = await run(['patch', '../../trip-savings/../trip-savings/trip-savings.oad.json', '--patch', '../../p.json', '--out', '../out.oad.json'], { cwd: join(t.dir, 'work', 'nested') });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readJson(join(t.dir, 'work', 'out.oad.json')).version, '1.0.1');
    assert.deepEqual(readdirSync(join(t.dir, 'work')).sort(), ['nested', 'out.oad.json']);
    assert.deepEqual(readdirSync(join(t.dir, 'work', 'nested')), []);
    assert.equal(readJson(file).version, '1.0.0');
    // A pointer full of dots is a key, not a path on disk.
    const dots = await run(['patch', file, '--patch', '-', '--in-place'], { stdin: '[{"op":"add","path":"/extensions","value":{"com.example.x":{"../../etc":1}}}]' });
    assert.equal(dots.code, 0, dots.stderr);
    assert.deepEqual(readdirSync(t.dir).sort(), ['catalogs', 'p.json', 'trip-savings', 'work']);
  } finally {
    t.done();
  }
});

test('a named pipe or device is refused without being read', async () => {
  const t = tempDir();
  try {
    const fifo = join(t.dir, 'pipe.oad.json');
    execFileSync('mkfifo', [fifo]);
    const r = await run(['validate', fifo]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /not a regular file/);
    if (existsSync('/dev/zero')) {
      const z = await run(['digest', '/dev/zero']);
      assert.equal(z.code, 2);
      assert.match(z.stderr, /not a regular file/);
    }
  } finally {
    t.done();
  }
});

test('a failed write leaves the original file as it was', async () => {
  const t = tempDir();
  const file = copyExample(t.dir, 'trip-savings');
  const folder = join(t.dir, 'trip-savings');
  try {
    const original = readFileSync(file, 'utf8');
    chmodSync(folder, 0o555);
    const r = await run(['patch', file, '--patch', '-', '--in-place'], { stdin: '[{"op":"replace","path":"/version","value":"1.0.1"}]' });
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /cannot write/);
    assert.equal(readFileSync(file, 'utf8'), original);
    assert.deepEqual(readdirSync(folder), ['trip-savings.oad.json']);
  } finally {
    chmodSync(folder, 0o755);
    t.done();
  }
});

test('colour is used only on a terminal, and never with NO_COLOR', async () => {
  // A valid definition with one warning, so there is something to colour.
  const f = 'packages/cli/test/fixtures/timer-without-background.oad.json';
  const plain = await run(['validate', f]);
  assert.ok(!plain.stdout.includes(ESC));
  const tty = await run(['validate', f], { isTTY: { stdout: true, stderr: true } });
  assert.ok(tty.stdout.includes(`${ESC}[33mwarning${ESC}[39m`));
  const off = await run(['validate', f], { isTTY: { stdout: true, stderr: true }, env: { NO_COLOR: '1' } });
  assert.ok(!off.stdout.includes(ESC));
  const json = await run(['validate', '--json', f], { isTTY: { stdout: true, stderr: true } });
  assert.ok(!json.stdout.includes(ESC));
});

test('a hostile version marker and a hostile --approved-by id never reach the terminal', async () => {
  const t = tempDir();
  try {
    const file = copyExample(t.dir, 'trip-savings');
    const patch = join(t.dir, 'patch.json');
    writeJson(patch, [{ op: 'replace', path: '/meta/name', value: 'Renamed' }, { op: 'replace', path: '/version', value: '1.0.1' }]);
    const approved = await run(['patch', file, '--patch', patch, '--in-place', '--history', '--by', 'agent:a', '--intent', 'Rename', '--allow-wider', '--approved-by', `person:${NASTY}`]);
    assert.equal(approved.code, 2);
    clean('--approved-by stderr', approved.stderr);
    const doc = readJson(file);
    doc.oad = `0.2${NASTY}`;
    writeJson(file, doc);
    for (const argv of [['validate', file], ['explain', file], ['manifest', file], ['diff', file, file], ['patch', file, '--patch', patch], ['undo', file]]) {
      const r = await run(argv);
      assert.equal(r.code, 1, argv[0]);
      clean(`${argv[0]} stdout`, r.stdout);
      clean(`${argv[0]} stderr`, r.stderr);
      assert.match(r.stdout + r.stderr, /reads OAD 0\.2 only/);
    }
  } finally {
    t.done();
  }
});

test('upgrade never prints a control character from the document, in any output', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'old.oad.json');
    const doc = readJson(join(repo, 'examples/support-dashboard/support-dashboard.oad.json'));
    doc.oad = '0.1';
    doc.uses.catalogs.core.version = '^0.1.0';
    doc.meta.name = NASTY;
    doc.meta.derivedFrom = { id: `com.example${NASTY}`, version: '1.0.0', digest: 'sha256-x' };
    doc.uses.definitions = { [`p${NASTY}`]: { id: `com.example.p${NASTY}`, version: '^1.0.0', digest: 'sha256-x' } };
    doc.grants[`work${NASTY}`] = { capability: 'tickets', scopes: ['records.read'], reason: NASTY };
    doc.state[`s${NASTY}`] = { type: 'any', source: { call: 'tickets.list', with: {}, refresh: { every: `PT1H${NASTY}` } } };
    doc.state[`d${NASTY}`] = { type: 'any', derive: `user.id + '${NASTY}'` };
    // What is wider than before, a value sensitive through another, and an expression that cannot be read, each naming hostile text.
    doc.capabilities[`f${NASTY}`] = { contract: 'core:files', description: NASTY };
    doc.grants[`pick${NASTY}`] = { capability: `f${NASTY}`, scopes: ['files.pick'], reason: NASTY };
    doc.state.secret = { type: 'number', initial: 0, sensitive: true };
    doc.state[`x${NASTY}`] = { type: 'number', derive: 'state.secret + 1' };
    doc.state.rows = { type: 'any[]', initial: [] };
    doc.actions[`a${NASTY}`] = { description: NASTY, steps: [{ patch: 'state.rows', where: 'true', with: { v: `=index + '${NASTY}` } }] };
    writeJson(file, doc);
    for (const extra of [[], ['--dry-run'], ['--json'], ['--out', join(t.dir, 'new.oad.json')], ['--in-place']]) {
      for (const approval of [[], ['--approved-by', 'person:pat']]) {
        const r = await run(['upgrade', file, ...extra, ...approval]);
        assert.ok(r.code === (approval.length > 0 ? 1 : 3), `${extra.join(' ')} ${approval.join(' ')}: ${r.code}`);
        clean(`upgrade ${extra.join(' ')} stdout`, r.stdout);
        clean(`upgrade ${extra.join(' ')} stderr`, r.stderr);
        if (extra[0] === '--json') {
          const j = JSON.parse(r.stdout);
          assert.ok(j.wider.length > 0 && j.notes.some((n: { code: string }) => n.code === 'derivedSensitive') && j.decisions.some((d: { code: string }) => d.code === 'expressionUnreadable'), 'each new kind of text is printed');
        }
      }
    }
    const hostileVersion = join(t.dir, 'odd.oad.json');
    writeJson(hostileVersion, { ...doc, oad: `0.1${NASTY}` });
    const v = await run(['upgrade', hostileVersion]);
    assert.equal(v.code, 1);
    clean('upgrade version stderr', v.stderr);
  } finally {
    t.done();
  }
});

test('catalog never prints a control character from the catalog or the command line', async () => {
  const t = tempDir();
  try {
    const file = join(t.dir, 'nasty.oadcatalog.json');
    const doc = readJson(join(repo, 'catalogs/core/core.oadcatalog.json'));
    doc.meta.name = NASTY;
    doc.meta.description = NASTY;
    doc.uses = { catalogs: { [`a${NASTY}`]: { id: `x${NASTY}`, version: NASTY } } };
    const records = doc.contracts.records;
    records.intent = NASTY;
    records.distribution.pricing = { model: 'paid', terms: `https://t.example/${NASTY}` };
    records.interface.scopes['records.read'].description = NASTY;
    records.interface.operations.list.description = NASTY;
    records.interface.operations.list.input.limit.description = NASTY;
    records.interface.operations[`op${NASTY}`] = { description: NASTY, scope: 'records.read', effect: NASTY, input: { [`f${NASTY}`]: { type: { type: 'string', pattern: NASTY }, description: NASTY } }, output: NASTY };
    const button = doc.contracts.button;
    button.interface.props[`p${NASTY}`] = { type: NASTY, description: NASTY, required: false, default: NASTY };
    button.accessibility.keyboard.push({ key: NASTY, does: NASTY });
    button.accessibility.role = NASTY;
    doc.contracts[`c${NASTY}`] = { ...button, intent: NASTY };
    doc.types[`T${NASTY}`] = { type: 'string', description: NASTY };
    writeJson(file, doc);
    // A catalog other than the core one names itself where a scope is marked given by use.
    const other = join(t.dir, 'other.oadcatalog.json');
    writeJson(other, { ...doc, id: `com.example${NASTY}` });
    for (const argv of [['catalog', other, 'files'], ['catalog', file, 'files'], ['catalog', file], ['catalog', file, 'records'], ['catalog', file, 'button'], ['catalog', file, `c${NASTY}`], ['catalog', file, NASTY], ['catalog', file, '--json'], ['catalog', file, 'records', '--json']]) {
      const r = await run(argv);
      clean(`${argv.slice(2).join(' ')} stdout`, r.stdout);
      clean(`${argv.slice(2).join(' ')} stderr`, r.stderr);
    }
  } finally {
    t.done();
  }
});

test('run, approve and serve-mcp never print a control character from the people, roles, configuration, agent, app name or a host message', async () => {
  const t = tempDir();
  try {
    const file = copyExample(t.dir, 'trip-savings');
    hostile(file);
    const plain = NASTY.replaceAll(':', ';');
    const people = join(t.dir, 'people.json');
    writeJson(people, [{ id: 'u1', name: NASTY }, { id: 'u2', name: `B${NASTY}`, devices: ['laptop', 'phone'] }]);
    // A run that starts: the people's names, a device of a person on two, the agent's person and the app's name are printed.
    let listener: ((signal: string) => void) | undefined;
    let seen = '';
    const started = run(['run', file, '--data', join(t.dir, 'data'), '--people', people, '--agent-for', 'u2'], {
      onSignal: (l) => {
        listener = l;
        return () => {};
      },
      onWrite: (r) => {
        seen = r.stdout;
      },
    });
    for (let i = 0; i < 6000 && !seen.includes('Press Ctrl+C to stop.'); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    listener!('SIGINT');
    const r = await started;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Running Trip/);
    assert.match(r.stdout, /on phone/);
    clean('run stdout', r.stdout);
    clean('run stderr', r.stderr);

    // Runs the host refuses, each with a message that names hostile text.
    const refused = (list: unknown): string => {
      const path = join(t.dir, `p${Math.random().toString(36).slice(2)}.json`);
      writeJson(path, list);
      return path;
    };
    const cases: string[][] = [
      ['run', file, '--people', refused([{ id: 'u1', name: NASTY, devices: [NASTY] }])],
      ['run', file, '--people', refused([{ id: 'u1', name: NASTY, roles: [NASTY] }])],
      ['run', file, '--people', refused([{ id: NASTY, name: NASTY }])],
      ['run', file, '--people', refused([{ id: 'u1', name: NASTY }, { id: 'u1', name: NASTY }])],
      ['run', file, '--people', refused({ [NASTY]: NASTY })],
      ['run', file, '--person', `${plain}:${plain}:${plain}`],
      ['run', file, '--person', `u1:${plain}:${plain}`],
      ['run', file, '--person', `u1:${plain}`, '--agent-for', NASTY],
      ['run', file, '--roles', NASTY],
      ['run', file, '--config', `${NASTY}=1`],
      ['run', file, '--config', `bank.x=${NASTY}`, '--config', `bank.x=${NASTY}`],
      ['run', file, '--config', `a${NASTY}.b=1`, '--config', `a${NASTY}.b=1`],
      ['run', file, '--person', NASTY],
      ['run', file, '--mode', NASTY],
      ['approve', file, '--config', `${NASTY}=${NASTY}`],
      ['approve', file, '--roles', NASTY],
      ['serve-mcp', file, '--config', `${NASTY}=1`],
      ['serve-mcp', file, '--roles', NASTY],
    ];
    for (const argv of cases) {
      const r = await run([...argv, '--data', join(t.dir, 'refused')], { stdin: '' });
      assert.notEqual(r.code, 0, argv.join(' '));
      clean(`${argv[0]} ${argv.slice(2).join(' ')} stdout`, r.stdout);
      clean(`${argv[0]} ${argv.slice(2).join(' ')} stderr`, r.stderr);
    }
  } finally {
    t.done();
  }
});

test('text for a terminal keeps the zero width non-joiner and joiner as written, and drops direction marks and isolates; JSON keeps the value', () => {
  const persian = 'می\u200cخواهم';
  const emoji = '👩\u200d💻';
  assert.equal(inline(`${persian} \u2068Ana\u2069 \u200f${emoji}\u061c\u200e`), `${persian} Ana ${emoji}`);
  assert.equal(block(`\u2066a\u2069\n${persian}`), `a\n${persian}`);
  assert.equal(inline('x\u200by'), 'x\\u200by', 'the zero width space is still shown as an escape');
  const out = json({ name: `${persian} \u2068Ana\u2069` });
  assert.ok(out.includes(persian), 'the joiner is written as it is');
  assert.deepEqual(JSON.parse(out), { name: `${persian} \u2068Ana\u2069` }, 'JSON escapes the isolates and parses to the same value');
  assert.doesNotMatch(out, /[\u2066-\u2069]/);
});
