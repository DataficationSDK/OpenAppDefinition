/**
 * An in-memory file store and the reference provider for
 * `org.openappdefinition.core:files`.
 *
 * Every file gets a host-issued `id` and a separate `uri`, both from the
 * injected id source; the default source gives 128 random bits, so neither
 * can be guessed. Possession of a reference is not enough to read a file:
 * the store remembers which app instances were issued each file (by `pick`,
 * `save`, a media capture or a hand-over through the host), and who handed
 * it to each, and refuses every other instance, whatever reference it
 * presents. Within an instance a reference is good for every person of it
 * (core section 5: a reference kept in `shared` state shares the file).
 *
 * Picking and saving are completed by the person in the host's interface,
 * through the `InteractionHost` the host supplies.
 */
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, PersonRef, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { decodeBase64, encodeBase64, formatRecords, parseRecords } from './codec.ts';
import { askPerson } from './interactions.ts';
import type { InteractionHost } from './interactions.ts';
import {
  guarded,
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  clockMs,
  fail,
  instanceKey,
  isObject,
  isoFromMs,
  limitOption,
  nextId,
  plainJson,
  secretIds,
  readBoolean,
  readConnect,
  readEnum,
  readInput,
  readPerson,
  readPrincipal,
  readSignal,
  readString,
  throwIfAborted,
  DEFAULT_PROVIDER_NAMES,
  providerName,
} from './util.ts';
import type { IdSource } from './util.ts';

/** The core catalog's FileRef. */
export interface FileRef {
  id: string;
  name: string;
  mediaType: string;
  size?: number;
  uri?: string;
}

/** File content as a host hands it to the store. */
export interface FileContent {
  name: string;
  mediaType: string;
  /** Raw bytes, or text to be stored as UTF-8. */
  bytes: Uint8Array | string;
}

export type FileKind = 'image' | 'video' | 'audio' | 'document' | 'spreadsheet' | 'text' | 'any';
export const FILE_KINDS: readonly FileKind[] = ['image', 'video', 'audio', 'document', 'spreadsheet', 'text', 'any'];

export interface FileStoreOptions {
  clock?: Clock;
  /**
   * Ids for tests only: a predictable id source in place of the 128 random
   * bits every file reference must have. Never pass it in a host; a host
   * that does lets anyone who can guess an id read the file.
   */
  insecureIdsForTests?: IdSource;
  /** Largest file in bytes. Default 10 MiB. */
  maxFileBytes?: number;
  /** Most files kept. Default 1000. */
  maxFiles?: number;
  /** Most bytes kept, all files together. Default 256 MiB. */
  maxBytes?: number;
  /** Most files issued to one app instance; less than `maxFiles`. Default 500. */
  maxFilesPerInstance?: number;
  /** Most bytes of files issued to one app instance; less than `maxBytes`. Default 64 MiB. */
  maxBytesPerInstance?: number;
  /** Most files one person hands to one app instance. Default 200. */
  maxFilesPerPerson?: number;
  /** Most bytes of files one person hands to one app instance. Default 32 MiB. */
  maxBytesPerPerson?: number;
  /** Prefix of issued `uri` values. Default `oad-file:`. */
  uriPrefix?: string;
  /**
   * The host's own check, called before every file enters an app instance
   * (`add`, and `give` to an instance that could not read it yet), once the
   * store's own limits allow it. It may refuse by throwing an error whose
   * message is words for the person; the store then fails with those words,
   * and nothing is stored or counted. A host uses it to keep room in an
   * instance for some of its people (its owner, say), whatever way a file
   * comes in: chosen, captured, saved or produced by a provider, or handed
   * over by the host.
   */
  check?: (entry: FileEntry) => void;
}

/** What `FileStoreOptions.check` is told about a file about to enter an app instance. */
export interface FileEntry {
  /** The file's size in bytes. */
  size: number;
  /** The instance it is for. */
  app: AppRef;
  /** The person who hands it over or for whom it is made, or null when no person does (the host, a sample made for nobody). */
  person: string | null;
  /** How it comes in. */
  via: FileVia;
}

/** How a file came to an app instance. */
export type FileVia = 'pick' | 'save' | 'capture' | 'host' | 'sample';

/** Who handed a file to one app instance, and how. `person` is null when no person did (the host, a sample). */
export interface FileHanding {
  app: AppRef;
  person: string | null;
  via: FileVia;
}

/** Who hands a file to an instance, as `add` and `give` take it. */
export interface HandedBy {
  person?: PersonRef | string | null;
  via?: FileVia;
}

/** A change to a file store, as `onChange` reports it. */
export interface FileStoreChange {
  kind: 'added' | 'given' | 'deleted';
  id: string;
}

/** Everything a store holds about one file, as `exportFile` gives it and `restore` takes it back. */
export interface StoredFileRecord {
  id: string;
  uri: string;
  name: string;
  mediaType: string;
  /** When the file was added, as an ISO 8601 UTC datetime. */
  created: string;
  /** The app instances that may read it. */
  owners: AppRef[];
  /** Who handed it to each of those instances; an owner missing here was handed over by the host. */
  handed?: FileHanding[];
  bytes: Uint8Array;
}

interface Handing {
  person: string | null;
  via: FileVia;
}

interface StoredFile {
  id: string;
  uri: string;
  name: string;
  mediaType: string;
  bytes: Uint8Array;
  created: string;
  /** Instance key to who handed the file to that instance. */
  owners: Map<string, Handing>;
}

const VIAS: readonly FileVia[] = ['pick', 'save', 'capture', 'host', 'sample'];

function handingOf(from: HandedBy | undefined): Handing {
  const p = from?.person;
  const person = typeof p === 'string' ? p : isObject(p) && typeof p.id === 'string' ? p.id : null;
  if (person !== null && (person.length === 0 || person.length > 256)) fail('the person who handed the file is not valid');
  const via = from?.via ?? (person === null ? 'host' : 'pick');
  if (!VIAS.includes(via)) fail('the way the file was handed over is not known');
  return { person, via };
}

const NAME = { min: 1, max: 255, singleLine: true };

function appOfKey(key: string): AppRef {
  const [id, instance] = JSON.parse(key) as [string, string];
  return { id, instance };
}
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}(?:\s*;\s*[a-z0-9!#$&^_.+-]+=[a-z0-9!#$&^_.+-]+)*$/i;

/** Checks a file name: one name, no path. */
export function checkFileName(value: unknown, what = 'name'): string {
  const name = readString(value, what, NAME);
  if (/[/\\]/.test(name) || name === '.' || name === '..' || name.trim() === '') fail(`${what} must be a file name, not a path`);
  return name;
}

export function checkMediaType(value: unknown, what = 'mediaType'): string {
  if (typeof value !== 'string' || value.length > 255 || !MEDIA_TYPE.test(value)) fail(`${what} must be a media type such as text/plain`);
  return value.toLowerCase();
}

const EXTENSIONS: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  html: 'text/html',
  xml: 'application/xml',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  rtf: 'application/rtf',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
};

/** A media type guessed from a file name's extension, or undefined. */
export function mediaTypeOf(name: string): string | undefined {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return undefined;
  return EXTENSIONS[name.slice(dot + 1).toLowerCase()];
}

/** Whether a file of this media type is of a kind. */
export function isKind(mediaType: string, kind: FileKind): boolean {
  const t = mediaType.split(';')[0]!.trim().toLowerCase();
  switch (kind) {
    case 'any':
      return true;
    case 'image':
    case 'video':
    case 'audio':
    case 'text':
      return t.startsWith(`${kind}/`);
    case 'document':
      return ['application/pdf', 'application/msword', 'application/rtf', 'text/markdown', 'text/plain', 'text/html', 'application/vnd.oasis.opendocument.text', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'].includes(t);
    case 'spreadsheet':
      return ['text/csv', 'text/tab-separated-values', 'application/vnd.ms-excel', 'application/vnd.oasis.opendocument.spreadsheet', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(t);
  }
}

/**
 * Files held by a host. Shared by the files and media providers of one
 * host; each file remembers which app instances may read it.
 */
export class FileStore {
  private readonly ids: IdSource;
  private readonly clock: Clock;
  private readonly byId = new Map<string, StoredFile>();
  private readonly byUri = new Map<string, StoredFile>();
  readonly maxFileBytes: number;
  readonly maxFiles: number;
  readonly maxFilesPerInstance: number;
  readonly maxFilesPerPerson: number;
  readonly maxBytes: number;
  readonly maxBytesPerInstance: number;
  readonly maxBytesPerPerson: number;
  private readonly prefix: string;
  /** Files and bytes issued per instance, and per instance and person, kept up to date with `owners`. */
  private readonly perInstance = new Map<string, { files: number; bytes: number }>();
  private readonly perPerson = new Map<string, { files: number; bytes: number }>();
  private totalBytes = 0;
  private readonly listeners = new Set<(change: FileStoreChange) => void>();
  private readonly check: ((entry: FileEntry) => void) | undefined;

  constructor(options: FileStoreOptions = {}) {
    this.ids = options.insecureIdsForTests ?? secretIds();
    if (options.check !== undefined && typeof options.check !== 'function') throw new TypeError('check must be a function');
    this.check = options.check;
    this.clock = options.clock ?? new SystemClock();
    this.maxFileBytes = limitOption(options.maxFileBytes, 'maxFileBytes', 10 * 1024 * 1024);
    this.maxFiles = limitOption(options.maxFiles, 'maxFiles', 1000);
    this.maxBytes = limitOption(options.maxBytes, 'maxBytes', 256 * 1024 * 1024);
    this.maxFilesPerInstance = limitOption(options.maxFilesPerInstance, 'maxFilesPerInstance', Math.min(500, Math.max(1, this.maxFiles - 1)));
    this.maxBytesPerInstance = limitOption(options.maxBytesPerInstance, 'maxBytesPerInstance', Math.min(64 * 1024 * 1024, Math.max(1, this.maxBytes - 1)));
    this.maxFilesPerPerson = limitOption(options.maxFilesPerPerson, 'maxFilesPerPerson', 200);
    this.maxBytesPerPerson = limitOption(options.maxBytesPerPerson, 'maxBytesPerPerson', 32 * 1024 * 1024);
    // One instance can never use up the whole store.
    if (this.maxFilesPerInstance >= this.maxFiles) throw new TypeError('maxFilesPerInstance must be less than maxFiles');
    if (this.maxBytesPerInstance >= this.maxBytes) throw new TypeError('maxBytesPerInstance must be less than maxBytes');
    const prefix = options.uriPrefix ?? 'oad-file:';
    if (!/^[a-z][a-z0-9+.-]*:[A-Za-z0-9/._-]*$/.test(prefix) || /^(?:https?|javascript|data|blob|file):/i.test(prefix)) {
      throw new TypeError('uriPrefix must be a scheme of its own, such as oad-file:');
    }
    this.prefix = prefix;
  }

  /**
   * Whether a value is a `uri` this store issued to the app instance in
   * `ctx`, as the runtime's `HostConfig.isHostReference` asks: a reference
   * is good only for the instance it was issued to. Without an app to
   * answer for, nothing is.
   */
  readonly isHostReference = (value: string, ctx?: { app?: AppRef }): boolean => {
    if (typeof value !== 'string' || !isObject(ctx) || !isObject(ctx.app)) return false;
    const f = this.byUri.get(value);
    return f !== undefined && f.owners.has(instanceKey(ctx.app));
  };

  /**
   * The check of file references an agent passes in action input, as the
   * runtime's `HostConfig.fileRefs.accepts` asks, so a host may give the
   * store itself as that policy. A reference is good for one instance: it is
   * accepted only when its `uri` is one this store issued to `app`, the
   * instance the call is made on, and an `id` given with it is the one
   * issued with that `uri`. A reference issued to another instance is
   * refused, and so is every reference when no instance is named. Who acts
   * is not consulted: within its instance a reference is good for every
   * person of it.
   */
  readonly accepts = (ref: { uri: string; id?: string }, _principal: Principal, app: AppRef): boolean => {
    if (!isObject(ref) || typeof ref.uri !== 'string' || !isObject(app) || typeof app.id !== 'string' || typeof app.instance !== 'string') return false;
    const f = this.byUri.get(ref.uri);
    if (f === undefined || !f.owners.has(instanceKey(app))) return false;
    return ref.id === undefined || ref.id === f.id;
  };

  /**
   * The bytes and media type behind an issued `uri`, so a renderer can show
   * a file: only a file issued to the instance `app` it draws resolves.
   */
  resolve(uri: string, app: AppRef): { bytes: Uint8Array; mediaType: string; name: string } | undefined {
    const f = typeof uri === 'string' ? this.byUri.get(uri) : undefined;
    if (f === undefined || !isObject(app) || typeof app.id !== 'string' || typeof app.instance !== 'string') return undefined;
    if (!f.owners.has(instanceKey(app))) return undefined;
    return { bytes: f.bytes.slice(), mediaType: f.mediaType, name: f.name };
  }

  private personKey(instance: string, person: string): string {
    return JSON.stringify([instance, person]);
  }

  private count(instance: string, h: Handing, sign: 1 | -1, bytes: number): void {
    const bump = (m: Map<string, { files: number; bytes: number }>, k: string): void => {
      const u = m.get(k) ?? { files: 0, bytes: 0 };
      u.files += sign;
      u.bytes += sign * bytes;
      if (u.files <= 0) m.delete(k);
      else m.set(k, u);
    };
    bump(this.perInstance, instance);
    if (h.person !== null) bump(this.perPerson, this.personKey(instance, h.person));
  }

  /** Fails when an instance, or a person within it, may be issued no more files, or none of this size. */
  private checkRoom(instance: string, h: Handing, bytes: number): void {
    const i = this.perInstance.get(instance) ?? { files: 0, bytes: 0 };
    if (i.files >= this.maxFilesPerInstance) fail(`this app already holds the most files allowed (${this.maxFilesPerInstance})`);
    if (i.bytes + bytes > this.maxBytesPerInstance) fail(`this app's files would take more than the ${this.maxBytesPerInstance} bytes allowed`);
    if (h.person === null) return;
    const p = this.perPerson.get(this.personKey(instance, h.person)) ?? { files: 0, bytes: 0 };
    if (p.files >= this.maxFilesPerPerson) fail(`you have already given this app the most files allowed (${this.maxFilesPerPerson})`);
    if (p.bytes + bytes > this.maxBytesPerPerson) fail(`the files you have given this app would take more than the ${this.maxBytesPerPerson} bytes allowed`);
  }

  /** Asks the host's check, when there is one, turning its refusal into the store's own. */
  private askCheck(instance: string, h: Handing, size: number): void {
    if (this.check === undefined) return;
    try {
      this.check({ size, app: appOfKey(instance), person: h.person, via: h.via });
    } catch (e) {
      const message = e instanceof Error && typeof e.message === 'string' && e.message.length > 0 ? e.message : 'the host refused the file';
      fail(message);
    }
  }

  /**
   * Adds a file for an app instance and returns its reference. `from` says
   * who handed it to the instance and how; without it, the host did. The
   * host's `check`, when there is one, is asked last, once the store's own
   * limits allow the file.
   */
  add(content: FileContent, owner: AppRef, from?: HandedBy): FileRef {
    const handing = handingOf(from);
    if (!isObject(content)) fail('the file is not usable');
    const name = checkFileName(content.name);
    const mediaType = checkMediaType(content.mediaType);
    const raw = content.bytes;
    const bytes = typeof raw === 'string' ? new TextEncoder().encode(raw) : raw instanceof Uint8Array ? raw.slice() : undefined;
    if (bytes === undefined) fail('the file has no content');
    if (bytes.byteLength > this.maxFileBytes) fail(`the file is larger than ${this.maxFileBytes} bytes`);
    if (this.byId.size >= this.maxFiles || this.totalBytes + bytes.byteLength > this.maxBytes) fail('the file store is full');
    const key = instanceKey(owner);
    this.checkRoom(key, handing, bytes.byteLength);
    this.askCheck(key, handing, bytes.byteLength);
    const id = nextId(this.ids);
    const uri = `${this.prefix}${nextId(this.ids)}`;
    if (this.byId.has(id) || this.byUri.has(uri)) fail('the host could not issue an identifier');
    const f: StoredFile = { id, uri, name, mediaType, bytes, created: isoFromMs(clockMs(this.clock)), owners: new Map([[key, handing]]) };
    this.count(key, handing, 1, bytes.byteLength);
    this.totalBytes += bytes.byteLength;
    this.byId.set(id, f);
    this.byUri.set(uri, f);
    this.emit({ kind: 'added', id });
    return this.refOf(f);
  }

  /**
   * Lets another app instance read a file, as when a person hands it over
   * through the host. `from` says who handed it; without it, the host did.
   * Fails when that instance or person may be issued no more files.
   */
  give(id: string, to: AppRef, from?: HandedBy): boolean {
    const f = this.byId.get(id);
    if (f === undefined) return false;
    const key = instanceKey(to);
    if (!f.owners.has(key)) {
      const handing = handingOf(from);
      this.checkRoom(key, handing, f.bytes.byteLength);
      this.askCheck(key, handing, f.bytes.byteLength);
      f.owners.set(key, handing);
      this.count(key, handing, 1, f.bytes.byteLength);
      this.emit({ kind: 'given', id });
    }
    return true;
  }

  /** Who handed a file to each instance that may read it. */
  handings(id: string): FileHanding[] {
    const f = typeof id === 'string' ? this.byId.get(id) : undefined;
    if (f === undefined) return [];
    return [...f.owners].map(([k, h]) => ({ app: appOfKey(k), person: h.person, via: h.via }));
  }

  /** Removes a file. */
  delete(id: string): boolean {
    const f = this.byId.get(id);
    if (f === undefined) return false;
    for (const [k, h] of f.owners) this.count(k, h, -1, f.bytes.byteLength);
    this.totalBytes -= f.bytes.byteLength;
    this.byId.delete(id);
    this.byUri.delete(f.uri);
    this.emit({ kind: 'deleted', id });
    return true;
  }

  /**
   * Calls `listener` after a file is added, given to another instance or
   * deleted, so a host can keep the store somewhere that survives a restart.
   * Restoring a file is not a change. Returns a function that stops.
   */
  onChange(listener: (change: FileStoreChange) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Everything the store holds about one file, for a host to keep. */
  exportFile(id: string): StoredFileRecord | undefined {
    const f = typeof id === 'string' ? this.byId.get(id) : undefined;
    if (f === undefined) return undefined;
    return {
      id: f.id,
      uri: f.uri,
      name: f.name,
      mediaType: f.mediaType,
      created: f.created,
      owners: [...f.owners.keys()].map(appOfKey),
      handed: [...f.owners].map(([k, h]) => ({ app: appOfKey(k), person: h.person, via: h.via })),
      bytes: f.bytes.slice(),
    };
  }

  /**
   * Puts back a file a host kept, with its own id, uri and owners. The
   * record is checked as strictly as a new file, its `uri` must be one this
   * store could have issued, and an id or uri already held is refused.
   * Raises no change.
   */
  restore(record: StoredFileRecord): FileRef {
    if (!isObject(record)) fail('the kept file is not usable');
    const id = record.id;
    const uri = record.uri;
    if (typeof id !== 'string' || !/^[A-Za-z0-9._~-]{1,200}$/.test(id)) fail('the kept file has no usable id');
    if (typeof uri !== 'string' || !uri.startsWith(this.prefix) || uri.length === this.prefix.length || uri.length > 400 || !/^[A-Za-z0-9._~-]+$/.test(uri.slice(this.prefix.length))) {
      fail('the kept file has no usable uri');
    }
    const name = checkFileName(record.name);
    const mediaType = checkMediaType(record.mediaType);
    if (!(record.bytes instanceof Uint8Array)) fail('the kept file has no content');
    if (record.bytes.byteLength > this.maxFileBytes) fail(`the file is larger than ${this.maxFileBytes} bytes`);
    if (typeof record.created !== 'string' || !Number.isFinite(Date.parse(record.created))) fail('the kept file has no creation time');
    if (!Array.isArray(record.owners) || record.owners.length === 0 || record.owners.length > 1000) fail('the kept file has no owners');
    const owners = new Map<string, Handing>();
    for (const o of record.owners) {
      if (!isObject(o) || typeof o.id !== 'string' || typeof o.instance !== 'string') fail('the kept file names an owner that is not an app instance');
      owners.set(instanceKey({ id: o.id, instance: o.instance }), { person: null, via: 'host' });
    }
    if (record.handed !== undefined) {
      if (!Array.isArray(record.handed) || record.handed.length > 1000) fail('the kept file says who handed it in a form that is not usable');
      for (const h of record.handed) {
        if (!isObject(h) || !isObject(h.app) || typeof h.app.id !== 'string' || typeof h.app.instance !== 'string') fail('the kept file says who handed it in a form that is not usable');
        const k = instanceKey({ id: h.app.id, instance: h.app.instance });
        if (!owners.has(k)) fail('the kept file says who handed it to an instance that is not an owner');
        if (h.person !== null && typeof h.person !== 'string') fail('the kept file says who handed it in a form that is not usable');
        owners.set(k, handingOf({ person: h.person, via: h.via }));
      }
    }
    if (this.byId.has(id) || this.byUri.has(uri)) fail('the store already holds that file');
    if (this.byId.size >= this.maxFiles || this.totalBytes + record.bytes.byteLength > this.maxBytes) fail('the file store is full');
    const f: StoredFile = { id, uri, name, mediaType, bytes: record.bytes.slice(), created: record.created, owners };
    for (const [k, h] of owners) this.count(k, h, 1, f.bytes.byteLength);
    this.totalBytes += f.bytes.byteLength;
    this.byId.set(id, f);
    this.byUri.set(uri, f);
    return this.refOf(f);
  }

  /** The reference behind an issued `uri`, when that app instance was given the file. */
  refForUri(uri: string, app: AppRef): FileRef | undefined {
    const f = typeof uri === 'string' ? this.byUri.get(uri) : undefined;
    if (f === undefined || !f.owners.has(instanceKey(app))) return undefined;
    return this.refOf(f);
  }

  private emit(change: FileStoreChange): void {
    for (const l of [...this.listeners]) {
      try {
        l({ ...change });
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  /** Every file, for a host's own view. */
  list(): (FileRef & { created: string })[] {
    return [...this.byId.values()].map((f) => ({ ...this.refOf(f), created: f.created }));
  }

  /**
   * The stored file behind a reference an app presented, if that app
   * instance was given it. The reference's `uri`, when present, must match.
   * A reference the instance was not given reads as no file at all, so an
   * app cannot learn whether another app's file exists.
   */
  lookup(ref: unknown, app: AppRef): { name: string; mediaType: string; bytes: Uint8Array } | undefined {
    if (!isObject(ref) || typeof ref['id'] !== 'string') return undefined;
    const f = this.byId.get(ref['id']);
    if (f === undefined || !f.owners.has(instanceKey(app))) return undefined;
    // A reference is presented whole: its uri must be there and be the one issued with its id.
    if (ref['uri'] !== f.uri) return undefined;
    return { name: f.name, mediaType: f.mediaType, bytes: f.bytes };
  }

  /** Whether an app instance may use a reference. */
  owns(ref: unknown, app: AppRef): boolean {
    return this.lookup(ref, app) !== undefined;
  }

  /** The store's own reference for one an app presented, if that instance was given the file. */
  refFor(ref: unknown, app: AppRef): FileRef | undefined {
    if (this.lookup(ref, app) === undefined) return undefined;
    const f = this.byId.get((ref as { id: string }).id);
    return f === undefined ? undefined : this.refOf(f);
  }

  private refOf(f: StoredFile): FileRef {
    return { id: f.id, name: f.name, mediaType: f.mediaType, size: f.bytes.byteLength, uri: f.uri };
  }
}

export interface FilesOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "Files kept by this host". */
  name?: string;
  /** The store files live in. Default: a store of the provider's own. */
  store?: FileStore;
  clock?: Clock;
  /**
   * The host's interface in which the person picks and saves files. Without
   * it, `pick` and `save` fail with `capability.unavailable`.
   */
  interactions?: InteractionHost;
  /** The name of an app, shown when the person is asked. */
  appName?: (app: AppRef) => string | undefined;
  /** Prefix CSV cells that a spreadsheet would run as formulas with `'` when saving records. Default true. */
  guardFormulas?: boolean;
}

export interface FilesProvider extends CapabilityProvider {
  readonly store: FileStore;
}

const AS = ['text', 'json', 'records', 'base64'] as const;
type As = (typeof AS)[number];

function readAccept(value: unknown): FileKind[] {
  if (value === undefined) return ['any'];
  if (!Array.isArray(value) || value.length === 0 || value.length > FILE_KINDS.length) fail('accept must be a list of file kinds');
  const out: FileKind[] = [];
  for (const k of value) {
    const kind = readEnum(k, 'every entry of accept', FILE_KINDS);
    if (!out.includes(kind)) out.push(kind);
  }
  return out;
}

/** Decodes stored bytes in the form the contract's `as` asks for. */
export function decodeAs(file: { name: string; mediaType: string; bytes: Uint8Array }, as: As): unknown {
  if (as === 'base64') return encodeBase64(file.bytes);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes);
  } catch {
    return fail('the file is not text');
  }
  if (as === 'text') return text;
  if (as === 'json') {
    try {
      return plainJson(JSON.parse(text), 'the file');
    } catch {
      return fail('the file is not valid JSON');
    }
  }
  const type = file.mediaType.split(';')[0]!.trim();
  const byName = mediaTypeOf(file.name);
  if (type === 'text/tab-separated-values' || byName === 'text/tab-separated-values') return parseRecords(text, '\t');
  if (type === 'text/csv' || byName === 'text/csv' || type === 'text/plain') return parseRecords(text, ',');
  return fail('this host reads records only from CSV or tab-separated files');
}

/**
 * Encodes content given with `as` into bytes and a default media type.
 * Records are written as tab-separated text when the name ends in `.tsv` or
 * the media type given is tab-separated, and as CSV otherwise.
 */
export function encodeAs(content: unknown, as: As, name: string, guard: boolean, mediaType?: string): { bytes: Uint8Array; mediaType: string } {
  const enc = new TextEncoder();
  if (as === 'text') {
    if (typeof content !== 'string') fail('with as text, content must be text');
    return { bytes: enc.encode(content), mediaType: mediaTypeOf(name) ?? 'text/plain' };
  }
  if (as === 'json') {
    const v = plainJson(content === undefined ? null : content, 'content');
    return { bytes: enc.encode(JSON.stringify(v, null, 2)), mediaType: 'application/json' };
  }
  if (as === 'records') {
    const tabs = mediaTypeOf(name) === 'text/tab-separated-values' || mediaType?.split(';')[0]?.trim().toLowerCase() === 'text/tab-separated-values';
    return { bytes: enc.encode(formatRecords(plainJson(content, 'content'), guard, tabs ? '\t' : ',')), mediaType: tabs ? 'text/tab-separated-values' : 'text/csv' };
  }
  if (typeof content !== 'string') fail('with as base64, content must be base64 text');
  return { bytes: decodeBase64(content), mediaType: mediaTypeOf(name) ?? 'application/octet-stream' };
}

export function filesProvider(options: FilesOptions = {}): FilesProvider {
  const store = options.store ?? new FileStore(options.clock === undefined ? {} : { clock: options.clock });
  const guard = options.guardFormulas !== false;
  const interactions = options.interactions;

  return {
    id: options.id ?? 'org.openappdefinition.providers.files',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.files),
    contract: `${CORE_CATALOG}:files`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    store,
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias, part } = readConnect(ctx);
      const appName = nameOf(options.appName, app);
      const at = { app, alias, part, ...(appName === undefined ? {} : { appName }) };
      const conn = new Connection();
      return guarded({
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          const person = readPerson(callCtx);
          if (operation === 'pick') {
            const v = readInput(input, 'pick', ['accept', 'multiple']);
            const accept = readAccept(v['accept']);
            const multiple = readBoolean(v['multiple'], 'multiple', false);
            const result = await askPerson(interactions, { kind: 'pickFiles', accept: [...accept], multiple }, at, principal, person, signal);
            conn.check();
            if (!result.done || result.files === undefined) return [];
            // Whatever the host returned, only files of an accepted kind, and one unless several were asked for, reach the app.
            const usable = result.files.filter((f) => isObject(f) && typeof f.mediaType === 'string' && accept.some((k) => isKind(f.mediaType, k)));
            // All or nothing: when one file is refused, the ones added before it are removed again.
            const added: FileRef[] = [];
            try {
              for (const f of multiple ? usable : usable.slice(0, 1)) added.push(store.add(f, app, { person, via: 'pick' }));
            } catch (e) {
              for (const r of added) store.delete(r.id);
              throw e;
            }
            return added;
          }
          if (operation === 'read') {
            const v = readInput(input, 'read', ['file', 'as']);
            const as = readEnum(v['as'], 'as', AS, 'text');
            const file = store.lookup(v['file'], app);
            if (file === undefined) fail('that file is not available to this app');
            return decodeAs(file, as);
          }
          if (operation === 'save') {
            const v = readInput(input, 'save', ['name', 'content', 'as', 'mediaType']);
            const suggested = checkFileName(v['name']);
            const as = readEnum(v['as'], 'as', AS, 'text');
            const given = v['mediaType'] === undefined ? undefined : checkMediaType(v['mediaType']);
            const encoded = encodeAs(v['content'], as, suggested, guard, given);
            const mediaType = given ?? encoded.mediaType;
            if (encoded.bytes.byteLength > store.maxFileBytes) fail(`the file is larger than ${store.maxFileBytes} bytes`);
            // The host gets its own copy of the content, for the person's save interface.
            const result = await askPerson(interactions, { kind: 'saveFile', name: suggested, mediaType, size: encoded.bytes.byteLength, bytes: encoded.bytes.slice() }, at, principal, person, signal);
            conn.check();
            if (!result.done) return null;
            const name = result.name === undefined ? suggested : checkFileName(result.name);
            return store.add({ name, mediaType, bytes: encoded.bytes }, app, { person, via: 'save' });
          }
          return fail(`files has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
        },
        dispose: () => conn.dispose(),
      });
    },
  };
}

/** An app's name from a host's lookup, or undefined when it has none or the lookup fails. */
export function nameOf(lookup: ((app: AppRef) => string | undefined) | undefined, app: AppRef): string | undefined {
  if (lookup === undefined) return undefined;
  try {
    const n = lookup({ ...app });
    return typeof n === 'string' && n.length > 0 && n.length <= 200 ? n : undefined;
  } catch {
    return undefined;
  }
}
