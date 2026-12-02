/**
 * An app whose parts lie in files of their own, for the tests of the copies
 * a file carries: a trip app with a part that has a part of its own and a
 * picture, a part found through a relative `source` hint that names the
 * default design system, and a design system of the app's own.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeAssetEntry } from '@openappdefinition/core';
import { png } from './pictures-app.ts';

type Def = Record<string, any>;

export const CORE = { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } };

/** A small definition. */
export function def(id: string, version: string, extra: Def = {}): Def {
  return { oad: '0.2', id, version, meta: { name: id, description: `The app ${id}.` }, ...extra };
}

const COLORS = ['surface', 'text', 'textMuted', 'outline', 'accent', 'onAccent', 'neutral', 'info', 'success', 'warning', 'danger', 'category1', 'category2', 'category3', 'category4', 'category5', 'category6', 'category7', 'category8'];

/** A small design system. */
export function design(id: string, version: string): Def {
  return { oadDesign: '0.2', id, version, meta: { name: id, description: `The look ${id}.` }, tokens: { color: Object.fromEntries(COLORS.map((c) => [c, '#336699'])), space: { small: 4, medium: 8, large: 16 } } };
}

/** The picture the part com.example.trip-savings carries. */
export const COIN = png(3, 3);

/** A text that only the part com.example.ledger holds, to show that no output prints a carried copy whole. */
export const LEDGER_MARKER = 'only-the-ledger-holds-this-text';

export function write(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** A view that shows one line of text. */
export function textView(text: string): Def {
  return { visual: { start: 'home', views: { home: { title: 'Home', body: { control: 'core:text', props: { value: text } } } } } };
}

/** The ledger part, with `description` as its description. */
export function ledger(description = 'The ledger.'): Def {
  return { ...def('com.example.ledger', '1.0.0'), meta: { name: 'Ledger', description }, state: { note: { type: 'string', initial: LEDGER_MARKER } } };
}

/**
 * Writes the app into `<root>/trip` and the part it finds through a `source`
 * hint into `<root>/shared` (and beside the app too, with `mapBeside`), and
 * gives the path of the app.
 */
export function tripFolder(root: string, mapBeside = false): string {
  const made = makeAssetEntry(COIN, { withData: true });
  if (!made.ok) throw new Error('the picture makes an entry');
  const app = join(root, 'trip', 'trip.oad.json');
  write(app, def('com.example.trip', '1.0.0', {
    uses: {
      catalogs: CORE,
      definitions: {
        savings: { id: 'com.example.trip-savings', version: '^1.0.0' },
        map: { id: 'com.example.trip-map', version: '^0.4.0', source: '../shared/map.oad.json' },
      },
      design: { id: 'com.example.look', version: '^2.0.0' },
    },
    parts: { savings: { definition: 'savings' }, map: { definition: 'map' } },
    surfaces: textView('Trip'),
  }));
  write(join(root, 'trip', 'savings.oad.json'), def('com.example.trip-savings', '1.2.0', {
    uses: { catalogs: CORE, definitions: { ledger: { id: 'com.example.ledger', version: '^1.0.0' } } },
    parts: { ledger: { definition: 'ledger' } },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Savings', body: { control: 'core:image', props: { source: 'asset:coin', alt: 'A coin.' } } } } } },
    assets: { coin: { ...made.entry } },
  }));
  write(join(root, 'trip', 'ledger.oad.json'), ledger());
  write(join(root, 'trip', 'look.oaddesign.json'), design('com.example.look', '2.0.0'));
  const map = def('com.example.trip-map', '0.4.1', { uses: { design: { id: 'org.openappdefinition.design.default', version: '^0.2.0' } } });
  write(join(root, 'shared', 'map.oad.json'), map);
  // The commands that check a file in its folder do not follow source hints; with the map beside the app they find it there.
  if (mapBeside) write(join(root, 'trip', 'map.oad.json'), map);
  return app;
}
