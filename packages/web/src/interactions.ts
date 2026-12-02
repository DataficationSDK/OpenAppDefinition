/**
 * The browser's side of interactive operations: an `InteractionHost` (see
 * "Interactive operations" in the providers package) that has the person
 * carry out each request in the host layer, by their own act. Picking files
 * opens the system file chooser, a capture opens the browser's camera or
 * recorder through the same chooser, sharing opens the system share sheet
 * where the browser has one (a host dialog otherwise), and saving a file or
 * a contract's own operation asks for a press. Every request says in plain
 * words which app asked, and which agent started the work when one did.
 *
 * Nothing completes by itself: each request waits for the person's press,
 * the completing button ignores activation for its first half second, and
 * closing the dialog, Escape, an aborted signal or disposing the root
 * declines (`{ done: false }`). A host whose runtime is on a server runs the
 * same function for a request that arrives over its own channel.
 */
import type { FileKind, InteractionHost, InteractionRequest, InteractionResult } from '@openappdefinition/providers';
import type { FileContent } from '@openappdefinition/providers';
import { clean, displayText, elements, exactString, safeUrl, uniqueId } from './dom.ts';
import type { Elements } from './dom.ts';
import { ACTIVATION_DELAY_MS } from './root.ts';
import type { DialogControl, HostRoot } from './root.ts';
import { valueNode } from './confirm.ts';
import { iconElement } from './controls/icons.ts';
import { claimBlock, idText } from './approver.ts';
import { quotedName, sizeWords } from './words.ts';

export interface InteractionOptions {
  /** The app's name when a request does not carry one. */
  appName?: string;
  /** How long after a dialog appears its completing button ignores activation. Default 500 ms. */
  activationDelayMs?: number;
  /** Most files taken from one pick. Default 20. */
  maxFiles?: number;
  /** Largest file read, in bytes. Larger files are left out. Default 25 MiB. */
  maxFileBytes?: number;
  /** The system share sheet, when the page has one. Default `navigator.share`. */
  share?: ((data: { title?: string; text?: string; url?: string }) => Promise<void>) | null;
  /** Writes text to the clipboard for the share dialog's fallback. Default `navigator.clipboard.writeText`. */
  copy?: ((text: string) => Promise<void>) | null;
  /**
   * Hands a file to the browser's own way of saving it, under the name the
   * person confirmed. Default: a download of exactly these bytes through an
   * object address that is released straight after.
   */
  save?: (file: SavedFile) => void | Promise<void>;
}

/** What a save hands to the browser: exactly the bytes the app offered, under the name the person confirmed. */
export interface SavedFile {
  name: string;
  mediaType: string;
  bytes: Uint8Array;
}

/** A plain media type, or none: anything else is not passed on to the browser. */
function mediaTypeOf(value: unknown): string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i.test(value) ? value : 'application/octet-stream';
}

/**
 * The browser's own way of saving a file: a download of the bytes, through
 * an object address released as soon as the download has started. Nothing
 * is kept, recorded or sent anywhere else.
 */
function browserSave(root: HostRoot, e: Elements): (file: SavedFile) => void {
  return (file) => {
    const win = root.document.defaultView as (Window & typeof globalThis) | null;
    const urls = win?.URL;
    const BlobOf = win?.Blob;
    if (urls === undefined || typeof urls.createObjectURL !== 'function' || BlobOf === undefined) throw new Error('This browser cannot save files.');
    const address = urls.createObjectURL(new BlobOf([file.bytes as BlobPart], { type: file.mediaType }));
    const release = (): void => {
      try {
        urls.revokeObjectURL(address);
      } catch {
        // Released already.
      }
    };
    try {
      const href = safeUrl(address, ['blob']);
      if (href === undefined) throw new Error('This browser cannot save files.');
      const link = e.h('a', { href, attrs: { download: file.name, hidden: true } }) as HTMLAnchorElement;
      root.layer.append(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
    } catch (err) {
      release();
      throw err;
    }
    // The download has its own hold on the content once it started; the address is released after this turn.
    win!.setTimeout(release, 0);
  };
}

const ACCEPT: Record<string, string> = {
  image: 'image/*',
  video: 'video/*',
  audio: 'audio/*',
  text: 'text/*',
  document: '.pdf,.doc,.docx,.odt,.rtf,.txt,.md,application/pdf',
  spreadsheet: '.csv,.xls,.xlsx,.ods,text/csv',
};

const KIND_WORDS: Record<string, string> = {
  image: 'images',
  video: 'videos',
  audio: 'recordings',
  text: 'text files',
  document: 'documents',
  spreadsheet: 'spreadsheets',
};

function acceptOf(kinds: readonly FileKind[]): string | null {
  if (kinds.length === 0 || kinds.includes('any')) return null;
  return kinds.map((k) => ACCEPT[k]).filter((x): x is string => x !== undefined).join(',') || null;
}

function kindsWords(kinds: readonly FileKind[]): string {
  if (kinds.length === 0 || kinds.includes('any')) return 'Any kind of file.';
  const words = kinds.map((k) => KIND_WORDS[k]).filter((x): x is string => x !== undefined);
  if (words.length === 0) return 'Any kind of file.';
  const list = words.length === 1 ? words[0]! : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;
  return `Only ${list}.`;
}

function navigatorOf(root: HostRoot): (Navigator & { share?: (d: unknown) => Promise<void> }) | undefined {
  return (root.document.defaultView?.navigator ?? undefined) as (Navigator & { share?: (d: unknown) => Promise<void> }) | undefined;
}

/** Reads chosen files, leaving out what is too large, up to `max` of them. */
async function readFiles(files: readonly File[], max: number, maxBytes: number): Promise<FileContent[]> {
  const out: FileContent[] = [];
  for (const file of files.slice(0, max)) {
    if (typeof file.size === 'number' && file.size > maxBytes) continue;
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes.byteLength > maxBytes) continue;
    const name = clean(file.name, 200).replace(/[\\/:*?"<>|]/g, '_').trim() || 'file';
    out.push({ name, mediaType: typeof file.type === 'string' && file.type !== '' ? file.type : 'application/octet-stream', bytes });
  }
  return out;
}

/** One step the person takes in a host dialog: what it says, and what its completing press does. */
export interface StepFrame<T> {
  heading: string;
  lead: string;
  body: (Node | null)[];
  /** The completing button's label. */
  act: string;
  /**
   * What the completing press does, called within the press itself so that
   * what the browser allows only from a person's press is allowed; resolves
   * with the result, or `undefined` to keep the dialog open.
   */
  complete: () => Promise<T | undefined> | T | undefined;
}

type Frame = StepFrame<InteractionResult>;

export interface StepOptions<T> {
  /** What closing the dialog, Escape, Cancel or an aborted signal gives. */
  declined: T;
  signal?: AbortSignal | null;
  /** How long after the dialog appears its completing button ignores activation. Default 500 ms. */
  activationDelayMs?: number;
  /** A line under the lead, such as which agent started the work. */
  note?: Node | null;
  /** Builds the step; undefined when there is nothing to ask, which declines. */
  frame: (control: DialogControl<T>) => StepFrame<T> | undefined;
}

/**
 * Asks the person to take one step in a host dialog: the host's mark and
 * line, a heading and a lead, what the step shows, and Cancel beside the
 * completing button. Nothing completes by itself; see the module's comment.
 */
export function askStep<T>(root: HostRoot, options: StepOptions<T>): Promise<T> {
  const declined = options.declined;
  if (root.disposed) return Promise.resolve(declined);
  const signal = options.signal;
  const usable = signal !== undefined && signal !== null && typeof signal.addEventListener === 'function';
  if (usable && signal.aborted) return Promise.resolve(declined);
  const delay = options.activationDelayMs ?? ACTIVATION_DELAY_MS;
  const e = elements(root.document);
  const { h } = e;
  try {
    const handle = root.openDialog<T>({
      dismissValue: declined,
      build: (control) => {
        const f = options.frame(control);
        if (f === undefined) throw new Error('not a step this host knows');
        const titleId = uniqueId('oad-ask-title');
        const leadId = uniqueId('oad-ask-lead');
        const heading = h('h2', { class: 'oad-h2', attrs: { id: titleId, tabindex: -1 } }, displayText(f.heading, 200).text);
        const cancel = h('button', { class: 'oad-btn', attrs: { type: 'button', 'data-action': 'decline' }, on: { click: () => control.done(declined) } }, 'Cancel');
        let busy = false;
        const go = (): void => {
          if (busy || control.shownFor() < delay || (usable && signal.aborted)) return;
          busy = true;
          let started: Promise<T | undefined>;
          try {
            started = Promise.resolve(f.complete());
          } catch (err) {
            started = Promise.reject(err);
          }
          started.then(
            (r) => {
              busy = false;
              if (r !== undefined) control.done(r);
            },
            () => {
              busy = false;
            },
          );
        };
        const act = h('button', { class: 'oad-btn oad-btn--primary', attrs: { type: 'button', 'data-action': 'approve' }, on: { click: go } }, f.act);
        const content = e.fragment(
          h('div', { class: 'oad-dialog-head' }, h('div', { class: 'oad-grow oad-stack oad-stack--small' }, hostLine(e), heading)),
          h('div', { class: 'oad-dialog-body oad-stack' }, h('p', { attrs: { id: leadId } }, f.lead), options.note ?? null, ...f.body),
          h('div', { class: 'oad-dialog-foot' }, cancel, act),
        );
        return { content, labelledBy: titleId, describedBy: leadId, initialFocus: heading };
      },
    });
    const onAbort = (): void => handle.dismiss();
    if (usable) signal.addEventListener('abort', onAbort, { once: true });
    return handle.result.then(
      (r) => {
        if (usable) signal.removeEventListener('abort', onAbort);
        return usable && signal.aborted ? declined : r;
      },
      () => declined,
    );
  } catch {
    return Promise.resolve(declined);
  }
}

/** The longest title, text and link shown for sharing; what is shared is what is shown. */
const SHARE_TITLE = 300;
const SHARE_TEXT = 1200;
const SHARE_URL = 300;

/** A file name as shown and as saved: cleaned, one line, without the characters a file name cannot hold. */
function fileName(value: string): string {
  return clean(value, 200).replace(/[\\/:*?"<>|]/g, '_').trim();
}

/** Creates the browser's interaction host, drawing each request in the host layer of `root`. */
export function createInteractionHost(root: HostRoot, options: InteractionOptions = {}): InteractionHost {
  const delay = options.activationDelayMs ?? ACTIVATION_DELAY_MS;
  const maxFiles = Math.max(1, Math.min(100, Math.trunc(options.maxFiles ?? 20)));
  const maxBytes = Math.max(1, options.maxFileBytes ?? 25 * 1024 * 1024);
  const save = options.save ?? browserSave(root, elements(root.document));

  const ask = (request: InteractionRequest): Promise<InteractionResult> => {
    if (root.disposed) return Promise.resolve({ done: false });
    const signal = request?.signal;
    const usable = signal !== undefined && signal !== null && typeof signal.addEventListener === 'function';
    if (usable && signal.aborted) return Promise.resolve({ done: false });
    const e = elements(root.document);
    const { h } = e;
    const interaction = request?.interaction;
    const name = quotedName(typeof request?.app?.name === 'string' ? request.app.name : options.appName);
    const agent = request?.agent !== null && typeof request?.agent === 'object' && typeof request.agent.id === 'string' ? request.agent : undefined;
    const agentLine = agent === undefined ? null : h('p', { class: 'oad-small oad-muted' }, `An agent acting for you started this: ${exactString(typeof agent.name === 'string' && agent.name !== '' ? agent.name : agent.id, 80)}.`);

    const frame = (control: DialogControl<InteractionResult>): Frame | undefined => {
      if (interaction === null || typeof interaction !== 'object') return undefined;
      switch (interaction.kind) {
        case 'pickFiles': {
          const kinds = Array.isArray(interaction.accept) ? interaction.accept : [];
          const multiple = interaction.multiple === true;
          const picker = h('input', { attrs: { type: 'file', hidden: true, tabindex: -1, 'aria-hidden': 'true', accept: acceptOf(kinds), multiple } }) as HTMLInputElement;
          picker.addEventListener('change', () => {
            const chosen = Array.from(picker.files ?? []);
            if (chosen.length === 0) return;
            void readFiles(multiple ? chosen : chosen.slice(0, 1), maxFiles, maxBytes).then((files) => {
              if (files.length > 0) control.done({ done: true, files });
            });
          });
          return {
            heading: `${name} asks you to choose ${multiple ? 'files' : 'a file'}`,
            lead: `Only what you choose is given to the app. ${kindsWords(kinds)}`,
            body: [picker],
            act: multiple ? 'Choose files…' : 'Choose a file…',
            complete: () => {
              picker.value = '';
              picker.click();
              return undefined;
            },
          };
        }
        case 'capturePhoto':
        case 'captureAudio': {
          const photo = interaction.kind === 'capturePhoto';
          const facing = photo && interaction.facing === 'front' ? 'user' : 'environment';
          const picker = h('input', { attrs: { type: 'file', hidden: true, tabindex: -1, 'aria-hidden': 'true', accept: photo ? 'image/*' : 'audio/*', capture: photo ? facing : 'user' } }) as HTMLInputElement;
          picker.addEventListener('change', () => {
            const chosen = Array.from(picker.files ?? []);
            if (chosen.length === 0) return;
            void readFiles(chosen.slice(0, 1), 1, maxBytes).then((files) => {
              const file = files[0];
              if (file !== undefined && file.mediaType.startsWith(photo ? 'image/' : 'audio/')) control.done({ done: true, file });
            });
          });
          return {
            heading: photo ? `${name} asks you to take a photo` : `${name} asks you to record sound`,
            lead: photo ? 'The camera opens when you press the button. Only the photo you take is given to the app.' : 'The recorder opens when you press the button. Only the recording you make is given to the app.',
            body: [picker],
            act: photo ? 'Take a photo…' : 'Record…',
            complete: () => {
              picker.value = '';
              picker.click();
              return undefined;
            },
          };
        }
        case 'saveFile': {
          // The content is exactly what the app offered; without it, or beyond the bound, there is nothing to save.
          const bytes = interaction.bytes;
          if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxBytes) return undefined;
          const mediaType = mediaTypeOf(interaction.mediaType);
          const fieldId = uniqueId('oad-save-name');
          // One cleaning for the name shown and the name saved, so what is saved is exactly what the person saw.
          const raw = typeof interaction.name === 'string' ? interaction.name : '';
          const suggested = fileName(raw) || 'file';
          const field = h('input', { class: 'oad-input', attrs: { id: fieldId, type: 'text', autocomplete: 'off', spellcheck: false, value: suggested } }) as HTMLInputElement;
          field.value = suggested;
          const size = sizeWords(bytes.byteLength);
          const note = h('p', { class: 'oad-small', attrs: { 'data-note': 'name', hidden: suggested === raw } }, 'The name the app suggests was changed so that it can be saved. What you see is what is saved.');
          return {
            heading: `${name} asks to save a file for you`,
            lead: size === '' ? 'Choose the name to save it under.' : `The file is ${size}. Choose the name to save it under.`,
            body: [claimBlock(e, 'The name the app suggests', suggested, 200), h('div', { class: 'oad-field' }, h('label', { class: 'oad-label', attrs: { for: fieldId } }, 'Save as'), field), note],
            act: 'Save',
            complete: async () => {
              const typed = field.value.trim();
              const chosen = fileName(typed);
              if (chosen === '') return undefined;
              if (chosen !== typed) {
                // Not saved under a name the person did not see: the field shows the name that would be saved, and they press again.
                field.value = chosen;
                note.textContent = 'Some characters cannot be in a file name and were replaced. Check the name, then press Save again.';
                note.hidden = false;
                return undefined;
              }
              try {
                await save({ name: chosen, mediaType, bytes });
              } catch {
                note.textContent = 'This browser could not save the file. Nothing was saved.';
                note.hidden = false;
                return undefined;
              }
              return { done: true, name: chosen };
            },
          };
        }
        case 'share': {
          const rawTitle = typeof interaction.title === 'string' ? interaction.title : undefined;
          const rawText = typeof interaction.text === 'string' ? interaction.text : undefined;
          const rawUrl = typeof interaction.url === 'string' ? interaction.url : undefined;
          // What is shared or copied is exactly the cleaned text shown, character for character.
          const title = rawTitle === undefined ? undefined : displayText(rawTitle, SHARE_TITLE).text;
          const text = rawText === undefined ? undefined : displayText(rawText, SHARE_TEXT).text;
          const url = rawUrl === undefined ? undefined : exactString(rawUrl, SHARE_URL);
          const changed = title !== rawTitle || text !== rawText || url !== rawUrl;
          const files = Array.isArray(interaction.files) ? interaction.files.length : 0;
          const nav = navigatorOf(root);
          const share = options.share !== undefined ? options.share : typeof nav?.share === 'function' ? (d: { title?: string; text?: string; url?: string }) => (nav.share as (x: unknown) => Promise<void>).call(nav, d) : null;
          const copy = options.copy !== undefined ? options.copy : typeof nav?.clipboard?.writeText === 'function' ? (t: string) => nav.clipboard.writeText(t) : null;
          const what = [title, text, url].filter((x): x is string => x !== undefined && x !== '');
          return {
            heading: `${name} asks to share something`,
            lead: share !== null ? 'Choose where to share it in the next step. Nothing is shared until you do.' : 'This browser has no share sheet. Copy it and paste it where you want it; nothing is shared until you do.',
            body: [
              rawTitle === undefined ? null : claimBlock(e, 'Title', rawTitle, SHARE_TITLE),
              rawText === undefined ? null : claimBlock(e, 'Text', rawText, SHARE_TEXT),
              url === undefined ? null : h('p', null, h('span', { class: 'oad-small oad-muted' }, 'Link: '), idText(e, url, SHARE_URL)),
              changed ? h('p', { class: 'oad-small', attrs: { 'data-note': 'shortened' } }, 'The app’s text was shortened here, or had characters that cannot be shown. Only what you see is shared; cancel if that is not what you want to share.') : null,
              files > 0 ? h('p', { class: 'oad-small oad-muted' }, files === 1 ? 'With one file.' : `With ${files} files.`) : null,
            ],
            act: share !== null ? 'Share…' : copy !== null ? 'Copy' : 'Done',
            complete: async () => {
              if (share !== null) {
                try {
                  await share({ ...(title === undefined ? {} : { title }), ...(text === undefined ? {} : { text }), ...(url === undefined ? {} : { url }) });
                  return { done: true };
                } catch {
                  // The share sheet was closed without sharing: the person may try again or cancel.
                  return undefined;
                }
              }
              if (copy !== null) {
                try {
                  await copy(what.join('\n'));
                } catch {
                  return undefined;
                }
              }
              return { done: true };
            },
          };
        }
        case 'operation': {
          return {
            heading: `${name} asks you to complete a step`,
            lead: 'The app uses a service that needs you to take this step yourself.',
            body: [
              h('dl', { class: 'oad-facts' }, h('dt', null, 'Service'), h('dd', null, idText(e, interaction.contract, 160)), h('dt', null, 'Step'), h('dd', null, idText(e, interaction.operation, 80))),
              h('div', { class: 'oad-stack oad-stack--small' }, h('h3', { class: 'oad-h4' }, 'With these values'), valueNode(e, interaction.input)),
            ],
            act: 'Continue',
            complete: () => ({ done: true }),
          };
        }
        default:
          return undefined;
      }
    };

    return askStep<InteractionResult>(root, { declined: { done: false }, signal, activationDelayMs: delay, note: agentLine, frame });
  };
  return { ask };
}

/** The line every host dialog starts with: the host's mark (the shield, which an app cannot draw) and that the host is asking, not the app. */
export function hostLine(e: Elements, text = 'This computer is asking, not the app'): HTMLElement {
  return e.h('span', { class: 'oad-host-mark oad-host-mark--shield' }, iconElement(e, 'shield', undefined, true) ?? '', text);
}
