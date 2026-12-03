/**
 * App info for a page, read as the person whose page it is. Every part is
 * read through that person's own session handle, which already gives each
 * principal exactly what the text allows (`App.grants`, `App.people`,
 * `App.audit`, `App.currentReport`); the host adds nothing to what the
 * handle returns and reads no log around the session. Turning a permission
 * off, and on again, is a request of that person, which the runtime checks.
 */
import { explain } from '@openappdefinition/inspect';
import type { App, AuditPage } from '@openappdefinition/runtime';

/** The parts a page may ask for. */
export const INFO_PARTS = ['explanation', 'permissions', 'setPermission', 'people', 'activity', 'report', 'records', 'download'] as const;
export type InfoPart = (typeof INFO_PARTS)[number];

export interface InfoOptions {
  /** Whether the developer parts (the report and the raw records) are offered. */
  developer: boolean;
  /**
   * The name the app's definition is saved under, given for the owner alone:
   * `download` answers it, and the page then offers to save the definition
   * from the host. For anyone else `download` is no part.
   */
  download?: string;
  /**
   * With `download`: what the saved file will hold, as the host works it out
   * before anyone presses. `included` is the number of apps the file carries
   * besides the app (`0` for an app that includes nothing); `designs`, when
   * given, the number of design systems it carries; `catalogs`, when given,
   * the catalogs its app and copies use other than the format's own, which
   * no file carries; `notCarried`, when given, says in a person's words why
   * the file holds the app without the apps it includes. `download` then
   * answers them with the name.
   */
  downloadHolds?: () => Promise<DownloadHolds>;
}

/** What the file the owner saves holds besides the app, as `download` answers it. */
export interface DownloadHolds {
  included: number;
  designs?: number;
  catalogs?: string[];
  notCarried?: string;
}

/** Most records the developer view of the log reads, newest last. */
const MAX_RECORDS = 500;
const MAX_CURSOR = 4096;
const MAX_KEY = 512;

function cursorOf(v: unknown): string | undefined | null {
  if (v === undefined || v === null) return undefined;
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_CURSOR ? v : null;
}

/**
 * Answers one App info request of a page. Returns `undefined` for a request
 * that does not fit (an unknown part, a malformed cursor or key), which the
 * server answers like any malformed request.
 */
export async function answerInfo(app: App, body: Record<string, unknown>, options: InfoOptions): Promise<unknown> {
  const part = body['part'];
  if (typeof part !== 'string' || !(INFO_PARTS as readonly string[]).includes(part)) return undefined;
  switch (part as InfoPart) {
    case 'explanation':
      return explain(app.linked);
    case 'permissions':
      // Where each request stands, and who allowed it and when, exactly as the session says.
      return app.grants().map((r) => ({
        key: r.key,
        name: r.name,
        part: r.part,
        status: r.status,
        byUse: r.byUse,
        contained: r.contained,
        ...(r.notAsked === undefined ? {} : { notAsked: r.notAsked }),
        required: r.required,
        personal: r.personal,
        answerable: r.answerable,
        ...(r.request === undefined ? {} : { request: r.request }),
        allowedBy: r.allowedBy === undefined ? null : { name: r.allowedBy.name, you: r.allowedBy.you },
        allowedAt: r.allowedAt ?? null,
      }));
    case 'setPermission': {
      const key = body['key'];
      const on = body['on'];
      if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY || typeof on !== 'boolean') return undefined;
      const r = app.grants().find((x) => x.key === key);
      if (r === undefined) return { ok: false, message: 'There is no such permission.' };
      if (!on) {
        const out = app.revoke(key);
        return out.ok ? { ok: true } : { ok: false, message: out.error.message };
      }
      if (r.status === 'declined') {
        const out = app.allow(key);
        return out.ok ? { ok: true } : { ok: false, message: out.error.message };
      }
      const asked = await app.ask([key]);
      return { ok: asked.held.includes(key) };
    }
    case 'people': {
      const after = cursorOf(body['after']);
      if (after === null) return undefined;
      return app.people(after === undefined ? {} : { after });
    }
    case 'activity': {
      const after = cursorOf(body['after']);
      if (after === null) return undefined;
      // Newest first, a page at a time, the cursor handed back exactly as it came.
      return app.audit({ order: 'newest', ...(after === undefined ? {} : { after }) });
    }
    case 'report':
      return options.developer ? app.currentReport() : undefined;
    case 'download':
      // A definition holds the text of its rules, which is for the owner and not for every person of a shared app.
      if (options.download === undefined) return undefined;
      return { name: options.download, ...(options.downloadHolds === undefined ? {} : await options.downloadHolds()) };
    case 'records': {
      if (!options.developer) return undefined;
      // The log as this person's session reads it, all of it within a bound: for the owner, every record in full.
      const out: unknown[] = [];
      let after: string | undefined;
      for (let i = 0; i < 100; i++) {
        const page: AuditPage = app.audit({ limit: 500, ...(after === undefined ? {} : { after }) });
        out.push(...page.records);
        if (out.length > MAX_RECORDS) out.splice(0, out.length - MAX_RECORDS);
        if (page.next === null || page.next === undefined || page.records.length === 0) break;
        after = page.next;
      }
      return out;
    }
  }
}
