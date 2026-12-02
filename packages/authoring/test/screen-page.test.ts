/**
 * The screen's page: one document, built once per process, served packed.
 * Its one inline script carries the bundle gzipped as base64 text and
 * unpacks it in the frame; the bundle compiles no code from strings and
 * reaches nothing of Node. Also that the memory host and the part that runs
 * the app reach nothing of Node through their imports.
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Window } from 'happy-dom';
import { bundleScript, codeFromStrings } from '@openappdefinition/host';
import { CANNOT_SHOW, PAGE_KEY_ELEMENT, bootstrap, inlineScript, packScript, screenPage } from '../src/screen-page.ts';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const WATER = fileURLToPath(new URL('../guide/examples/water.oad.json', import.meta.url));

/**
 * The packed page was 593,975 bytes when this test was written, and 800,817
 * once an app could carry its texts in several languages and be laid out
 * right to left. A page that grows past this is noticed.
 */
const MAX_BYTES = 900_000;

/** The bootstrap is meant to be read in one look. */
const MAX_BOOTSTRAP_LINES = 40;

const HEAD = /^<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<meta name="color-scheme" content="light dark">/;

/** A folder for one test's entry modules, removed when it ends. */
function folder(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'oad-screen-page-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** An entry that starts the water example in the page's body, as the frame's own entry starts what the chat product sends. */
function waterEntry(dir: string, extra = ''): string {
  const path = join(dir, 'entry.ts');
  writeFileSync(
    path,
    `import { startApp } from ${JSON.stringify(join(SRC, 'screen', 'app.ts'))};
import water from ${JSON.stringify(WATER)} with { type: 'json' };
${extra}
const region = document.createElement('div');
document.body.append(region);
(globalThis as { started?: unknown }).started = startApp(region, { oadScreen: 1, app: 'water', definition: water }, { mode: 'light', locale: 'en-US', timeZone: 'UTC' });
`,
  );
  return path;
}

/** Text that holds every closer an inline script must not end on. */
const CLOSERS = "const closer = '</script><!-- and </SCRIPT';\n(globalThis as { closer?: string }).closer = closer;";

function scriptOf(html: string): string {
  const open = html.indexOf('<script>');
  const close = html.lastIndexOf('</script>');
  assert.ok(open > 0 && close > open, 'one inline script');
  return html.slice(open + '<script>'.length, close);
}

/** The base64 text the packed page's script carries. */
function packedOf(html: string): string {
  const m = /\bvar PACKED = "([^"]*)";/.exec(scriptOf(html));
  assert.ok(m !== null, 'the script carries the packed text in a string');
  return m[1]!;
}

function unpack(packed: string): string {
  return gunzipSync(Buffer.from(packed, 'base64')).toString('utf8');
}

/** Everything in the document but its script's text. */
function outside(html: string): string {
  return html.slice(0, html.indexOf('<script>')) + html.slice(html.lastIndexOf('</script>'));
}

function newWindow(t: TestContext): Window {
  const w = new Window({ url: 'about:blank', width: 735, height: 600, settings: { enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  t.after(() => w.happyDOM.close());
  return w;
}

/** Runs a script in the window's body, as the page's own inline script runs. */
function runScript(w: Window, text: string): void {
  const element = w.document.createElement('script');
  element.textContent = text;
  w.document.body.appendChild(element);
}

async function until<T>(what: string, cond: () => T | undefined | null | false, limitMs = 20_000): Promise<T> {
  const end = Date.now() + limitMs;
  for (;;) {
    const v = cond();
    if (v !== undefined && v !== null && v !== false) return v;
    if (Date.now() > end) throw new Error(`gave up waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('the packed page is one complete document whose one inline script carries the bundle as inert base64 text', async (t) => {
  const entry = waterEntry(folder(t), CLOSERS);
  const first = screenPage({ entry });
  assert.equal(screenPage({ entry }), first, 'built once per process');
  assert.equal(screenPage({ entry, pack: true }), first, 'packed is the default');
  const page = await first;
  assert.match(page.html, HEAD);
  assert.equal((page.html.match(/<script\b/gi) ?? []).length, 1, 'one script element');
  assert.match(page.html, /<script>/, 'a classic script, not a module');
  assert.doesNotMatch(outside(page.html), /<link\b|<img\b|@font-face|url\(|src=/i, 'nothing loaded by address');
  assert.match(page.html, /font-family: system-ui/);
  // Nothing of the app is in the page: it arrives later.
  assert.doesNotMatch(outside(page.html), /oad-data|application\/json/);
  const script = scriptOf(page.html);
  assert.doesNotMatch(script, /<\/script/i, 'no closer in the script');
  assert.doesNotMatch(script, /<!--/, 'no comment opener in the script');
  assert.doesNotMatch(script, /<\\\/|<\\!/, 'nothing in it needed escaping');
  const packed = packedOf(page.html);
  assert.match(packed, /^[A-Za-z0-9+/]+={0,2}$/, 'base64, which holds no quote, backslash or <');
  // The bootstrap, without the text it carries, is small and does nothing but unpack and run.
  const rest = script.replace(packed, '');
  assert.ok(rest.split('\n').length <= MAX_BOOTSTRAP_LINES, `${rest.split('\n').length} lines`);
  assert.ok(rest.length < 3000, `${rest.length} characters`);
  assert.deepEqual(codeFromStrings(rest), []);
  assert.doesNotMatch(rest, /\beval\b|\bFunction\b|import\s*\(|Worker|blob:|data:|createObjectURL|\.src\b|setTimeout|setInterval|innerHTML|document\.write|fetch|XMLHttpRequest/, 'no way to run or load code but an inline script element');
  assert.match(rest, /new DecompressionStream\("gzip"\)/);
  assert.match(rest, /createElement\("script"\)/);
  assert.equal((rest.match(/createElement\(/g) ?? []).length, 2, 'the script element and the quiet line');
  assert.equal(page.bytes, Buffer.byteLength(page.html));
  assert.equal(page.hash, `sha256-${createHash('sha256').update(page.html).digest('base64url')}`);
});

test('the plain page is the bundle inline as it is, with its closers escaped', async (t) => {
  const entry = waterEntry(folder(t), CLOSERS);
  const first = screenPage({ entry, pack: false });
  assert.equal(screenPage({ entry, pack: false }), first, 'built once per process');
  const page = await first;
  assert.notEqual(await screenPage({ entry }), page, 'the plain and packed pages are kept apart');
  assert.match(page.html, HEAD);
  assert.equal((page.html.match(/<script\b/gi) ?? []).length, 1, 'one script element');
  assert.match(page.html, /<script>/, 'a classic script, not a module');
  assert.doesNotMatch(outside(page.html), /<link\b|<img\b|@font-face|url\(|src=/i, 'nothing loaded by address');
  const script = scriptOf(page.html);
  assert.doesNotMatch(script, /<\/script/i, 'no closer in the script');
  assert.doesNotMatch(script, /<!--/, 'no comment opener in the script');
  assert.match(script, /<\\\/script><\\!-- and <\\\/SCRIPT/, 'the closers are escaped, not removed');
  assert.doesNotMatch(script, /DecompressionStream|var PACKED/, 'not packed');
  assert.equal(page.bytes, Buffer.byteLength(page.html));
  assert.equal(page.hash, `sha256-${createHash('sha256').update(page.html).digest('base64url')}`);
});

test('the packed text unpacks to exactly the bundle the plain page holds', async (t) => {
  const entry = waterEntry(folder(t), CLOSERS);
  const [packed, plain] = await Promise.all([screenPage({ entry }), screenPage({ entry, pack: false })]);
  const raw = Buffer.from(packedOf(packed.html), 'base64');
  // A gzip member whose header holds no time and no operating system.
  assert.deepEqual([...raw.subarray(0, 4)], [0x1f, 0x8b, 8, 0]);
  assert.deepEqual([...raw.subarray(4, 8)], [0, 0, 0, 0], 'no time in the header');
  assert.equal(raw[8], 2, 'the best compression');
  assert.equal(raw[9], 255, 'no operating system in the header');
  const script = unpack(packedOf(packed.html));
  // The packed text is the bundler's output itself, comment openers and all (the bundler escapes closers in strings itself); the plain page escapes what is left.
  assert.ok(script.includes('<\\/script><!-- and <\\/SCRIPT'), 'the bundle as the bundler wrote it');
  assert.ok(inlineScript(script) === scriptOf(plain.html), 'the plain page holds the same bundle');
  assert.ok(packed.bytes < plain.bytes / 2, `${packed.bytes} against ${plain.bytes}`);
  // Packing gives the same bytes for the same text.
  assert.ok(packScript(script) === packedOf(packed.html), "the same bytes for the same text");
  assert.equal(unpack(packScript('aé\u{1f600}')), 'aé\u{1f600}');
});

test('the same sources give the same page and digest, packed and plain', async (t) => {
  const one = waterEntry(folder(t));
  const two = waterEntry(folder(t));
  const [a, b, c, d] = await Promise.all([screenPage({ entry: one }), screenPage({ entry: two }), screenPage({ entry: one, pack: false }), screenPage({ entry: two, pack: false })]);
  assert.notEqual(screenPage({ entry: one }), screenPage({ entry: two }), 'two entries are two builds');
  assert.equal(a.hash, b.hash);
  assert.ok(a.html === b.html);
  assert.equal(c.hash, d.hash);
  assert.notEqual(a.hash, c.hash);
});

test('the screen\'s own page holds the empty element of its key exactly once, in its head, packed and plain', async () => {
  assert.equal(PAGE_KEY_ELEMENT, '<meta name="oad-page-key" content="">');
  for (const page of [await screenPage(), await screenPage({ pack: false })]) {
    assert.equal(page.html.split(PAGE_KEY_ELEMENT).length - 1, 1);
    const head = page.html.slice(page.html.indexOf('<head>'), page.html.indexOf('</head>'));
    assert.ok(head.includes(PAGE_KEY_ELEMENT), 'in the head');
    assert.match(page.html, HEAD);
  }
});

test('the screen\'s own page, packed, stays under its size bound, compiles no code from strings and holds no Node built-in', async () => {
  const page = await screenPage();
  assert.ok(page.bytes < MAX_BYTES, `${page.bytes} bytes`);
  const script = unpack(packedOf(page.html));
  assert.ok(script.length > 1_000_000, 'the whole app runner is in it');
  assert.deepEqual(codeFromStrings(script), []);
  // The bundler refuses every import of a Node built-in, so a page that was built holds none; and Ajv's compiler is not in it.
  assert.doesNotMatch(script, /\bnew Function\b|require\("node:/);
  assert.doesNotMatch(script, /ajv\/dist\/compile|schemaEnv|_compileSchemaEnv/);
});

test('the packed page unpacks and draws the water example by itself in a document of its own', async (t) => {
  const page = await screenPage({ entry: waterEntry(folder(t)) });
  const w = newWindow(t);
  // happy-dom has no DecompressionStream of its own; Node's is the same web standard.
  (w as unknown as { DecompressionStream: unknown }).DecompressionStream = DecompressionStream;
  runScript(w, scriptOf(page.html));
  const started = await until('the script to run', () => (w as unknown as { started?: Promise<{ open: boolean; stop(): Promise<void> }> }).started);
  const app = await started;
  assert.equal(app.open, true);
  const shadow = (w.document.querySelector('.oad-host') as unknown as HTMLElement).shadowRoot!;
  await until('the app to draw', () => (shadow.textContent ?? '').includes('I drank a glass'));
  assert.equal(w.document.querySelector('.oad-screen-cannot'), null);
  await app.stop();
});

test('when the page cannot unpack or start its script, it shows one quiet line and throws nothing', async (t) => {
  assert.equal(CANNOT_SHOW, 'This screen cannot be shown here.');
  const page = await screenPage({ entry: waterEntry(folder(t)) });
  assert.match(page.html, /\.oad-screen-cannot \{[^}]*font: 12px\/1\.4 system-ui/, 'the line is in the page\'s own typeface');
  const good = packScript('window.ran = 1;');
  const cases: [string, string, boolean][] = [
    ['a damaged text', `${good.slice(0, 24)}AAAAAAAA${good.slice(32)}`, true],
    ['a text that is not base64', 'not base64 at all!', true],
    ['a text cut short', good.slice(0, 20), true],
    ['bytes that are not UTF-8', gzipSync(Buffer.from([0xff, 0xfe, 0xfd])).toString('base64'), true],
    ['no DecompressionStream', good, false],
    ['a script that throws while it is added', packScript('window.ran = 2; throw new Error("boom");'), true],
    ['a script that does not parse', packScript('window.ran = (;'), true],
  ];
  const rejected: unknown[] = [];
  const onRejection = (e: unknown) => rejected.push(e);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));
  for (const [name, packed, give] of cases) {
    const w = newWindow(t);
    if (give) (w as unknown as { DecompressionStream: unknown }).DecompressionStream = DecompressionStream;
    // An error the bootstrap handles is cancelled by it. happy-dom's error events cannot be cancelled, so the call is recorded instead.
    const errors: object[] = [];
    const cancelled = new Set<object>();
    w.addEventListener('error', (e) => {
      errors.push(e);
      const cancel = e.preventDefault.bind(e);
      e.preventDefault = () => {
        cancelled.add(e);
        cancel();
      };
    });
    w.document.body.innerHTML = '<div class="drawn">half drawn</div>';
    runScript(w, bootstrap(packed));
    const line = await until(`${name}: the line`, () => w.document.querySelector('.oad-screen-cannot'), 5000);
    assert.equal(line.tagName, 'P', name);
    assert.equal(line.textContent, CANNOT_SHOW, name);
    assert.equal(w.document.body.children.length, 1, `${name}: the line is all there is`);
    assert.equal(w.document.body.textContent, CANNOT_SHOW, name);
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(errors.every((e) => cancelled.has(e)), `${name}: an error was left unhandled`);
  }
  assert.deepEqual(rejected, [], 'no promise was left rejected');
  // And a text that is whole runs, and shows no line.
  const w = newWindow(t);
  (w as unknown as { DecompressionStream: unknown }).DecompressionStream = DecompressionStream;
  runScript(w, bootstrap(good));
  await until('the script to run', () => (w as unknown as { ran?: number }).ran === 1);
  assert.equal(w.document.querySelector('.oad-screen-cannot'), null);
});

test('a page that cannot be built is refused with one plain sentence, and is tried again on the next call', async (t) => {
  const dir = folder(t);
  const entry = join(dir, 'broken.ts');
  writeFileSync(entry, "import { readFileSync } from 'node:fs';\n(globalThis as { r?: unknown }).r = readFileSync;\n");
  await assert.rejects(screenPage({ entry }), (e: unknown) => {
    assert.ok(e instanceof Error);
    assert.match(e.message, /^The screen's page could not be built: the Node built-in "node:fs" would end up in the page \(imported by .*broken\.ts\)\.$/);
    assert.doesNotMatch(e.message, /\n/);
    return true;
  });
  writeFileSync(entry, "(globalThis as { r?: unknown }).r = 1;\n");
  const page = await screenPage({ entry });
  assert.ok(page.bytes > 0);
  // An entry that does not exist.
  await assert.rejects(screenPage({ entry: join(dir, 'missing.ts') }), /^Error: The screen's page could not be built: Could not resolve /);
});

test('the memory host and the part that runs the app reach no Node built-in through their imports', async (t) => {
  for (const entry of [join(SRC, 'memory-host.ts'), join(SRC, 'look-clean-text.ts'), join(SRC, 'screen', 'app.ts')]) {
    const bundle = await bundleScript({ entry, base: SRC });
    assert.ok(bundle.script.length > 0, entry);
    assert.ok(!Object.keys(bundle.inputs).some((p) => /packages\/host\/src\/(?!text\.ts)/.test(p)), `${entry} reaches no part of the host package but its text cleaning`);
  }
  // The check is real: the look's own host, which runs code on a worker thread, is refused.
  await assert.rejects(bundleScript({ entry: join(SRC, 'look-host.ts'), base: SRC }), /the Node built-in "node:/);
  // The host package's text entry reaches nothing of Node; its index does. (The entries name the files the package names resolve to, since they are written outside the workspace.)
  const dir = folder(t);
  for (const [file, name] of [['text.ts', '@openappdefinition/host/text'], ['index.ts', '@openappdefinition/host']]) {
    writeFileSync(join(dir, file!), `import { terminalText } from ${JSON.stringify(fileURLToPath(import.meta.resolve(name!)))};\n(globalThis as { t?: unknown }).t = terminalText('a');\n`);
  }
  assert.ok((await bundleScript({ entry: join(dir, 'text.ts'), base: SRC })).script.length > 0);
  await assert.rejects(bundleScript({ entry: join(dir, 'index.ts'), base: SRC }), /the Node built-in "node:/);
});

test('an inline script cannot close its element or open a comment', () => {
  assert.equal(inlineScript('a("</script>"); b("<!--"); c("</SCRIPT")'), 'a("<\\/script>"); b("<\\!--"); c("<\\/SCRIPT")');
});
