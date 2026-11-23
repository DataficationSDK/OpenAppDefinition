/**
 * The data model of issued grants, requests and authorization results.
 *
 * Every value here is plain JSON so that a host can persist it and a person
 * or agent can inspect it.
 */

export type PrincipalKind = 'person' | 'agent' | 'app';

/** The person behind a principal, as expressions see it in `user.person`. */
export interface PersonRef {
  id: string;
  name: string;
}

/**
 * A person, agent or app, as expressions see it in `user`. `person` is
 * optional on input: the grant store derives it with `personOf` and refuses
 * a principal whose `person` disagrees with what it derives.
 */
export interface Principal {
  id: string;
  kind: PrincipalKind;
  name?: string;
  roles: string[];
  onBehalfOf: Principal | null;
  person?: PersonRef | null;
}

/** A principal named by identity only. */
export interface PrincipalRef {
  id: string;
  kind: PrincipalKind;
}

/** One installed instance of an app definition. */
export interface AppRef {
  id: string;
  instance: string;
}

/** At most `count` uses per sliding window of length `per` (an ISO 8601 duration). */
export interface Rate {
  count: number;
  per: string;
}

/** What a definition asks for: structurally an entry of its `grants` section. */
export interface GrantRequest {
  capability?: string;
  code?: string;
  scopes?: string[];
  /** Names of operations and events of the capability. When given, the grant covers only these. */
  operations?: string[];
  reason: string;
  where?: string;
  rate?: Rate;
  duration?: string;
  required?: boolean;
}

/**
 * How a parent narrows a part's request, or how an approver narrows a request
 * when deciding on it. `false` declines.
 */
export type Attenuation =
  | false
  | {
      scopes?: string[];
      operations?: string[];
      where?: string;
      rate?: Rate;
      duration?: string;
    };

/** An approver's decision on a request: `false` declines, an object approves with optional narrowing. */
export type Decision = Attenuation;

export type GrantKind =
  /** An app may call operations of one bound capability, for the instance or for one person. */
  | 'capability'
  /** An app may run one of its code modules, as the text it was approved with. */
  | 'code'
  /** A principal may use an app: invoke actions, read resources, hold roles. */
  | 'access'
  /** A principal may approve capability requests on someone's behalf, within bounds. */
  | 'authority';

export interface IssuedGrant {
  id: string;
  kind: GrantKind;
  /** The app instance (capability, code, access). */
  app?: AppRef;
  /** Name of the definition's request (capability, code). */
  request?: string;
  /** Part path when the request came from an included definition. */
  part?: string[];
  /**
   * What the request was when it was approved, as an opaque string the host
   * chose (capability, code; required on both). The store never interprets
   * it; it compares it exactly to withdraw kept grants whose request changed.
   */
  basis?: string;
  /**
   * The person a personal grant is for (capability). Absent on a grant for
   * the instance. A personal grant covers only work done on that person's
   * behalf.
   */
  person?: PrincipalRef;
  /** Alias of the capability in the app (capability). */
  capability?: string;
  /** `catalogId:contractName` (capability, authority). */
  contract?: string;
  /** The capability's configured origin, when its contract has the egress trait. */
  origin?: string;
  /** Scope names (capability, authority). */
  scopes?: string[];
  /** Operation and event names the grant is limited to, within its scopes (capability). */
  operations?: string[];
  /** Code module name (code). */
  code?: string;
  /** Digest of the module text the grant was issued for, `sha256-` and base64url (code). */
  digest?: string;
  /** Actions the holder may invoke (access). */
  actions?: string[] | '*';
  /** State entries the holder may read (access). */
  resources?: string[] | '*';
  /** Roles the holder has in the instance; `'*'` is every declared role (access). */
  roles?: string[] | '*';
  /** Conjunction: every entry must evaluate to exactly `true`. */
  where: string[];
  rate?: Rate;
  holder: PrincipalRef;
  issuer: PrincipalRef;
  /** The grant this one was derived from. */
  parent?: string;
  issuedAt: string;
  expiresAt?: string;
  revokedAt?: string;
}

/** Codes of a refused authorization, from the core error list. */
export type DenialCode = 'grant.denied' | 'grant.expired' | 'grant.rateLimited';

/**
 * The outcome of an authorization. A refusal's `reason` is meant to be shown
 * and never names a grant id or the text of a condition; `grantId`, when
 * present, is the grant that came closest to allowing the use, for audit
 * records.
 */
export type AuthorizationResult =
  | { allowed: true; grant: IssuedGrant }
  | { allowed: false; code: DenialCode; reason: string; grantId?: string };

/**
 * When the rates of the grants a use would be authorized through allow it
 * (`GrantStore.rateAllowsAt`). `at` is a canonical UTC datetime on the
 * store's clock: the store's present instant for `now`, a later one for
 * `later`. `never` says the use will not be allowed however long one
 * waits, with the code and reason the refusal would carry; `grantId`, as in
 * a refusal, is the grant that came closest.
 */
export type RateAllowance =
  | { when: 'now'; at: string }
  | { when: 'later'; at: string }
  | { when: 'never'; code: DenialCode; reason: string; grantId?: string };

export type InvalidReason =
  | 'unknown'
  | 'revoked'
  | 'expired'
  | 'notYetValid'
  | 'ancestorRevoked'
  | 'ancestorExpired'
  | 'ancestorNotYetValid'
  | 'clock';

export type Validity = { valid: true } | { valid: false; reason: InvalidReason; grant?: string };
