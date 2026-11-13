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
 */
import type { Linked } from '@openappdefinition/core';
import { SystemClock } from '@openappdefinition/runtime';
import type { CapabilityProvider, Clock } from '@openappdefinition/runtime';
import { clipboardProvider, shareProvider } from './share.ts';
import type { ClipboardOptions, ClipboardProvider, ShareOptions, ShareProvider } from './share.ts';
import { directoryProvider } from './directory.ts';
import type { DirectoryOptions, DirectoryProvider } from './directory.ts';
import { FileStore, filesProvider } from './files.ts';
import type { FilesOptions, FilesProvider } from './files.ts';
import { httpProvider } from './http.ts';
import type { HttpOptions, HttpProvider } from './http.ts';
import { locationProvider } from './location.ts';
import type { LocationOptions } from './location.ts';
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
import { CORE_CATALOG, CORE_VERSION, randomIds, readConnect } from './util.ts';
import type { IdSource } from './util.ts';

export interface ProvidersForOptions {
  clock?: Clock;
  newId?: IdSource;
  /** Sample outputs by alias and operation, as in an example's `sample-data.json`. */
  sample?: unknown;
  /** Handlers, limits and file content for the scripted providers. They issue file references from `files`. */
  scripted?: Omit<ScriptedOptions, 'store' | 'newId'>;
  /** The file store the files, media and share providers use. Default: a new one. */
  files?: FileStore;
  /** The record store the records provider uses. Default: a new one. */
  records?: RecordStore;
  notify?: Omit<NotifyOptions, 'clock' | 'newId'>;
  scheduler?: Omit<SchedulerOptions, 'clock'>;
  http?: HttpOptions;
  fileOptions?: Omit<FilesOptions, 'store' | 'newId' | 'clock'>;
  media?: Omit<MediaOptions, 'store'>;
  location?: Omit<LocationOptions, 'clock'>;
  directory?: DirectoryOptions;
  recordOptions?: Omit<RecordsOptions, 'store' | 'newId'>;
  share?: Omit<ShareOptions, 'store'>;
  clipboard?: ClipboardOptions;
}

/** The reference providers `providersFor` created, by contract name. */
export interface ReferenceProviders {
  notify?: NotifyProvider;
  scheduler?: SchedulerProvider;
  http?: HttpProvider;
  files?: FilesProvider;
  media?: MediaProvider;
  location?: CapabilityProvider;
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
  files: FileStore;
  records: RecordStore;
  /** For `HostConfig.isHostReference`: whether a value is a `uri` the file store issued. */
  isHostReference: (value: string) => boolean;
}

/** Names of the core contracts this package implements. */
export const CORE_CONTRACTS = ['notify', 'scheduler', 'http', 'files', 'media', 'location', 'directory', 'records', 'share', 'clipboard'] as const;
export type CoreContract = (typeof CORE_CONTRACTS)[number];

export function providersFor(linked: Linked, options: ProvidersForOptions = {}): ProviderSet {
  const clock = options.clock ?? new SystemClock();
  const newId = options.newId ?? randomIds();
  // File ids are unguessable by default (128 random bits); an id source given here is used for them too.
  const files = options.files ?? new FileStore({ ...(options.newId === undefined ? {} : { newId: options.newId }), clock });
  const records = options.records ?? new RecordStore({ newId });
  const scripted = scriptedProviders(linked, options.sample ?? {}, { ...options.scripted, store: files });
  const reference: ReferenceProviders = {};

  const make = (name: CoreContract): CapabilityProvider => {
    switch (name) {
      case 'notify':
        return (reference.notify ??= notifyProvider({ ...options.notify, clock, newId }));
      case 'scheduler':
        return (reference.scheduler ??= schedulerProvider({ ...options.scheduler, clock }));
      case 'http':
        return (reference.http ??= httpProvider({ ...options.http }));
      case 'files':
        return (reference.files ??= filesProvider({ ...options.fileOptions, store: files, newId, clock }));
      case 'media':
        return (reference.media ??= mediaProvider({ ...options.media, store: files }));
      case 'location':
        return (reference.location ??= locationProvider({ ...options.location, clock }));
      case 'directory':
        return (reference.directory ??= directoryProvider({ ...options.directory }));
      case 'records':
        return (reference.records ??= recordsProvider({ ...options.recordOptions, store: records }));
      case 'share':
        return (reference.share ??= shareProvider({ ...options.share, store: files }));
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
      if (covered.length > 0 && scriptedProvider !== undefined) providers.push(scriptedProvider);
      continue;
    }
    if (providers.some((p) => p.contract === b.contractId)) continue;
    const ref = make(name as CoreContract);
    if (covered.length === 0 || scriptedProvider === undefined) {
      providers.push(ref);
      continue;
    }
    const sp = scriptedProvider;
    providers.push({
      id: `org.openappdefinition.providers.sample.${name}`,
      contract: b.contractId,
      version: CORE_VERSION,
      pricing: { model: 'free' },
      connect(config, ctx) {
        // The host's part path, when it gives one, lets a dotted sample key cover one part's capability.
        const { alias, part } = readConnect(ctx);
        return scripted.covers(alias, part) ? sp.connect(config, ctx) : ref.connect(config, ctx);
      },
    });
  }

  return { providers, scripted, reference, files, records, isHostReference: files.isHostReference };
}
