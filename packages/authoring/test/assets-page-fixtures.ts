/**
 * Apps whose pictures the page in the chat shows: a board that shows its own
 * photo and includes a badge, a part that shows a photo of the same asset
 * name, each made with `add_asset` so that each draft carries its own
 * picture. The pictures are made by the tests of core, byte by byte.
 */
import assert from 'node:assert/strict';
import { encodeBase64 } from '@openappdefinition/core';
import { png } from './assets-fixtures.ts';
import { link } from './drafts-parts-fixtures.ts';

type App = Record<string, unknown>;

/** A PNG of exactly `length` bytes, every pixel of one color: a small picture padded with a private chunk. */
export function coloredOfLength(length: number, rgb: [number, number, number], width = 4, height = 3): Uint8Array {
  const out = png(width, height, rgb, length - png(width, height, rgb).length - 12);
  assert.equal(out.length, length);
  return out;
}
type Card = { surfaces: { visual: { views: { card: { body: { children: unknown[] } } } } } };

/** What shows the asset `name` in a card: an image with this alternative, and a canvas labelled `label` whose left half is the picture. */
export function pictured(name: string, alt: string, label: string): unknown[] {
  return [
    { control: 'core:image', props: { source: `asset:${name}`, alt, size: 'small' } },
    { control: 'core:canvas', props: { label, aspect: 2, scene: [{ kind: 'image', x: 0, y: 0, width: 0.5, height: 1, source: `asset:${name}` }] } },
  ];
}

/** The badge: a part whose card shows its own `photo`. */
export function badge(): App {
  const app = link('com.example.badge');
  (app as unknown as Card).surfaces.visual.views.card.body.children.unshift(...pictured('photo', 'The badge photo', 'Badge canvas'));
  return app;
}

/** The board: shows its own `photo` and includes the badge as the part `inner`. */
export function board(): App {
  const app = link('com.example.board', 'com.example.badge');
  (app as unknown as Card).surfaces.visual.views.card.body.children.unshift(...pictured('photo', 'The board photo', 'Board canvas'));
  return app;
}

/** What a server's `call` gives. */
type Call = (tool: string, args?: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;

/**
 * Makes the badge and the board as drafts, each with its own picture as the
 * asset `photo`, through the tools: each is made without the image, given its
 * picture with `add_asset`, and then shown it with `change_app`.
 */
export async function boardWithBadge(call: Call, boardPhoto: Uint8Array, badgePhoto: Uint8Array): Promise<void> {
  const plain: Record<string, App> = { badge: link('com.example.badge'), board: link('com.example.board', 'com.example.badge') };
  const shown: Record<string, App> = { badge: badge(), board: board() };
  for (const [name, photo] of [['badge', badgePhoto], ['board', boardPhoto]] as const) {
    const made = await call('create_app', { name, definition: plain[name], intent: `Make the ${name}` });
    assert.equal(made.isError, false, made.text);
    const added = await call('add_asset', { name, asset: 'photo', data: encodeBase64(photo), intent: `Put a photo on the ${name}` });
    assert.equal(added.isError, false, added.text);
    const [image, canvas] = (shown[name] as unknown as Card).surfaces.visual.views.card.body.children;
    const at = '/surfaces/visual/views/card/body/children/';
    const changed = await call('change_app', { name, patch: [{ op: 'add', path: `${at}0`, value: image }, { op: 'add', path: `${at}1`, value: canvas }], intent: `Show the photo on the ${name}` });
    assert.equal(changed.isError, false, changed.text);
  }
}
