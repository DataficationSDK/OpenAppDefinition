/**
 * Saving a file in the chat's browser: the frame's Download, pressed in
 * the first tab, has the chat save the app's file, and a page's own save
 * in a tab opened later saves another; each is found in the browser's own
 * download folder, inside its temporary profile, under the name it was
 * given. Through a real process of the tools on its standard input and
 * output. Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { savedFile } from '../../host/test/start-chrome.ts';
import { DOWNLOAD_BUTTON, DOWNLOADED } from '../src/screen/words.ts';
import { tempRoot } from './drafts-fixtures.ts';
import { todo } from './server-page-fixtures.ts';
import { CHROME, SKIP } from './real-chat-checks.ts';
import { until, withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';

const LATER = 'saved in a later tab.oad.json';

test('the frame\'s Download in the first tab and a save in a tab opened later both land in the browser\'s own download folder', { skip: SKIP, timeout: 110_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const one = await startServer('one', drafts);
  // A page of the test's own whose button saves a small file, for the tab opened later.
  const site = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Save</title></head><body><button id="save">Save</button><script>
document.getElementById('save').addEventListener('click', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['{"saved":"later"}'], { type: 'application/json' })); a.download = ${JSON.stringify(LATER)}; document.body.append(a); a.click(); a.remove(); });
</script></body></html>`);
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  t.after(
    () =>
      new Promise<void>((r) => {
        site.closeAllConnections();
        site.close(() => r());
      }),
  );

  await withChat(CHROME!, async (chat) => {
    const args = { name: 'todo', definition: todo(), intent: 'A to-do list' };
    const created = await one.call('create_app', args);
    assert.equal(created.isError, undefined, textOf(created));
    const page = await chat.conversation(one);
    const f = await page.draw({ tool: 'create_app', args, result: created });
    await f.waitText('Tasks: 0', 40_000);
    await until('the Download button', async () => ((await f.text()).includes(DOWNLOAD_BUTTON) ? true : null), 20_000);
    await f.press(DOWNLOAD_BUTTON);
    await f.waitText(DOWNLOADED, 20_000);
    const asked = (await f.fromPage()).find((m) => m.method === 'ui/download-file');
    const resource = (asked?.params?.['contents'] as { resource: { uri: string; text: string } }[] | undefined)?.[0]?.resource;
    assert.ok(resource !== undefined, 'the frame asked the chat to save a file');
    const name = decodeURIComponent(resource.uri.split('/').pop() ?? '');
    assert.match(name, /\.oad\.json$/);
    const file = String(await savedFile(chat.downloads, name));
    assert.equal(file, resource.text, 'the file holds what the frame handed over');
    assert.equal((JSON.parse(file) as { id?: string }).id, 'com.example.todo');

    const address = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`;
    const tab = await chat.tab(address);
    await tab.waitText('Save', 20_000);
    await tab.press('Save');
    assert.equal(String(await savedFile(chat.downloads, LATER)), '{"saved":"later"}');
    await tab.close();
    assert.deepEqual(readdirSync(chat.downloads).sort(), [name, LATER].sort());
  });
  assert.equal(await one.end(), 0);
});
