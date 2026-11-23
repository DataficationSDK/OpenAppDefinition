import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, code, find, open, state, testRegistry, viewDef } from './helpers.ts';
import { createSession, renderText } from '../src/index.ts';
import type { App } from '@openappdefinition/runtime';

const VT = { id: 'org.openappdefinition.viewtest', version: '^1.0.0' };
const uses = { uses: { catalogs: { core: CORE, vt: VT } } };
/** A painter that draws the core catalog and the plain test button, and nothing else. */
const coreOnly = (catalogId: string, name: string): 'full' | 'none' => (catalogId === 'org.openappdefinition.core' || name === 'plain' ? 'full' : 'none');

const body = {
  control: 'core:stack',
  children: [
    { control: 'vt:fancy', id: 'fancy', props: { label: 'Fancy', glow: false }, on: { press: { set: 'state.pressed', to: 'fancy' }, spin: { set: 'state.pressed', to: 'spin' } } },
    {
      control: 'vt:fancy',
      id: 'withFallback',
      props: { label: 'Has fallback' },
      on: { press: { set: 'state.pressed', to: 'original' } },
      fallback: { control: 'core:button', id: 'fb', props: { label: 'Fallback button' }, on: { press: { set: 'state.pressed', to: 'fallback' } } },
    },
    { control: 'vt:map', id: 'map', props: { label: 'Where the sites are' } },
  ],
};

const definition = viewDef(body, { ...uses, state: { pressed: { type: 'string?' } } });

test('a control the host cannot draw degrades to the contract\'s declared replacement, which takes only the props it declares', async () => {
  const { app, session } = await open(definition, { controls: coreOnly });
  const t = session.current();
  const fancy = find(t, 'fancy');
  assert.equal(fancy.control, 'org.openappdefinition.viewtest:plain');
  assert.deepEqual(fancy.replaced, { requested: 'org.openappdefinition.viewtest:fancy', by: 'degradeTo', note: 'the host cannot draw it; it degrades to plain' });
  assert.deepEqual(fancy.props, { label: 'Fancy' }, 'glow is not a prop of plain');
  assert.deepEqual(fancy.events, ['press']);
  assert.equal(code(await session.event(fancy.key, 'press', {})), 'ok');
  assert.equal(state(app)['pressed'], 'fancy', 'the original node\'s handler runs');
  assert.equal(code(await session.event(fancy.key, 'spin', {})), 'action.forbidden', 'plain has no spin event');
  assert.ok(t.diagnostics.some((x) => x.code === 'view.control' && x.message.includes('spin')));
});

test('the node\'s own fallback comes before the declared degradation, with its own handlers and a key under the node', async () => {
  const { app, session } = await open(definition, { controls: coreOnly });
  const fb = find(session.current(), 'fb');
  assert.equal(fb.control, 'org.openappdefinition.core:button');
  assert.equal(fb.replaced?.by, 'fallback');
  assert.equal(fb.replaced?.requested, 'org.openappdefinition.viewtest:fancy');
  assert.equal(fb.pointer, '/surfaces/visual/views/home/body/children/1/fallback');
  assert.equal(fb.key, '1:/surfaces/visual/views/home/body/children/1/fallback');
  assert.equal(code(await session.event(fb.key, 'press', {})), 'ok');
  assert.equal(state(app)['pressed'], 'fallback');
});

test('a declared degradation the painter cannot draw either gives a placeholder', async () => {
  const { session } = await open(definition, { controls: (c) => (c === 'org.openappdefinition.core' ? 'full' : 'none') });
  assert.equal(find(session.current(), 'fancy').replaced?.by, 'placeholder');
});

test('with neither, a placeholder carries the accessible label and takes no events', async () => {
  const { session } = await open(definition, { controls: coreOnly });
  const map = find(session.current(), 'map');
  assert.equal(map.control, null);
  assert.equal(map.replaced?.by, 'placeholder');
  assert.equal(map.accessibility.label, 'Where the sites are');
  assert.equal(map.accessibility.role, 'note');
  assert.deepEqual(map.props, {});
  assert.equal(code(await session.event(map.key, 'press', {})), 'action.forbidden');
});

test('without a controls function the session follows the app\'s resolution report', async () => {
  const { session } = await open(definition, {}, { controls: coreOnly });
  const t = session.current();
  assert.equal(find(t, 'fancy').replaced?.by, 'degradeTo');
  assert.equal(find(t, 'fb').replaced?.by, 'fallback');
  assert.equal(find(t, 'map').replaced?.by, 'placeholder');
});

test('an embedded part view follows the part\'s own resolution report', async () => {
  const parent = viewDef(
    { control: 'core:stack', children: [{ part: 'fp', view: 'panel' }] },
    { uses: { catalogs: { core: CORE, vt: VT }, definitions: { fancy: { id: 'com.example.fancypart', version: '^1.0.0' } } }, parts: { fp: { definition: 'fancy' } } },
  );
  const { app, session } = await open(parent, {}, { controls: coreOnly });
  const t = session.current();
  const fancy = find(t, 'fp.partFancy');
  assert.deepEqual(fancy.part, ['fp']);
  assert.equal(fancy.replaced?.by, 'degradeTo');
  assert.equal(fancy.control, 'org.openappdefinition.viewtest:plain');
  assert.equal(find(t, 'fp.partMap').replaced?.by, 'placeholder');
  assert.equal(code(await session.event(fancy.key, 'press', {})), 'ok');
  assert.equal(state(app.parts['fp']!)['pressed'], 1);
});

test('a control whose visual support is degraded is drawn, and says so', async () => {
  const { session } = await open(definition);
  const fancy = find(session.current(), 'fancy');
  assert.equal(fancy.control, 'org.openappdefinition.viewtest:fancy');
  assert.equal(fancy.replaced, null);
  assert.deepEqual(fancy.degraded, ['Drawn as a plain button where the host lacks it.']);
  assert.equal(fancy.props['glow'], false);
});

test('a declared degradation may name a control of a catalog the control\'s catalog uses, and the replacement is built from that catalog', async () => {
  const vendor = {
    oadCatalog: '0.2',
    id: 'com.example.vend',
    version: '1.0.0',
    meta: { name: 'Vendor', description: 'Vendor controls.' },
    uses: { catalogs: { base: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    contracts: {
      shiny: {
        kind: 'control',
        intent: 'A shiny button.',
        interface: { props: { label: { type: 'string', description: 'What it does.' }, shine: { type: 'number', description: 'How much.' } }, events: { press: { description: 'Pressed.', payload: {} } } },
        surfaces: { visual: { support: 'none', note: 'Vendor only.', degradeTo: 'base:button' }, voice: { support: 'none', note: 'No.' } },
        accessibility: { role: 'button', labelProp: 'label' },
      },
    },
  };
  const d = viewDef(
    { control: 'v:shiny', id: 's', props: { label: 'Shine', shine: 3 }, on: { press: { set: 'state.pressed', to: true } } },
    { uses: { catalogs: { core: CORE, v: { id: 'com.example.vend', version: '^1.0.0' } } }, state: { pressed: { type: 'boolean', initial: false } } },
  );
  const { app, session } = await open(d, { controls: (catalogId: string) => (catalogId === 'org.openappdefinition.core' ? 'full' : 'none') }, { registry: testRegistry([vendor]) });
  const s = find(session.current(), 's');
  assert.equal(s.control, 'org.openappdefinition.core:button');
  assert.deepEqual(s.replaced, { requested: 'com.example.vend:shiny', by: 'degradeTo', note: 'the host cannot draw it; it degrades to base:button' });
  assert.equal(s.props['label'], 'Shine');
  assert.equal(Object.hasOwn(s.props, 'shine'), false, 'only props the replacement declares');
  assert.equal(code(await session.event(s.key, 'press', {})), 'ok');
  assert.equal(state(app)['pressed'], true);
});

test('a control of a catalog the host cannot find is replaced by the node\'s fallback when it has one, otherwise by a placeholder', async () => {
  const d = viewDef(
    {
      control: 'core:stack',
      children: [
        { control: 'vt:fancy', id: 'x', props: { label: 'Fancy' }, fallback: { control: 'core:button', id: 'fb', props: { label: 'Fallback button' }, on: { press: { set: 'state.pressed', to: 'fallback' } } } },
        { control: 'vt:fancy', id: 'y', props: { label: 'No fallback' } },
      ],
    },
    { ...uses, state: { pressed: { type: 'string?' } } },
  );
  const { app } = await open(d);
  // The app as a host sees it when the catalog behind the vt alias cannot be found.
  const linked = { ...app.linked, catalogs: { core: (app.linked.catalogs as Record<string, unknown>)['core'] } };
  const lost = new Proxy(app, {
    get(target, prop) {
      if (prop === 'linked') return linked;
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  }) as App;
  const session = createSession(lost);
  await session.settled();
  const t = session.current();
  const fb = find(t, 'fb');
  assert.equal(fb.control, 'org.openappdefinition.core:button');
  assert.deepEqual(fb.replaced, { requested: 'vt:fancy', by: 'fallback', note: 'the control is not in any catalog the app uses' });
  assert.equal(code(await session.event(fb.key, 'press', {})), 'ok');
  assert.equal(state(app)['pressed'], 'fallback');
  assert.match(renderText(t), /placeholder for vt:fancy/);
  await session.dispose();
});
