/**
 * How many views a page shows side by side is that page's own. The host
 * serves every page of one person on one device from one view session, so
 * the count a page asks for (by its width) cannot be the session's alone:
 * the session resolves as many views as the page that asks for the most,
 * and each page is sent the top views of the stack it asked for, with
 * `shown` saying its own count. A narrow page asking for one view leaves a
 * wide page of the same person showing two, and the other way round.
 */
import { MAX_SHOWN } from '@openappdefinition/view';
import type { ResolvedSurface, SessionResult, ViewSession } from '@openappdefinition/view';

/** The pages served from one view session, each with the count of views it shows. */
export class PageViews {
  private readonly session: ViewSession;
  private readonly pages = new Set<PageView>();

  constructor(session: ViewSession) {
    this.session = session;
  }

  /** A view session for one more page, showing one view until it asks for more. */
  page(): PageView {
    const page = new PageView(this.session, this);
    this.pages.add(page);
    return page;
  }

  /** The most views a page of this session asks for, and 1 with none. */
  widest(): number {
    let most = 1;
    for (const p of this.pages) most = Math.max(most, p.count);
    return most;
  }

  /** A page that has gone: the session resolves no more views than the pages still here ask for. */
  leave(page: PageView): void {
    if (!this.pages.delete(page)) return;
    if (page.count > this.widest()) void this.session.setShown(this.widest()).catch(() => undefined);
  }
}

/**
 * One page's view of the shared session: everything is the session's,
 * except the views sent, which are the top `count` of those it resolved,
 * and the revision, which grows whenever this page's tree changes.
 */
export class PageView implements ViewSession {
  /** The views this page shows side by side. */
  count = 1;
  private readonly session: ViewSession;
  private readonly group: PageViews;
  private readonly listeners = new Set<(surface: ResolvedSurface) => void>();
  private readonly unsubscribe: () => void;
  private closed = false;
  private revision = 0;
  private from: ResolvedSurface | undefined;
  private fromCount = 0;
  private tree: ResolvedSurface | undefined;

  constructor(session: ViewSession, group: PageViews) {
    this.session = session;
    this.group = group;
    this.unsubscribe = session.subscribe((surface) => this.emit(surface));
  }

  /** The session's surface as this page shows it. */
  private own(surface: ResolvedSurface): ResolvedSurface {
    if (surface === this.from && this.count === this.fromCount && this.tree !== undefined) return this.tree;
    this.revision = Math.max(this.revision + 1, surface.revision);
    this.from = surface;
    this.fromCount = this.count;
    this.tree = Object.freeze({ ...surface, views: Object.freeze(surface.views.slice(-this.count)) as ResolvedSurface['views'], shown: this.count, revision: this.revision });
    return this.tree;
  }

  private emit(surface: ResolvedSurface): void {
    if (this.closed) return;
    const tree = this.own(surface);
    for (const l of [...this.listeners]) {
      try {
        l(tree);
      } catch {
        // A listener's failure is its own.
      }
    }
  }

  current(): ResolvedSurface {
    return this.own(this.session.current());
  }

  subscribe(listener: (surface: ResolvedSurface) => void): () => void {
    if (typeof listener !== 'function' || this.closed) return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  event(key: string, name: string, payload?: unknown): Promise<SessionResult> {
    return this.session.event(key, name, payload);
  }

  input(key: string, prop: string, value: unknown): Promise<SessionResult> {
    return this.session.input(key, prop, value);
  }

  back(): Promise<SessionResult> {
    return this.session.back();
  }

  chooseSection(key: string): Promise<SessionResult> {
    return this.session.chooseSection(key);
  }

  answer(question: string, yes: boolean): Promise<SessionResult> {
    return this.session.answer(question, yes);
  }

  /**
   * This page shows `count` views, and the session resolves as many as the
   * page that asks for the most. A count the session would refuse changes
   * nothing and is refused in the session's own words.
   */
  async setShown(count: number): Promise<SessionResult> {
    const valid = typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= MAX_SHOWN;
    if (this.closed || !valid) return this.session.setShown(valid ? this.group.widest() : count);
    const before = this.count;
    this.count = count;
    const asked = await this.session.setShown(this.group.widest());
    if (!asked.ok) {
      this.count = before;
      return asked;
    }
    // The session's tree may be unchanged (another page asks for more): this page's own changes all the same.
    this.emit(this.session.current());
    return asked;
  }

  setMode(mode: string | null): Promise<SessionResult> {
    return this.session.setMode(mode);
  }

  /** The page has gone: its listeners are dropped and its count no longer counts. The shared session stays open. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listeners.clear();
    this.unsubscribe();
    this.group.leave(this);
  }

  async dispose(): Promise<void> {
    this.close();
  }
}
