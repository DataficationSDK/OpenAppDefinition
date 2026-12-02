/**
 * Choosing providers for a definition: scripted providers for the aliases a
 * sample document (or a scripted handler) covers, the reference provider for
 * every other capability of a core contract, and nothing for contracts this
 * package does not implement, which the runtime then reports as missing.
 *
 * When a core contract is used by both covered and uncovered aliases, one
 * provider serves it and sends each connection to the scripted or the
 * reference implementation by the alias it is connected under, and by its
 * part path when the host gives one. The scripted providers issue file
 * references from the same file store the reference providers use.
 *
 * A records capability whose sample gives `$records` counts as covered by
 * the sample, for the provider's name, but is answered by the reference
 * records provider from a collection filled with those records. A directory
 * capability whose sample gives `$people` is answered the same way, by a
 * reference directory provider over those people.
 *
 * A capability of a contract that has a demonstration provider (the two
 * contracts the examples define) whose sample gives `$demo` is answered by
 * that provider, from the starting data given, kept for the app instance in
 * the record store.
 *
 * When the sample gives `$asOf`, the records of `$records` and the starting
 * data of `$demo` are moved to today once, when they are first kept, and
 * every other answer each time it is given.
 *
 * Interactive operations, scripted or not, are put to the person through
 * the `interactions` option; without it they fail with
 * `capability.unavailable`.
 */
import { fixedText } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock } from '@openappdefinition/runtime';
import { clipboardProvider, shareProvider } from './share.ts';
import type { ClipboardOptions, ClipboardProvider, ShareOptions, ShareProvider } from './share.ts';
import { directoryProvider, peopleProblems } from './directory.ts';
import type { DirectoryOptions, DirectoryProvider, Person } from './directory.ts';
import { FileStore, filesProvider } from './files.ts';
import type { FilesOptions, FilesProvider } from './files.ts';
import { httpProvider } from './http.ts';
import type { HttpOptions, HttpProvider } from './http.ts';
import type { InteractionHost } from './interactions.ts';
import { locationProvider } from './location.ts';
import type { LocationOptions, LocationProvider } from './location.ts';
import { mediaProvider } from './media.ts';
import type { MediaOptions, MediaProvider } from './media.ts';
import { notifyProvider } from './notify.ts';
import type { NotifyOptions, NotifyProvider } from './notify.ts';
import { RecordStore, recordsProvider } from './records.ts';
import type { RecordsOptions, RecordsProvider } from './records.ts';
import { schedulerProvider } from './scheduler.ts';
import type { SchedulerOptions, SchedulerProvider } from './scheduler.ts';
import { scriptedProviders, treeBindings } from './scripted.ts';
import type { Scripted, ScriptedOptions } from './scripted.ts';
import { CORE_CATALOG, CORE_VERSION, DEFAULT_PROVIDER_NAMES, MAX_PROVIDER_NAME, SAMPLE_NOT_ASKED, fail, isObject, keptInside, randomIds, readConnect, withoutPromises } from './util.ts';
import { daysToMove, moveRecords, recordTypeOf } from './dates.ts';
import { DEMO_COLLECTION_PREFIX } from './demo.ts';
import type { DemoProvider } from './demo.ts';
import { demoKindFor } from './demos.ts';
import type { IdSource } from './util.ts';

export interface ProvidersForOptions {
  clock?: Clock;
  newId?: IdSource;
  /**
   * Sample outputs by alias and operation, as in an example's
   * `sample-data.json`. A `core:records` capability whose alias holds
   * `$records` is answered by the reference records provider instead, from
   * its collection filled with those records the first time the app instance
   * connects to it, when the store does not hold that collection yet. A
   * `core:directory` capability whose alias holds `$people` is answered by
   * the reference directory provider over those people. A capability of a
   * contract with a demonstration provider whose alias holds `$demo` is
   * answered by that provider.
   */
  sample?: unknown;
  /**
   * The host's interface in which a person completes an interactive
   * operation (picking or saving a file, taking a photo, recording, sharing,
   * and interactive operations of scripted contracts). Every provider that
   * has interactive operations uses it. Without it, those operations fail
   * with `capability.unavailable`.
   */
  interactions?: InteractionHost;
  /** Handlers, limits and file content for the scripted providers. They issue file references from `files`. */
  scripted?: Omit<ScriptedOptions, 'store' | 'interactions' | 'clock'>;
  /**
   * Whether the connections promise, where they can, that what is done
   * under a scope stays inside the app (`ProviderInstance.contained`):
   * sample data and demonstration services, and notifications when the host
   * says it shows them inside the app. Default true. With false none
   * does, as on a host whose services are real: every request that is not
   * given by use and is not for code is asked.
   */
  keptInside?: boolean;
  /** The file store the files, media and share providers use. Default: a new one. */
  files?: FileStore;
  /** The record store the records provider uses. Default: a new one. */
  records?: RecordStore;
  notify?: Omit<NotifyOptions, 'clock' | 'newId'>;
  scheduler?: Omit<SchedulerOptions, 'clock'>;
  http?: Omit<HttpOptions, 'clock'>;
  fileOptions?: Omit<FilesOptions, 'store' | 'clock' | 'interactions'>;
  media?: Omit<MediaOptions, 'store' | 'interactions'>;
  location?: Omit<LocationOptions, 'clock'>;
  directory?: DirectoryOptions;
  recordOptions?: Omit<RecordsOptions, 'store' | 'newId' | 'clock'>;
  share?: Omit<ShareOptions, 'store' | 'interactions' | 'clock'>;
  clipboard?: ClipboardOptions;
}

/** The reference providers `providersFor` created, by contract name. */
export interface ReferenceProviders {
  notify?: NotifyProvider;
  scheduler?: SchedulerProvider;
  http?: HttpProvider;
  files?: FilesProvider;
  media?: MediaProvider;
  location?: LocationProvider;
  directory?: DirectoryProvider;
  records?: RecordsProvider;
  share?: ShareProvider;
  clipboard?: ClipboardProvider;
}

export interface ProviderSet {
  /** What to pass to `new Host({ providers })`. */
  providers: CapabilityProvider[];
  /** Recorded calls, events and handlers of the scripted providers. */
  scripted: Scripted;
  /** The reference providers in use. */
  reference: ReferenceProviders;
  /** The demonstration providers in use, one for each contract a sample gives `$demo` for. They keep their data in `records`. */
  demo: DemoProvider[];
  files: FileStore;
  records: RecordStore;
  /** For `HostConfig.isHostReference`: whether a value is a `uri` the file store issued to the app instance asking. */
  isHostReference: (value: string, ctx?: { app?: AppRef }) => boolean;
}

/** Names of the core contracts this package implements. */
export const CORE_CONTRACTS = ['notify', 'scheduler', 'http', 'files', 'media', 'location', 'directory', 'records', 'share', 'clipboard'] as const;
export type CoreContract = (typeof CORE_CONTRACTS)[number];

/**
 * The name of a provider that answers from sample data where the sample
 * covers a capability and passes the rest to a reference provider: it says
 * both, with the reference provider's name (a default one in lower case, as
 * it is not the start of the name), or, when that does not fit, that another
 * provider answers.
 */
function mixedName(reference: string | undefined): string {
  if (reference === undefined) return DEFAULT_PROVIDER_NAMES.sample;
  const known = (Object.values(DEFAULT_PROVIDER_NAMES) as string[]).includes(reference);
  const both = `Sample data or ${known ? reference.charAt(0).toLowerCase() + reference.slice(1) : reference}`;
  return [...both].length <= MAX_PROVIDER_NAME ? both : 'Sample data or another provider of this host';
}

/**
 * The records provider, refusing every collection whose name starts with
 * the demonstration providers' prefix: their data is kept in the same store,
 * and no app may name it. Every other name goes to the provider, which still
 * asks the host's `allowCollection`.
 */
function reservingDemo(provider: RecordsProvider): RecordsProvider {
  return {
    ...provider,
    connect(config, ctx) {
      const collection = isObject(config) ? config['collection'] : undefined;
      if (typeof collection === 'string' && collection.startsWith(DEMO_COLLECTION_PREFIX)) {
        fail(`collection names that start with ${JSON.stringify(DEMO_COLLECTION_PREFIX)} are kept for the data of the demonstration providers; choose another name`);
      }
      return provider.connect(config, ctx);
    },
  };
}

export function providersFor(linked: Linked, options: ProvidersForOptions = {}): ProviderSet {
  const clock = options.clock ?? new SystemClock();
  const newId = options.newId ?? randomIds();
  // File ids are unguessable by default (128 random bits); an id source given here is used for them too.
  // File ids are always 128 random bits from the store's own source, never from `newId`.
  const files = options.files ?? new FileStore({ clock });
  const records = options.records ?? new RecordStore({ newId });
  const interactions = options.interactions;
  const withInteractions = interactions === undefined ? {} : { interactions };
  const scripted = scriptedProviders(linked, options.sample ?? {}, { ...options.scripted, store: files, clock, ...withInteractions });
  const demo: DemoProvider[] = [];
  const reference: ReferenceProviders = {};
  // The name a person is shown when asked: the root definition's, as every connection is made for an instance of it.
  // The providers serve every session of the instance alike, so a name written as a reference (`=t('key')`) is the
  // default language's text, never the characters of the reference.
  const rootName = typeof linked.definition.meta?.name === 'string' ? fixedText(linked.definition, linked.definition.meta.name, null) : undefined;
  const appName = (): string | undefined => rootName;
  /** The definition of a part path. */
  const nodeAt = (path: string[]): Linked | undefined => path.reduce<Linked | undefined>((node, name) => node?.parts?.[name], linked);
  /** The records the sample gives for a capability's collection to start with, if any, moved to today by their record type. */
  const sampleRecords = (alias: string, part: string[]): Record<string, unknown>[] | undefined => {
    const given = scripted.records(alias, part) as Record<string, unknown>[] | undefined;
    const days = given === undefined ? 0 : daysToMove(scripted.asOf, clock.now());
    if (days === 0) return given;
    const node = nodeAt(part);
    return moveRecords(node === undefined ? undefined : recordTypeOf(node, alias), given, days) as Record<string, unknown>[];
  };

  /** The directories of the people a sample gives, by the key the sample gives them under; each made when first connected. */
  const sampleDirectories = new Map<string, DirectoryProvider>();
  const sampleDirectory = (alias: string, part: string[], people: unknown): DirectoryProvider => {
    // A part's own dotted key when the sample gives the people there, else the alias, as the scripted providers choose.
    const dottedKey = [...part, alias].join('.');
    const key = part.length > 0 && scripted.people(dottedKey) !== undefined ? dottedKey : alias;
    const known = sampleDirectories.get(key);
    if (known !== undefined) return known;
    const problem = peopleProblems(people)[0];
    if (problem !== undefined) fail(`the people the sample gives for ${key} cannot make a directory: ${problem.at === '' ? '' : `person ${problem.at}: `}${problem.message}`);
    const made = directoryProvider({ people: people as Person[] });
    sampleDirectories.set(key, made);
    return made;
  };

  /** With a directory, `sendTo` may reach its people (and the sender); without one, only the sender. */
  const directoryRecipients = (): { canNotify?: NonNullable<NotifyOptions['canNotify']> } => {
    const people = options.directory?.people;
    if (!Array.isArray(people)) return {};
    const ids = new Set(people.map((p) => p.id));
    return { canNotify: (to, from) => to === from.id || ids.has(to) };
  };

  const make = (name: CoreContract): CapabilityProvider => {
    switch (name) {
      case 'notify':
        return (reference.notify ??= notifyProvider({ ...directoryRecipients(), ...options.notify, clock, newId }));
      case 'scheduler':
        return (reference.scheduler ??= schedulerProvider({ ...options.scheduler, clock }));
      case 'http':
        return (reference.http ??= httpProvider({ ...options.http, clock }));
      case 'files':
        return (reference.files ??= filesProvider({ appName, ...options.fileOptions, store: files, clock, ...withInteractions }));
      case 'media':
        return (reference.media ??= mediaProvider({ appName, ...options.media, store: files, ...withInteractions }));
      case 'location':
        return (reference.location ??= locationProvider({ ...options.location, clock }));
      case 'directory':
        return (reference.directory ??= directoryProvider({ ...options.directory }));
      case 'records':
        // A capability the sample gives records for starts from a collection filled with them, the first time it is connected.
        return (reference.records ??= reservingDemo(recordsProvider({ ...options.recordOptions, store: records, clock, fill: (collection, ctx) => sampleRecords(ctx.alias, ctx.part) ?? options.recordOptions?.fill?.(collection, ctx) })));
      case 'share':
        return (reference.share ??= shareProvider({ appName, ...options.share, store: files, clock, ...withInteractions }));
      case 'clipboard':
        return (reference.clipboard ??= clipboardProvider({ ...options.clipboard }));
    }
  };

  const providers: CapabilityProvider[] = [];
  const done = new Set<string>();
  const bindings = treeBindings(linked);
  for (const b of bindings) {
    const key = `${b.contractId}@${b.catalog.version}`;
    if (done.has(key)) continue;
    done.add(key);
    const group = bindings.filter((x) => x.contractId === b.contractId && x.catalog.version === b.catalog.version);
    const covered = group.filter((x) => scripted.covers(x.alias, x.path));
    const scriptedProvider = scripted.providerFor(b.contractId, b.catalog.version);
    const name = b.contractId.startsWith(`${CORE_CATALOG}:`) ? b.contractId.slice(CORE_CATALOG.length + 1) : undefined;
    const isCore = name !== undefined && (CORE_CONTRACTS as readonly string[]).includes(name);
    if (!isCore) {
      const kind = demoKindFor(b.contractId, b.catalog.version);
      const demoed = kind === undefined ? [] : group.filter((x) => scripted.givesDemo(x.alias, x.path));
      if (kind === undefined || demoed.length === 0) {
        if (covered.length > 0 && scriptedProvider !== undefined) providers.push(scriptedProvider);
        continue;
      }
      // The starting data under `$demo` is answered by the contract's demonstration provider, kept in the record store.
      const made = kind.provider({
        catalog: b.catalog,
        store: records,
        clock,
        keyFor: (alias, part) => scripted.keyFor(alias, part),
        seedFor: (key, person) => scripted.demo(key, person),
        ...(scripted.asOf === undefined ? {} : { asOf: scripted.asOf }),
      });
      demo.push(made);
      if (demoed.length === group.length || scriptedProvider === undefined) {
        providers.push(made);
        continue;
      }
      const sp = scriptedProvider;
      providers.push({
        id: `${made.id}.mixed`,
        name: mixedName(made.name),
        contract: b.contractId,
        version: b.catalog.version,
        pricing: { model: 'free' },
        connect(config, ctx) {
          const { alias, part } = readConnect(ctx);
          return scripted.givesDemo(alias, part) ? made.connect(config, ctx) : sp.connect(config, ctx);
        },
      });
      continue;
    }
    if (providers.some((p) => p.contract === b.contractId)) continue;
    const ref = make(name as CoreContract);
    if (covered.length === 0 || scriptedProvider === undefined) {
      providers.push(ref);
      continue;
    }
    const sp = scriptedProvider;
    // Records and people the sample gives are nobody's: what is done with them stays inside the app.
    const scopes = Object.keys(b.contract.interface.scopes ?? {});
    const fromSample = async (connected: ReturnType<CapabilityProvider['connect']>) => keptInside(await connected, scopes, SAMPLE_NOT_ASKED);
    providers.push({
      id: `org.openappdefinition.providers.sample.${name}`,
      // Every capability of the contract answered from the sample: the sample's name; some by the reference provider: both.
      name: covered.length === group.length ? (sp.name ?? DEFAULT_PROVIDER_NAMES.sample) : mixedName(ref.name),
      contract: b.contractId,
      version: CORE_VERSION,
      pricing: { model: 'free' },
      connect(config, ctx) {
        // The host's part path, when it gives one, lets a dotted sample key cover one part's capability.
        const { alias, part } = readConnect(ctx);
        // Records the sample gives are answered by the reference provider, from the collection they fill.
        // A collection the host shares among instances is not inside one app, so only an instance's own is promised.
        if (scripted.records(alias, part) !== undefined) return options.recordOptions?.hostCollection === undefined ? fromSample(ref.connect(config, ctx)) : ref.connect(config, ctx);
        // People the sample gives are answered by a reference directory over them.
        const people = scripted.people(alias, part);
        if (people !== undefined) return fromSample(sampleDirectory(alias, part, people).connect(config, ctx));
        return scripted.covers(alias, part) ? sp.connect(config, ctx) : ref.connect(config, ctx);
      },
    });
  }

  return { providers: options.keptInside === false ? withoutPromises(providers) : providers, scripted, reference, demo, files, records, isHostReference: files.isHostReference };
}
