/**
 * An app made of parts in separate files, and the one file that carries
 * them: a trip whose card is a part with a picture of its own and a part of
 * its own (a badge), drawn in a design system of the trip's own. Every
 * picture is made by the code of `pictures.ts`; none is copied.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryRegistry, makeAssetEntry, withIncluded } from '@openappdefinition/core';
import type { AssetEntry } from '@openappdefinition/core';
import { loadRegistryFromDirectories, CORE_CATALOG_DIRECTORY } from '@openappdefinition/core/node';
import { gif, png } from '../../core/test/pictures.ts';
import { examples } from './helpers.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
export const BLUE: [number, number, number] = [30, 60, 220];
export const RED: [number, number, number] = [220, 30, 30];

function entry(bytes: Uint8Array): AssetEntry {
  const made = makeAssetEntry(bytes, { withData: true });
  if (!made.ok) throw new Error(made.message);
  return made.entry;
}

export interface TripApps {
  /** The trip: its own picture `logo`, the part `card`, and the design system `com.example.trip.look`. */
  trip: Record<string, unknown>;
  /** The card: its own picture `photo`, and the part `badge`. */
  card: Record<string, unknown>;
  /** The badge, a part of the card. */
  badge: Record<string, unknown>;
  /** The trip's design system. */
  look: Record<string, unknown>;
}

export function tripApps(): TripApps {
  const look = JSON.parse(readFileSync(join(examples, 'catalogs', 'com.example.gridsketch.colours.oaddesign.json'), 'utf8')) as Record<string, unknown>;
  look['id'] = 'com.example.trip.look';
  look['meta'] = { name: 'Trip look', description: 'The look of the trip.' };
  const badge = {
    oad: '0.2',
    id: 'com.example.trip.badge',
    version: '1.0.0',
    meta: { name: 'Badge', description: 'Says the trip is booked.' },
    uses: { catalogs: { core: CORE } },
    exports: { views: ['home'] },
    surfaces: { visual: { start: 'home', views: { home: { title: 'Badge', body: { control: 'core:text', props: { value: 'Booked' } } } } } },
  };
  const card = {
    oad: '0.2',
    id: 'com.example.trip.card',
    version: '1.0.0',
    meta: { name: 'Trip card', description: 'Shows a photo of the place.' },
    uses: { catalogs: { core: CORE }, definitions: { badge: { id: 'com.example.trip.badge', version: '^1.0.0', source: './badge.oad.json' } } },
    parts: { badge: { definition: 'badge' } },
    assets: { photo: entry(gif(5, 3, BLUE)) },
    exports: { views: ['home'] },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Card',
            body: { control: 'core:stack', children: [{ control: 'core:image', props: { source: 'asset:photo', alt: 'Card photo', size: 'small' } }, { part: 'badge', view: 'home' }] },
          },
        },
      },
    },
  };
  const trip = {
    oad: '0.2',
    id: 'com.example.trip',
    version: '1.0.0',
    meta: { name: 'Trip', description: 'A trip with a card.' },
    uses: {
      catalogs: { core: CORE },
      definitions: { card: { id: 'com.example.trip.card', version: '^1.0.0', source: './card.oad.json' } },
      design: { id: 'com.example.trip.look', version: '^1.0.0' },
    },
    parts: { card: { definition: 'card' } },
    assets: { logo: entry(png(6, 4, RED)) },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Trip',
            body: { control: 'core:stack', children: [{ control: 'core:image', props: { source: 'asset:logo', alt: 'Trip logo', size: 'small' } }, { part: 'card', view: 'home' }] },
          },
        },
      },
    },
  };
  return { trip, card, badge, look };
}

/** The card asking for one thing more than `tripApps` gives it: telling other people, which the host asks about. Same id and version. */
export function cardAskingMore(card: Record<string, unknown>): Record<string, unknown> {
  return {
    ...card,
    capabilities: { notify: { contract: 'core:notify', description: 'Tells people about the trip.', required: false } },
    grants: { tellOthers: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells the others on the trip when it is booked.', required: false } },
  };
}

/** Writes the trip as separate files into a folder: the trip, its card, the badge and the design system. Returns the trip's path. */
export function writeSeparate(dir: string, apps: TripApps = tripApps()): string {
  writeFileSync(join(dir, 'card.oad.json'), JSON.stringify(apps.card, null, 2));
  writeFileSync(join(dir, 'badge.oad.json'), JSON.stringify(apps.badge, null, 2));
  writeFileSync(join(dir, 'look.oaddesign.json'), JSON.stringify(apps.look, null, 2));
  const path = join(dir, 'trip.oad.json');
  writeFileSync(path, JSON.stringify(apps.trip, null, 2));
  return path;
}

/** The core catalog and the documents given, as a registry. */
export async function registryOf(...docs: unknown[]): Promise<MemoryRegistry> {
  const core = await loadRegistryFromDirectories([CORE_CATALOG_DIRECTORY]);
  const registry = new MemoryRegistry();
  for (const d of core.documents()) registry.tryAdd(d);
  for (const d of docs) registry.tryAdd(d);
  return registry;
}

/** The trip in its carried form, as core writes it from the separate documents. */
export async function carriedTrip(apps: TripApps = tripApps()): Promise<Record<string, unknown>> {
  const written = withIncluded(apps.trip, await registryOf(apps.card, apps.badge, apps.look));
  if (!written.ok) throw new Error(written.problems.map((p) => p.message).join('; '));
  return written.definition;
}
