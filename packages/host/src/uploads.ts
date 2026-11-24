/**
 * Files a person posts through their page's upload path, from the moment
 * they arrive until something takes them.
 *
 * An upload is waiting until it is taken:
 *
 * - named in the answer to one of that person's own steps (choosing a file,
 *   a capture), which hands its content to the provider and removes the
 *   upload (see interactions.ts);
 * - offered to the runtime as a file reference in an input by that person or
 *   by an agent acting for them, which the runtime shows the host's file
 *   reference policy (`AgentFileRefs.accepts`) before the action runs;
 * - or named in what the instance keeps: a value of its stored state, or a
 *   record of the records provider.
 *
 * One person has at most `maxFiles` files and `maxBytes` bytes waiting; a
 * further upload is refused. An upload that nothing took within `timeoutMs`
 * on the host's clock is removed from the file store and from the data
 * folder. Waiting uploads do not survive a stop: the files index marks them,
 * and the next start removes them (`FileFolder.removeStale`).
 *
 * The people who are not the owner may together hold at most three quarters
 * of the instance's files and bytes in the file store, so that the owner
 * always has room; past that share a member's file is refused and the
 * owner's is not. The host gives that rule to the file store as its check
 * (`membersShare`), so it holds for every file a member causes: an upload, a
 * file chosen in a step or captured, one the app saves or produces for them,
 * and one their agent hands over.
 */
import type { FileEntry, FileRef, FileStore } from '@openappdefinition/providers';
import type { AppRef, Clock } from '@openappdefinition/runtime';
import type { FileFolder } from './files.ts';

/** Default number of uploads one person may have waiting. */
export const WAITING_UPLOADS = 8;
/** Default bytes of uploads one person may have waiting. */
export const WAITING_UPLOAD_BYTES = 16 * 1024 * 1024;
/** The part of the instance's file budget that the people other than the owner may hold together. */
export const MEMBERS_SHARE = 3 / 4;

export interface WaitingUploadsOptions {
  store: FileStore;
  folder: FileFolder;
  /** The host's clock; the time an upload may wait runs on it. */
  clock: Clock;
  /** The owner of the instance, whose uploads are not bound by the members' share. */
  owner: string;
  /** How long an upload may wait for something to take it, in ms. */
  timeoutMs: number;
  /** Uploads one person may have waiting. Default 8. */
  maxFiles?: number;
  /** Bytes of uploads one person may have waiting. Default 16 MiB. */
  maxBytes?: number;
  log(line: string): void;
}

interface Waiting {
  person: string;
  uri: string;
  bytes: number;
  timer: unknown;
}

/** An upload refused before anything was stored, with words for the person. */
export class UploadRefused extends Error {}

/** What the file store tells its check about a file about to enter an instance (the providers package's `FileEntry`). */
export type { FileEntry };

/**
 * The members' share as a check for the file store (`FileStoreOptions.check`):
 * refuses a file of `size` bytes for `app` that a person other than `owner`
 * hands over or causes when the people other than the owner would then hold
 * more than their share of the instance's files or bytes. A file of the
 * owner, or of no person, is not bound by it. Throws `UploadRefused`.
 */
export function membersShare(store: () => FileStore, owner: string): (entry: FileEntry) => void {
  return ({ size, app, person }) => {
    if (person === null || person === owner) return;
    const s = store();
    const maxFiles = Math.floor(s.maxFilesPerInstance * MEMBERS_SHARE);
    const maxBytes = Math.floor(s.maxBytesPerInstance * MEMBERS_SHARE);
    let files = 0;
    let bytes = 0;
    for (const f of s.list()) {
      const h = s.handings(f.id).find((x) => x.app.id === app.id && x.app.instance === app.instance);
      if (h === undefined || h.person === null || h.person === owner) continue;
      files++;
      bytes += f.size ?? 0;
    }
    if (files + 1 > maxFiles || bytes + size > maxBytes) {
      throw new UploadRefused('the files the people who share this app gave it take all the room it keeps for them. The owner can still add files, and room comes back as files are removed.');
    }
  };
}

/** The uploads of one instance that nothing took yet. */
export class WaitingUploads {
  readonly maxFiles: number;
  readonly maxBytes: number;
  readonly timeoutMs: number;
  private readonly store: FileStore;
  private readonly folder: FileFolder;
  private readonly clock: Clock;
  private readonly owner: string;
  private readonly log: (line: string) => void;
  private readonly waiting = new Map<string, Waiting>();

  constructor(options: WaitingUploadsOptions) {
    this.store = options.store;
    this.folder = options.folder;
    this.clock = options.clock;
    this.owner = options.owner;
    this.timeoutMs = options.timeoutMs;
    this.maxFiles = options.maxFiles ?? WAITING_UPLOADS;
    this.maxBytes = options.maxBytes ?? WAITING_UPLOAD_BYTES;
    this.log = options.log;
    // A waiting upload removed by anyone (a step that took it, among others) waits no more.
    this.store.onChange((c) => {
      if (c.kind === 'deleted') this.forget(c.id);
    });
  }

  /** How many uploads wait, for everyone or for one person. */
  count(person?: string): number {
    let n = 0;
    for (const w of this.waiting.values()) if (person === undefined || w.person === person) n++;
    return n;
  }

  /**
   * Keeps a file `person` uploaded to the instance `app`, waiting for
   * something to take it. Throws `UploadRefused` when this person has as
   * many uploads waiting as allowed; the store's own refusals pass through,
   * the members' share among them when the store was given `membersShare`
   * as its check. Nothing is stored when it throws.
   */
  add(content: { name: string; mediaType: string; bytes: Uint8Array }, app: AppRef, person: string): FileRef {
    const size = content.bytes.byteLength;
    this.check(person, size);
    const ref = this.store.add(content, app, { person, via: 'pick' });
    const id = ref.id;
    const timer = this.clock.setTimer(() => this.expire(id), this.timeoutMs);
    this.waiting.set(id, { person, uri: ref.uri ?? '', bytes: size, timer });
    this.folder.setWaiting(id, true);
    return ref;
  }

  /**
   * Refuses one more upload of at least `size` bytes by `person` when they
   * have as many uploads waiting as allowed, or it would take the bytes they
   * have waiting past what is allowed. Throws `UploadRefused`.
   */
  check(person: string, size: number): void {
    let files = 0;
    let bytes = 0;
    for (const w of this.waiting.values()) {
      if (w.person !== person) continue;
      files++;
      bytes += w.bytes;
    }
    if (files === 0 && size > this.maxBytes) throw new UploadRefused('the file is larger than the files chosen here may be together while they wait to be used.');
    if (files + 1 > this.maxFiles || bytes + size > this.maxBytes) {
      throw new UploadRefused(`files you chose earlier were not used yet (${files} waiting). Finish or cancel what you chose them for, then choose this file again; a file nothing used is let go after a while.`);
    }
  }

  /**
   * Refuses a file of `size` bytes handed over by `person` when they are not
   * the owner and the people other than the owner would then hold more than
   * their share of the instance's files or bytes (`membersShare`, the same
   * rule the store's check applies). Throws `UploadRefused`.
   */
  checkShare(person: string, app: AppRef, size: number): void {
    membersShare(() => this.store, this.owner)({ size, app, person, via: 'pick' });
  }

  /** The upload behind `id` was taken: it is kept from now on. Returns whether it was waiting. */
  take(id: string): boolean {
    const w = this.waiting.get(id);
    if (w === undefined) return false;
    this.clock.clearTimer(w.timer);
    this.waiting.delete(id);
    this.folder.setWaiting(id, false);
    return true;
  }

  /** Takes the upload of `person` that `uri` names, when one waits. */
  takeUri(uri: string, person: string): boolean {
    for (const [id, w] of this.waiting) if (w.uri === uri && w.person === person) return this.take(id);
    return false;
  }

  /** Takes every waiting upload whose uri appears in `text` (a value the instance keeps). */
  takeNamedIn(text: string): void {
    if (this.waiting.size === 0) return;
    for (const [id, w] of [...this.waiting]) if (w.uri !== '' && text.includes(w.uri)) this.take(id);
  }

  /** Whether the upload behind `id` is one `person` uploaded that still waits to be taken. */
  waitsFor(id: string, person: string): boolean {
    return this.waiting.get(id)?.person === person;
  }

  /** Removes every upload of `person` still waiting, from the file store and the data folder. Returns how many there were. */
  removeAll(person: string): number {
    let n = 0;
    for (const [id, w] of [...this.waiting]) {
      if (w.person !== person) continue;
      n++;
      this.clock.clearTimer(w.timer);
      this.waiting.delete(id);
      this.folder.setWaiting(id, false);
      this.store.delete(id);
    }
    return n;
  }

  private forget(id: string): void {
    const w = this.waiting.get(id);
    if (w === undefined) return;
    this.clock.clearTimer(w.timer);
    this.waiting.delete(id);
    this.folder.setWaiting(id, false);
  }

  private expire(id: string): void {
    if (!this.waiting.has(id)) return;
    this.waiting.delete(id);
    this.folder.setWaiting(id, false);
    if (this.store.delete(id)) this.log('a file chosen earlier was not used in time and was removed');
  }
}
