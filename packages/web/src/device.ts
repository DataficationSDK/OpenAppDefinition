/**
 * The browser's side of the capabilities that act on the person's own
 * device: its position and its clipboard. A host whose app runs elsewhere
 * asks the page; the page asks its browser and answers with what the
 * browser gave, and with nothing more.
 *
 * - `can()` says which of these the browser lets this page do: each needs a
 *   connection the browser treats as secure and the browser's own
 *   interface. A page says it as it connects; a host asks only a page that
 *   said it can.
 * - The position is measured once per question, with high accuracy only
 *   when the host asks for it, and never taken from the browser's own store
 *   of earlier positions. The browser asks the person its own question the
 *   first time; a refusal there and a browser with no position are
 *   answered as such. Only latitude, longitude and accuracy are sent.
 * - Text is copied, or read, straight away when the browser allows it.
 *   Where it refuses because the person did not press anything on the page
 *   (or the page did not have focus), a host dialog says that the app wants
 *   to copy text, with the beginning of the text, or to paste, and its
 *   `Copy` or `Paste` press does it from that press. Cancel answers that
 *   the person did not take the step.
 * - Nothing read or written is kept, logged or sent anywhere but in the
 *   answer.
 */
import { claimBlock } from './approver.ts';
import { elements, exactString } from './dom.ts';
import { askStep } from './interactions.ts';
import type { HostRoot } from './root.ts';
import { COPY_STEP_WORDS, PASTE_STEP_WORDS, quotedName } from './words.ts';

/** Which of the device's position and clipboard this page can reach. */
export interface DeviceAbilities {
  position: boolean;
  clipboardWrite: boolean;
  clipboardRead: boolean;
}

/** A question of the host to the device, as it arrives over the host's channel. */
export type DeviceQuestion = { what: 'position'; highAccuracy?: boolean } | { what: 'copy'; text: string } | { what: 'paste'; max?: number };

/** The page's answer: a position, a step done (with the text read, for a paste), or why it was not. */
export type DeviceAnswer =
  | { latitude: number; longitude: number; accuracy: number }
  | { done: true; text?: string | null }
  | { failed: 'refused' | 'none' | 'cancelled' | 'long' };

/** Who asks, for the dialog's words. */
export interface DeviceAsker {
  app?: { name?: unknown } | null;
  agent?: { id?: unknown; name?: unknown } | null;
  signal?: AbortSignal;
}

/** The browser's interfaces a device host uses; each defaults to the page's own. For tests. */
export interface DeviceOptions {
  /** The app's name when a question does not carry one. */
  appName?: string;
  /** How long after a dialog appears its completing button ignores activation. Default 500 ms. */
  activationDelayMs?: number;
  /** Whether the browser treats the page's connection as secure. Default `isSecureContext`. */
  secure?: boolean;
  geolocation?: Pick<Geolocation, 'getCurrentPosition'> | null;
  clipboard?: { writeText?: (text: string) => Promise<void>; readText?: () => Promise<string> } | null;
  /** What the browser says of a permission now, where it says: `granted`, `denied` or `prompt`. Default `navigator.permissions.query`. */
  permission?: ((name: 'clipboard-read' | 'clipboard-write') => Promise<string | undefined>) | null;
}

export interface DeviceHost {
  /** Which of the position and the clipboard the browser lets this page reach. */
  can(): DeviceAbilities;
  /** Answers one question of the host. Never rejects. */
  answer(question: unknown, asker?: DeviceAsker): Promise<DeviceAnswer>;
}

/** The longest beginning of the text to copy shown in the dialog: a line or two. */
const SHOWN_TEXT = 120;
/** The longest wait for the browser's position: the host's own call ends first. */
const POSITION_WAIT_MS = 120_000;

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Creates the page's answers to the host's questions to its device, drawing any dialog in the host layer of `root`. */
export function createDeviceHost(root: HostRoot, options: DeviceOptions = {}): DeviceHost {
  const win = root.document.defaultView as (Window & typeof globalThis) | null;
  const nav = win?.navigator as (Navigator & { permissions?: { query(d: { name: string }): Promise<{ state: string }> } }) | undefined;
  const secure = options.secure ?? win?.isSecureContext === true;
  const geolocation = options.geolocation !== undefined ? options.geolocation : (nav?.geolocation ?? null);
  const board = options.clipboard !== undefined ? options.clipboard : (nav?.clipboard ?? null);
  const writeText = typeof board?.writeText === 'function' ? (text: string) => board.writeText!.call(board, text) : undefined;
  const readText = typeof board?.readText === 'function' ? () => board.readText!.call(board) : undefined;
  const permission =
    options.permission !== undefined
      ? options.permission
      : typeof nav?.permissions?.query === 'function'
        ? async (name: string) => (await nav.permissions!.query({ name })).state
        : null;

  /** Whether the browser says it refuses this outright; a browser that cannot say is tried. */
  const denied = async (name: 'clipboard-read' | 'clipboard-write'): Promise<boolean> => {
    if (permission === null) return false;
    try {
      return (await permission(name)) === 'denied';
    } catch {
      return false;
    }
  };

  const can = (): DeviceAbilities => ({
    position: secure && geolocation !== null && typeof geolocation.getCurrentPosition === 'function',
    clipboardWrite: secure && writeText !== undefined,
    clipboardRead: secure && readText !== undefined,
  });

  const position = (highAccuracy: boolean, signal: AbortSignal | undefined): Promise<DeviceAnswer> =>
    new Promise((resolve) => {
      if (!can().position) return resolve({ failed: 'none' });
      let settled = false;
      const finish = (answer: DeviceAnswer): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(answer);
      };
      const onAbort = (): void => finish({ failed: 'none' });
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        geolocation!.getCurrentPosition(
          (p) => finish({ latitude: Number(p?.coords?.latitude), longitude: Number(p?.coords?.longitude), accuracy: Number(p?.coords?.accuracy) }),
          (err) => finish({ failed: err?.code === 1 ? 'refused' : 'none' }),
          { enableHighAccuracy: highAccuracy, maximumAge: 0, timeout: POSITION_WAIT_MS },
        );
      } catch {
        finish({ failed: 'none' });
      }
    });

  const appName = (asker: DeviceAsker | undefined): string => quotedName(isObject(asker?.app) && typeof asker.app['name'] === 'string' ? asker.app['name'] : options.appName);
  const agentNote = (asker: DeviceAsker | undefined): HTMLElement | null => {
    const agent = asker?.agent;
    if (!isObject(agent) || typeof agent['id'] !== 'string') return null;
    const who = typeof agent['name'] === 'string' && agent['name'] !== '' ? agent['name'] : agent['id'];
    return elements(root.document).h('p', { class: 'oad-small oad-muted' }, `An agent acting for you started this: ${exactString(who, 80)}.`);
  };

  const copy = async (text: string, asker: DeviceAsker | undefined): Promise<DeviceAnswer> => {
    if (writeText === undefined || !secure) return { failed: 'refused' };
    if (await denied('clipboard-write')) return { failed: 'refused' };
    try {
      await writeText(text);
      return { done: true };
    } catch {
      // Refused: most often because the person did not press anything here, or the page is not in front. A press of theirs is asked for.
    }
    const e = elements(root.document);
    return askStep<DeviceAnswer>(root, {
      declined: { failed: 'cancelled' },
      ...(asker?.signal === undefined ? {} : { signal: asker.signal }),
      ...(options.activationDelayMs === undefined ? {} : { activationDelayMs: options.activationDelayMs }),
      note: agentNote(asker),
      frame: () => ({
        heading: COPY_STEP_WORDS.heading(appName(asker)),
        lead: COPY_STEP_WORDS.lead,
        body: [claimBlock(e, COPY_STEP_WORDS.label, text, SHOWN_TEXT)],
        act: COPY_STEP_WORDS.act,
        complete: () =>
          writeText(text).then(
            (): DeviceAnswer => ({ done: true }),
            (): DeviceAnswer => ({ failed: 'refused' }),
          ),
      }),
    });
  };

  const paste = async (max: number, asker: DeviceAsker | undefined): Promise<DeviceAnswer> => {
    if (readText === undefined || !secure) return { failed: 'refused' };
    if (await denied('clipboard-read')) return { failed: 'refused' };
    const read = async (): Promise<DeviceAnswer> => {
      const text = await readText();
      if (typeof text !== 'string' || text === '') return { done: true, text: null };
      // Too long for the app: refused here, and the text goes nowhere.
      if (text.length > max) return { failed: 'long' };
      return { done: true, text };
    };
    try {
      return await read();
    } catch {
      // Refused: a press of the person's is asked for.
    }
    return askStep<DeviceAnswer>(root, {
      declined: { failed: 'cancelled' },
      ...(asker?.signal === undefined ? {} : { signal: asker.signal }),
      ...(options.activationDelayMs === undefined ? {} : { activationDelayMs: options.activationDelayMs }),
      note: agentNote(asker),
      frame: () => ({
        heading: PASTE_STEP_WORDS.heading(appName(asker)),
        lead: PASTE_STEP_WORDS.lead,
        body: [],
        act: PASTE_STEP_WORDS.act,
        complete: () => read().catch((): DeviceAnswer => ({ failed: 'refused' })),
      }),
    });
  };

  return {
    can,
    async answer(question, asker) {
      try {
        if (!isObject(question)) return { failed: 'none' };
        if (question['what'] === 'position') return await position(question['highAccuracy'] === true, asker?.signal);
        if (question['what'] === 'copy') {
          if (typeof question['text'] !== 'string') return { failed: 'refused' };
          return await copy(question['text'], asker);
        }
        if (question['what'] === 'paste') {
          const max = typeof question['max'] === 'number' && Number.isFinite(question['max']) && question['max'] >= 0 ? Math.floor(question['max']) : 1024 * 1024;
          return await paste(max, asker);
        }
        return { failed: 'none' };
      } catch {
        return { failed: 'none' };
      }
    },
  };
}
