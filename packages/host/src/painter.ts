/**
 * Every use of the web package's view painter (`mount`) and of its account
 * of what it can draw (`webControls`) is in this file. The browser entry
 * draws the app's view with `mountView`; the server tells the runtime and
 * the view session what the painter draws with `painterControls`, so a
 * control it cannot draw is replaced by its fallback, its declared
 * degradation or a placeholder (core.md section 14) before it reaches the
 * page.
 */
import { mount, webControls } from '@openappdefinition/web';
import type { HostRoot, MountOptions, Mounted } from '@openappdefinition/web';
import type { ViewSession } from '@openappdefinition/view';

export type { MountOptions };

/** What the painter can draw, for `HostConfig.controls` and the view session's `controls`. */
export function painterControls(): (catalogId: string, contract: string) => 'full' | 'degraded' | 'none' {
  return (catalogId, contract) => {
    try {
      return webControls(catalogId, contract);
    } catch {
      return 'none';
    }
  };
}

/** Draws a session in the host root's app region. */
export function mountView(session: ViewSession, root: HostRoot, options: MountOptions): Mounted {
  return mount(session, root, options);
}
