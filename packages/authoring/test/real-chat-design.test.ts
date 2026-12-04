/**
 * Download in the frame as the chat shows it, with real presses, of an app
 * that names a design system of its own: one the tools find in the catalogs
 * folder beside the drafts, one found nowhere, and one the app's own file
 * carries. When the tools write the file, a design system they find is
 * carried and said, and one found nowhere is neither carried nor said. When
 * the page writes the file from the result's own data, the line says when
 * the file does not hold the app's design system, and for one the tools
 * find nowhere, that it was not found, with no errand that cannot help.
 * A design system in a file directly in the draft's own folder is found
 * where the app runs, so the line sends the person to the browser, whose
 * Download holds it; the file the tools write for the frame does not.
 * Each line stays in the
 * strip as long as it takes to read, measured in the frame, also while
 * another frame of the conversation says its own. Through a real process of
 * the tools. Runs only when OAD_CHROME holds the path of a Chrome binary.
 * With OAD_PICTURES set to a folder, the strip with the line about the
 * design system is kept there as pictures, light and dark, at the width the
 * chat gives the frame and at 390, for one the tools find and for one found
 * nowhere.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryRegistry, check, withIncluded } from '@openappdefinition/core';
import { savedFile } from '../../host/test/start-chrome.ts';
import { saidMs } from '../src/screen/frame-run.ts';
import { BEYOND_LINE, CAPTION_LIVE, DOWNLOAD_BUTTON, DOWNLOADED } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { link } from './drafts-parts-fixtures.ts';
import { CHROME, SKIP, load } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import { HOST_CAPABILITIES } from './screen-browser-host.ts';
import type { Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

type App = Record<string, unknown>;

const BIN = fileURLToPath(new URL('../../cli/src/bin.ts', import.meta.url));
const PICTURES = process.env['OAD_PICTURES'];
const EXAMPLES = fileURLToPath(new URL('../../../examples/catalogs/', import.meta.url));
const DESIGN_FILE = 'com.example.gridsketch.colours.oaddesign.json';
/** How far a measured time may be from the time the page set: the observer and the browser's timers. */
const SLACK_MS = 400;

function put(folder: string, name: string, definition: unknown): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, 'app.oad.json'), `${JSON.stringify(definition, null, 2)}\n`);
}

function styledAs(app: App, design: unknown): App {
  return { ...app, uses: { ...(app['uses'] as object), design } };
}

/** Starts recording, in the frame, each text its strip's caption shows and when. */
async function watch(f: Frame): Promise<void> {
  await f.inFrame<boolean>(`(() => {
    const el = document.querySelector('.oad-screen-caption-text');
    window.__said = [[Date.now(), el.textContent]];
    new MutationObserver(() => window.__said.push([Date.now(), el.textContent])).observe(el, { childList: true, characterData: true, subtree: true });
    return true;
  })()`);
}

/** How long the strip showed `line` the last time it showed it, measured in the frame; waits until it is gone. */
async function heldFor(f: Frame, line: string, limitMs = 40_000): Promise<{ ms: number; at: number }> {
  return until(`the line to leave the strip: ${line.slice(0, 60)}`, async () => {
    const said = await f.inFrame<[number, string][]>('window.__said');
    let start = -1;
    for (let i = said.length - 1; i >= 0; i--) if (said[i]![1] === line && (i === 0 || said[i - 1]![1] !== line)) {
      start = i;
      break;
    }
    if (start < 0) return null;
    const gone = said.slice(start + 1).find((s) => s[1] !== line);
    return gone === undefined ? null : { ms: gone[0] - said[start]![0], at: said[start]![0] };
  }, limitMs);
}

/** Presses Download in the frame and waits for `line`; gives the file the frame handed to the chat. */
async function download(f: Frame, line: string, settled: () => Promise<void>): Promise<{ name: string; text: string }> {
  const before = (await f.fromPage()).filter((m) => m.method === 'ui/download-file').length;
  type Asked = Awaited<ReturnType<Frame['fromPage']>>[number];
  let asked: Asked | undefined;
  for (let tries = 0; tries < 4 && asked === undefined; tries++) {
    await settled();
    await f.press(DOWNLOAD_BUTTON);
    asked = await until('the request to save', async () => (await f.fromPage()).filter((m) => m.method === 'ui/download-file')[before] ?? null, 10_000).catch(() => undefined);
  }
  try {
    await f.waitText(line, 30_000);
  } catch (e) {
    throw new Error(`${(e as Error).message}; the frame shows: ${(await f.text()).slice(0, 600)}`);
  }
  const resource = (asked?.params?.['contents'] as { resource: { uri: string; text: string } }[] | undefined)?.[0]?.resource;
  assert.ok(resource !== undefined, 'the frame asked the chat to save a file');
  return { name: decodeURIComponent(resource.uri.split('/').pop() ?? ''), text: resource.text };
}

test('Download of an app with a design system of its own: carried and said by the tools, said not held when the page writes the file, and each line held as long as it takes to read', { skip: SKIP, timeout: 500_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  mkdirSync(join(drafts, 'catalogs'), { recursive: true });
  t.after(endAll);
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(drafts, 'catalogs', DESIGN_FILE));
  const design = JSON.parse(readFileSync(join(EXAMPLES, DESIGN_FILE), 'utf8')) as Record<string, unknown>;
  const apps: Record<string, App> = {
    styled: styledAs(link('com.example.styled'), { id: 'com.example.gridsketch.colours', version: '^1.0.0' }),
    lost: styledAs(link('com.example.lost'), { id: 'com.example.lost-look', version: '^1.0.0' }),
    kept: { ...styledAs(link('com.example.kept'), { id: 'com.example.gridsketch.colours', version: '^1.0.0' }), included: [design] },
    beside: styledAs(link('com.example.beside'), { id: 'com.example.beside-look', version: '^1.0.0' }),
  };
  for (const [name, app] of Object.entries(apps)) put(drafts, name, app);
  // The person keeps this one's design system in a file beside its definition, where the host reads it.
  writeFileSync(join(drafts, 'beside', 'look.oaddesign.json'), `${JSON.stringify({ ...design, id: 'com.example.beside-look' }, null, 2)}\n`);
  const served = await startServer('carried-design', drafts);
  const notHeld = (name: string): string => `Downloaded. The file holds the app, not what you entered. It does not hold its design system, so it opens with the default look. For one file that holds it, ask in the chat to open "${name}" in your browser and download it there.`;
  const byTools: Record<string, string> = {
    styled: 'Downloaded. The file holds the app and its design system, not what you entered.',
    lost: DOWNLOADED,
    // The tools' file for the frame does not carry a design system kept beside the draft's definition.
    beside: DOWNLOADED,
  };
  const fromResult: Record<string, string> = {
    styled: notHeld('styled'),
    // The tools said they find this one nowhere: no Download can put it in the file, so the line sends the person nowhere.
    lost: 'Downloaded. The file holds the app, not what you entered. The design system the app names was not found (com.example.lost-look), so the app opens with the default look.',
    kept: 'Downloaded. The file holds the app and its design system, not what you entered.',
    // Found where the app runs: the browser's Download holds it, so the advice helps.
    beside: notHeld('beside'),
  };
  // The tools' file: what core's writer gives for the draft with the design systems of the catalogs folder.
  const registry = new MemoryRegistry();
  registry.tryAdd(design);
  const written = (app: App): string => {
    const w = withIncluded(app, registry, {});
    assert.ok(w.ok);
    return `${JSON.stringify(w.definition, null, 2)}\n`;
  };
  const { serverTools: _none, ...noTools } = HOST_CAPABILITIES;
  const measured: string[] = [];

  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(served);
    for (const [name, line] of Object.entries(byTools)) {
      const opened = await served.call('open_app', { name });
      assert.equal(opened.isError, undefined, textOf(opened));
      const f = await page.draw({ tool: 'open_app', args: { name }, result: opened });
      await page.onTop(`document.querySelectorAll('iframe')[${f.index}].scrollIntoView({ block: 'start' })`);
      await f.waitText(DOWNLOAD_BUTTON, 40_000);
      // The app that runs on this computer is drawn, in the look the tools found for it: the default look for a design system found nowhere.
      const shown = await f.text();
      assert.ok(shown.includes(CAPTION_LIVE) && !shown.includes(BEYOND_LINE), `${name}: ${shown.slice(0, 300)}`);
      const said = textOf(opened).split('\n').filter((l) => /design/iu.test(l));
      t.diagnostic(`by the tools, ${name}: the frame draws the app itself; what the tools told the model of its design system: ${said.length === 0 ? 'nothing' : said.join(' | ').slice(0, 400)}`);
      await watch(f);
      const file = await download(f, line, () => page.settle());
      const held = await heldFor(f, line);
      measured.push(`by the tools, ${name}: held ${held.ms} ms (set ${saidMs(line)} ms, load ${load()}): ${line}`);
      assert.ok(Math.abs(held.ms - saidMs(line)) <= SLACK_MS, `${name}: held ${held.ms} ms, set ${saidMs(line)} ms`);
      assert.equal(String(await savedFile(chat.downloads, file.name)), file.text, 'the chat saved what the frame handed over');
      assert.equal(file.text, written(apps[name]!), `${name}: the saved file is what withIncluded writes`);
      const value = JSON.parse(file.text) as App;
      if (name === 'styled') {
        assert.deepEqual(value['included'], [design], 'the design system is carried as the catalogs folder holds it');
        // It opens alone, in its own look: core finds the design system in the file, and the command line opens it from an empty folder.
        const builtIn = new MemoryRegistry();
        builtIn.tryAdd(JSON.parse(readFileSync(fileURLToPath(new URL('../../../catalogs/core/core.oadcatalog.json', import.meta.url)), 'utf8')));
        const linked = check(value, builtIn);
        assert.ok(linked.ok && linked.linked?.designCarried === true, `the design system the file carries is the one used: ${JSON.stringify(linked.diagnostics).slice(0, 300)}`);
        const empty = mkdtempSync(join(tmpdir(), 'oad-design-alone-'));
        writeFileSync(join(empty, file.name), file.text);
        const looked = spawnSync(process.execPath, [BIN, 'look', join(empty, file.name), '--no-sample'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'oad-design-home-')) } });
        assert.equal(looked.status, 0, `${looked.stdout.slice(0, 400)} ${looked.stderr.slice(0, 400)}`);
        assert.doesNotMatch(looked.stdout + looked.stderr, /designNotFound|design system .* was not found/u);
      } else {
        assert.equal(value['included'], undefined, 'a design system found nowhere is not carried');
      }
    }
    for (const [name, line] of Object.entries(fromResult)) {
      const opened = await served.call('open_app', { name });
      assert.equal(opened.structuredContent?.['designFound'], name === 'lost' ? false : true, `${name}: whether the tools find its design system`);
      const f = await page.draw({ tool: 'open_app', args: { name }, result: opened }, { capabilities: noTools });
      await page.onTop(`document.querySelectorAll('iframe')[${f.index}].scrollIntoView({ block: 'start' })`);
      await f.waitText(DOWNLOAD_BUTTON, 40_000);
      const shown = await f.text();
      t.diagnostic(`from the result alone, ${name}: the frame ${shown.includes(BEYOND_LINE) ? 'shows the line for an app beyond the built-in documents' : 'draws the app'}`);
      // The result's data holds no design system beside the definition: the page draws the app only when its own file carries it.
      assert.equal(shown.includes(BEYOND_LINE), name !== 'kept', `${name}: ${shown.slice(0, 300)}`);
      if (name === 'beside') {
        // Following the advice: the Download of the app's page in the browser gives a file that holds the design system.
        const address = (opened.structuredContent?.['address'] as string | undefined) ?? '';
        const browserFile = JSON.parse(await (await fetch(`${address}download`)).text()) as App;
        assert.deepEqual((browserFile['included'] as App[]).map((d) => d['id']), ['com.example.beside-look']);
      }
      await watch(f);
      const file = await download(f, line, () => page.settle());
      const held = await heldFor(f, line);
      measured.push(`from the result alone, ${name}: held ${held.ms} ms (set ${saidMs(line)} ms, load ${load()}): ${line}`);
      assert.ok(Math.abs(held.ms - saidMs(line)) <= SLACK_MS, `${name}: held ${held.ms} ms, set ${saidMs(line)} ms`);
      assert.equal(file.text, `${JSON.stringify(apps[name], null, 2)}\n`, `${name}: the definition the result held, as it was`);
      assert.equal(page.relayed.filter((r) => r.frame === f.index).length, 0, 'the page called no tool');
    }
    assert.deepEqual(page.errors(), []);
  });
  for (const m of measured) t.diagnostic(m);
  assert.equal(await served.end(), 0);
});

test('two frames of one conversation: each line leaves the strip when its own time is up, whichever frame was pressed last', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  mkdirSync(join(drafts, 'catalogs'), { recursive: true });
  t.after(endAll);
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(drafts, 'catalogs', DESIGN_FILE));
  put(drafts, 'styled', styledAs(link('com.example.styled'), { id: 'com.example.gridsketch.colours', version: '^1.0.0' }));
  put(drafts, 'alone', link('com.example.alone'));
  const served = await startServer('strip-time', drafts);
  const longLine = 'Downloaded. The file holds the app, not what you entered. It does not hold its design system, so it opens with the default look. For one file that holds it, ask in the chat to open "styled" in your browser and download it there.';
  const { serverTools: _none, ...noTools } = HOST_CAPABILITIES;

  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(served);
    const first = await page.draw({ tool: 'open_app', args: { name: 'styled' }, result: await served.call('open_app', { name: 'styled' }) }, { capabilities: noTools });
    await page.onTop(`document.querySelectorAll('iframe')[${first.index}].scrollIntoView({ block: 'start' })`);
    await first.waitText(DOWNLOAD_BUTTON, 40_000);
    const second = await page.draw({ tool: 'open_app', args: { name: 'alone' }, result: await served.call('open_app', { name: 'alone' }) });
    // As a chat shows a new answer: the frame is brought into the window, where the app that runs on this computer starts.
    await page.onTop(`document.querySelectorAll('iframe')[${second.index}].scrollIntoView({ block: 'start' })`);
    await second.waitText(DOWNLOAD_BUTTON, 40_000);
    await watch(first);
    await watch(second);
    await page.onTop(`document.querySelectorAll('iframe')[${first.index}].scrollIntoView({ block: 'start' })`);
    await download(first, longLine, () => page.settle());
    // The newer frame is brought into view and pressed while the older one still says its line.
    await page.onTop(`document.querySelectorAll('iframe')[${second.index}].scrollIntoView({ block: 'start' })`);
    const inView = await page.onTop<string>(`(() => { const r = document.querySelectorAll('iframe')[${first.index}].getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight ? 'in view' : 'out of view'; })()`);
    await download(second, DOWNLOADED, () => page.settle());
    const a = await heldFor(first, longLine);
    const b = await heldFor(second, DOWNLOADED);
    t.diagnostic(`the older frame held its line ${a.ms} ms (set ${saidMs(longLine)} ms; ${inView} while the newer frame was pressed); the newer frame's line came ${b.at - a.at} ms later and was held ${b.ms} ms (set ${saidMs(DOWNLOADED)} ms); the newer line left ${a.at + a.ms - (b.at + b.ms)} ms before the older one (load ${load()})`);
    assert.ok(Math.abs(a.ms - saidMs(longLine)) <= SLACK_MS, `the older frame held ${a.ms} ms`);
    assert.ok(Math.abs(b.ms - saidMs(DOWNLOADED)) <= SLACK_MS, `the newer frame held ${b.ms} ms`);
    assert.ok(b.at > a.at && b.at < a.at + a.ms, 'the newer frame was pressed while the older one said its line');
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await served.end(), 0);
});

test('pictures of the strip with the line about the design system, light and dark, at the width the chat gives the frame and at 390', { skip: SKIP === false && PICTURES === undefined ? 'set OAD_PICTURES to a folder to keep the pictures' : SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  mkdirSync(join(drafts, 'catalogs'), { recursive: true });
  t.after(endAll);
  copyFileSync(join(EXAMPLES, DESIGN_FILE), join(drafts, 'catalogs', DESIGN_FILE));
  put(drafts, 'styled', styledAs(link('com.example.styled'), { id: 'com.example.gridsketch.colours', version: '^1.0.0' }));
  put(drafts, 'lost', styledAs(link('com.example.lost'), { id: 'com.example.lost-look', version: '^1.0.0' }));
  const lostLine = 'Downloaded. The file holds the app, not what you entered. The design system the app names was not found (com.example.lost-look), so the app opens with the default look.';
  const served = await startServer('strip-pictures', drafts);
  const longLine = 'Downloaded. The file holds the app, not what you entered. It does not hold its design system, so it opens with the default look. For one file that holds it, ask in the chat to open "styled" in your browser and download it there.';
  const { serverTools: _none, ...noTools } = HOST_CAPABILITIES;
  await withChat(CHROME!, async (chat) => {
    const page = await chat.conversation(served);
    if (PICTURES !== undefined) {
      mkdirSync(PICTURES, { recursive: true });
      const pictures = async (conv: typeof page, mode: string, name: string, line: string, prefix: string): Promise<void> => {
        const opened = await served.call('open_app', { name });
        const f = await conv.draw({ tool: 'open_app', args: { name }, result: opened }, { capabilities: noTools });
        await conv.onTop(`document.querySelectorAll('iframe')[${f.index}].scrollIntoView({ block: 'start' })`);
        await f.waitText(DOWNLOAD_BUTTON, 40_000);
        await download(f, line, () => conv.settle());
        await conv.settle();
        writeFileSync(join(PICTURES, `${prefix}-${mode}-735.png`), await chat.screenshot());
        await conv.onTop(`(() => { const f = document.querySelectorAll('iframe')[${f.index}]; f.style.width = '390px'; })()`);
        await conv.settle();
        await download(f, line, () => conv.settle());
        await conv.settle();
        writeFileSync(join(PICTURES, `${prefix}-${mode}-390.png`), await chat.screenshot());
      };
      await pictures(page, 'light', 'styled', longLine, 'design-not-held');
      const dark = await chat.conversation(served, { context: { theme: 'dark' } });
      await pictures(dark, 'dark', 'styled', longLine, 'design-not-held');
      await pictures(await chat.conversation(served), 'light', 'lost', lostLine, 'design-not-found');
      await pictures(await chat.conversation(served, { context: { theme: 'dark' } }), 'dark', 'lost', lostLine, 'design-not-found');
    }
    assert.deepEqual(page.errors(), []);
  });
  assert.equal(await served.end(), 0);
});
