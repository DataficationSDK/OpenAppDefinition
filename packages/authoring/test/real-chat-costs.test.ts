/**
 * A canvas whose scene runs past the cost budget of one expression on every
 * other frame: create_app says so before the person sees it (the cost, and
 * the frames of the animation that could not be drawn); after the app ran
 * in the chat for a few seconds, the next result of a tool about it says
 * what failed there, where, why, how often and since when, once; and when
 * that result is the one of the change that repairs it, it names the
 * version that failed and asks for no fix of it. The
 * model's calls go to one process and the page's to another, as in a chat
 * product that starts the tools twice. An app whose expressions are all
 * cheap gets none of it. Runs only when OAD_CHROME holds the path of a
 * Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tempRoot } from './drafts-fixtures.ts';
import { CHROME, SKIP, sleep } from './real-chat-checks.ts';
import { withChat } from './real-chat-host.ts';
import { endAll, startServer, textOf } from './real-chat-server.ts';
import { CHEAP_SCENE, SCENE_POINTER, cheapAnimation, flashingApp } from './cost-fixtures.ts';

/** The start of each line that tells what failed while the app ran in the chat. */
const RAN = ' of the app ran in the chat, ';

test('what could not be evaluated while the app ran in the chat is told in the next result, once; a cheap app is told nothing', { skip: SKIP, timeout: 300_000 }, async (t) => {
  const { drafts } = tempRoot(t);
  t.after(endAll);
  const m = await startServer('M', drafts);
  const u = await startServer('U', drafts);
  await withChat(CHROME!, async (chat) => {
    const args = { name: 'flash', definition: flashingApp(), intent: 'A canvas that moves' };
    const created = await m.call('create_app', args);
    assert.equal(created.isError, undefined, textOf(created));
    const said = textOf(created);
    assert.match(said, /Expressions near or past the cost budget/);
    assert.match(said, /the scene of "Game screen" \(\/surfaces\/visual\/views\/home\/body\/children\/1\/props\/scene\) needed more than the 100,000 cost units one expression may use/);
    assert.match(said, /Frames of the animation \(fix them with change_app\): after the last screen the look let the rule tick fall due \d+ times/);
    assert.equal(said.includes(RAN), false, 'nothing ran in the chat yet');

    const page = await chat.conversation(u);
    const frame = await page.draw({ tool: 'create_app', args, result: created });
    await frame.waitText('Frame', 40_000);
    await sleep(5000);

    const looked = textOf(await m.call('look_at_app', { name: 'flash' }));
    const lines = looked.split('\n').filter((l) => l.includes(RAN));
    assert.equal(lines.length, 1, looked.slice(-3000));
    const line = lines[0]!;
    assert.match(line, /^While version 1\.0\.0 of the app ran in the chat, "Game screen" at \/surfaces\/visual\/views\/home\/body\/children\/1 had this problem on (\d+) of the (\d+) screens the app sent the chat from \d{4}-\d\d-\d\dT[\d:]+Z to \d{4}-\d\d-\d\dT[\d:]+Z: view\.expression: the prop "scene" could not be evaluated, as it needed more than the budget of cost units one expression may use; it is left out\. Fix it with change_app; this problem is not told again while it lasts\.$/);
    const [, n, of] = /on (\d+) of the (\d+) screens/.exec(line)!;
    t.diagnostic(`told: ${n} of ${of} screens`);
    assert.ok(Number(n) >= 2 && Number(n) < Number(of), line);
    // The look itself says the same of its own frames.
    assert.match(looked, /^costs:$/m);
    assert.match(looked, /^frames: after the last screen/m);

    const again = textOf(await m.call('look_at_app', { name: 'flash' }));
    assert.equal(again.includes(RAN), false, 'told once');
    const read = textOf(await m.call('read_app', { name: 'flash' }));
    assert.equal(read.includes(RAN), false, 'told once, whichever tool comes next');

    // The common order: the app fails in the chat, and the next result is that of the change that repairs it.
    const blinkArgs = { name: 'blink', definition: { ...flashingApp(), id: 'com.example.blink' }, intent: 'Another canvas that moves' };
    const blinkMade = await m.call('create_app', blinkArgs);
    assert.equal(blinkMade.isError, undefined, textOf(blinkMade));
    const blink = await page.draw({ tool: 'create_app', args: blinkArgs, result: blinkMade });
    await blink.waitText('Frame', 40_000);
    await sleep(5000);
    const repair = { name: 'blink', patch: [{ op: 'replace', path: SCENE_POINTER, value: CHEAP_SCENE }], intent: 'Draw the scene within its budget' };
    const repaired = await m.call('change_app', repair);
    assert.equal(repaired.isError, undefined, textOf(repaired));
    const told = textOf(repaired).split('\n').filter((l) => l.includes(RAN));
    assert.equal(told.length, 1, textOf(repaired).slice(-3000));
    assert.match(told[0]!, /^While version 1\.0\.0 of the app ran in the chat, "Game screen" at \/surfaces\/visual\/views\/home\/body\/children\/1 had this problem on \d+ of the \d+ screens /);
    assert.match(told[0]!, /\. The app has changed since: it is at version 1\.0\.1 now, which may not have this problem; it is told again if version 1\.0\.1 shows it too while it runs in the chat\.$/);
    assert.doesNotMatch(told[0]!, /Fix it/);
    assert.doesNotMatch(textOf(repaired), /Expressions near or past|Frames of the animation/, 'the repaired version is cheap');
    await sleep(3000);
    assert.equal(textOf(await m.call('look_at_app', { name: 'blink' })).includes(RAN), false, 'the repaired version fails nowhere');

    const cheap = { name: 'steady', definition: cheapAnimation(), intent: 'A canvas that moves cheaply' };
    const made = await m.call('create_app', cheap);
    assert.equal(made.isError, undefined, textOf(made));
    for (const part of ['Expressions near or past', 'Frames of the animation', RAN]) assert.equal(textOf(made).includes(part), false, part);
    const steady = await page.draw({ tool: 'create_app', args: cheap, result: made });
    await steady.waitText('Frame', 40_000);
    await sleep(3000);
    const fine = textOf(await m.call('look_at_app', { name: 'steady' }));
    for (const part of ['costs:', 'frames:', RAN]) assert.equal(fine.includes(part), false, part);
  });
  assert.equal(await m.end(), 0);
  assert.equal(await u.end(), 0);
});
