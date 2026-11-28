/**
 * The providers the gallery runs an example with: those of the providers
 * package, answering from the example's sample data as they do in the
 * playground (`$records`, `$people` and `$demo` included), with nothing
 * sent to another web address, and the pricing the gallery shows to
 * disclose a paid service on the permission sheet.
 */
import type { Linked } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import type { InteractionHost, ProviderSet } from '@openappdefinition/providers';
import type { CapabilityProvider, Clock } from '@openappdefinition/runtime';

/** Pricing given to providers so the sheet shows how paid services are disclosed. */
export const PRICED: Readonly<Record<string, NonNullable<CapabilityProvider['pricing']>>> = {
  'org.openappdefinition.core:files': { model: 'metered', terms: 'https://files.example.com/pricing' },
};

/** A provider as it is, with the pricing the gallery gives its contract. */
function priced(p: CapabilityProvider): CapabilityProvider {
  const pricing = PRICED[p.contract];
  if (pricing === undefined) return p;
  return { id: p.id, ...(p.name === undefined ? {} : { name: p.name }), contract: p.contract, version: p.version, pricing, connect: (config, ctx) => p.connect(config, ctx) };
}

export interface GalleryProviderOptions {
  /** Where the person picks, captures or shares, when the example asks for it. */
  interactions?: InteractionHost;
  /** The people the directory knows when the sample gives none. */
  people?: { id: string; name: string }[];
  /** The clock the providers keep time by. Default: the system's. */
  clock?: Clock;
}

/** The providers for one example, from its sample data. */
export function galleryProviders(linked: Linked, sample: Record<string, unknown>, options: GalleryProviderOptions = {}): ProviderSet {
  let n = 0;
  const set = providersFor(linked, {
    sample: sample as never,
    newId: () => `gallery-${Date.now().toString(36)}-${++n}`,
    ...(options.interactions === undefined ? {} : { interactions: options.interactions }),
    ...(options.people === undefined ? {} : { directory: { people: options.people } }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    http: { fetch: () => Promise.reject(new Error('the gallery sends nothing to other web addresses')) },
  });
  return { ...set, providers: set.providers.map(priced) };
}
