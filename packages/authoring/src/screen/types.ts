/**
 * The screen: one page that shows a whole app inside a frame a chat product
 * draws under a tool call. It paints the app that runs on this computer
 * when it can (`live.ts`), and otherwise runs a preview of the app in the
 * page, with the runtime, the presenter and the painter and nothing behind
 * them (`app.ts`). These are the names its parts share: what a tool result
 * carries for the page, and what the part that runs the preview gives the
 * part that talks to the chat product.
 */
import type { AssetSource } from '@openappdefinition/core';
import type { RoomRoot } from './frame-room.ts';

/** What a tool result carries for the screen, in its `structuredContent`. */
export interface ScreenData {
  /** Marks the content as the screen's own. Always 1. */
  oadScreen: 1;
  /** The app's name in the drafts folder. */
  app: string;
  /** The definition as the tools stored it. */
  definition: unknown;
  /** The sample document that answers for the services, when the app has one. */
  sample?: unknown;
  /** The definitions the app includes as parts, at every depth, as the drafts folder holds them now, when it includes any. */
  included?: unknown[];
  /** The version the tools gave the app with this change. */
  version?: string;
  /** Where the running app is served on this computer, when it is running. */
  address?: string;
  /** The name of this app for the tools the page calls, when the result's `_meta` does not carry it. */
  handle?: string;
  /**
   * Present when the app names, under `uses.design`, a design system other
   * than the format's own: whether the app as the host runs it finds it (in
   * the app's own `included`, in a file directly in the draft's folder, or in
   * the `catalogs` folder beside the drafts), so that the Download of the
   * app's page in the browser puts it in the file. Left out for any other
   * app, and by older tools.
   */
  designFound?: boolean;
}

/**
 * What a tool result carries in the place of the screen's data when there
 * is no definition to carry: the data is too large, or the newest version
 * of the app could not be started. It holds the app's name and, when it
 * runs, its address and handle, so that the page can show the app that runs,
 * or say why there is nothing to show and still offer to open the app.
 */
export interface ScreenMarker {
  oadScreen: 1;
  app: string;
  /** Why the definition was left out. */
  omitted: 'too-large' | 'not-started';
  address?: string;
  handle?: string;
}

/** Something the page says in its own words, outside the app's region. */
export type ScreenLine =
  /** The app asked for a step the person takes in the host's own interface (`step` is the interaction's kind), which this page cannot offer. */
  | { kind: 'step'; step: string }
  /** The app sent the person a notification. It reached nobody else. */
  | { kind: 'notification'; title: string; body?: string }
  /** The app called its own code module, which this page cannot run. */
  | { kind: 'code' }
  /** The app's view named a picture on the internet, which this page does not load. */
  | { kind: 'pictures' }
  /** The person pressed a link of the app that leaves it, which this page does not follow. */
  | { kind: 'link' };

export interface StartOptions {
  /** The colour mode to draw in. Default: what the page's own media query says. */
  mode?: 'light' | 'dark';
  /** The person's locale. Default: the page's own. */
  locale?: string;
  /**
   * The person's languages, in order of preference: what an app that
   * carries its texts in several languages chooses its language from.
   * Default: `locale` when given, then the page's own languages, each once.
   */
  languages?: string[];
  /** The person's time zone. Default: the page's own. */
  timeZone?: string;
  /** Called when the page has something to say in its own words. Never called with text the app chose that was not cleaned and cut. */
  say?: (line: ScreenLine) => void;
  /**
   * The pictures the app and its parts carry, by digest, for the assets of
   * the definitions the page holds, which come without `data`: where the
   * page can call the tools, `app_file`. Each answer is checked against its
   * entry before it is shown. Without it, such an image shows its
   * alternative.
   */
  pictures?: AssetSource;
  /** Told the app's languages, the one it is shown in and the person's choice, each time one of them changes; undefined for an app that carries one language or none. */
  languagesShown?: (shown: LanguagesShown | undefined) => void;
  /** Given the root the app is drawn in, once it is made, so that the page can make room for the host's dialogs (`frame-room.ts`). */
  rooted?: (root: RoomRoot) => void;
}

/** What the frame's language entry shows: the app's languages in its order, the one it is shown in, and the language the person chose (null: their own languages). */
export interface LanguagesShown {
  languages: readonly string[];
  shown: string;
  chosen: string | null;
}

/** An app started in the page. */
export interface RunningApp {
  /** False when the app did not open; the app's region then says why. */
  readonly open: boolean;
  /** The app's name as its definition gives it, in the language the person reads it, cleaned and cut. */
  readonly name: string;
  /** Whether a sample document answers for the services. */
  readonly sampled: boolean;
  /** Draws in another colour mode from now on. */
  setMode(mode: 'light' | 'dark'): void;
  /** Stops time for the app while nobody can see it, and lets it run again. Timers that fell due meanwhile fire, in order, when it runs again. */
  setPaused(paused: boolean): void;
  /** Gives the app the person's languages anew, as the chat's host said another locale: an app that carries several languages may show another. */
  setLanguages(languages: readonly string[]): void;
  /**
   * The person chose a language for the app, or their own languages again
   * (null): kept on this device where the page may keep it, and for as long
   * as the frame is open where it may not, and the app is shown in it.
   */
  choose?(language: string | null): void;
  /** Ends the app and makes its region inert. What is drawn stays. */
  stop(): Promise<void>;
}

/** Starts the app that `data` holds in `root`. Never throws: an app that cannot open is said so in `root`. */
export type StartApp = (root: Element, data: ScreenData, options?: StartOptions) => Promise<RunningApp>;
