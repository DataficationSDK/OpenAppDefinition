/**
 * How many views a page shows side by side is that page's own: the host
 * serves every page of one person on one device from one view session, and
 * a narrow page that asks for one view does not change what a wide page of
 * the same person shows, nor the other way round.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { emptySurface } from '@openappdefinition/view';
import type { ResolvedSurface, SessionResult, ShownView, ViewSession } from '@openappdefinition/view';
import { runApp } from '../src/index.ts';
import { PageViews } from '../src/shown.ts';
import { HeadlessPage, byId, counterDefinition, openAllowing, tempDir, writeApp } from './helpers.ts';

/** The counter with a second view that a button opens on top of the first. */
function withDetail(): Record<string, unknown> {
  const def = counterDefinition();
  const visual = (def['surfaces'] as { visual: { views: Record<string, { body: { children: unknown[] } }> } }).visual;
  visual.views['home']!.body.children.push({ control: 'core:button', id: 'open', props: { label: 'Open the detail' }, on: { press: { navigate: 'detail' } } });
  visual.views['detail'] = { title: 'Detail', body: { control: 'core:stack', children: [{ control: 'core:text', id: 'detailText', props: { value: 'The detail' } }] } } as never;
  return def;
}

const viewsOf = (page: HeadlessPage): string[] => page.tree().views.map((v) => v.view);

test('two pages of one person, one wide and one narrow, each show the number of views it asked for', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, withDetail()), data: join(dir, 'data') });
  t.after(() => running.close());
  const wide = await openAllowing(running.url);
  t.after(() => wide.close());
  const narrow = await HeadlessPage.open(running.url);
  t.after(() => narrow.close());
  await narrow.ready();

  assert.deepEqual(await wide.session!.setShown(2), { ok: true });
  assert.deepEqual(await narrow.session!.setShown(1), { ok: true });
  assert.deepEqual(await wide.session!.event(byId(wide.tree(), 'open').key, 'press'), { ok: true });
  await wide.treeWhere((tree) => tree.views.some((v) => v.view === 'detail'));
  await narrow.treeWhere((tree) => tree.views.some((v) => v.view === 'detail'));
  assert.deepEqual(viewsOf(wide), ['home', 'detail'], 'the wide page shows the detail beside the view it was opened from');
  assert.equal(wide.tree().shown, 2);
  assert.deepEqual(viewsOf(narrow), ['detail'], 'the narrow page shows the detail alone');
  assert.equal(narrow.tree().shown, 1);
  assert.equal(narrow.tree().canGoBack, true);

  // The narrow page asking again, and the wide one after it, change only their own.
  assert.deepEqual(await narrow.session!.setShown(1), { ok: true });
  assert.deepEqual(await wide.session!.setShown(2), { ok: true });
  await wide.treeWhere((tree) => tree.views.length === 2);
  assert.deepEqual(viewsOf(narrow), ['detail']);
  assert.deepEqual(viewsOf(wide), ['home', 'detail']);

  // The wide page grows narrow: both now show one view; then the narrow page grows wide and shows two, and the other stays at one.
  assert.deepEqual(await wide.session!.setShown(1), { ok: true });
  await wide.treeWhere((tree) => tree.views.length === 1);
  assert.deepEqual(viewsOf(wide), ['detail']);
  assert.deepEqual(await narrow.session!.setShown(2), { ok: true });
  await narrow.treeWhere((tree) => tree.views.length === 2);
  assert.deepEqual(viewsOf(narrow), ['home', 'detail']);
  assert.deepEqual(viewsOf(wide), ['detail']);
  assert.equal(wide.tree().shown, 1);

  // Going back from either page leaves each showing what fits it.
  assert.deepEqual(await wide.session!.back(), { ok: true });
  await wide.treeWhere((tree) => tree.views.every((v) => v.view === 'home'));
  await narrow.treeWhere((tree) => tree.views.every((v) => v.view === 'home'));
  assert.deepEqual(viewsOf(wide), ['home']);
  assert.deepEqual(viewsOf(narrow), ['home']);
});

/** A session of three views on its stack, which resolves the top `shown` of them and says how often it was asked. */
class StackSession implements ViewSession {
  asked: unknown[] = [];
  ended = false;
  private tree: ResolvedSurface;
  private readonly listeners = new Set<(surface: ResolvedSurface) => void>();
  private readonly stack: ShownView[] = ['a', 'b', 'c'].map((view, position) => ({ visit: position + 1, position, view, title: view, root: null, modal: null }));

  constructor() {
    this.tree = { ...emptySurface(), form: 'page', revision: 1, depth: 3, canGoBack: true, views: this.stack.slice(-1), shown: 1 };
  }

  current(): ResolvedSurface {
    return this.tree;
  }

  subscribe(listener: (surface: ResolvedSurface) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async setShown(count: number): Promise<SessionResult> {
    this.asked.push(count);
    if (this.ended) return { ok: false, error: { code: 'view.ended', message: 'the session has ended' } };
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 3) return { ok: false, error: { code: 'action.invalidInput', message: 'a painter shows from 1 to 3 views' } };
    if (count !== this.tree.shown) {
      this.tree = { ...this.tree, revision: this.tree.revision + 1, shown: count, views: this.stack.slice(-count) };
      for (const l of this.listeners) l(this.tree);
    }
    return { ok: true };
  }

  private nothing = async (): Promise<SessionResult> => ({ ok: true });
  event = this.nothing;
  input = this.nothing;
  back = this.nothing;
  chooseSection = this.nothing;
  answer = this.nothing;
  setMode = this.nothing;
  async dispose(): Promise<void> {}
}

test('each page of a shared session is sent the top views it asked for, and the session resolves as many as the page that asks for the most', async () => {
  const session = new StackSession();
  const pages = new PageViews(session);
  const wide = pages.page();
  const narrow = pages.page();
  const seen: ResolvedSurface[] = [];
  narrow.subscribe((tree) => seen.push(tree));
  const views = (tree: ResolvedSurface): string[] => tree.views.map((v) => v.view);

  assert.deepEqual([views(wide.current()), views(narrow.current())], [['c'], ['c']]);
  assert.deepEqual(await wide.setShown(3), { ok: true });
  assert.deepEqual(await narrow.setShown(2), { ok: true });
  assert.deepEqual(session.asked, [3, 3], 'the session is asked for the most any page shows');
  assert.deepEqual(views(wide.current()), ['a', 'b', 'c']);
  assert.equal(wide.current().shown, 3);
  assert.deepEqual(views(narrow.current()), ['b', 'c']);
  assert.equal(narrow.current().shown, 2);
  assert.equal(narrow.current().depth, 3);
  // The narrow page's own count changed although the session's did not: it was sent a tree of a later revision.
  assert.deepEqual(seen.map((tree) => [views(tree), tree.shown]), [[['c'], 1], [['b', 'c'], 2]]);
  assert.ok(seen[1]!.revision > seen[0]!.revision);
  assert.ok(Object.isFrozen(narrow.current()) && Object.isFrozen(narrow.current().views));

  // A count the session refuses is refused in its words and changes nothing.
  for (const bad of [0, 4, 1.5, Number.NaN]) {
    const r = await narrow.setShown(bad);
    assert.equal(r.ok, false);
    assert.equal(r.ok === false && r.error.code, 'action.invalidInput');
  }
  assert.deepEqual(views(narrow.current()), ['b', 'c']);

  // The widest page going narrow lowers the session to the most the others ask for.
  assert.deepEqual(await wide.setShown(1), { ok: true });
  assert.equal(session.current().shown, 2);
  assert.deepEqual([views(wide.current()), views(narrow.current())], [['c'], ['b', 'c']]);

  // A page that goes no longer counts, and is sent nothing more.
  assert.deepEqual(await wide.setShown(3), { ok: true });
  wide.close();
  assert.equal(session.current().shown, 2, 'the session resolves only what the remaining page shows');
  assert.deepEqual(views(narrow.current()), ['b', 'c']);
  narrow.close();
  assert.equal(session.current().shown, 1);
  const count = seen.length;
  await session.setShown(3);
  assert.equal(seen.length, count, 'a page that has gone is sent nothing');

  // An ended session's refusal leaves the page's count as it was.
  const after = pages.page();
  session.ended = true;
  assert.equal((await after.setShown(2)).ok, false);
  assert.equal(after.count, 1);
});
