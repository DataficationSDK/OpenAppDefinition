/**
 * The colors a canvas's palette shows, in the page's mode: each color dot
 * shows its token as the scene around it draws it, in the page's mode for a
 * scene that follows the page and in the mode a scene keeps with `mode`
 * otherwise, and follows a change of the page's mode while it is drawn; a
 * palette outside any canvas follows the page. The pixels of a scene in
 * each mode are read in a real browser in `canvas-mode-browser.test.ts`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Json, ViewNode } from '@openappdefinition/view';
import { repo } from './helpers.ts';
import { node, paint, settle, view } from './paint-helpers.ts';

const design = JSON.parse(readFileSync(join(repo, 'catalogs/core/default.oaddesign.json'), 'utf8')) as { id: string; version: string; tokens: { color: Record<string, string> }; modes: { dark: { color: Record<string, string> } } };
const WITH_MODES = { id: design.id, version: design.version, mode: null, tokens: design.tokens, modes: design.modes } as unknown as ReturnType<typeof view>['design'];
const NAMES = ['text', 'accent', 'danger'];
const light = NAMES.map((n) => design.tokens.color[n]);
const dark = NAMES.map((n) => design.modes.dark.color[n] ?? design.tokens.color[n]);

const OPTIONS: Json[] = NAMES.map((n) => ({ value: n, label: n, swatch: n }));
const palette = (key: string): ViewNode => node('choice', { label: 'Pen color', options: OPTIONS, value: 'text' }, { key, events: ['change'], writable: { value: 'bound' } });
const canvas = (key: string, extra: Record<string, Json> = {}): ViewNode => ({ ...node('canvas', { label: key, aspect: 2, scene: [], ...extra }, { key }), slots: { tools: [{ id: '', nodes: [palette(`${key}/color`)] }] } });

test('a palette among a canvas’s tools shows each color as its scene draws it, and follows a change of the page’s mode; one outside a canvas follows the page', async () => {
  const p = paint(view(node('stack', {}, { key: '/root', children: [canvas('/follows'), canvas('/light', { mode: 'light' }), canvas('/dark', { mode: 'dark' }), palette('/alone')] }), { design: WITH_MODES }));
  try {
    await settle();
    const dots = (key: string): string[] => Array.from(p.el(key).querySelectorAll<HTMLElement>('.oad-c-dot')).map((d) => d.style.getPropertyValue('--oad-c-dot-color'));
    const all = () => ({ follows: dots('/follows'), light: dots('/light'), dark: dots('/dark'), alone: dots('/alone') });
    assert.deepEqual(all(), { follows: light, light, dark, alone: light }, 'on a light page');
    p.root.setMode('dark');
    await settle();
    assert.deepEqual(all(), { follows: dark, light, dark, alone: dark }, 'after the page turned dark');
    p.root.setMode('light');
    await settle();
    assert.deepEqual(all(), { follows: light, light, dark, alone: light }, 'after the page turned light again');
    // A scene that gives up its mode follows the page from its next drawing.
    p.root.setMode('dark');
    p.session.push(view(node('stack', {}, { key: '/root', children: [canvas('/follows'), canvas('/light'), canvas('/dark', { mode: 'dark' }), palette('/alone')] }), { design: WITH_MODES, revision: 2 }));
    await settle();
    assert.deepEqual(all(), { follows: dark, light: dark, dark, alone: dark }, 'after the scene kept light gave up its mode');
  } finally {
    await p.close();
  }
});
