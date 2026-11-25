/** What every whole-road test checks of what a frame sent and holds, and the small things they share. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join } from 'node:path';
import { CALLS_FILE } from '../src/server-journal.ts';
import { HANDLE_META_KEY } from '../src/server-screen.ts';
import { PAGE_TOOLS } from '../src/screen/bridge.ts';
import { ALLOWED_METHODS } from './screen-browser-host.ts';
import { keyIn } from './server-page-fixtures.ts';
import { until } from './real-chat-host.ts';
import type { Conversation, Frame } from './real-chat-host.ts';
import type { ToolResult } from './real-chat-server.ts';

export const CHROME = process.env['OAD_CHROME'];
export const SKIP = CHROME === undefined || CHROME === '' ? 'set OAD_CHROME to the path of a Chrome binary to run the page in a real browser' : false;

/** The machine's load averages, to read beside a timing. */
export const load = (): string => loadavg().map((x) => x.toFixed(2)).join(' ');

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The handle a result gives its page. */
export const handleOf = (r: ToolResult): string => r._meta?.[HANDLE_META_KEY] as string;

/** The key in the page U served, as a page or anyone who read the resource finds it. */
export function servedKey(html: string): string {
  const key = keyIn(html);
  assert.ok(key !== undefined, 'the served page holds a key');
  return key;
}

/** The lines of the record of calls, as written so far. */
export function record(drafts: string): string[] {
  try {
    return readFileSync(join(drafts, CALLS_FILE), 'utf8').split('\n').filter((l) => l !== '');
  } catch {
    return [];
  }
}

/** How many times `part` occurs in `text`. */
export const occurrences = (text: string, part: string): number => text.split(part).length - 1;

/**
 * Every message a frame sent is on the page's closed list; every tool it
 * called is one of the page's, with the handle of its result and the key
 * of the page it was served; the key is in no other message and in no other
 * place of a call; the frame's document holds the key nowhere; the policy
 * refused nothing and nothing was loaded by address.
 */
export async function checkSent(frame: Frame, handle: string, key: string, what: string): Promise<void> {
  for (const m of await frame.fromPage()) {
    const text = JSON.stringify(m);
    if (m.method === 'tools/call') {
      const p = m.params as { name: string; arguments: Record<string, unknown> };
      assert.ok(PAGE_TOOLS.includes(p.name), `${what}: the frame called ${p.name}`);
      assert.equal(p.arguments['handle'], handle, `${what}: a call without the handle of the frame's result`);
      assert.equal(p.arguments['key'], key, `${what}: a call without the page's key`);
      assert.equal(occurrences(text, key), 1, `${what}: the key is in a call other than as its key`);
    } else {
      if (m.method !== undefined) assert.ok(ALLOWED_METHODS.includes(m.method), `${what}: the frame sent ${m.method}`);
      assert.equal(text.includes(key), false, `${what}: the frame sent the key in ${m.method ?? 'an answer'}`);
    }
  }
  assert.equal((await frame.markup()).includes(key), false, `${what}: the frame's document holds the key`);
  const st = await frame.state();
  assert.deepEqual(st.violations, [], `${what}: the policy refused something the frame did`);
  assert.deepEqual(st.loaded, [], `${what}: the frame loaded something by address`);
}

/** The label of the sheet's approving button, once the frame shows the sheet. */
export async function approving(frame: Frame, limitMs = 40_000): Promise<string> {
  const text = await frame.waitText('This computer is asking', limitMs);
  const label = ['Allow and open', 'Allow'].find((l) => text.includes(l));
  if (label === undefined) throw new Error(`the sheet has no Allow button: ${text}`);
  return label;
}

/** Allows as a person does who was typing in the chat: the mouse goes into the frame onto Allow, rests there longer than the delay, and presses once. */
export async function allowHere(page: Conversation, frame: Frame): Promise<void> {
  const label = await approving(frame);
  await page.settle();
  await page.typingInChat();
  assert.ok(await frame.moveTo(label), 'the button is drawn');
  await sleep(800);
  await frame.pressHere();
  await until('the sheet to close on one press', async () => !(await frame.text()).includes(label), 5000);
}
