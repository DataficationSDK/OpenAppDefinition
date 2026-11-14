/**
 * Time zones of the IANA time zone database, read from the host's `Intl`
 * data. Offsets are found by formatting an instant in the zone; converting a
 * local date and time to an instant follows the rules of "Time zones" in
 * expressions.md: a local time that occurs twice gives the earlier instant,
 * and one that does not occur is moved forward by the length of the gap.
 */
import { MS_PER_DAY, daysFromCivil } from './dates.ts';

/**
 * Current IANA names that the host's data may list under an older name (and
 * so leave out of `Intl.supportedValuesOf`), spelled exactly as the time zone
 * database spells them, the names of Coordinated Universal Time, and the
 * fixed-offset zones `Etc/GMT+1` to `Etc/GMT+12` and `Etc/GMT-1` to
 * `Etc/GMT-14` (added below). A link name that is in neither this table nor the host's
 * list is refused as unknown, because `Intl` would accept it in any letter
 * case and its exact spelling cannot be checked.
 */
const CURRENT_NAMES: readonly string[] = [
  'Etc/UTC',
  'Etc/GMT',
  'GMT',
  'America/Argentina/Buenos_Aires',
  'America/Argentina/Catamarca',
  'America/Argentina/Cordoba',
  'America/Argentina/Jujuy',
  'America/Argentina/Mendoza',
  'America/Indiana/Indianapolis',
  'America/Kentucky/Louisville',
  'America/Nuuk',
  'Asia/Ho_Chi_Minh',
  'Asia/Kathmandu',
  'Asia/Kolkata',
  'Asia/Yangon',
  'Atlantic/Faroe',
  'Europe/Kyiv',
  'Pacific/Chuuk',
  'Pacific/Kanton',
  'Pacific/Pohnpei',
];

let exactNames: Set<string> | undefined;

/** Every name whose exact spelling is known: the host's list, `UTC`, and the table above. */
function knownSpellings(): Set<string> {
  if (!exactNames) {
    let listed: string[] = [];
    try {
      listed = Intl.supportedValuesOf('timeZone');
    } catch {
      listed = [];
    }
    const fixedOffsets: string[] = [];
    for (let h = 1; h <= 14; h++) {
      fixedOffsets.push(`Etc/GMT-${h}`);
      if (h <= 12) fixedOffsets.push(`Etc/GMT+${h}`);
    }
    exactNames = new Set([...listed, 'UTC', ...CURRENT_NAMES, ...fixedOffsets]);
  }
  return exactNames;
}

const formatters = new Map<string, Intl.DateTimeFormat | null>();
const FORMATTER_LIMIT = 128;

/**
 * The formatter that reads the wall clock of a zone, or `null` when the host
 * does not know the zone. Names are matched exactly, case-sensitively: only
 * names spelled as the host lists them, `UTC`, and the current names above
 * are accepted, and only when the host's data has the zone.
 */
function zoneFormatter(zone: string): Intl.DateTimeFormat | null {
  const hit = formatters.get(zone);
  if (hit !== undefined) return hit;
  let f: Intl.DateTimeFormat | null = null;
  if (zone.length <= 64 && knownSpellings().has(zone)) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        calendar: 'gregory',
        numberingSystem: 'latn',
        hourCycle: 'h23',
        era: 'short',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      f = null;
    }
  }
  if (formatters.size >= FORMATTER_LIMIT) {
    const oldest = formatters.keys().next();
    if (!oldest.done) formatters.delete(oldest.value);
  }
  formatters.set(zone, f);
  return f;
}

/** True when the host knows the zone name. */
export function isKnownZone(zone: string): boolean {
  return zoneFormatter(zone) !== null;
}

/**
 * The local wall-clock time in `zone` at instant `ms`, as milliseconds since
 * 1970-01-01T00:00 of that local calendar. Returns `undefined` for an
 * unknown zone.
 */
export function wallTime(zone: string, ms: number): number | undefined {
  const f = zoneFormatter(zone);
  if (!f) return undefined;
  const milli = ((ms % 1000) + 1000) % 1000;
  const parts = f.formatToParts(new Date(ms - milli));
  let y = 0;
  let mo = 1;
  let d = 1;
  let h = 0;
  let mi = 0;
  let s = 0;
  let bc = false;
  for (const p of parts) {
    switch (p.type) {
      case 'year':
        y = Number(p.value);
        break;
      case 'month':
        mo = Number(p.value);
        break;
      case 'day':
        d = Number(p.value);
        break;
      case 'hour':
        h = Number(p.value);
        break;
      case 'minute':
        mi = Number(p.value);
        break;
      case 'second':
        s = Number(p.value);
        break;
      case 'era':
        bc = p.value.startsWith('B');
        break;
      default:
        break;
    }
  }
  if (bc) y = 1 - y;
  return daysFromCivil(y, mo, d) * MS_PER_DAY + ((h * 60 + mi) * 60 + s) * 1000 + milli;
}

/** Offset of `zone` from UTC at instant `ms`, in milliseconds. */
function offsetAt(zone: string, ms: number): number | undefined {
  const w = wallTime(zone, ms);
  return w === undefined ? undefined : w - ms;
}

/**
 * The instant at which the clocks in `zone` show the local time `local`
 * (milliseconds of the local calendar). Returns `undefined` for an unknown
 * zone.
 */
export function instantOf(zone: string, local: number): number | undefined {
  const before = offsetAt(zone, local - MS_PER_DAY);
  const after = offsetAt(zone, local + MS_PER_DAY);
  if (before === undefined || after === undefined) return undefined;
  const candidates: number[] = [];
  for (const o of before === after ? [before] : [before, after]) {
    const t = local - o;
    if (wallTime(zone, t) === local) candidates.push(t);
  }
  // A time shown twice gives the earlier instant.
  if (candidates.length > 0) return Math.min(...candidates);
  // A time that is skipped is moved forward by the length of the gap, which is
  // where the offset in force before the change puts it.
  return local - before;
}
