/** A `navigate` step or a view link to a view the navigation offers as a section, with that section's input, chooses that section. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { code, def, find, open, top, viewName } from './helpers.ts';
import type { LocalSession, ResolvedSurface } from '../src/index.ts';

const text = (id: string, value: string): Record<string, unknown> => ({ control: 'core:text', id, props: { value } });
const press = (id: string, on: unknown): Record<string, unknown> => ({ control: 'core:button', id, props: { label: id }, on: { press: on } });

const site = def({
  state: {
    admin: { type: 'boolean', initial: false },
    channels: { type: 'any[]', initial: [{ id: 'c1', name: 'General' }, { id: 'c2', name: 'Random' }] },
    count: { type: 'number', initial: 0 },
  },
  actions: {
    addChannel: { description: 'Add a channel.', input: { id: { type: 'string' } }, steps: [{ append: 'state.channels', value: { id: '=input.id', name: '=input.id' } }, { return: '=input.id' }] },
  },
  surfaces: {
    visual: {
      start: 'home',
      navigation: [
        { view: 'home', label: 'Home' },
        { view: 'words', label: 'Words' },
        { view: 'listing', label: 'Listing' },
        { view: 'admin', label: 'Admin', when: 'state.admin' },
        { group: 'Channels', sections: [{ view: 'channel', each: { in: 'state.channels', as: 'c', key: 'c.id' }, label: '=c.name', with: { id: '=c.id' } }] },
      ],
      views: {
        home: {
          title: 'Home',
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:textInput', id: 'search', props: { label: 'Search' } },
              { control: 'core:link', id: 'toWords', props: { label: 'Open Words', view: 'words' } },
              { control: 'core:link', id: 'toChannel', props: { label: 'Open General', view: 'channel', input: { id: 'c1' } } },
              { control: 'core:link', id: 'toStray', props: { label: 'Open Stray', view: 'channel', input: { id: 'c9' } } },
              { control: 'core:link', id: 'toAdmin', props: { label: 'Open Admin', view: 'admin' } },
              { control: 'core:link', id: 'toDetail', props: { label: 'Open Detail', view: 'detail', input: { id: 'd1' } } },
              { control: 'core:link', id: 'toListing', props: { label: 'Open Listing', view: 'listing', input: { filter: 'all' } } },
              { control: 'core:link', id: 'toListingOpen', props: { label: 'Open Listing open', view: 'listing', input: { filter: 'open' } } },
              press('stepWords', { navigate: 'words' }),
              press('countThenWords', [{ set: 'state.count', to: '=state.count + 1' }, { navigate: 'words' }]),
              press('stepRandom', { navigate: 'channel', with: { id: 'c2' } }),
              press('promote', { set: 'state.admin', to: true }),
              press('addThenOpen', [{ run: 'addChannel', with: { id: 'c3' }, as: 'made' }, { navigate: 'channel', with: { id: '=made' } }]),
            ],
          },
        },
        words: { title: 'Words', body: { control: 'core:stack', children: [text('wordsText', 'Words'), press('wordsDetail', { navigate: 'detail', with: { id: 'w1' } })] } },
        listing: {
          title: 'Listing',
          input: { filter: { type: 'string', default: 'all', description: 'Which items.' } },
          body: text('listingText', '=view.filter'),
        },
        admin: { title: 'Admin', body: text('adminText', 'Admin') },
        channel: {
          title: '=`Channel ${view.id}`',
          input: { id: { type: 'string', description: 'Which channel.' } },
          body: text('channelText', '=view.id'),
        },
        detail: {
          title: '=`Detail ${view.id}`',
          input: { id: { type: 'string', description: 'Which item.' } },
          body: {
            control: 'core:stack',
            children: [
              text('detailText', '=view.id'),
              press('detailHome', { navigate: 'home' }),
              press('detailMore', { navigate: 'detail', with: { id: "=view.id + '+'" } }),
              press('backThenWords', [{ navigate: 'back' }, { navigate: 'words' }]),
              press('backThenDetail', [{ navigate: 'back' }, { navigate: 'detail', with: { id: 'swap' } }]),
            ],
          },
        },
      },
    },
  },
});

/** The views on the stack, bottom first, as the painter is sent them when it shows the whole stack. */
const stack = (t: ResolvedSurface): string[] => t.views.map((v) => v.title ?? v.view);
const marked = (t: ResolvedSurface): string[] => (t.sections ?? []).filter((s) => s.current).map((s) => s.label);

async function follow(session: LocalSession, id: string, event = 'activate'): Promise<string> {
  return code(await session.event(find(top(session.current()), id).key, event, {}));
}

/** After a section was chosen: only it is open, the navigation marks it, and there is no way back. */
function chosen(t: ResolvedSurface, title: string, label: string): void {
  assert.deepEqual(stack(t), [title]);
  assert.equal(t.depth, 1);
  assert.equal(t.canGoBack, false);
  assert.deepEqual(marked(t), [label]);
}

test('a view link and a navigate step to a section with no input choose that section: the stack is replaced, the section is marked and there is no way back', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(await follow(session, 'toWords'), 'ok');
  chosen(session.current(), 'Words', 'Words');
  assert.equal(code(await session.chooseSection('home')), 'ok');
  assert.equal(await follow(session, 'stepWords', 'press'), 'ok');
  chosen(session.current(), 'Words', 'Words');
  // A navigate step after other steps of the same handler.
  assert.equal(code(await session.chooseSection('home')), 'ok');
  assert.equal(await follow(session, 'countThenWords', 'press'), 'ok');
  chosen(session.current(), 'Words', 'Words');
});

test('a repeated section is chosen by a navigate to its view with an equal input; an unequal input pushes the view with a way back', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(await follow(session, 'toChannel'), 'ok');
  chosen(session.current(), 'Channel c1', 'General');
  assert.equal(code(await session.chooseSection('home')), 'ok');
  assert.equal(await follow(session, 'stepRandom', 'press'), 'ok');
  chosen(session.current(), 'Channel c2', 'Random');
  // No channel c9 is offered: the view opens on top of Home, which stays marked.
  assert.equal(code(await session.chooseSection('home')), 'ok');
  assert.equal(await follow(session, 'toStray'), 'ok');
  const t = session.current();
  assert.deepEqual(stack(t), ['Home', 'Channel c9']);
  assert.equal(t.canGoBack, true);
  assert.deepEqual(marked(t), ['Home']);
});

test('inputs are compared after the view\'s defaults: a section without with stands for an input of nothing, so the default input chooses it and another input pushes', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(await follow(session, 'toListing'), 'ok');
  chosen(session.current(), 'Listing', 'Listing');
  assert.equal(find(session.current(), 'listingText').props['value'], 'all');
  assert.equal(code(await session.chooseSection('home')), 'ok');
  assert.equal(await follow(session, 'toListingOpen'), 'ok');
  const t = session.current();
  assert.deepEqual(stack(t), ['Home', 'Listing']);
  assert.equal(find(top(t), 'listingText').props['value'], 'open');
  assert.equal(t.canGoBack, true);
});

test('a section that is not offered now is not chosen: while its when is false the view is pushed with a way back, and once it holds the same link chooses it', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(await follow(session, 'toAdmin'), 'ok');
  let t = session.current();
  assert.deepEqual(stack(t), ['Home', 'Admin']);
  assert.equal(t.canGoBack, true);
  assert.deepEqual(marked(t), ['Home']);
  assert.equal(code(await session.back()), 'ok');
  assert.equal(await follow(session, 'promote', 'press'), 'ok');
  assert.equal(await follow(session, 'toAdmin'), 'ok');
  t = session.current();
  chosen(t, 'Admin', 'Admin');
});

test('a section the handler itself made offered is chosen: the navigation is looked at after the handler\'s writes', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(await follow(session, 'addThenOpen', 'press'), 'ok');
  chosen(session.current(), 'Channel c3', 'c3');
});

test('a view that is not a section still opens on top with its way back, and a navigate to a section from above the bottom replaces the whole stack', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(await follow(session, 'toDetail'), 'ok');
  assert.equal(await follow(session, 'detailMore', 'press'), 'ok');
  let t = session.current();
  assert.deepEqual(stack(t), ['Home', 'Detail d1', 'Detail d1+']);
  assert.equal(t.canGoBack, true);
  assert.deepEqual(marked(t), ['Home']);
  // A handler below the top closes the views above it first; then the section is chosen.
  const words = await open(site, { shown: 3 });
  assert.equal(code(await words.session.chooseSection('words')), 'ok');
  assert.equal(await follow(words.session, 'wordsDetail', 'press'), 'ok');
  assert.equal(await follow(words.session, 'detailMore', 'press'), 'ok');
  assert.deepEqual(stack(words.session.current()), ['Words', 'Detail w1', 'Detail w1+']);
  assert.equal(words.session.current().depth, 3);
  assert.equal(code(await words.session.event(find(words.session.current().views[1]!, 'detailHome').key, 'press', {})), 'ok');
  chosen(words.session.current(), 'Home', 'Home');
  // From the top of a deep stack.
  assert.equal(await follow(session, 'detailHome', 'press'), 'ok');
  t = session.current();
  chosen(t, 'Home', 'Home');
});

test('a navigate to the section already at the bottom returns to it: the views above close and its visit keeps its view state', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(code(await session.input(find(session.current(), 'search').key, 'value', 'kept')), 'ok');
  const visit = session.current().views[0]!.visit;
  assert.equal(await follow(session, 'toDetail'), 'ok');
  assert.equal(await follow(session, 'detailMore', 'press'), 'ok');
  assert.equal(await follow(session, 'detailHome', 'press'), 'ok');
  const t = session.current();
  chosen(t, 'Home', 'Home');
  assert.equal(t.views[0]!.visit, visit, 'the same visit, not a fresh one');
  assert.equal(find(t, 'search').props['value'], 'kept');
});

test('back followed by a section chooses the section; back followed by another view still replaces the current view', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(await follow(session, 'toDetail'), 'ok');
  assert.equal(await follow(session, 'detailMore', 'press'), 'ok');
  assert.equal(await follow(session, 'backThenWords', 'press'), 'ok');
  chosen(session.current(), 'Words', 'Words');
  assert.equal(await follow(session, 'wordsDetail', 'press'), 'ok');
  assert.equal(await follow(session, 'backThenDetail', 'press'), 'ok');
  const t = session.current();
  assert.deepEqual(stack(t), ['Words', 'Detail swap']);
  assert.equal(t.canGoBack, true);
  // Back at the bottom, then a section: the section is chosen as well.
  const only = await open(def({
    surfaces: {
      visual: {
        start: 'a',
        navigation: [{ view: 'a', label: 'A' }, { view: 'b', label: 'B' }],
        views: {
          a: { title: 'A', body: press('swap', [{ navigate: 'back' }, { navigate: 'b' }]) },
          b: { title: 'B', body: text('bText', 'B') },
        },
      },
    },
  }));
  assert.equal(await follow(only.session, 'swap', 'press'), 'ok');
  chosen(only.session.current(), 'B', 'B');
});

test('the session\'s own navigate follows the same rule: a section is chosen, another view is pushed', async () => {
  const { session } = await open(site, { shown: 3 });
  assert.equal(code(await session.navigate('detail', { id: 'n1' })), 'ok');
  assert.deepEqual(stack(session.current()), ['Home', 'Detail n1']);
  assert.equal(code(await session.navigate('channel', { id: 'c2' })), 'ok');
  chosen(session.current(), 'Channel c2', 'Random');
  assert.equal(code(await session.navigate('channel', { id: 'c7' })), 'ok');
  assert.deepEqual(stack(session.current()), ['Channel c2', 'Channel c7']);
  assert.equal(code(await session.navigate('words')), 'ok');
  chosen(session.current(), 'Words', 'Words');
});

test('an app without navigation, and an app of one view, push and return as before', async () => {
  const plain = def({
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: { title: 'Home', body: { control: 'core:link', id: 'toWords', props: { label: 'Open Words', view: 'words' } } },
          words: { title: 'Words', body: press('wordsHome', { navigate: 'home' }) },
        },
      },
    },
  });
  const { session } = await open(plain, { shown: 3 });
  assert.equal(await follow(session, 'toWords'), 'ok');
  let t = session.current();
  assert.deepEqual(stack(t), ['Home', 'Words']);
  assert.equal(t.canGoBack, true);
  assert.equal(t.sections, null);
  // Back to a view on the stack returns to it.
  assert.equal(await follow(session, 'wordsHome', 'press'), 'ok');
  t = session.current();
  assert.deepEqual(stack(t), ['Home']);
  const single = await open(def({
    surfaces: { visual: { start: 'only', navigation: [{ view: 'only', label: 'Only' }], views: { only: { title: 'Only', body: press('again', { navigate: 'only' }) } } } },
  }));
  assert.equal(await follow(single.session, 'again', 'press'), 'ok');
  assert.equal(viewName(single.session.current()), 'only');
  assert.equal(single.session.current().depth, 1);
});
