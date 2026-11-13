/**
 * Bounds on everything that arrives from the agent and everything the
 * adapter sends back. The agent is untrusted: nothing it sends is used
 * before it has been copied into fresh plain JSON within these limits.
 */

export interface AgentServerLimits {
  /** Largest size of a tool call's arguments, as the length of their JSON text. Default 65536. */
  maxArgumentBytes: number;
  /** Deepest nesting of a tool call's arguments. Default 32. */
  maxArgumentDepth: number;
  /** Most values (scalars, lists and maps together) in a tool call's arguments. Default 10000. */
  maxArgumentNodes: number;
  /** Longest tool name considered. Default 256. */
  maxNameLength: number;
  /** Longest resource URI considered. Default 2048. */
  maxUriLength: number;
  /** Largest JSON or markdown text returned for a tool result or a resource. Default 1048576. */
  maxResultBytes: number;
  /** Most tool calls in progress at once on one connection. Default 4. */
  maxConcurrentCalls: number;
  /** Items per page of `tools/list` and `resources/list`. Default 100. */
  pageSize: number;
  /** Recent events kept for the events resource. Default 100. */
  maxEvents: number;
  /** Most audit records returned by the audit resource. Default 200. */
  maxAuditRecords: number;
  /** Longest error message returned to the agent. Default 2000. */
  maxMessageLength: number;
  /** Refusals of the adapter's own recorded in the audit log per connection before it stops recording them. Default 100. */
  maxRefusalRecords: number;
}

export const DEFAULT_LIMITS: Readonly<AgentServerLimits> = Object.freeze({
  maxArgumentBytes: 65_536,
  maxArgumentDepth: 32,
  maxArgumentNodes: 10_000,
  maxNameLength: 256,
  maxUriLength: 2048,
  maxResultBytes: 1_048_576,
  maxConcurrentCalls: 4,
  pageSize: 100,
  maxEvents: 100,
  maxAuditRecords: 200,
  maxMessageLength: 2000,
  maxRefusalRecords: 100,
});

/** The limits with the host's overrides applied. Throws `TypeError` for a value that is not a positive integer. */
export function readLimits(overrides: unknown): AgentServerLimits {
  const out: AgentServerLimits = { ...DEFAULT_LIMITS };
  if (overrides === undefined) return out;
  if (overrides === null || typeof overrides !== 'object' || Array.isArray(overrides)) throw new TypeError('limits must be an object');
  for (const key of Object.keys(overrides)) {
    if (!Object.hasOwn(DEFAULT_LIMITS, key)) throw new TypeError(`unknown limit ${JSON.stringify(key)}`);
    const v = (overrides as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new TypeError(`limit ${key} must be a positive integer`);
    (out as unknown as Record<string, number>)[key] = v;
  }
  return out;
}

export type Copied = { ok: true; value: Record<string, unknown> } | { ok: false; message: string };

class Refusal extends Error {}

/**
 * Copies a tool call's arguments into fresh plain JSON within the limits.
 * Keys such as `__proto__` stay ordinary data. Anything that is not JSON
 * data (accessors, symbols, class instances, non-finite numbers, sparse
 * lists, cycles) is refused, as is anything beyond the limits. The size is
 * counted as the copy is made, so an oversized value is refused without
 * being serialized.
 */
export function copyArguments(value: unknown, limits: AgentServerLimits): Copied {
  if (value === undefined || value === null) return { ok: true, value: {} };
  if (typeof value !== 'object' || Array.isArray(value)) return { ok: false, message: 'the arguments must be an object' };
  let nodes = 0;
  let size = 0;
  const seen = new Set<object>();
  const grow = (n: number): void => {
    size += n;
    if (size > limits.maxArgumentBytes) throw new Refusal(`the arguments are larger than ${limits.maxArgumentBytes} bytes`);
  };
  const copy = (v: unknown, depth: number): unknown => {
    if (++nodes > limits.maxArgumentNodes) throw new Refusal(`the arguments hold more than ${limits.maxArgumentNodes} values`);
    if (depth > limits.maxArgumentDepth) throw new Refusal(`the arguments are nested more than ${limits.maxArgumentDepth} levels deep`);
    if (v === null) {
      grow(4);
      return null;
    }
    if (typeof v === 'boolean') {
      grow(5);
      return v;
    }
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new Refusal('the arguments hold a number that is not finite');
      grow(24);
      return v === 0 ? 0 : v;
    }
    if (typeof v === 'string') {
      grow(v.length + 2);
      return v;
    }
    if (typeof v !== 'object') throw new Refusal('the arguments hold a value that is not JSON data');
    if (seen.has(v)) throw new Refusal('the arguments hold a cycle');
    seen.add(v);
    try {
      if (Array.isArray(v)) {
        grow(2);
        const out: unknown[] = [];
        const length = v.length;
        if (length > limits.maxArgumentNodes) throw new Refusal(`the arguments hold more than ${limits.maxArgumentNodes} values`);
        for (let i = 0; i < length; i++) {
          const desc = Object.getOwnPropertyDescriptor(v, i);
          if (desc === undefined) throw new Refusal('the arguments hold a sparse list');
          if (!('value' in desc)) throw new Refusal('the arguments hold an accessor property');
          grow(1);
          out.push(copy(desc.value, depth + 1));
        }
        return out;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new Refusal('the arguments hold an object that is not plain data');
      grow(2);
      const out: Record<string, unknown> = {};
      for (const key of Reflect.ownKeys(v)) {
        if (typeof key !== 'string') throw new Refusal('the arguments hold a symbol key');
        const desc = Object.getOwnPropertyDescriptor(v, key);
        if (desc === undefined || !desc.enumerable) continue;
        if (!('value' in desc)) throw new Refusal('the arguments hold an accessor property');
        if (desc.value === undefined) continue;
        grow(key.length + 4);
        Object.defineProperty(out, key, { value: copy(desc.value, depth + 1), enumerable: true, writable: true, configurable: true });
      }
      return out;
    } finally {
      seen.delete(v);
    }
  };
  try {
    return { ok: true, value: copy(value, 0) as Record<string, unknown> };
  } catch (e) {
    if (e instanceof Refusal) return { ok: false, message: e.message };
    return { ok: false, message: 'the arguments are not JSON data' };
  }
}

/** A string cut to at most `max` characters, never splitting a surrogate pair. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - 3);
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end--;
  return `${text.slice(0, end)}...`;
}

/** JSON text of a value the runtime returned, or undefined when it cannot be written as JSON. */
export function jsonText(value: unknown): string | undefined {
  try {
    const text = JSON.stringify(value === undefined ? null : value);
    return typeof text === 'string' ? text : undefined;
  } catch {
    return undefined;
  }
}
