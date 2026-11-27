/**
 * The renderers of the core catalog's 30 controls, by fully qualified
 * name, and what this package can draw, in the shape the runtime's
 * `HostConfig.controls` and the presenter's `controls` option take.
 */
import type { ControlRenderer } from '../paint/types.ts';
import { form, button, link } from './actions.ts';
import { canvas } from './canvas.ts';
import { chart } from './chart.ts';
import { diagram } from './diagram.ts';
import { listControl, table } from './collections.ts';
import { alert, badge, heading, icon, image, progress, stat, textControl } from './content.ts';
import { choice, dateInput, fileInput, multiChoice, numberInput, slider, textInput, toggle } from './inputs.ts';
import { dialog, divider, grid, group, stack, tabs } from './layout.ts';

export const CORE_CATALOG = 'org.openappdefinition.core';

const CORE: Readonly<Record<string, ControlRenderer>> = Object.freeze({
  stack,
  grid,
  group,
  tabs,
  dialog,
  divider,
  text: textControl,
  heading,
  image,
  icon,
  badge,
  stat,
  progress,
  alert,
  textInput,
  numberInput,
  dateInput,
  toggle,
  choice,
  multiChoice,
  slider,
  fileInput,
  form,
  button,
  link,
  list: listControl,
  table,
  chart,
  canvas,
  diagram,
});

/** The core renderers, keyed `org.openappdefinition.core:<name>`. */
export function coreRenderers(): Record<string, ControlRenderer> {
  const out: Record<string, ControlRenderer> = {};
  for (const [name, r] of Object.entries(CORE)) out[`${CORE_CATALOG}:${name}`] = r;
  return out;
}

/** Names of the core controls this package draws. */
export const CORE_CONTROLS: readonly string[] = Object.freeze(Object.keys(CORE));

/**
 * What this package draws, for `HostConfig.controls` and the presenter's
 * `controls` option: `full` for the core controls, `none` for everything
 * else, so a control of another catalog falls back as core.md section 14
 * describes.
 */
export function webControls(catalogId: string, contract: string): 'full' | 'degraded' | 'none' {
  return catalogId === CORE_CATALOG && typeof contract === 'string' && Object.hasOwn(CORE, contract) ? 'full' : 'none';
}
