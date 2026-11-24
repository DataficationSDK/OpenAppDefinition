import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runApp } from '../src/index.ts';
import type { RunningApp } from '../src/index.ts';
import { EXAMPLES, HeadlessPage, addressOf, examplePath, nodes, tempDir } from './helpers.ts';
import type { ViewNode } from '@openappdefinition/view';

/** A control of the start view whose change the app keeps: the first choice or toggle, and a value it does not show now. */
function act(tree: ReturnType<HeadlessPage['tree']>): { node: ViewNode; value: unknown } | undefined {
  for (const node of nodes(tree)) {
    if (node.hidden) continue;
    if (node.control === 'org.openappdefinition.core:toggle') return { node, value: node.props['value'] !== true };
    const options = node.props['options'];
    if (node.control === 'org.openappdefinition.core:choice' && Array.isArray(options)) {
      const other = (options as { value?: unknown }[]).find((o) => o.value !== node.props['value']);
      if (other !== undefined) return { node, value: other.value };
    }
  }
  return undefined;
}

async function opened(url: string, t: Parameters<typeof tempDir>[0]): Promise<HeadlessPage> {
  const page = await HeadlessPage.open(url);
  t.after(() => page.close());
  return page;
}

for (const name of EXAMPLES) {
  test(`${name} opens in a headless page, every section can be walked, roles decide sections, and what one act wrote is read again after a restart`, async (t) => {
    const dir = tempDir(t);
    const options = {
      definition: examplePath(name),
      data: join(dir, 'data'),
      people: [{ id: 'owner', name: 'Owner' }, { id: 'member', name: 'Member' }, ...(name === 'purchase-approval' ? [{ id: 'fin', name: 'Fin', roles: ['finance'] }] : [])],
    };
    const running: RunningApp = await runApp(options);
    t.after(() => running.close());
    const page = await opened(running.url, t);
    await page.waitFor(() => page.open('approve').length > 0 || ['ready', 'failed', 'declined'].includes(String(page.status?.['state'])), 20_000, 'the sheet or the app');
    for (const req of page.open('approve')) {
      const answer: Record<string, unknown> = {};
      for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
      await page.answer(req['id'], answer);
    }
    await page.ready();
    assert.deepEqual(await running.ready, { ok: true });
    const tree = page.tree();
    assert.equal(tree.ended, false);
    assert.ok(tree.views.length > 0 && nodes(tree).length > 0, 'the start view is drawn');
    const done = act(tree);
    if (done !== undefined) {
      assert.deepEqual(await page.session!.event(done.node.key, 'change', { value: done.value }), { ok: true });
      await page.treeWhere((s) => nodes(s).find((n) => n.pointer === done.node.pointer)?.props['value'] === done.value);
    }
    for (const section of tree.sections ?? []) {
      assert.deepEqual(await page.session!.chooseSection(section.view), { ok: true }, section.view);
      await page.treeWhere((s) => s.views[0]?.view === section.view);
      assert.ok(nodes(page.tree()).length > 0, `${section.view} is drawn`);
    }
    // A member opens their own address and sees the same app; on the purchase approval example only a member in finance is offered Finance.
    const member = await opened(addressOf(running, 'member'), t);
    await member.ready();
    assert.ok(nodes(member.tree()).length > 0);
    if (name === 'purchase-approval') {
      const fin = await opened(addressOf(running, 'fin'), t);
      await fin.ready();
      assert.ok(fin.tree().sections?.some((s) => s.view === 'finance'), 'a member in finance sees Finance');
      assert.ok(!member.tree().sections?.some((s) => s.view === 'finance'), 'a member without the role does not');
    }
    page.close();
    member.close();
    await running.close();

    // The same data again: nobody is asked anything, and what the act wrote is read.
    const again = await runApp(options);
    t.after(() => again.close());
    const back = await opened(again.url, t);
    await back.waitFor(() => back.open('approve').length > 0 || ['ready', 'failed', 'declined'].includes(String(back.status?.['state'])), 20_000, 'the sheet or the app');
    assert.equal(back.open('approve').length, 0, 'nobody is asked again');
    await back.ready();
    if (done !== undefined) assert.deepEqual(nodes(back.tree()).find((n) => n.pointer === done.node.pointer)?.props['value'], done.value, 'what the act wrote is still read');
    await again.close();
  });
}
