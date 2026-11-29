/**
 * Word builder in the chat frame: its one request is its code module, which
 * runs in the sandbox, so the frame shows the app at once, with no sheet and
 * no notice to answer in the browser. With `OAD_SHOTS` set to a folder, the
 * frame is saved there. Runs only when OAD_CHROME holds the path of a Chrome
 * binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ASK_IN_BROWSER } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, sleep } from './real-chat-checks.ts';
import { withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

const repo = join(import.meta.dirname, '../../..');
const SHOTS = process.env['OAD_SHOTS'];

test('the chat frame opens Word builder with no sheet: nobody is asked for its code', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  await withChat(CHROME!, async (chat) => {
    const definition = JSON.parse(readFileSync(join(repo, 'examples/word-game/word-game.oad.json'), 'utf8')) as unknown;
    const args = { name: 'words', definition, intent: 'A word game' };
    const created = await one.call('create_app', args);
    assert.equal(created.isError, undefined, textOf(created));
    const page = await chat.conversation(one);
    const frame = await page.draw({ tool: 'create_app', args, result: created });
    const shown = await frame.waitText('Start', 40_000);
    await sleep(1500);
    const text = await frame.text();
    assert.equal(text.includes('This computer is asking'), false, 'no sheet in the frame');
    assert.equal(text.includes(ASK_IN_BROWSER), false, 'nothing to answer in the browser');
    assert.equal(page.relayed.filter((r) => r.name === 'app_answer').length, 0, 'nothing was answered');
    assert.ok(shown.includes('Word builder'));
    if (SHOTS !== undefined && SHOTS !== '') writeFileSync(join(SHOTS, 'word-game-chat-frame-800-light-after.png'), await chat.screenshot());
  });
});
