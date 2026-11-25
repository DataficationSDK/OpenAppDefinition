/**
 * The screen: one page that runs a whole app inside a frame a chat product
 * draws under a tool call. The page holds the runtime, the presenter and the
 * painter; nothing is behind it. These are the names its parts share: what a
 * tool result carries for the page, and what the part that runs the app
 * gives the part that talks to the chat product.
 */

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
  /** The version the tools gave the app with this change. */
  version?: string;
  /** Where the running app is served on this computer, when it is running. */
  address?: string;
}

/**
 * What a tool result carries in the place of the screen's data when the
 * data is too large to carry: the app's name and, when it runs, its
 * address, so that the page can say why there is no preview and still
 * offer to open the app.
 */
export interface ScreenMarker {
  oadScreen: 1;
  app: string;
  /** Why the data was left out. */
  omitted: 'too-large';
  address?: string;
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
  /** The person's time zone. Default: the page's own. */
  timeZone?: string;
  /** Called when the page has something to say in its own words. Never called with text the app chose that was not cleaned and cut. */
  say?: (line: ScreenLine) => void;
}

/** An app started in the page. */
export interface RunningApp {
  /** False when the app did not open; the app's region then says why. */
  readonly open: boolean;
  /** The app's name as its definition gives it, cleaned and cut. */
  readonly name: string;
  /** Whether a sample document answers for the services. */
  readonly sampled: boolean;
  /** Draws in another colour mode from now on. */
  setMode(mode: 'light' | 'dark'): void;
  /** Stops time for the app while nobody can see it, and lets it run again. Timers that fell due meanwhile fire, in order, when it runs again. */
  setPaused(paused: boolean): void;
  /** Ends the app and makes its region inert. What is drawn stays. */
  stop(): Promise<void>;
}

/** Starts the app that `data` holds in `root`. Never throws: an app that cannot open is said so in `root`. */
export type StartApp = (root: Element, data: ScreenData, options?: StartOptions) => Promise<RunningApp>;
