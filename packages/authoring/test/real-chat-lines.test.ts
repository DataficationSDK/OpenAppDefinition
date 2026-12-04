/**
 * The lines above the strip in the frame as the chat shows it, with real
 * presses: a line longer than the shortest time allows stays as long as it
 * takes to read, measured in the frame; one the mouse rests on stays past
 * its time and leaves as the mouse leaves it. Through a real process of the
 * tools, in a preview where the chat product does not pass the page's
 * calls on, whose app sends notifications that reach nobody. Runs only when
 * OAD_CHROME holds the path of a Chrome binary. With OAD_PICTURES set to a
 * folder, the frame with a long line above the strip is kept there as
 * pictures, light and dark.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LINE_SHOWN_MS, lineMs } from '../src/screen/frame-lines.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { SKIP, CHROME, load, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Conversation, Frame } from './real-chat-host.ts';
import { HOST_CAPABILITIES } from './screen-browser-host.ts';
import { endAll, startServer } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';

const PICTURES = process.env['OAD_PICTURES'];
/** How far a measured time may be from the time the page set: the observer and the browser's timers. */
const SLACK_MS = 400;
const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** An app whose button sends the person a notification; in the preview it reaches nobody, and the page says so in a line. */
function reminder(body: string): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.reminder',
    version: '1.0.0',
    meta: { name: 'Reminder', description: 'Sends a reminder.' },
    uses: { catalogs: { core: CORE } },
    capabilities: { notify: { contract: 'core:notify', description: 'Reminds you.' } },
    grants: { remind: { capability: 'notify', scopes: ['notify.self'], reason: 'Reminds you.' } },
    state: { n: { type: 'integer', initial: 0, scope: 'shared', description: 'Reminders sent.' } },
    actions: {
      remind: {
        description: 'Sends a reminder.',
        input: {},
        steps: [
          { set: 'state.n', to: '=state.n + 1' },
          { call: 'notify.send', with: { title: '=`Reminder ${state.n}`', body } },
        ],
      },
    },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Reminder', body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: '=`Sent ${state.n}`' } }, { control: 'core:button', props: { label: 'Send' }, on: { press: { run: 'remind' } } }] } } } } },
  };
}

function put(folder: string, name: string, definition: unknown): void {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, 'app.oad.json'), `${JSON.stringify(definition, null, 2)}\n`);
}

/** Starts recording, in the frame, each list of lines above the strip and when. */
async function watchLines(f: Frame): Promise<void> {
  await f.inFrame<boolean>(`(() => {
    const el = document.querySelector('.oad-screen-lines');
    const now = () => [...el.querySelectorAll('.oad-screen-line')].map((l) => l.textContent);
    window.__lines = [[Date.now(), now()]];
    new MutationObserver(() => window.__lines.push([Date.now(), now()])).observe(el, { childList: true, subtree: true, characterData: true });
    return true;
  })()`);
}

/** The first line above the strip that names `part`, once it shows. */
async function lineShown(f: Frame, part: string): Promise<string> {
  return until(`a line with ${JSON.stringify(part)}`, async () => (await f.inFrame<string[]>(`[...document.querySelectorAll('.oad-screen-line')].map((l) => l.textContent)`)).find((l) => l.includes(part)) ?? null, 10_000);
}

/** How long `line` showed the last time it showed, measured in the frame; waits until it is gone. */
async function heldFor(f: Frame, line: string, limitMs = 40_000): Promise<number> {
  return until(`the line to leave: ${line.slice(0, 60)}`, async () => {
    const seen = await f.inFrame<[number, string[]][]>('window.__lines');
    let start = -1;
    for (let i = seen.length - 1; i >= 0; i--) if (seen[i]![1].includes(line) && (i === 0 || !seen[i - 1]![1].includes(line))) {
      start = i;
      break;
    }
    if (start < 0) return null;
    const gone = seen.slice(start + 1).find((s) => !s[1].includes(line));
    return gone === undefined ? null : gone[0] - seen[start]![0];
  }, limitMs);
}

/** Where a line is on the chat page, for the mouse. */
async function lineAt(conv: Conversation, f: Frame, line: string): Promise<{ x: number; y: number }> {
  const inFrame = await f.inFrame<{ x: number; y: number } | null>(`(() => { const l = [...document.querySelectorAll('.oad-screen-line')].find((x) => x.textContent === ${JSON.stringify(line)}); if (!l) return null; const r = l.getBoundingClientRect(); return { x: r.left + Math.min(40, r.width / 2), y: r.top + r.height / 2 }; })()`);
  assert.ok(inFrame !== null, 'the line is shown');
  const frame = await conv.onTop<{ x: number; y: number }>(`(() => { const r = document.querySelectorAll('iframe')[${f.index}].getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  return { x: frame.x + inFrame.x, y: frame.y + inFrame.y };
}

const move = (f: Frame, at: { x: number; y: number }): Promise<unknown> => f.input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y, button: 'none', buttons: 0 });

async function drawn(served: Served, conv: Conversation): Promise<Frame> {
  const { serverTools: _none, ...noTools } = HOST_CAPABILITIES;
  const opened = await served.call('open_app', { name: 'reminder' });
  const f = await conv.draw({ tool: 'open_app', args: { name: 'reminder' }, result: opened }, { capabilities: noTools });
  await conv.onTop(`document.querySelectorAll('iframe')[${f.index}].scrollIntoView({ block: 'start' })`);
  await f.waitText('Sent 0', 40_000);
  await conv.settle();
  return f;
}

test('a long line above the strip stays as long as it takes to read, and one the mouse rests on stays until the mouse leaves it', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  put(drafts, 'reminder', reminder('The plants on the balcony need water before the sun reaches them.'));
  const served = await startServer('lines', drafts);
  const measured: string[] = [];

  await withChat(CHROME!, async (chat) => {
    const conv = await chat.conversation(served);
    const f = await drawn(served, conv);
    await watchLines(f);

    // Nobody points at it: the line stays its own time, longer than the shortest.
    await f.press('Send');
    await f.waitText('Sent 1', 10_000);
    const first = await lineShown(f, 'Reminder 1');
    assert.ok(lineMs(first) > LINE_SHOWN_MS + 1000, `${[...first].length} characters: ${first}`);
    const held = await heldFor(f, first);
    measured.push(`not pointed at: held ${held} ms (set ${lineMs(first)} ms, load ${load()}): ${first}`);
    assert.ok(Math.abs(held - lineMs(first)) <= SLACK_MS, `held ${held} ms, set ${lineMs(first)} ms`);

    // The mouse rests on the next one: it stays past its time, and leaves as the mouse leaves it.
    await f.press('Send');
    await f.waitText('Sent 2', 10_000);
    const second = await lineShown(f, 'Reminder 2');
    const shownAt = Date.now();
    await move(f, await lineAt(conv, f, second));
    await sleep(Math.max(0, lineMs(second) + 1500 - (Date.now() - shownAt)));
    const still = await f.inFrame<string[]>(`[...document.querySelectorAll('.oad-screen-line')].map((l) => l.textContent)`);
    assert.ok(still.includes(second), `the line the mouse rests on is still shown ${Date.now() - shownAt} ms after it came, past its ${lineMs(second)} ms`);
    const leftAt = Date.now();
    await move(f, { x: 5, y: 5 });
    const goneAfter = await until('the line to leave as the mouse leaves it', async () => ((await f.inFrame<string[]>(`[...document.querySelectorAll('.oad-screen-line')].map((l) => l.textContent)`)).includes(second) ? null : Date.now() - leftAt), 5000);
    measured.push(`pointed at: still shown ${leftAt - shownAt} ms after it came (set ${lineMs(second)} ms); gone ${goneAfter} ms after the mouse left`);
    assert.ok(goneAfter <= 1500, `gone ${goneAfter} ms after the mouse left`);
    assert.deepEqual(conv.errors(), []);
  });
  for (const m of measured) t.diagnostic(m);
  assert.equal(await served.end(), 0);
});

test('pictures of a long line above the strip, light and dark', { skip: SKIP === false && PICTURES === undefined ? 'set OAD_PICTURES to a folder to keep the pictures' : SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  put(drafts, 'reminder', reminder(`The plants on the balcony need water before the sun reaches them, and the herbs by the window need it ${'too, '.repeat(20)}every day.`));
  const served = await startServer('lines-pictures', drafts);
  await withChat(CHROME!, async (chat) => {
    mkdirSync(PICTURES!, { recursive: true });
    for (const mode of ['light', 'dark'] as const) {
      const conv = await chat.conversation(served, mode === 'dark' ? { context: { theme: 'dark' } } : {});
      const f = await drawn(served, conv);
      await f.press('Send');
      await f.waitText('Sent 1', 10_000);
      const line = await lineShown(f, 'Reminder 1');
      await conv.settle();
      writeFileSync(join(PICTURES!, `long-line-${mode}.png`), await chat.screenshot());
      t.diagnostic(`${mode}: ${[...line].length} characters, shown ${lineMs(line)} ms`);
      assert.deepEqual(conv.errors(), []);
    }
  });
  assert.equal(await served.end(), 0);
});
