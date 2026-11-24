/**
 * The screen page's entry: joins the bridge to the host, the chrome and the
 * part that runs the app, with the page's own window and clock. All the
 * logic is in `runScreen`; this file only calls it.
 */
import { startApp } from './app.ts';
import { runScreen, windowClock } from './frame-run.ts';

function main(): void {
  runScreen({ window, startApp, clock: windowClock(window) });
}

if (document.body !== null) main();
else document.addEventListener('DOMContentLoaded', main, { once: true });
