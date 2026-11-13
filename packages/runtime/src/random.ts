/**
 * Sources of randomness. `random()` and `uuid()` in step expressions, and
 * every id the runtime makes (audit records, grants, instances), come from
 * an injected source.
 */

export interface RandomSource {
  /** A number in [0, 1). */
  random(): number;
  /** A lowercase canonical UUID. */
  uuid(): string;
}

function uuidFromBytes(bytes: number[]): string {
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** The platform's randomness: `crypto.getRandomValues` when present. */
export class SystemRandom implements RandomSource {
  random(): number {
    const c = (globalThis as unknown as { crypto?: { getRandomValues?(a: Uint32Array): Uint32Array } }).crypto;
    if (c?.getRandomValues !== undefined) {
      const a = new Uint32Array(2);
      c.getRandomValues(a);
      return ((a[0]! >>> 5) * 67108864 + (a[1]! >>> 6)) / 9007199254740992;
    }
    return Math.random();
  }

  uuid(): string {
    const c = (globalThis as unknown as { crypto?: { randomUUID?(): string } }).crypto;
    if (c?.randomUUID !== undefined) return c.randomUUID();
    const bytes: number[] = [];
    for (let i = 0; i < 16; i++) bytes.push(Math.floor(this.random() * 256));
    return uuidFromBytes(bytes);
  }
}

/**
 * A deterministic source (mulberry32) for tests and replays. The same seed
 * always yields the same sequence of numbers and UUIDs.
 */
export class SeededRandom implements RandomSource {
  private state: number;

  constructor(seed = 1) {
    this.state = seed >>> 0;
  }

  random(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  uuid(): string {
    const bytes: number[] = [];
    for (let i = 0; i < 16; i++) bytes.push(Math.floor(this.random() * 256));
    return uuidFromBytes(bytes);
  }
}
