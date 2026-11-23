/**
 * Interactive operations are completed by the person, in the host's own
 * interface (contracts section 4). A provider never answers one by itself:
 * it puts one of a closed list of interactions to the `InteractionHost` the
 * host supplies, naming the app that asks, the person asked and whether an
 * agent started the work, and returns what the person produced. When they
 * cancel, the operation gives its contract's answer for a cancel. With no
 * interaction host, an interactive operation fails with
 * `capability.unavailable`.
 *
 * `scriptedInteractions` is the stand-in for tests and demos: a test
 * constructs it on purpose with the answers the person would give, and it
 * records everything it was asked. Nothing in this package creates one for
 * a host that leaves the interaction host out.
 */
import type { AppRef, PersonRef, Principal } from '@openappdefinition/runtime';
import type { FileContent, FileKind, FileRef } from './files.ts';
import { BoundedLog, ProviderError, agentOf, jsonSize, fail, isObject, limitOption, plainJson, throwIfAborted, unavailable, untilAborted } from './util.ts';

/** The interactions a provider may put to a person. The list is closed. */
export type InteractionKind = 'pickFiles' | 'saveFile' | 'capturePhoto' | 'captureAudio' | 'share' | 'operation';

export const INTERACTION_KINDS: readonly InteractionKind[] = ['pickFiles', 'saveFile', 'capturePhoto', 'captureAudio', 'share', 'operation'];

/** What the person is asked to do, with the operation's own parameters. */
export type Interaction =
  /** `files.pick`: choose files of these kinds, one unless `multiple`. */
  | { kind: 'pickFiles'; accept: FileKind[]; multiple: boolean }
  /**
   * `files.save`: choose where to save a new file; `name` is the app's
   * suggestion and `bytes` the file's content (`size` bytes, within the
   * store's limit). The host hands `bytes` to the person's own save
   * interface (a download in a browser) and to nothing else.
   */
  | { kind: 'saveFile'; name: string; mediaType: string; size: number; bytes: Uint8Array }
  /** `media.capturePhoto`: take one photo. */
  | { kind: 'capturePhoto'; facing: 'any' | 'front' | 'back' }
  /** `media.captureAudio`: record one audio clip, at most `maxDurationMs` long when the app set a limit. */
  | { kind: 'captureAudio'; maxDurationMs?: number }
  /** `share.send`: offer this content to a share target the person chooses. */
  | { kind: 'share'; title?: string; text?: string; url?: string; files?: FileRef[] }
  /**
   * An interactive operation of a contract outside the core catalog,
   * answered by a scripted provider: the person is asked to carry out
   * `operation` of `contract` with `input`.
   */
  | { kind: 'operation'; contract: string; operation: string; input: Record<string, unknown> };

/** One interaction put to the host. */
export interface InteractionRequest {
  interaction: Interaction;
  /** The app instance that asks, with the app's name when the provider knows it. */
  app: AppRef & { name?: string };
  /** The capability alias the app asks through, and the part path of the definition that declares it. */
  alias: string;
  part: string[];
  /** The person asked: the person on whose behalf the call is made. */
  person: PersonRef;
  /** The agent that started the work, when one did; the host says so in its interface. */
  agent: { id: string; name?: string } | null;
  /** The principal acting, as the runtime gave it. */
  principal: Principal;
  /** Aborted when the call is cancelled; the host should close what it opened. */
  signal: AbortSignal | undefined;
}

/**
 * What the person did: `{ done: false }` when they cancelled, or `{ done:
 * true }` with what they produced: `files` for `pickFiles`, `file` for
 * `capturePhoto` and `captureAudio`, optionally `name` (the name they chose)
 * for `saveFile`, nothing more for `share` and `operation`.
 */
export type InteractionResult = { done: false } | { done: true; files?: FileContent[]; file?: FileContent; name?: string };

/**
 * The host's interface for interactions. `ask` shows the interaction to the
 * person in the host's own interface and resolves with what they did. It is
 * never answered without the person.
 */
export interface InteractionHost {
  ask(request: InteractionRequest): InteractionResult | Promise<InteractionResult>;
}

/** The part of a request a provider fills in; the rest comes from the call. */
export interface AskContext {
  app: AppRef;
  appName?: string;
  alias: string;
  part: string[];
}

/**
 * Puts an interaction to the person a call is made for. Fails with
 * `capability.unavailable` when there is no interaction host or the call
 * acts for no person; a host error becomes a fixed message. Resolves with
 * the person's result, checked to be one of the two shapes.
 */
export async function askPerson(host: InteractionHost | undefined, interaction: Interaction, at: AskContext, principal: Principal, person: PersonRef | null, signal: AbortSignal | undefined): Promise<InteractionResult> {
  throwIfAborted(signal);
  if (host === undefined || host === null || typeof host.ask !== 'function') unavailable('this host has no interface in which a person can complete this');
  if (person === null) unavailable('this asks a person, and the work acts for no person');
  const request: InteractionRequest = {
    interaction,
    app: at.appName === undefined ? { ...at.app } : { ...at.app, name: at.appName },
    alias: at.alias,
    part: [...at.part],
    person: { ...person },
    agent: agentOf(principal),
    principal,
    signal,
  };
  let work: Promise<InteractionResult>;
  try {
    work = Promise.resolve(host.ask(request));
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    return fail('the host could not ask the person');
  }
  let raw: unknown;
  try {
    raw = await untilAborted(work, signal);
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    return fail('the host could not ask the person');
  }
  throwIfAborted(signal);
  if (!isObject(raw) || typeof raw['done'] !== 'boolean') fail('the host gave an answer that is not usable');
  if (raw['done'] === false) return { done: false };
  const out: { done: true; files?: FileContent[]; file?: FileContent; name?: string } = { done: true };
  if (raw['files'] !== undefined) {
    if (!Array.isArray(raw['files']) || raw['files'].length > 1000) fail('the host gave an answer that is not usable');
    out.files = raw['files'] as FileContent[];
  }
  if (raw['file'] !== undefined) out.file = raw['file'] as FileContent;
  if (raw['name'] !== undefined) {
    if (typeof raw['name'] !== 'string') fail('the host gave an answer that is not usable');
    out.name = raw['name'];
  }
  return out;
}

/** One interaction a scripted stand-in was asked, as `asked()` lists it. */
export interface AskedInteraction {
  interaction: Interaction;
  app: AppRef & { name?: string };
  alias: string;
  part: string[];
  person: PersonRef;
  agent: { id: string; name?: string } | null;
  /** What the stand-in answered. */
  done: boolean;
}

/**
 * How a scripted stand-in answers: a fixed result for every request of a
 * kind, or a function of the request. A kind with no answer is cancelled.
 */
export type ScriptedAnswer = InteractionResult | ((request: InteractionRequest) => InteractionResult | Promise<InteractionResult>);

export interface ScriptedInteractionsOptions {
  /** Answers by kind. A kind left out is cancelled by the person. */
  answers?: Partial<Record<InteractionKind, ScriptedAnswer>>;
  /** Most requests kept in the record. Default 1000. */
  maxAsked?: number;
  /** Most bytes the record of requests keeps; older ones are dropped. Default 8 MiB. */
  maxAskedBytes?: number;
}

/** A scripted stand-in for the host's interaction interface. */
export interface ScriptedInteractions extends InteractionHost {
  /** Everything asked so far, oldest first; optionally for one person or kind. */
  asked(filter?: { person?: string; kind?: InteractionKind }): AskedInteraction[];
  /** Sets or, with undefined, removes the answer for one kind. */
  answer(kind: InteractionKind, answer: ScriptedAnswer | undefined): void;
  clear(): void;
}

/** A copy of an interaction for the record, with a copy of the content a save hands over. */
function recorded(interaction: Interaction): Interaction {
  if (interaction.kind !== 'saveFile') return plainJson(interaction, 'the interaction') as Interaction;
  const { bytes, ...rest } = interaction;
  if (!(bytes instanceof Uint8Array)) fail('the interaction is not usable');
  return { ...(plainJson(rest, 'the interaction') as Omit<typeof interaction, 'bytes'>), bytes: bytes.slice() };
}

/**
 * The size a record of a request counts against the record's budget: its
 * JSON text without the content a save hands over, plus that content's
 * length in bytes. Bytes turned into JSON would count several times over
 * and take long to measure.
 */
function askedSize(asked: AskedInteraction): number {
  const i = asked.interaction;
  if (i.kind !== 'saveFile') return jsonSize(asked);
  return jsonSize({ ...asked, interaction: { ...i, bytes: null } }) + i.bytes.byteLength;
}

/**
 * A stand-in for the person, for tests and demos. A test constructs it on
 * purpose with the answers the person would give; every request is recorded
 * with the person asked and whether an agent started the work. Pass it as
 * the `interactions` option of a provider or of `providersFor`.
 */
export function scriptedInteractions(options: ScriptedInteractionsOptions = {}): ScriptedInteractions {
  const answers = new Map<InteractionKind, ScriptedAnswer>();
  for (const [k, v] of Object.entries(options.answers ?? {})) {
    if (!(INTERACTION_KINDS as readonly string[]).includes(k)) throw new TypeError(`there is no interaction ${k}`);
    if (v !== undefined) answers.set(k as InteractionKind, v);
  }
  const log = new BoundedLog<AskedInteraction>(limitOption(options.maxAsked, 'maxAsked', 1000), limitOption(options.maxAskedBytes, 'maxAskedBytes', 8 * 1024 * 1024));
  return {
    async ask(request) {
      const kind = request.interaction.kind;
      const a = answers.get(kind);
      let result: InteractionResult = { done: false };
      if (typeof a === 'function') result = await a(request);
      else if (a !== undefined) result = a;
      const asked: AskedInteraction = {
        interaction: recorded(request.interaction),
        app: { ...request.app },
        alias: request.alias,
        part: [...request.part],
        person: { ...request.person },
        agent: request.agent === null ? null : { ...request.agent },
        done: isObject(result) && result.done === true,
      };
      log.push(asked, askedSize(asked));
      return result;
    },
    asked(filter) {
      return log
        .list()
        .filter((x) => (filter?.person === undefined || x.person.id === filter.person) && (filter?.kind === undefined || x.interaction.kind === filter.kind))
        .map((x) => structuredClone(x));
    },
    answer(kind, answer) {
      if (!(INTERACTION_KINDS as readonly string[]).includes(kind)) throw new TypeError(`there is no interaction ${kind}`);
      if (answer === undefined) answers.delete(kind);
      else answers.set(kind, answer);
    },
    clear: () => log.clear(),
  };
}
