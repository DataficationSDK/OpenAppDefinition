/**
 * The form an app's visual surface is drawn in, decided once from the
 * definition so that every host and the text of a look agree.
 *
 * - `card`: the visual surface has exactly one view and no `navigation`.
 *   The app is one tool for one purpose and is drawn as one card: the view's
 *   title heads the card, and nothing of the host's frame is drawn above it.
 * - `page`: every other app. It is drawn as a page, with the host's frame
 *   around its views.
 */
import type { SurfaceForm } from './types.ts';

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function own(v: unknown, key: string): unknown {
  return isObject(v) && Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined;
}

/** The form of the app's visual surface: `card` for one view and no navigation, `page` otherwise. */
export function surfaceForm(definition: unknown): SurfaceForm {
  const visual = own(own(definition, 'surfaces'), 'visual');
  if (!isObject(visual)) return 'page';
  if (own(visual, 'navigation') !== undefined) return 'page';
  const views = own(visual, 'views');
  if (!isObject(views)) return 'page';
  return Object.keys(views).length === 1 ? 'card' : 'page';
}
