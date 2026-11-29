/**
 * The pace of a chat's frame, through a real process of the tools and a
 * real browser, with a chat that takes `OAD_TEST_LATENCY` ms (15 by default)
 * to carry each call: a small game whose block falls a row every 250 ms is
 * drawn at nearly every step and soon after it; a game whose picture
 * changes every 50 ms costs at most about ten questions a second; an app
 * that changes nothing is asked about once every five seconds; a key is
 * drawn as soon as without a question held; and a call of a model's tool
 * made while a question is held is answered in its usual time. Runs only
 * when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { counter, tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, load, sleep } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import type { Chat, Conversation, Frame } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';
import { BOARD, WATCH, cpuSeconds, describe, drawnLines, faller, measure, percentile } from './real-chat-pace.ts';
import { OWN_WINDOW, keyToPicture, median } from '../../web/test/key-burst.ts';
import type { BurstDriver } from '../../web/test/key-burst.ts';

const LATENCY_MS = Number(process.env['OAD_TEST_LATENCY'] ?? 15);
const WINDOW_MS = 8000;
const PROFILES = join(tmpdir(), 'oad-real-chat-chrome-');

/** Creates the app and draws its frame in a conversation of its own, and waits until it shows `ready`. */
async function shown(chat: Chat, u: Served, name: string, definition: Record<string, unknown>, ready: string): Promise<{ page: Conversation; f: Frame }> {
  const args = { name, definition, intent: 'Play a small game' };
  const created = await u.call('create_app', args);
  assert.equal(created.isError, undefined, textOf(created));
  const page = await chat.conversation(u, { latencyMs: LATENCY_MS });
  const f = await page.draw({ tool: 'create_app', args, result: created });
  await f.waitText(ready, 40_000);
  return { page, f };
}

/** Times `n` calls of a model's tool, one after another; sorted. */
async function timed(u: Served, n: number): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const at = performance.now();
    const r = await u.call('read_app', { name: 'probe' });
    assert.equal(r.isError, undefined, textOf(r));
    out.push(performance.now() - at);
  }
  return out.sort((a, b) => a - b);
}

const BEFORE = process.env['OAD_TEST_BEFORE'] === '1';

/** CPU a second of the tools process over `ms`, with no frame drawn. */
async function toolsAlone(u: Served, ms: number): Promise<number> {
  const from = cpuSeconds(u.pid);
  await sleep(ms);
  return (cpuSeconds(u.pid) - from) / (ms / 1000);
}

test(`in the chat's frame at a carry of ${LATENCY_MS} ms: the steps of a game's own clock are each drawn soon after they happen, and a key as soon as without a question held`, { skip: SKIP, timeout: 120_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  await withChat(CHROME!, async (chat) => {
    const game = await shown(chat, one, 'faller', faller(), 'Step: 4 at');
    assert.equal(await game.f.pressAt(BOARD), true);
    await sleep(1500);
    const w = await measure(game.page, game.f, WINDOW_MS, one, PROFILES);
    t.diagnostic(`the game, a step every 250 ms: ${describe(w)}; load ${load()}`);
    const d: BurstDriver = {
      send: (method, params) => game.f.input(method, params),
      value: <T>(expression: string) => game.f.inFrame<T>(`(() => { const W = ${OWN_WINDOW}; return ${expression}; })()`),
      buttonAt: (label) => game.f.pointAt(label),
    };
    const mark = game.page.relayed.length;
    // What is drawn while the keys are pressed and the steps go on: never an older state over a newer one.
    await game.f.inFrame<boolean>(WATCH);
    const keys = await keyToPicture(d, 50);
    const lines = await drawnLines(game.f);
    const backwards = lines.filter((x, i) => i > 0 && (x.step < lines[i - 1]!.step || x.count < lines[i - 1]!.count)).length;
    t.diagnostic(`while the keys were pressed: ${lines.length} pictures drawn, ${backwards} of them older than the one before`);
    assert.equal(backwards, 0, 'no picture drawn was older than the one before it');
    assert.ok(lines.length > 50, 'pictures of the keys and of the steps were drawn');
    const waited = game.page.relayed.slice(mark).filter((c) => c.name === 'app_view' && c.args['message'] === undefined && c.args['wait'] !== undefined).length;
    t.diagnostic(`from a key to its picture, the game running: median ${median(keys).toFixed(1)} ms, 90th ${percentile(keys, 0.9).toFixed(1)} ms of ${keys.length}; questions that waited meanwhile: ${waited}`);
    const failed = game.page.relayed.slice(mark).filter((c) => c.error !== undefined || c.result?.structuredContent?.['refused'] !== undefined).length;
    assert.equal(failed, 0, 'no call failed or was refused');
    if (BEFORE) return;
    assert.ok(w.pictures >= w.steps - 2, `${w.pictures} pictures for ${w.steps} steps`);
    assert.ok(percentile(w.late, 0.5) < 150 + 2 * LATENCY_MS, `step to picture median ${percentile(w.late, 0.5)} ms`);
    assert.ok(waited >= 5, `${waited} questions waited while the keys were pressed`);
    assert.ok(median(keys) < 100 + 3 * LATENCY_MS, `a key to its picture: ${median(keys)} ms`);
  });
});

test(`in the chat's frame at a carry of ${LATENCY_MS} ms: a game whose picture changes every 50 ms costs at most about ten questions a second`, { skip: SKIP, timeout: 120_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  await withChat(CHROME!, async (chat) => {
    const ticking = await shown(chat, one, 'ticking', faller(true), 'Step: 4 at');
    assert.equal(await ticking.f.pressAt(BOARD), true);
    await sleep(1500);
    const tw = await measure(ticking.page, ticking.f, WINDOW_MS, one, PROFILES);
    t.diagnostic(`the game with a picture every 50 ms: ${describe(tw)}; load ${load()}`);
    // The same app with no frame: a new conversation with nothing drawn, once the frame's last question was answered.
    await chat.conversation(one, { latencyMs: LATENCY_MS });
    await sleep(6000);
    const alone = await toolsAlone(one, WINDOW_MS);
    t.diagnostic(`the same app running with no frame: CPU tools ${(alone * 100).toFixed(1)}%`);
    if (BEFORE) return;
    // Ten questions a second at most, with a little room for a timer that fires late.
    assert.ok(tw.questionsPerSecond <= 11, `${tw.questionsPerSecond} questions a second`);
    assert.ok(tw.pictures >= tw.steps - 2, `${tw.pictures} pictures for ${tw.steps} steps`);
  });
});

test(`in the chat's frame at a carry of ${LATENCY_MS} ms: an app that changes nothing is asked about once every five seconds, and a model's tool called beside a held question is answered in its usual time`, { skip: SKIP, timeout: 120_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  // An app no frame shows, read by the model's tool before any frame is drawn and beside a held question.
  const probe = await one.call('create_app', { name: 'probe', definition: counter(), intent: 'Count presses' });
  assert.equal(probe.isError, undefined, textOf(probe));
  const quiet = await timed(one, 10);
  await withChat(CHROME!, async (chat) => {
    const still = await shown(chat, one, 'still', counter(), 'Count 0');
    await sleep(1500);
    const sw = await measure(still.page, still.f, WINDOW_MS, one, PROFILES);
    t.diagnostic(`an app that changes nothing: ${sw.questionsPerSecond.toFixed(2)} questions/s, CPU tools ${(sw.toolsCpu * 100).toFixed(1)}%, browser ${(sw.browserCpu * 100).toFixed(1)}%`);
    const open = () => still.page.relayed.filter((c) => c.name === 'app_view' && c.args['wait'] !== undefined && c.result === undefined && c.error === undefined).length;
    if (!BEFORE) await until('a question held', async () => (open() > 0 ? true : null), 10_000);
    const heldNow = open();
    const beside = await timed(one, 10);
    t.diagnostic(`read_app: median ${median(quiet).toFixed(1)} ms with no frame, ${median(beside).toFixed(1)} ms with ${heldNow} question held (90th ${percentile(quiet, 0.9).toFixed(1)} and ${percentile(beside, 0.9).toFixed(1)})`);
    if (BEFORE) return;
    assert.ok(sw.questionsPerSecond <= 0.5, `${sw.questionsPerSecond} questions a second for an app that changes nothing`);
    assert.ok(heldNow >= 1 && open() >= 1, 'a question was held all the while the model\'s tool was called');
    assert.ok(median(beside) < median(quiet) + 50, `read_app took ${median(beside)} ms beside a held question, ${median(quiet)} ms without`);
  });
});
