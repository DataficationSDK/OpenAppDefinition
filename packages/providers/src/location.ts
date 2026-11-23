/**
 * Reference provider for `org.openappdefinition.core:location`.
 *
 * Positions come from a host-supplied source. `precision: "approximate"`
 * (the default) snaps the position to the centre of a fixed grid cell of
 * 0.02 degrees (about 2.2 km north to south) and reports an accuracy of at
 * least 2 km, so the precise value never leaves the provider and repeated
 * requests from one place give the same answer.
 *
 * Location is personal: the position is that of the device of the person
 * the call is made for, and the source is told who that is. `maxAge` lets a
 * position measured for the same person by the same app instance within
 * that age be reused instead of measuring again; positions are never shared
 * between people or between app instances.
 */
import { SystemClock } from '@openappdefinition/runtime';
import type { AppRef, CapabilityProvider, Clock, PersonRef, Principal, ProviderInstance } from '@openappdefinition/runtime';
import {
  guarded,
  CORE_CATALOG,
  CORE_VERSION,
  Connection,
  clockMs,
  durationMs,
  fail,
  hostCallback,
  instanceKey,
  isObject,
  limitOption,
  readConnect,
  readEnum,
  readInput,
  readPrincipal,
  readSignal,
  requirePerson,
  unavailable,
  throwIfAborted,
  DEFAULT_PROVIDER_NAMES,
  providerName,
} from './util.ts';

export interface GeoPoint {
  latitude: number;
  longitude: number;
  accuracy?: number;
}

export interface PositionRequest {
  precision: 'approximate' | 'precise';
  /** The person whose device's position is asked for. */
  person: PersonRef;
  app: AppRef;
  alias: string;
  principal: Principal;
  signal: AbortSignal | undefined;
}

export interface LocationOptions {
  id?: string;
  /** The name a person is shown for this provider when asked for a permission: plain text, at most 80 characters. Default: "This device's location". */
  name?: string;
  clock?: Clock;
  /**
   * Measures the position of the device of `request.person`. The provider
   * coarsens it when the app asked for an approximate one. Without a
   * source, `current` fails with `capability.unavailable`: nothing answers
   * for the person's device.
   */
  source?: (request: PositionRequest) => GeoPoint | Promise<GeoPoint>;
  /** Most remembered positions (one per instance and person); the least recently measured is forgotten first. Default 10000. */
  maxRemembered?: number;
  /** Most bytes the remembered positions take, keys counted. Default 2 MiB. */
  maxRememberedBytes?: number;
}

export interface LocationProvider extends CapabilityProvider {}

export const APPROXIMATE_CELL_DEGREES = 0.02;
export const APPROXIMATE_ACCURACY_METERS = 2000;

function checkPoint(p: unknown): GeoPoint {
  if (!isObject(p)) fail('the position could not be determined');
  const { latitude, longitude, accuracy } = p as Record<string, unknown>;
  if (typeof latitude !== 'number' || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) fail('the position could not be determined');
  if (typeof longitude !== 'number' || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) fail('the position could not be determined');
  if (accuracy !== undefined && (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0)) fail('the position could not be determined');
  return accuracy === undefined ? { latitude, longitude } : { latitude, longitude, accuracy };
}

function snap(value: number, limit: number): number {
  const cell = Math.floor((value + limit) / APPROXIMATE_CELL_DEGREES);
  const centre = cell * APPROXIMATE_CELL_DEGREES + APPROXIMATE_CELL_DEGREES / 2 - limit;
  // Rounding keeps the result free of floating point noise that would carry information.
  return Math.min(limit, Math.max(-limit, Math.round(centre * 1e6) / 1e6));
}

/** Reduces a position to the centre of its grid cell. */
export function coarsen(p: GeoPoint): GeoPoint {
  return {
    latitude: snap(p.latitude, 90),
    longitude: snap(p.longitude, 180),
    accuracy: Math.max(APPROXIMATE_ACCURACY_METERS, Math.ceil(p.accuracy ?? 0)),
  };
}

export function locationProvider(options: LocationOptions = {}): LocationProvider {
  const clock = options.clock ?? new SystemClock();
  const source = options.source;
  const maxRemembered = limitOption(options.maxRemembered, 'maxRemembered', 10_000);
  const maxRememberedBytes = limitOption(options.maxRememberedBytes, 'maxRememberedBytes', 2 * 1024 * 1024);
  const lastKnown = new Map<string, { point: GeoPoint; at: number; precise: boolean }>();
  let rememberedBytes = 0;
  /** What one remembered position costs: its key and four numbers. */
  const cost = (key: string): number => key.length + 64;

  return {
    id: options.id ?? 'org.openappdefinition.providers.location',
    name: providerName(options.name, DEFAULT_PROVIDER_NAMES.location),
    contract: `${CORE_CATALOG}:location`,
    version: CORE_VERSION,
    pricing: { model: 'free' },
    connect(_config: unknown, ctx: unknown): ProviderInstance {
      const { app, alias } = readConnect(ctx);
      const instance = instanceKey(app);
      const conn = new Connection();
      return guarded({
        async call(operation, input, callCtx) {
          conn.check();
          const signal = readSignal(callCtx);
          throwIfAborted(signal);
          const principal = readPrincipal(callCtx);
          const person = requirePerson(callCtx, 'the position');
          const key = JSON.stringify([instance, person.id]);
          if (operation !== 'current') fail(`location has no operation ${JSON.stringify(String(operation).slice(0, 64))}`);
          const v = readInput(input, 'current', ['precision', 'maxAge']);
          const precision = readEnum(v['precision'], 'precision', ['approximate', 'precise'] as const, 'approximate');
          let maxAge: number | undefined;
          if (v['maxAge'] !== undefined) {
            maxAge = durationMs(v['maxAge']);
            if (!Number.isFinite(maxAge)) fail('maxAge must be a duration such as PT5M');
          }
          const now = clockMs(clock);
          const cached = lastKnown.get(key);
          let point: GeoPoint;
          let precise: boolean;
          if (maxAge !== undefined && cached !== undefined && now - cached.at <= maxAge && (cached.precise || precision === 'approximate')) {
            point = cached.point;
            precise = cached.precise;
          } else {
            if (source === undefined) unavailable('this host cannot tell where a device is');
            const raw = await hostCallback(() => source({ precision, person: { ...person }, app: { ...app }, alias, principal, signal }), signal, 'the position could not be determined');
            conn.check();
            point = checkPoint(raw);
            precise = precision === 'precise';
            // An approximate request keeps only the coarsened value, so a later precise request measures again.
            if (!precise) point = coarsen(point);
            if (lastKnown.delete(key)) rememberedBytes -= cost(key);
            lastKnown.set(key, { point, at: now, precise });
            rememberedBytes += cost(key);
            while (lastKnown.size > maxRemembered || rememberedBytes > maxRememberedBytes) {
              const oldest = lastKnown.keys().next().value as string;
              lastKnown.delete(oldest);
              rememberedBytes -= cost(oldest);
            }
          }
          return precision === 'approximate' ? coarsen(point) : { ...point };
        },
        dispose: () => {
          conn.dispose();
        },
      });
    },
  };
}
