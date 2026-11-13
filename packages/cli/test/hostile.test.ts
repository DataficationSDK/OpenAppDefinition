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
/** Text that would clear the screen, set the window title, move the cursor and fake a prompt. */
const NASTY = `Nice${ESC}[2J${ESC}]0;owned${BEL}${ESC}[1A\r\n  error fake.code at /x: forged${CSI8}31m${RLO}txt.exe${LS}$ sudo `;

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
      assert.match(r.stdout + r.stderr, /larger than the limit of 16 MiB/, command);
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
  const f = 'examples/word-game/word-game.oad.json';
  const plain = await run(['validate', f]);
  assert.ok(!plain.stdout.includes(ESC));
  const tty = await run(['validate', f], { isTTY: { stdout: true, stderr: true } });
  assert.ok(tty.stdout.includes(`${ESC}[33mwarning${ESC}[39m`));
  const off = await run(['validate', f], { isTTY: { stdout: true, stderr: true }, env: { NO_COLOR: '1' } });
  assert.ok(!off.stdout.includes(ESC));
  const json = await run(['validate', '--json', f], { isTTY: { stdout: true, stderr: true } });
  assert.ok(!json.stdout.includes(ESC));
});
