/**
 * What the tests of pictures in a real chat share: the tools of a real
 * process as the fixtures call them, the pictures a frame shows with their
 * natural size, and how many calls were under way at once.
 */
import { PICTURE_PROBES } from '../../web/test/assets-fixture.ts';
import { until } from './real-chat-host.ts';
import type { Frame } from './real-chat-host.ts';
import { textOf } from './real-chat-server.ts';
import type { Served } from './real-chat-server.ts';

export const BLUE: [number, number, number] = [20, 40, 220];
export const RED: [number, number, number] = [220, 40, 20];

/** A picture the frame shows: its alternative, natural size, whether it is complete, and the scheme of its address. */
export type Shown = { alt: string; width: number; height: number; complete: boolean; scheme: string };

/** A server's tool calls as the fixtures make them. */
export function callOf(s: Served) {
  return async (tool: string, args: Record<string, unknown> = {}) => {
    const r = await s.call(tool, args);
    return { text: textOf(r), isError: r.isError === true };
  };
}

/**
 * Every picture the frame's images were given, decoded from its address in an
 * image of its own, so that an image the page has not loaded yet because it
 * is out of view counts by what it was given: its natural size, and whether
 * it decoded.
 */
const GIVEN = `(async () => {
  const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document);
  return Promise.all(all.filter((e) => e.tagName === 'IMG' && e.alt !== '').map(async (i) => {
    const src = i.getAttribute('src') || '';
    if (src === '') return { alt: i.alt, width: 0, height: 0, complete: false, scheme: '' };
    const copy = new Image(); copy.src = src;
    try { await copy.decode(); } catch { return { alt: i.alt, width: 0, height: 0, complete: false, scheme: src.split(':')[0] }; }
    return { alt: i.alt, width: copy.naturalWidth, height: copy.naturalHeight, complete: true, scheme: src.split(':')[0] };
  }));
})()`;

/** The pictures the frame shows, once `ready` holds of them. */
export async function shownWhen(frame: Frame, what: string, ready: (shown: Shown[]) => boolean, limitMs = 60_000): Promise<Shown[]> {
  await frame.inFrame(PICTURE_PROBES);
  return until(what, async () => {
    const shown = await frame.inFrame<Shown[]>(GIVEN);
    return ready(shown) ? shown : null;
  }, limitMs);
}

/** The natural size and scheme of the complete picture with this alternative, or undefined while it is not shown. */
export function sized(shown: readonly Shown[], alt: string): string | undefined {
  const s = shown.find((x) => x.alt === alt);
  return s === undefined || !s.complete ? undefined : `${s.width}x${s.height} ${s.scheme}`;
}

/** The requests that would leave the page: all but the `data:` addresses the page made of the pictures itself. */
export function leaving(requests: readonly string[]): string[] {
  return requests.filter((r) => !r.startsWith('data:'));
}

/** The most calls under way at once among these. */
export function mostAtOnce(calls: readonly { sentAt: number; ms: number }[]): number {
  let most = 0;
  for (const c of calls) most = Math.max(most, calls.filter((o) => o.sentAt <= c.sentAt && c.sentAt < o.sentAt + o.ms).length);
  return most;
}
