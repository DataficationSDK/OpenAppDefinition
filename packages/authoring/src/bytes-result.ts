/**
 * The result shared by `fetchBytes` and `readFileBytes`: the bytes and where
 * they came from, or a refusal with a code from a closed list and one
 * sentence a person can read. A refusal never repeats anything a response or
 * a file holds.
 */

/**
 * Why bytes were not brought in.
 *
 * From the web: `off` fetching is switched off; `bad-address` the address is
 * not a complete web address or names a user name or password; `not-https`
 * the address (or a redirect) is not `https`; `not-listed` the host of the
 * address (or a redirect) is not on the caller's list of hosts; `not-public`
 * the address (or a redirect) is, by the address or the shape of the name
 * alone, on this computer or a local or private network; `no-name` the host
 * name was not found on the public internet (it does not resolve, or it
 * resolves to an address that is not public: the two are one code, so that
 * the codes do not tell which names exist on the person's own network);
 * `no-connection` no connection was made or
 * it ended before the whole answer arrived; `timeout` no answer in time;
 * `certificate` the server's certificate was not accepted; `status` the
 * server answered with a status other than 200 (in `status`);
 * `too-many-redirects` more redirects than are followed, or a circle of them;
 * `too-large` more bytes than the limit (in `size` where it is known).
 *
 * From a file: `bad-path` the path is not a full path; `wrong-ending` the
 * path, or the target of a link, does not end in one of the caller's
 * endings; `unreadable` nothing
 * is there or this account may not read it; `not-a-file` the place holds a
 * folder, a device, a socket or a pipe; `link` the place holds a link to a
 * link; `too-large` the file is larger than the limit (in `size`).
 */
export type BytesRefusalCode =
  | 'off'
  | 'bad-address'
  | 'not-https'
  | 'not-listed'
  | 'not-public'
  | 'no-name'
  | 'no-connection'
  | 'timeout'
  | 'certificate'
  | 'status'
  | 'too-many-redirects'
  | 'too-large'
  | 'bad-path'
  | 'wrong-ending'
  | 'unreadable'
  | 'not-a-file'
  | 'link';

export interface BytesTaken {
  ok: true;
  /** The bytes, exactly as they arrived; nothing has judged what they are. */
  bytes: Uint8Array;
  /** The address the bytes finally came from, after redirects; or the path of the file read, after a link. */
  from: string;
  /** The media type the server named, for a message only, never for a decision. Absent for a file. */
  mediaType?: string;
}

export interface BytesRefused {
  ok: false;
  code: BytesRefusalCode;
  /** One sentence a person can read. */
  message: string;
  /** With `status`: the status the server answered with. */
  status?: number;
  /** With `too-large`: the size in bytes, when the server or the file system said it. */
  size?: number;
}

export type BytesResult = BytesTaken | BytesRefused;

export function refusal(code: BytesRefusalCode, message: string, extra: { status?: number; size?: number } = {}): BytesRefused {
  return { ok: false, code, message, ...extra };
}

/** A limit in bytes as given, or 0 when what was given is not a whole number of bytes. */
export function byteLimit(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
