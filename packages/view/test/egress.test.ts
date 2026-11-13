import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, FakeProvider, code, find, open, viewDef } from './helpers.ts';
import type { Host } from '@openappdefinition/runtime';

const http = new FakeProvider('com.example.http', 'org.openappdefinition.core:http', { get: () => ({ status: 200, headers: {} }) });
const egressCount = (host: Host): number => host.audit.query({ kind: 'egress' }).length;

const definition = viewDef(
  {
    control: 'core:stack',
    children: [
      { control: 'core:image', id: 'ok', props: { source: '=state.good', alt: 'Allowed picture' } },
      { control: 'core:image', id: 'refused', props: { source: '=state.bad', alt: 'Refused picture' } },
      { control: 'core:image', id: 'held', props: { source: 'host-file://photos/1.jpg', alt: 'Held picture' } },
      { control: 'core:image', id: 'script', props: { source: '=state.script', alt: 'Not an address' } },
      { control: 'core:image', id: 'hidden', props: { source: 'https://img.example.com/hidden.png', alt: 'Hidden picture', hidden: true } },
      {
        control: 'core:canvas',
        id: 'canvas',
        props: {
          label: 'Board',
          scene: '=state.scene',
        },
      },
      { control: 'vt:map', id: 'map', props: { label: 'Map', markers: '=state.markers' } },
      { control: 'core:button', id: 'tick', props: { label: 'Tick' }, on: { press: { set: 'state.n', to: '=state.n + 1' } } },
      { control: 'core:button', id: 'swap', props: { label: 'Swap' }, on: { press: { set: 'state.good', to: 'https://img.example.com/b.png' } } },
    ],
  },
  {
    uses: { catalogs: { core: CORE, vt: { id: 'org.openappdefinition.viewtest', version: '^1.0.0' } } },
    capabilities: { cdn: { contract: 'core:http', description: 'Pictures.', config: { origin: 'https://img.example.com' } } },
    grants: { pictures: { capability: 'cdn', scopes: ['http.read'], reason: 'Show pictures.' } },
    state: {
      good: { type: 'string', initial: 'https://img.example.com/a.png' },
      bad: { type: 'string', initial: 'https://elsewhere.example.com/x.png' },
      script: { type: 'string', initial: 'javascript:alert(1)' },
      scene: {
        type: 'core:Shape[]',
        initial: [
          { kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'https://img.example.com/board.png' },
          { kind: 'text', x: 0.5, y: 0.5, text: 'https://elsewhere.example.com/not-an-address-here' },
          { kind: 'image', x: 0, y: 0, width: 1, height: 1, source: 'https://elsewhere.example.com/sprite.png' },
        ],
      },
      markers: { type: 'any[]', initial: [{ icon: 'https://img.example.com/pin.png' }] },
      n: { type: 'integer', initial: 0 },
    },
  },
);

const options = { providers: [http], isHostReference: (v: string) => v.startsWith('host-file://') };

test('remote props: each address is asked about through app.egress; refused ones become null and are listed as blocked', async () => {
  const { session } = await open(definition, {}, options);
  const t = session.current();
  assert.equal(find(t, 'ok').props['source'], 'https://img.example.com/a.png');
  assert.deepEqual(find(t, 'ok').blocked, []);
  assert.equal(find(t, 'refused').props['source'], null);
  assert.deepEqual(find(t, 'refused').blocked, [{ prop: 'source', path: '', code: 'egress.denied' }]);
  assert.equal(find(t, 'held').props['source'], 'host-file://photos/1.jpg', 'a reference the host issued is not egress');
  assert.equal(find(t, 'script').props['source'], null);
  assert.equal(find(t, 'hidden').props['source'], null, 'a hidden node loads nothing');
  assert.deepEqual(find(t, 'hidden').blocked, []);
  assert.ok(!JSON.stringify(t).includes('elsewhere.example.com/x.png'));
  assert.ok(!JSON.stringify(t).includes('javascript:'));
});

test('a structured remote value: every address inside it is checked; without a model that knows where they are, the value is left out', async () => {
  const { session } = await open(definition, {}, options);
  const t = session.current();
  const scene = find(t, 'canvas').props['scene'] as { source?: string | null; text?: string }[];
  assert.equal(scene[0]!.source, 'https://img.example.com/board.png');
  assert.equal(scene[1]!.text, 'https://elsewhere.example.com/not-an-address-here', 'text is not an address');
  assert.equal(scene[2]!.source, null);
  assert.deepEqual(find(t, 'canvas').blocked, [{ prop: 'scene', path: '/2/source', code: 'egress.denied' }]);
  assert.equal(find(t, 'map').props['markers'], null);
  assert.deepEqual(find(t, 'map').blocked, [{ prop: 'markers', path: '', code: 'egress.denied' }]);
});

test('egress is decided once per node and address, not on every update', async () => {
  const { host, session } = await open(definition, {}, options);
  const first = egressCount(host);
  assert.equal(first, 6, 'six addresses: two allowed images, one refused image, the host reference, the script value and the two scene images, less the hidden one');
  for (let i = 0; i < 3; i++) {
    assert.equal(code(await session.event(find(session.current(), 'tick').key, 'press', {})), 'ok');
    await session.settled();
  }
  assert.equal(egressCount(host), first);
  assert.equal(code(await session.event(find(session.current(), 'swap').key, 'press', {})), 'ok');
  await session.settled();
  assert.equal(find(session.current(), 'ok').props['source'], 'https://img.example.com/b.png');
  assert.equal(egressCount(host), first + 1, 'a new address is asked about once');
});

test('without an egress grant nothing remote reaches the tree', async () => {
  const bare = viewDef({ control: 'core:image', id: 'img', props: { source: '=state.src', alt: 'Picture' } }, { state: { src: { type: 'string', initial: 'https://img.example.com/a.png' } } });
  const { session } = await open(bare);
  assert.equal(find(session.current(), 'img').props['source'], null);
  assert.equal(find(session.current(), 'img').accessibility.label, 'Picture', 'the painter shows the accessible label instead');
});
