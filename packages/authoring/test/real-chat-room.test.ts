/**
 * A dialog the host draws over the app in the chat's frame: the permission
 * sheet an app shows as it opens (the confirmation before a destructive
 * action is in `screen-browser-room.test.ts`). The frame grows to show the dialog whole and goes back to the
 * app's height after the answer; in a frame the chat caps, the dialog works
 * in what it got; in a frame too short to show anything of what is asked,
 * nothing can be allowed; and a press too soon after the frame changed
 * size under a resting mouse is no answer. What is "in view" is what a
 * person sees (`person-view.ts`), never what a script scrolled into view.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESS_AGAIN } from '../../web/src/approver.ts';
import { ROOM_NEEDED_EXPAND } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { askingMany } from './real-chat-apps.ts';
import { CHROME, SKIP, load, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Conversation, DrawnCall, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';
import { PERSON_SEES } from './person-view.ts';

const ALLOW = 'Allow and open';

/**
 * The dialog the host shows in the frame, as a person sees it with nothing
 * scrolled: for its heading, each request of a sheet and each of its
 * buttons, null when it is seen whole, else what cuts it. Null when no
 * dialog is open.
 */
const DIALOG = `(() => { const host = document.querySelector('.oad-screen-app > .oad-host'); const sh = host && host.shadowRoot; const d = sh && sh.querySelector('.oad-layer dialog[open]'); if (!d) return null; const see = ${PERSON_SEES}; const head = sh.getElementById(d.getAttribute('aria-labelledby')); const rows = [...d.querySelectorAll('.oad-sheet-rows > *')]; const buttons = [...d.querySelectorAll('button')].filter((b) => b.getClientRects().length > 0 && /^(Allow|Not now|Continue|Cancel|Yes)/.test((b.textContent || '').trim())); return { heading: see(head), rows: rows.map((r) => see(r)), buttons: buttons.map((b) => ({ label: (b.textContent || '').trim(), seen: see(b) })) }; })()`;

/**
 * Each request of the open sheet, read as a person reads it by scrolling the
 * sheet with a wheel: its first line is brought to the top of what scrolls,
 * then its last line to just above whatever stays over the foot of it (the
 * bar of buttons in a short frame); each time the request must be what is
 * drawn there. Null for a request a person can read so, else why not. The
 * sheet is left scrolled to its top.
 */
const READ_ROWS = `(() => { const sh = document.querySelector('.oad-screen-app > .oad-host').shadowRoot; const d = sh.querySelector('.oad-layer dialog[open]'); const at = (x, y) => { let e = document.elementFromPoint(x, y); while (e && e.shadowRoot) { const i = e.shadowRoot.elementFromPoint(x, y); if (!i || i === e) break; e = i; } return e; }; const within = (e, r) => { for (let n = e; n; n = n.parentElement || (n.parentNode && n.parentNode.host) || null) if (n === r) return true; return false; }; const scroller = (r) => { for (let n = r.parentElement; n && n !== d; n = n.parentElement) { const o = getComputedStyle(n).overflowY; if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n; } return null; }; const out = [...d.querySelectorAll('.oad-sheet-rows > *')].map((r, i) => { const s = scroller(r); const x = r.getBoundingClientRect().left + 24; if (s !== null) { s.scrollTop += r.getBoundingClientRect().top - s.getBoundingClientRect().top - 2; } let b = r.getBoundingClientRect(); if (!within(at(x, b.top + 6), r)) return 'request ' + (i + 1) + ': its first line, at ' + Math.round(b.top) + ', is not what is drawn there'; if (s !== null) { const box = s.getBoundingClientRect(); const over = at(x, box.bottom - 3); const clear = over !== null && !within(over, s.querySelector('.oad-sheet-rows') || s) ? Math.min(box.bottom, over.getBoundingClientRect().top) : box.bottom; s.scrollTop += r.getBoundingClientRect().bottom - clear + 2; } b = r.getBoundingClientRect(); if (!within(at(x, b.bottom - 6), r)) return 'request ' + (i + 1) + ': its last line, at ' + Math.round(b.bottom) + ', is not what is drawn there'; return null; }); for (const n of d.querySelectorAll('*')) if (n.scrollTop > 0) n.scrollTop = 0; return out; })()`;

/** Whether the app's root under the dialog is held (inert and dimmed) for want of room. */
const HELD = `(() => { const host = document.querySelector('.oad-screen-app > .oad-host'); return host !== null && host.hasAttribute('inert') && document.querySelector('.oad-screen-app').hasAttribute('data-cramped'); })()`;

/** The box of the button with this label in the open dialog, in the frame. */
const BOX = (label: string) =>
  `(() => { const sh = document.querySelector('.oad-screen-app > .oad-host').shadowRoot; const b = [...sh.querySelectorAll('.oad-layer dialog[open] button')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(label)}); if (!b) return null; const r = b.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10).join(','); })()`;

/** The center of the part of the button with this label that the frame's window shows, whether or not a press there reaches it. */
const DRAWN_AT = (label: string) =>
  `(() => { const sh = document.querySelector('.oad-screen-app > .oad-host').shadowRoot; const b = [...sh.querySelectorAll('.oad-layer dialog[open] button')].find((x) => (x.textContent || '').trim() === ${JSON.stringify(label)}); if (!b) return null; const r = b.getBoundingClientRect(); const top = Math.max(r.top, 0); const bottom = Math.min(r.bottom, innerHeight); return { x: r.left + r.width / 2, y: bottom > top ? (top + bottom) / 2 : Math.min(innerHeight - 2, Math.max(1, r.top)) }; })()`;

/** The heights the page asked the chat for, in order. */
async function asked(frame: Frame): Promise<number[]> {
  return (await frame.fromPage()).filter((m) => m.method === 'ui/notifications/size-changed').map((m) => (m.params as { height: number }).height);
}

async function create(m: Served, name: string, definition: Record<string, unknown>): Promise<DrawnCall> {
  const args = { name, definition, intent: 'An app to try the room the chat gives its dialogs' };
  const result = await m.call('create_app', args);
  assert.equal(result.isError, undefined, textOf(result));
  return { tool: 'create_app', args, result };
}

/** Presses as a person who rests the mouse on the button longer than the delay that guards it. */
async function pressRested(page: Conversation, frame: Frame, label: string): Promise<void> {
  await page.settle();
  assert.ok(await frame.moveTo(label), `the button "${label}" is drawn`);
  await sleep(800);
  await frame.pressHere();
}

type Seen = { heading: string | null; rows: (string | null)[]; buttons: { label: string; seen: string | null }[] } | null;

function wholeIn(seen: Seen, rows: number, what: string): void {
  assert.ok(seen !== null, `${what}: a dialog is open`);
  assert.equal(seen.heading, null, `${what}: the heading is seen whole: ${seen.heading}`);
  assert.equal(seen.rows.length, rows, `${what}: ${rows} requests`);
  seen.rows.forEach((r, i) => assert.equal(r, null, `${what}: request ${i + 1} is seen whole: ${r}`));
  assert.ok(seen.buttons.length >= 2, `${what}: both buttons are drawn`);
  for (const b of seen.buttons) assert.equal(b.seen, null, `${what}: "${b.label}" is seen whole: ${b.seen}`);
}

test('an app that asks as it opens, for two things and for five: the frame grows to show the sheet whole, its heading, every request and both buttons in view with nothing scrolled, and after the answer the frame is the app\'s height again', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    for (const n of [2, 5]) {
      const call = await create(m, `asks${n}`, askingMany(n));
      const page = await chat.conversation(u);
      const frame = await page.draw(call);
      await frame.waitText('This computer is asking', 40_000);
      await page.settle();
      const heights = await asked(frame);
      const room = await frame.height();
      t.diagnostic(`${n} requests: the page asked ${heights.join(', ')}; the frame is ${room} high (load ${load()})`);
      assert.equal(room, heights[heights.length - 1], 'the frame has the height the page asked for last');
      assert.ok(room > 300, `the frame grew for the sheet: ${room}`);
      wholeIn(await frame.inFrame<Seen>(DIALOG), n, `${n} requests`);
      assert.equal(await frame.inFrame<boolean>(HELD), false, 'the sheet is not held');

      await pressRested(page, frame, ALLOW);
      await until('the sheet to close', async () => !(await frame.text()).includes(ALLOW), 5000);
      await frame.waitText('Nothing to do.', 15_000);
      await page.settle();
      const after = await frame.height();
      const root = (await frame.state()).rootHeight ?? 0;
      t.diagnostic(`${n} requests: after the answer the frame is ${after} high, the app's page ${root}; the page asked ${(await asked(frame)).join(', ')}`);
      assert.ok(after < room, `the frame is shorter again: ${after} after ${room}`);
      assert.ok(Math.abs(after - Math.ceil(root)) <= 1, `the frame is as high as the app's page: ${after} and ${root}`);
    }
  });
});

test('a chat that gives the frame less than the sheet asks, 300 and then 200 high: the buttons are in view, every request can be reached by scrolling the sheet, and a press answers', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    for (const cap of [300, 200]) {
      const call = await create(m, `capped${cap}`, askingMany(5));
      const page = await chat.conversation(u);
      const frame = await page.draw(call, { cap });
      await frame.waitText('This computer is asking', 40_000);
      await page.settle();
      const heights = await asked(frame);
      t.diagnostic(`capped at ${cap}: the page asked ${heights.join(', ')}; the frame is ${await frame.height()} high`);
      assert.equal(await frame.height(), cap, 'the chat gave the frame its cap');
      assert.ok(Math.max(...heights) > cap, 'the page asked for more than the chat gave');
      assert.equal(await frame.inFrame<boolean>(HELD), false, 'the sheet is not held');
      const seen = await frame.inFrame<Seen>(DIALOG);
      assert.ok(seen !== null);
      for (const b of seen.buttons) assert.equal(b.seen, null, `capped at ${cap}: "${b.label}" is in view: ${b.seen}`);
      const rows = await frame.inFrame<(string | null)[]>(READ_ROWS);
      assert.equal(rows.length, 5);
      rows.forEach((r, i) => assert.equal(r, null, `capped at ${cap}: request ${i + 1} can be read by scrolling the sheet: ${r}`));
      // Scrolling through the requests moved nothing the person presses.
      const after = await frame.inFrame<Seen>(DIALOG);
      for (const b of after!.buttons) assert.equal(b.seen, null, `capped at ${cap}, scrolled: "${b.label}" is in view: ${b.seen}`);
      await pressRested(page, frame, ALLOW);
      await until('the sheet to close', async () => !(await frame.text()).includes(ALLOW), 5000);
      await frame.waitText('Nothing to do.', 15_000);
      const answers = page.relayed.filter((r) => r.name === 'app_answer');
      assert.equal(answers.length, 1, 'one answer, from the press');
    }
  });
});

test('a frame too short to show anything of what is asked holds the sheet: the strip says why and how to see it, and a press on Allow is no answer; once the chat gives room the sheet is free and one press answers', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const call = await create(m, 'cramped', askingMany(2));
    const page = await chat.conversation(u);
    const frame = await page.draw(call, { cap: 113 });
    await frame.waitText('This computer is asking', 40_000);
    await page.settle();
    assert.equal(await frame.height(), 113);
    assert.equal(await frame.inFrame<boolean>(HELD), true, 'the sheet is held');
    const said = await frame.waitText(ROOM_NEEDED_EXPAND, 5000);
    t.diagnostic(`in a frame of 113: ${said}`);
    // A person presses where Allow is drawn, dimmed: nothing is answered, and the sheet does not say to press again.
    await sleep(800);
    assert.equal(await frame.pressAt(DRAWN_AT(ALLOW)), true, 'Allow is drawn in the frame');
    await sleep(1500);
    const text = await frame.text();
    assert.ok(text.includes(ALLOW), 'the sheet is still shown');
    assert.ok(!text.includes(PRESS_AGAIN), 'the press reached nothing');
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 0, 'nothing was answered');

    // The chat gives the room it was asked for: the sheet is free, the strip says its caption again, and one press answers.
    await frame.capHeight(null);
    await page.settle();
    assert.equal(await frame.inFrame<boolean>(HELD), false, 'the sheet is free');
    assert.ok(!(await frame.text()).includes(ROOM_NEEDED_EXPAND), 'the strip no longer says it needs room');
    wholeIn(await frame.inFrame<Seen>(DIALOG), 2, 'given room');
    await pressRested(page, frame, ALLOW);
    await frame.waitText('Nothing to do.', 15_000);
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 1, 'one answer');
  });
});

test('when the chat shrinks the frame and Allow comes under a resting mouse, a press at once is no answer and says to press again; nothing moves the button after that, and the next press allows', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const call = await create(m, 'resting', askingMany(5));
    const page = await chat.conversation(u);
    const frame = await page.draw(call);
    await frame.waitText('This computer is asking', 40_000);
    await page.settle();
    const full = await frame.height();
    // Where Allow is in a frame of 300: the mouse goes there, then the chat gives the frame its room back, and the mouse rests
    // where Allow will be once the frame is short again.
    await frame.capHeight(300);
    await page.settle();
    assert.ok(await frame.moveTo(ALLOW), 'Allow is drawn in a frame of 300');
    const short = await frame.inFrame<string>(BOX(ALLOW));
    await frame.capHeight(null);
    await page.settle();
    assert.equal(await frame.height(), full, 'the frame has its room again');
    await sleep(900);
    await frame.capHeight(300);
    await frame.pressHere();
    await frame.waitText(PRESS_AGAIN, 3000);
    const told = await frame.inFrame<string>(BOX(ALLOW));
    t.diagnostic(`Allow in a frame of 300: ${short}; when it says to press again: ${told}; the page asked ${(await asked(frame)).join(', ')}`);
    assert.equal(told, short, 'Allow is where it was in a frame of 300');
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 0, 'the press too soon was no answer');
    const asks = (await asked(frame)).length;
    await sleep(1000);
    assert.equal(await frame.inFrame<string>(BOX(ALLOW)), told, 'nothing moved Allow after the sheet said to press again');
    assert.equal((await asked(frame)).length, asks, 'the page asked for no other height');
    await frame.pressHere();
    await frame.waitText('Nothing to do.', 15_000);
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 1, 'the second press allowed');
  });
});
