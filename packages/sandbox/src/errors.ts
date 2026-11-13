export type CodeErrorCode = 'code.unsupported' | 'code.limit' | 'code.failed';

/**
 * A failure to run a code module. `code` is one of the stable error codes of
 * the specification. `detail`, when present, says what happened: for a module
 * that threw, the thrown error's name and message; for a limit, which limit.
 * It never contains host stack traces or host paths.
 */
export class CodeError extends Error {
  readonly code: CodeErrorCode;
  readonly detail?: string;

  constructor(code: CodeErrorCode, message: string, detail?: string) {
    super(message);
    this.name = 'CodeError';
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

export type LimitKind = 'time' | 'memory' | 'stack' | 'input' | 'output' | 'source';

const LIMIT_MESSAGES: Record<LimitKind, string> = {
  time: 'The code module exceeded its time limit',
  memory: 'The code module exceeded its memory limit',
  stack: 'The code module exceeded its stack limit',
  input: 'The code module input is too large',
  output: 'The code module result is too large',
  source: 'The code module source is too large',
};

export function limitError(kind: LimitKind, detail: string): CodeError {
  return new CodeError('code.limit', LIMIT_MESSAGES[kind], detail);
}

export function failedError(detail: string): CodeError {
  return new CodeError('code.failed', 'The code module failed', detail);
}
