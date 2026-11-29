import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CORE, find, open, readJson, repo, viewDef } from './helpers.ts';
import { DEFAULT_DESIGN, designInMode } from '../src/index.ts';

const BRAND = { id: 'com.example.brand', version: '^1.0.0' };

const body = {
  control: 'core:stack',
  children: [
    { control: 'core:button', id: 'primary', props: { label: 'Primary', variant: 'primary' } },
    { control: 'core:button', id: 'quiet', props: { label: 'Quiet', variant: 'quiet' } },
    { control: 'core:canvas', id: 'cv', props: { label: 'Board', background: 'surfaceRaised', scene: [] } },
  ],
};

test('the built-in default design system is the core catalog\'s own file', () => {
  assert.deepEqual(DEFAULT_DESIGN, readJson(join(repo, 'catalogs/core/default.oaddesign.json')));
});

test('without uses.design the default design system applies, in the specification\'s token shape', async () => {
  const { session } = await open(viewDef(body));
  const d = session.current().design;
  assert.equal(d.id, 'org.openappdefinition.design.default');
  assert.equal(d.mode, null);
  assert.deepEqual(Object.keys(d.tokens), ['color', 'space', 'type', 'radius', 'motion', 'shadow']);
  assert.equal(d.tokens.space['medium'], 16);
  assert.deepEqual(Object.keys(d.tokens.shadow ?? {}), ['low', 'medium', 'high']);
  assert.deepEqual(d.tokens.type['heading1'], { family: 'Space Grotesk', size: 26, weight: 600, lineHeight: 1.2 });
  assert.ok(!session.current().diagnostics.some((x) => x.code === 'view.design'));
});

test('a named design system: its tokens win, invalid ones are dropped, tokens it lacks come from the default with a diagnostic', async () => {
  const { session } = await open(viewDef(body, { uses: { catalogs: { core: CORE }, design: BRAND } }));
  const t = session.current();
  assert.equal(t.design.id, 'com.example.brand');
  assert.equal(t.design.tokens.color['surface'], '#fafafa');
  assert.equal(t.design.tokens.space['medium'], 6);
  assert.equal(t.design.tokens.color['surfaceRaised'], '#f5f6f8', 'a token the brand lacks comes from the default design system');
  assert.ok(!('broken' in t.design.tokens.color), 'a value that is not a color never reaches a painter');
  assert.ok(!JSON.stringify(t).includes('evil.example'));
  const diags = t.diagnostics.filter((x) => x.code === 'view.design').map((x) => x.message);
  assert.ok(diags.some((m) => m.includes('broken')));
  assert.ok(diags.some((m) => m.includes('default design system')));
  assert.ok(session.hostDiagnostics().some((x) => x.code === 'view.design' && x.detail === 'token: surfaceRaised'), 'the host sees which token');
});

test('variants come from the named design system, or from the default one when it has none, and set only declared props', async () => {
  const { session } = await open(viewDef(body, { uses: { catalogs: { core: CORE }, design: BRAND } }));
  const t = session.current();
  assert.equal(find(t, 'primary').props['emphasis'], 'low');
  assert.ok(!('nonsense' in find(t, 'primary').props));
  assert.equal(find(t, 'quiet').props['emphasis'], 'low');
  assert.equal(find(t, 'quiet').variant, 'quiet');
  const diags = t.diagnostics.filter((x) => x.code === 'view.variant').map((x) => x.message);
  assert.ok(diags.some((m) => m.includes('nonsense')));
  assert.ok(diags.some((m) => m.includes('quiet') && m.includes('default')));
});

test('modes: the host chooses one and can change it; a mode the design system does not offer leaves the base tokens', async () => {
  const { session } = await open(viewDef(body, { uses: { catalogs: { core: CORE }, design: BRAND } }), { mode: 'dark' });
  let d = session.current().design;
  assert.equal(d.mode, 'dark');
  assert.equal(d.tokens.color['surface'], '#000000');
  assert.equal(d.tokens.color['accent'], '#aa0000', 'tokens the mode does not override keep their base value');
  assert.equal(d.tokens.color['surfaceRaised'], '#1f2226', 'a fallback token follows the default design system\'s same mode');
  await session.setMode('highContrast');
  d = session.current().design;
  assert.equal(d.mode, null);
  assert.equal(d.tokens.color['surface'], '#fafafa');
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.design' && x.message.includes('highContrast')));
});

test('a surface carries every mode its design system offers, so a painter draws any of them whatever mode the session has', async () => {
  const def = viewDef(body, { uses: { catalogs: { core: CORE }, design: BRAND } });
  const { session } = await open(def);
  const base = session.current().design;
  assert.deepEqual(Object.keys(base.modes ?? {}), ['dark']);
  assert.equal(base.base, undefined, 'with no mode active the tokens are the base ones');
  const changed = base.modes!['dark']!.color;
  assert.equal(changed['surface'], '#000000');
  assert.equal(changed['surfaceRaised'], '#1f2226', 'the default design system\'s same mode is part of it');
  assert.ok(!('accent' in changed), 'a token the mode leaves as it is does not travel twice');
  const { session: dark } = await open(def, { mode: 'dark' });
  const inDark = dark.current().design;
  assert.deepEqual(inDark.base, base.tokens);
  // Each mode, drawn from a surface of either mode, is the session's own tokens in that mode.
  for (const from of [base, inDark]) {
    assert.deepEqual(designInMode(from, 'dark'), { mode: 'dark', tokens: inDark.tokens });
    assert.deepEqual(designInMode(from, null), { mode: null, tokens: base.tokens });
    assert.deepEqual(designInMode(from, 'highContrast'), { mode: null, tokens: base.tokens }, 'a mode the design does not offer gives the base tokens');
  }
  const { modes: _m, base: _b, ...older } = inDark;
  assert.deepEqual(designInMode(older, null), { mode: 'dark', tokens: inDark.tokens }, 'a surface without modes is drawn in its own mode');
});

test('a design system that cannot be found leaves the default one in place, with a diagnostic', async () => {
  const { session } = await open(viewDef(body, { uses: { catalogs: { core: CORE }, design: { id: 'com.example.missing', version: '^1.0.0' } } }));
  assert.equal(session.current().design.id, 'org.openappdefinition.design.default');
  assert.ok(session.current().diagnostics.some((x) => x.code === 'view.design' && x.pointer === '/uses/design'));
});
