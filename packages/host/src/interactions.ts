/**
 * The person's own steps of an interactive operation (choosing a file,
 * saving one, a capture, sharing), for a runtime on a server. The providers
 * ask through `InteractionHost.ask`; the request goes to the pages of the
 * person the call is made for, the web package's browser implementation
 * carries it out there, and the result comes back through that person's own
 * address only.
 *
 * - A chosen file or a capture arrives through the upload path first, as a
 *   reference the file store issued to this instance for this person; the
 *   answer names that reference, and the provider is handed the file's
 *   content (the upload, having served its purpose, is removed). An answer
 *   may name only an upload of this person that still waits to be taken: a
 *   reference to a file the instance keeps, or to anything else, makes the
 *   answer a cancel and removes nothing.
 * - A file to save goes to the page with its bytes, which the page hands to
 *   the browser's own download and to nothing else.
 * - With none of the person's pages connected the operation fails with
 *   `capability.unavailable`, as an interaction that cannot be asked fails.
 */
import { ProviderError } from '@openappdefinition/providers';
import type { FileContent, FileStore, InteractionHost, InteractionRequest, InteractionResult } from '@openappdefinition/providers';
import { jsonCopy } from './decisions.ts';
import type { HostRequests } from './requests.ts';

/** Most files one answer may name. */
const MAX_FILES = 20;
const MAX_NAME = 255;
const MAX_MESSAGE_TEXT = 64 * 1024;

export interface PageInteractionsOptions {
  requests: HostRequests;
  /** The file store the providers use. */
  files(): FileStore;
  /** Longest wait for the person, in ms. */
  timeoutMs: number;
  /** Whether the file behind `id` is an upload of `person` that still waits to be taken (`WaitingUploads.waitsFor`). */
  waiting(id: string, person: string): boolean;
  log(line: string): void;
  /**
   * Takes the words with which the host last refused an upload of `person`,
   * if any, and forgets them. A step whose file the host refused fails with
   * those words instead of counting as a cancel, so the person learns why.
   */
  refusedUpload?(person: string): string | undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** The request as it travels to the page: plain JSON, a file to save with its bytes in base64. */
export function interactionMessage(request: InteractionRequest): Record<string, unknown> {
  const i = request.interaction as unknown as Record<string, unknown>;
  let interaction: unknown;
  if (i['kind'] === 'saveFile') {
    const bytes = i['bytes'];
    interaction = { kind: 'saveFile', name: String(i['name']), mediaType: String(i['mediaType']), size: Number(i['size']), data: bytes instanceof Uint8Array ? Buffer.from(bytes).toString('base64') : '' };
  } else {
    interaction = jsonCopy(i, MAX_MESSAGE_TEXT) ?? { kind: String(i['kind']) };
  }
  const app = request.app as unknown as Record<string, unknown>;
  return {
    interaction,
    app: { id: String(app['id']), instance: String(app['instance']), ...(typeof app['name'] === 'string' ? { name: app['name'] } : {}) },
    alias: String(request.alias),
    part: Array.isArray(request.part) ? request.part.map(String) : [],
    person: { id: String(request.person?.id), name: String(request.person?.name ?? '') },
    agent: request.agent === null || request.agent === undefined ? null : { id: String(request.agent.id), ...(typeof request.agent.name === 'string' ? { name: request.agent.name } : {}) },
  };
}

/**
 * The content of a file the person handed over through the upload path, by
 * the reference the store issued for it: only a file issued to this
 * instance, handed over by this very person when they chose it.
 */
function handedFile(files: FileStore, request: InteractionRequest, ref: unknown): { id: string; content: FileContent } | undefined {
  if (!isObject(ref) || typeof ref['uri'] !== 'string' || ref['uri'].length > 2048) return undefined;
  const found = files.refForUri(ref['uri'], request.app);
  if (found === undefined || (ref['id'] !== undefined && ref['id'] !== found.id)) return undefined;
  const handedBy = files.handings(found.id).find((h) => h.app.id === request.app.id && h.app.instance === request.app.instance);
  const by = handedBy?.person as unknown;
  const byId = typeof by === 'string' ? by : isObject(by) ? by['id'] : undefined;
  if (handedBy === undefined || byId !== request.person.id || handedBy.via !== 'pick') return undefined;
  const content = files.resolve(ref['uri'], request.app);
  if (content === undefined) return undefined;
  return { id: found.id, content: { name: content.name, mediaType: content.mediaType, bytes: content.bytes } };
}

/**
 * Turns a page's answer into the result the provider is given; anything that
 * does not fit is a cancel. A file the answer names must be an upload of the
 * person the request is for that still waits to be taken (`waiting`;
 * without it, no file is accepted); the uploads it names are removed once
 * the provider has their content, and nothing is removed when the answer is
 * a cancel.
 */
export function interactionResult(files: FileStore, request: InteractionRequest, raw: unknown, waiting?: (id: string, person: string) => boolean): InteractionResult {
  if (!isObject(raw) || raw['done'] !== true) return { done: false };
  const kind = request.interaction.kind;
  const used: string[] = [];
  const take = (ref: unknown): FileContent | undefined => {
    const f = handedFile(files, request, ref);
    if (f === undefined || used.includes(f.id) || waiting?.(f.id, request.person.id) !== true) return undefined;
    used.push(f.id);
    return f.content;
  };
  let result: InteractionResult;
  if (kind === 'pickFiles') {
    const list = raw['files'];
    if (!Array.isArray(list) || list.length > MAX_FILES) return { done: false };
    const out: FileContent[] = [];
    for (const ref of list) {
      const f = take(ref);
      if (f === undefined) return { done: false };
      out.push(f);
    }
    result = { done: true, files: out };
  } else if (kind === 'capturePhoto' || kind === 'captureAudio') {
    const f = take(raw['file']);
    if (f === undefined) return { done: false };
    result = { done: true, file: f };
  } else if (kind === 'saveFile') {
    const name = raw['name'];
    if (name !== undefined && (typeof name !== 'string' || name.length === 0 || name.length > MAX_NAME)) return { done: false };
    result = typeof name === 'string' ? { done: true, name } : { done: true };
  } else {
    result = { done: true };
  }
  // The provider keeps its own copy of what the person handed over; the upload is not needed again.
  for (const id of used) files.delete(id);
  return result;
}

/** The host's `InteractionHost`: each request goes to the pages of the person it is for. */
export function pageInteractions(options: PageInteractionsOptions): InteractionHost {
  return {
    ask(request: InteractionRequest): Promise<InteractionResult> {
      const person = request?.person?.id;
      if (typeof person !== 'string') return Promise.reject(new ProviderError('nobody is here to do this', 'capability.unavailable'));
      // Only a refusal made while this step is open explains how it ends.
      options.refusedUpload?.(person);
      const asked = options.requests.ask<InteractionResult>(person, 'interaction', { request: interactionMessage(request) }, {
        timeoutMs: options.timeoutMs,
        refusal: { done: false },
        ...(request.signal === undefined ? {} : { signal: request.signal }),
        validate: (raw) => interactionResult(options.files(), request, raw, (id, who) => options.waiting(id, who)),
        noPage: () => {
          throw new ProviderError('the person this asks has no page of this app open', 'capability.unavailable');
        },
      });
      return asked.then((result) => {
        const why = result.done ? undefined : options.refusedUpload?.(person);
        if (why !== undefined) throw new ProviderError(why);
        return result;
      });
    },
  };
}
