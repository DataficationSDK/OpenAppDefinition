/**
 * An in-memory file store and the reference provider for
 * `org.openappdefinition.core:files`.
 *
 * Every file gets a host-issued `id` and a separate `uri`, both from the
 * injected id source, so with the default source (random UUIDs) neither can
 * be guessed. Possession of a reference is not enough to read a file: the
 * store remembers which app instances were given each file (by `pick`,
 * `save` or a media capture) and refuses every other instance, whatever
 * reference it presents.
 */
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { decodeBase64, encodeBase64, formatRecords, parseRecords } from './codec.ts';
import {
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  clockMs,
  fail,
  hostCallback,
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
  readPrincipal,
  readSignal,
  readString,
  throwIfAborted,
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
  newId?: IdSource;
  clock?: Clock;
  /** Largest file in bytes. Default 10 MiB. */
  maxFileBytes?: number;
  /** Most files kept. Default 1000. */
  maxFiles?: number;
  /** Prefix of issued `uri` values. Default `oad-file:`. */
  uriPrefix?: string;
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
  bytes: Uint8Array;
}

interface StoredFile {
  id: string;
  uri: string;
  name: string;
  mediaType: string;
  bytes: Uint8Array;
  created: string;
  owners: Set<string>;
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
  private readonly prefix: string;
  private readonly listeners = new Set<(change: FileStoreChange) => void>();

  constructor(options: FileStoreOptions = {}) {
    this.ids = options.newId ?? secretIds();
    this.clock = options.clock ?? new SystemClock();
    this.maxFileBytes = limitOption(options.maxFileBytes, 'maxFileBytes', 10 * 1024 * 1024);
    this.maxFiles = limitOption(options.maxFiles, 'maxFiles', 1000);
    const prefix = options.uriPrefix ?? 'oad-file:';
    if (!/^[a-z][a-z0-9+.-]*:[A-Za-z0-9/._-]*$/.test(prefix) || /^(?:https?|javascript|data|blob|file):/i.test(prefix)) {
      throw new TypeError('uriPrefix must be a scheme of its own, such as oad-file:');
    }
    this.prefix = prefix;
  }

  /**
   * Whether a value is a `uri` this store issued. Suitable for the
   * runtime's `HostConfig.isHostReference`.
   */
  readonly isHostReference = (value: string): boolean => typeof value === 'string' && this.byUri.has(value);

  /**
   * The bytes and media type behind an issued `uri`, so a renderer can show
   * a file. With `app`, only a file that instance was given resolves; a
   * renderer should always pass the app it is drawing.
   */
  resolve(uri: string, app?: AppRef): { bytes: Uint8Array; mediaType: string; name: string } | undefined {
    const f = typeof uri === 'string' ? this.byUri.get(uri) : undefined;
    if (f === undefined) return undefined;
    if (app !== undefined && !f.owners.has(instanceKey(app))) return undefined;
    return { bytes: f.bytes.slice(), mediaType: f.mediaType, name: f.name };
  }

  /** Adds a file for an app instance and returns its reference. */
  add(content: FileContent, owner: AppRef): FileRef {
    if (!isObject(content)) fail('the file is not usable');
    const name = checkFileName(content.name);
    const mediaType = checkMediaType(content.mediaType);
    const raw = content.bytes;
    const bytes = typeof raw === 'string' ? new TextEncoder().encode(raw) : raw instanceof Uint8Array ? raw.slice() : undefined;
    if (bytes === undefined) fail('the file has no content');
    if (bytes.byteLength > this.maxFileBytes) fail(`the file is larger than ${this.maxFileBytes} bytes`);
    if (this.byId.size >= this.maxFiles) fail('the file store is full');
    const id = nextId(this.ids);
    const uri = `${this.prefix}${nextId(this.ids)}`;
    if (this.byId.has(id) || this.byUri.has(uri)) fail('the host could not issue an identifier');
    const f: StoredFile = { id, uri, name, mediaType, bytes, created: isoFromMs(clockMs(this.clock)), owners: new Set([instanceKey(owner)]) };
    this.byId.set(id, f);
    this.byUri.set(uri, f);
    this.emit({ kind: 'added', id });
    return this.refOf(f);
  }

  /** Lets another app instance read a file, as when a person hands it over. */
  give(id: string, to: AppRef): boolean {
    const f = this.byId.get(id);
    if (f === undefined) return false;
    const key = instanceKey(to);
    if (!f.owners.has(key)) {
      f.owners.add(key);
      this.emit({ kind: 'given', id });
    }
    return true;
  }

  /** Removes a file. */
  delete(id: string): boolean {
    const f = this.byId.get(id);
    if (f === undefined) return false;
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
    return { id: f.id, uri: f.uri, name: f.name, mediaType: f.mediaType, created: f.created, owners: [...f.owners].map(appOfKey), bytes: f.bytes.slice() };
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
    const owners = new Set<string>();
    for (const o of record.owners) {
      if (!isObject(o) || typeof o.id !== 'string' || typeof o.instance !== 'string') fail('the kept file names an owner that is not an app instance');
      owners.add(instanceKey({ id: o.id, instance: o.instance }));
    }
    if (this.byId.has(id) || this.byUri.has(uri)) fail('the store already holds that file');
    if (this.byId.size >= this.maxFiles) fail('the file store is full');
    const f: StoredFile = { id, uri, name, mediaType, bytes: record.bytes.slice(), created: record.created, owners };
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
    if (ref['uri'] !== undefined && ref['uri'] !== f.uri) return undefined;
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

export interface PickRequest {
  accept: FileKind[];
  multiple: boolean;
  app: AppRef;
  alias: string;
  principal: Principal;
  signal: AbortSignal | undefined;
}

export interface SaveRequest {
  name: string;
  mediaType: string;
  size: number;
  app: AppRef;
  alias: string;
  principal: Principal;
  signal: AbortSignal | undefined;
}

export interface FilesOptions {
  id?: string;
  /** The store files live in. Default: a store of the provider's own. */
  store?: FileStore;
  newId?: IdSource;
  clock?: Clock;
  /**
   * Asks the person to choose files. Return the chosen content, or an empty
   * list or null when they cancel. Default: offers `pickable`.
   */
  pick?: (request: PickRequest) => FileContent[] | null | undefined | Promise<FileContent[] | null | undefined>;
  /** Files the default picker offers: it chooses those that match `accept`, the first only unless `multiple`. Default none. */
  pickable?: FileContent[];
  /**
   * Asks the person where to save. Return false or null when they cancel,
   * true to keep the suggested name, or `{ name }` for the name they chose.
   * Default: saves under the suggested name.
   */
  save?: (request: SaveRequest) => boolean | null | undefined | { name?: string } | Promise<boolean | null | undefined | { name?: string }>;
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

/** Encodes content given with `as` into bytes and a default media type. */
export function encodeAs(content: unknown, as: As, name: string, guard: boolean): { bytes: Uint8Array; mediaType: string } {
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
    return { bytes: enc.encode(formatRecords(plainJson(content, 'content'), guard)), mediaType: 'text/csv' };
  }
  if (typeof content !== 'string') fail('with as base64, content must be base64 text');
  return { bytes: decodeBase64(content), mediaType: mediaTypeOf(name) ?? 'application/octet-stream' };
}

export function filesProvider(options: FilesOptions = {}): FilesProvider {
  const store = options.store ?? new FileStore({ ...(options.newId === undefined ? {} : { newId: options.newId }), ...(options.clock === undefined ? {} : { clock: options.clock }) });
  const guard = options.guardFormulas !== false;
  const pickable = (options.pickable ?? []).map((f) => ({ ...f }));
  const defaultPick = (req: PickRequest): FileContent[] => {
    const matching = pickable.filter((f) => req.accept.some((k) => isKind(f.mediaType, k)));
    return req.multiple ? matching : matching.slice(0, 1);
  };

  return {
    id: options.id ?? 'org.openappdefinition.providers.files',
    contract: `${CORE_CATALOG}:files`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    store,
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias } = readConnect(ctx);
      const conn = new Connection();
      return {
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          if (operation === 'pick') {
            const v = readInput(input, 'pick', ['accept', 'multiple']);
            const accept = readAccept(v['accept']);
            const multiple = readBoolean(v['multiple'], 'multiple', false);
            const picker = options.pick ?? defaultPick;
            const chosen = await hostCallback(() => picker({ accept: [...accept], multiple, app: { ...app }, alias, principal, signal }), signal, 'the files could not be chosen');
            if (chosen === null || chosen === undefined) return [];
            if (!Array.isArray(chosen)) fail('the files could not be chosen');
            conn.check();
            // Whatever the picker returned, only files of an accepted kind, and one unless several were asked for, reach the app.
            const usable = chosen.filter((f) => isObject(f) && typeof f.mediaType === 'string' && accept.some((k) => isKind(f.mediaType, k)));
            return (multiple ? usable : usable.slice(0, 1)).map((f) => store.add(f, app));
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
            const encoded = encodeAs(v['content'], as, suggested, guard);
            const mediaType = v['mediaType'] === undefined ? encoded.mediaType : checkMediaType(v['mediaType']);
            if (encoded.bytes.byteLength > store.maxFileBytes) fail(`the file is larger than ${store.maxFileBytes} bytes`);
            let name = suggested;
            if (options.save !== undefined) {
              const saver = options.save;
              const answer = await hostCallback(() => saver({ name: suggested, mediaType, size: encoded.bytes.byteLength, app: { ...app }, alias, principal, signal }), signal, 'the file could not be saved');
              if (answer === false || answer === null || answer === undefined) return null;
              if (isObject(answer) && answer.name !== undefined) name = checkFileName(answer.name);
            }
            conn.check();
            return store.add({ name, mediaType, bytes: encoded.bytes }, app);
          }
          return fail(`files has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
        },
        dispose: () => conn.dispose(),
      };
    },
  };
}
