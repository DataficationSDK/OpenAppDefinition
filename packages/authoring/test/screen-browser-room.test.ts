/**
 * The confirmation before a destructive action, in the chat's frame: the
 * host draws it over the app when an agent of the person asks to run an
 * action marked `confirm` (a press of the person's own asks in place, in the
 * app). The app runs for real (`startLiveTools`); the agent's question is put
 * into the trees the tools give the page, as the running app puts it there.
 * The frame grows to show the confirmation whole; in a frame whose chat caps
 * it at 300 or 200 its question and both buttons are in view; after the
 * answer the frame is the app's height again. What is "in view" is what a
 * person sees (`person-view.ts`).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { screenPage } from '../src/screen-page.ts';
import { HANDLE_KEY } from '../src/screen/bridge.ts';
import { confirming } from './real-chat-apps.ts';
import { framedDocument, hostContext, until, withChrome } from './screen-browser-host.ts';
import { startLiveTools } from './screen-live-tools.ts';
import type { LiveTools } from './screen-live-tools.ts';
import { PERSON_SEES, PERSON_VIEW, personButton } from './person-view.ts';

const CHROME = process.env['OAD_CHROME'];
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Plain = Record<string, unknown>;

/** The question an agent of the person puts as it asks to run Reset. */
const QUESTION = { id: 'q-reset', kind: 'agent', action: 'reset', part: [], description: 'Start again from zero, and forget every press so far.', input: {}, agent: { id: 'agent-helper', name: 'Helper' }, message: null };

/** The open dialog as a person sees it, nothing scrolled: its heading and its buttons, each null when seen whole, else what cuts it. */
const DIALOG = `(() => { const host = document.querySelector('.oad-screen-app > .oad-host'); const sh = host && host.shadowRoot; const d = sh && sh.querySelector('.oad-layer dialog[open]'); if (!d) return null; const see = ${PERSON_SEES}; const head = sh.getElementById(d.getAttribute('aria-labelledby')); const buttons = [...d.querySelectorAll('.oad-dialog-foot button')].filter((b) => b.getClientRects().length > 0); return { heading: see(head), buttons: buttons.map((b) => ({ label: (b.textContent || '').trim(), seen: see(b) })) }; })()`;

/** The dialog's question brought into view as a person brings it, by scrolling what scrolls: null when it can be, else why not. The dialog is then scrolled back. */
const REACH_HEADING = `(() => { const sh = document.querySelector('.oad-screen-app > .oad-host').shadowRoot; const d = sh.querySelector('.oad-layer dialog[open]'); const v = (${PERSON_VIEW})(sh.getElementById(d.getAttribute('aria-labelledby'))); for (const n of d.querySelectorAll('*')) if (n.scrollTop > 0) n.scrollTop = 0; return typeof v.hidden === 'string' ? v.hidden : null; })()`;

/**
 * The tools of a real running app, with the agent's question added to the
 * trees while `asking` is set. A tree the page already has is not taken
 * again, so each change of `asking` moves every revision the page is given
 * one further, and the page's `since` back by as much.
 */
function withQuestion(tools: LiveTools): { call: (p: Plain) => Promise<Plain | undefined>; ask(on: boolean): void; readonly log: string[] } {
  const log: string[] = [];
  let shift = 0;
  let asking = false;
  let fresh = false;
  return {
    log,
    ask(on) {
      asking = on;
      shift += 1;
      fresh = true;
    },
    async call(params) {
      if (params['name'] !== 'app_view') return tools.call(params);
      const args = { ...((params['arguments'] ?? {}) as Plain) };
      const asked = args['since'];
      if (typeof args['since'] === 'number') args['since'] = fresh ? -1 : Math.max(-1, (args['since'] as number) - shift);
      fresh = false;
      const answer = await tools.call({ ...params, arguments: args });
      const sc = answer?.['structuredContent'] as Plain | undefined;
      const tree = sc?.['tree'] as Plain | undefined;
      if (sc !== undefined && tree !== undefined && typeof sc['revision'] === 'number') {
        const revision = (sc['revision'] as number) + shift;
        sc['revision'] = revision;
        sc['tree'] = { ...tree, revision, questions: asking ? [QUESTION] : [] };
      }
      if (log.length < 40) log.push(`since ${String(asked)} as ${String(args['since'])}: ${sc === undefined ? 'no answer' : `revision ${String(sc['revision'])}${tree === undefined ? ', no tree' : ''}`}`);
      return answer;
    },
  };
}

test('the confirmation an agent asks for in the chat frame: the frame grows to show it whole, capped at 300 and at 200 its question and both buttons are in view, and after the answer the frame is the app\'s height again', { skip: CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the page in a real browser' : false, timeout: 240_000 }, async (t) => {
  const html = framedDocument((await screenPage()).html);
  const dir = mkdtempSync(join(tmpdir(), 'oad-screen-room-'));
  const opened: LiveTools[] = [];
  t.after(async () => {
    for (const tools of opened) await tools.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });
  await withChrome(CHROME!, async (browser) => {
    for (const cap of [null, 300, 200]) {
      const name = `counter${cap ?? ''}`;
      mkdirSync(join(dir, name));
      const def = confirming();
      writeFileSync(join(dir, name, 'counter.oad.json'), JSON.stringify(def));
      const tools = await startLiveTools(join(dir, name, 'counter.oad.json'), join(dir, name, 'data'), `chat-handle-${name}`);
      opened.push(tools);
      const questioned = withQuestion(tools);
      const result = { content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: { oadScreen: 1, app: 'counter', definition: def, version: '1.0.0', address: tools.address }, _meta: { [HANDLE_KEY]: tools.handle } };
      const host = await browser.open(html, { result, tools: (p) => questioned.call(p), ...(cap === null ? {} : { context: hostContext({ containerDimensions: { width: 735, maxHeight: cap } }) }) });
      await host.waitText('Count 3', 20_000);
      await sleep(600);
      const app = await host.frameHeight();
      questioned.ask(true);
      await host.waitText('Run it', 20_000).catch((e: Error) => {
        throw new Error(`${e.message}; the calls: ${questioned.log.join(' | ')}`);
      });
      await sleep(800);
      const height = await host.frameHeight();
      const seen = await host.inFrame<{ heading: string | null; buttons: { label: string; seen: string | null }[] } | null>(DIALOG);
      t.diagnostic(`${cap === null ? 'given what it asks' : `capped at ${cap}`}: the app alone ${app} high, with the confirmation ${height}; ${JSON.stringify(seen)}`);
      assert.ok(seen !== null, 'the confirmation is open');
      if (cap === null) {
        assert.ok(height > app, `the frame grew for the confirmation: ${height} after ${app}`);
        assert.equal(seen.heading, null, `its question is seen whole: ${seen.heading}`);
      } else {
        assert.ok(height <= cap + 0.5, `the frame keeps to the cap: ${height}`);
        assert.equal(await host.inFrame<string | null>(REACH_HEADING), null, 'its question can be scrolled into view');
      }
      assert.equal(seen.buttons.length, 2, 'two buttons');
      for (const b of seen.buttons) assert.equal(b.seen, null, `"${b.label}" is in view: ${b.seen}`);
      // The person answers, resting the mouse on the button longer than the delay.
      const label = cap === 200 ? 'Run it' : 'Do not run';
      assert.ok(await host.moveTo(personButton(label)), `"${label}" is drawn`);
      await sleep(700);
      await host.pressHere();
      await until('the confirmation to close', async () => !(await host.text()).includes('Run it'), 5000);
      // The agent's question is answered: the running app asks it no more.
      questioned.ask(false);
      await sleep(800);
      assert.ok(Math.abs((await host.frameHeight()) - app) < 1, `the frame is the app's height again: ${await host.frameHeight()} and ${app}`);
    }
  });
});

test('a confirmation an agent asks for in an app taller than the chat\'s window, in a frame of 600 only part of which the chat shows: it is drawn over the part in view with both buttons, and the app is where the person left it after the answer', { skip: CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the page in a real browser' : false, timeout: 240_000 }, async (t) => {
  const html = framedDocument((await screenPage()).html);
  const dir = mkdtempSync(join(tmpdir(), 'oad-screen-room-tall-'));
  const opened: LiveTools[] = [];
  t.after(async () => {
    for (const tools of opened) await tools.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  });
  await withChrome(CHROME!, async (browser) => {
    // The chat's window is 900 high; the frame starts 500 down it, so its top 400 are in view.
    for (const top of [0, 500]) {
      const name = `tall${top}`;
      mkdirSync(join(dir, name));
      const def = confirming(40);
      writeFileSync(join(dir, name, 'counter.oad.json'), JSON.stringify(def));
      const tools = await startLiveTools(join(dir, name, 'counter.oad.json'), join(dir, name, 'data'), `chat-handle-${name}`);
      opened.push(tools);
      const questioned = withQuestion(tools);
      const result = { content: [{ type: 'text', text: 'Saved the app.' }], structuredContent: { oadScreen: 1, app: 'counter', definition: def, version: '1.0.0', address: tools.address }, _meta: { [HANDLE_KEY]: tools.handle } };
      const host = await browser.open(html, { result, tools: (p) => questioned.call(p), top, context: hostContext({ containerDimensions: { width: 735, maxHeight: 600 } }) });
      await host.waitText('Count 3', 20_000);
      await sleep(600);
      // The person has scrolled the app down a way.
      const kept = await host.inFrame<number>(`(() => { const r = document.querySelector('.oad-screen-app'); r.scrollTop = 300; return r.scrollTop; })()`);
      assert.ok(kept > 250, `the app scrolls in its region: ${kept}`);
      questioned.ask(true);
      await host.waitText('Run it', 20_000);
      await sleep(800);
      const frame = await host.onHost<{ top: number; height: number; window: number }>(`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { top: r.top, height: r.height, window: innerHeight }; })()`);
      const box = await host.inFrame<{ top: number; bottom: number }>(`(() => { const d = document.querySelector('.oad-screen-app > .oad-host').shadowRoot.querySelector('.oad-layer dialog[open]'); const r = d.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; })()`);
      const seen = await host.inFrame<{ heading: string | null; buttons: { label: string; seen: string | null }[] } | null>(DIALOG);
      t.diagnostic(`the frame from ${Math.round(frame.top)}, ${Math.round(frame.height)} high, in a window of ${frame.window}: the confirmation from ${Math.round(box.top)} to ${Math.round(box.bottom)} in the frame; ${JSON.stringify(seen)}`);
      assert.equal(frame.height, 600, 'the frame keeps its height');
      assert.ok(frame.top + box.top >= 0 && frame.top + box.bottom <= frame.window, `the confirmation is inside the chat's window: ${Math.round(frame.top + box.top)} to ${Math.round(frame.top + box.bottom)} of ${frame.window}`);
      assert.ok(seen !== null);
      for (const b of seen.buttons) assert.equal(b.seen, null, `"${b.label}" is in view: ${b.seen}`);
      assert.ok(await host.moveTo(personButton('Do not run')), 'Do not run is drawn');
      await sleep(700);
      await host.pressHere();
      await until('the confirmation to close', async () => !(await host.text()).includes('Run it'), 5000);
      questioned.ask(false);
      await sleep(600);
      const after = await host.inFrame<number>(`document.querySelector('.oad-screen-app').scrollTop`);
      assert.ok(Math.abs(after - kept) <= 1, `the app is where the person left it: ${after} and ${kept}`);
    }
  });
});
