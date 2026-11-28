/**
 * A demonstration provider for `com.example.finance:accounts`, the bank
 * contract of the examples: it keeps the accounts and transactions it is
 * given, answers `listTransactions` by every filter the contract defines and
 * `getBalance` for the account asked, and books the transactions it is told
 * to post later on the host's clock.
 *
 * Starting data:
 *
 * ```json
 * {
 *   "accounts": [ { "id": "acct-1", "name": "Holiday saver", "kind": "savings", "currency": "USD", "balance": 1200 } ],
 *   "transactions": [ { "id": "txn-1", "accountId": "acct-1", "accountKind": "savings", "date": "2026-11-10", "amount": 250, "currency": "USD", "description": "Payday transfer", "pending": false } ],
 *   "later": [ { "after": "PT3S", "transaction": { "id": "txn-2", "accountId": "acct-1", "accountKind": "savings", "amount": 25, "currency": "USD", "description": "Round-up savings", "pending": false } } ]
 * }
 * ```
 *
 * `accounts` is required, each an account of the contract with its current
 * `balance`; `transactions` are those booked before; `later` are booked a
 * delay after the data is first used, dated the day they are booked in the
 * provider's time zone (so they give no `date`).
 */
import { catalogTypeContext, validateValue } from '@openappdefinition/core';
import type { Catalog, TypeContext } from '@openappdefinition/core';
import { moveDates } from './dates.ts';
import { cents, delayProblem, demoProvider, idProblems, listProblems, seedShape } from './demo.ts';
import type { Announce, DemoData, DemoKind, DemoOptions, DemoProblem, DemoProvider, DemoSpec, Due } from './demo.ts';
import type { RecordValue } from './records.ts';
import { durationMs, fail, hasOwn, isObject } from './util.ts';

export const FINANCE_CONTRACT = 'com.example.finance:accounts';

/** The bounds of the demonstration bank. */
export const FINANCE_LIMITS = Object.freeze({
  /** Most accounts. */
  accounts: 20,
  /** Most transactions the starting data may hold. */
  transactions: 2000,
  /** Most transactions to be booked later. */
  later: 100,
});

const KEYS = ['accounts', 'transactions', 'later'] as const;
const EXAMPLE = '{ "accounts": [ { "id": "acct-1", "name": "Savings", "kind": "savings", "currency": "USD", "balance": 0 } ] }';
const PLACEHOLDER_DATE = '2000-01-01';

function seedProblems(seed: unknown, ctx: TypeContext): DemoProblem[] {
  const problems = seedShape(seed, KEYS, ['accounts'], EXAMPLE);
  if (!isObject(seed) || problems.some((p) => p.at === '' && !p.message.includes('needs'))) return problems;
  const accounts = new Map<string, Record<string, unknown>>();
  if (hasOwn(seed, 'accounts')) {
    const list = seed['accounts'];
    if (!Array.isArray(list) || list.length === 0) problems.push({ at: 'accounts', message: `accounts must be a list of 1 to ${FINANCE_LIMITS.accounts} accounts, each with its balance` });
    else if (list.length > FINANCE_LIMITS.accounts) problems.push({ at: 'accounts', message: `accounts holds at most ${FINANCE_LIMITS.accounts} accounts, and this one has ${list.length}; give fewer` });
    else {
      list.forEach((a, i) => {
        if (!isObject(a)) {
          problems.push({ at: `accounts.${i}`, message: 'each account is an account of the contract with its current balance' });
          return;
        }
        const { balance, ...account } = a;
        if (typeof balance !== 'number' || !Number.isFinite(balance)) problems.push({ at: `accounts.${i}.balance`, message: 'each account gives its current balance, a number in its currency' });
        const issues = validateValue(ctx, 'Account', account);
        if (issues.length > 0) problems.push({ at: `accounts.${i}${issues[0]!.pointer.replace(/\//g, '.')}`, message: issues[0]!.message });
        else if (typeof a['id'] === 'string' && !accounts.has(a['id'])) accounts.set(a['id'], a);
      });
      problems.push(...idProblems(list, 'accounts', (a) => (isObject(a) ? a['id'] : undefined)));
    }
  }
  /** A transaction names an account of the list, of its kind and in its currency. */
  const belongs = (t: Record<string, unknown>, at: string): void => {
    const account = accounts.get(String(t['accountId']));
    if (account === undefined) problems.push({ at: `${at}.accountId`, message: `${String(t['accountId'])} is not one of the accounts` });
    else if (account['kind'] !== t['accountKind']) problems.push({ at: `${at}.accountKind`, message: `the account ${String(t['accountId'])} is a ${String(account['kind'])} account` });
    else if (account['currency'] !== t['currency']) problems.push({ at: `${at}.currency`, message: `the account ${String(t['accountId'])} is in ${String(account['currency'])}` });
  };
  const ids = new Map<string, string>();
  if (hasOwn(seed, 'transactions')) {
    const list = seed['transactions'];
    const found = listProblems(ctx, list, 'transactions', 'Transaction', FINANCE_LIMITS.transactions, 'transactions');
    problems.push(...found);
    if (found.length === 0 && Array.isArray(list)) {
      problems.push(...idProblems(list, 'transactions', (t) => (isObject(t) ? t['id'] : undefined), ids));
      list.forEach((t, i) => belongs(t as Record<string, unknown>, `transactions.${i}`));
    }
  }
  if (hasOwn(seed, 'later')) {
    const list = seed['later'];
    if (!Array.isArray(list)) problems.push({ at: 'later', message: 'later must be a list of { "after": "<duration>", "transaction": { ... } }' });
    else if (list.length > FINANCE_LIMITS.later) problems.push({ at: 'later', message: `later holds at most ${FINANCE_LIMITS.later} transactions, and this one has ${list.length}; give fewer` });
    else {
      list.forEach((l, i) => {
        const at = `later.${i}`;
        if (!isObject(l)) {
          problems.push({ at, message: 'each of later is { "after": "<duration>", "transaction": { ... } }' });
          return;
        }
        for (const k of Object.keys(l)) if (k !== 'after' && k !== 'transaction') problems.push({ at: `${at}.${k}`, message: `each of later holds only after and transaction; remove ${k}` });
        const delay = delayProblem(l['after']);
        if (delay !== undefined) problems.push({ at: `${at}.after`, message: delay });
        const t = l['transaction'];
        if (!isObject(t)) {
          problems.push({ at: `${at}.transaction`, message: 'the transaction to book, as the contract has it but with no date' });
          return;
        }
        if (hasOwn(t, 'date')) {
          problems.push({ at: `${at}.transaction.date`, message: 'a transaction booked later is booked on the day it is booked; remove date' });
          return;
        }
        const issues = validateValue(ctx, 'Transaction', { ...t, date: PLACEHOLDER_DATE });
        if (issues.length > 0) problems.push({ at: `${at}.transaction${issues[0]!.pointer.replace(/\//g, '.')}`, message: issues[0]!.message });
        else belongs(t, `${at}.transaction`);
      });
      problems.push(...idProblems(list, 'later', (l) => (isObject(l) && isObject(l['transaction']) ? l['transaction']['id'] : undefined), ids));
    }
  }
  return problems;
}

function accountOf(data: DemoData, id: unknown): RecordValue {
  const r = typeof id === 'string' ? data.get(`account:${id}`) : null;
  if (r === null) fail(`there is no account ${JSON.stringify(String(id).slice(0, 64))}; listAccounts gives the ids of the accounts`);
  return r;
}

const spec: DemoSpec = {
  contract: FINANCE_CONTRACT,
  idSuffix: 'finance',
  operations: ['listAccounts', 'listTransactions', 'getBalance'],
  events: ['transactionPosted'],
  seedProblems,
  start(seed, ctx, now, days) {
    const accounts = (seed['accounts'] as Record<string, unknown>[]).map((a) => {
      const { balance, ...account } = a;
      return { id: `account:${String(a['id'])}`, kind: 'account', account, balance } as RecordValue;
    });
    const given = Array.isArray(seed['transactions']) ? (moveDates(ctx, 'Transaction[]', seed['transactions'], days) as Record<string, unknown>[]) : [];
    // The starting data lists the newest first; a later one in the list is booked earlier.
    const transactions = given.map((t, i) => ({ id: `txn:${String(t['id'])}`, kind: 'txn', seq: given.length - i, transaction: t }) as RecordValue);
    const later = (Array.isArray(seed['later']) ? seed['later'] : []) as { after: string; transaction: Record<string, unknown> }[];
    const due: Due[] = [];
    const waiting = later.map((l) => {
      due.push({ at: now + durationMs(l.after), ref: String(l.transaction['id']) });
      return { id: `later:${String(l.transaction['id'])}`, kind: 'later', transaction: l.transaction } as RecordValue;
    });
    return { records: [...accounts, ...transactions, ...waiting], meta: { seq: given.length }, due };
  },
  call(operation, input, data) {
    switch (operation) {
      case 'listAccounts':
        return data.all('account').map((r) => r['account']);
      case 'getBalance':
        return cents(Number(accountOf(data, input['accountId'])['balance']));
      case 'listTransactions': {
        const kind = input['accountKind'];
        const direction = input['direction'];
        const since = input['since'] as string | undefined;
        const until = input['until'] as string | undefined;
        const limit = input['limit'] as number;
        return data
          .all('txn')
          .map((r) => ({ t: r['transaction'] as Record<string, unknown>, seq: Number(r['seq']) }))
          .filter(({ t }) => {
            const amount = t['amount'] as number;
            const date = t['date'] as string;
            if (kind !== 'any' && t['accountKind'] !== kind) return false;
            if (direction === 'in' && !(amount > 0)) return false;
            if (direction === 'out' && !(amount < 0)) return false;
            if (since !== undefined && date < since) return false;
            if (until !== undefined && date > until) return false;
            return true;
          })
          .sort((a, b) => (a.t['date'] === b.t['date'] ? b.seq - a.seq : String(b.t['date']) < String(a.t['date']) ? -1 : 1))
          .slice(0, limit)
          .map(({ t }) => t);
      }
    }
    return fail(`no operation ${operation}`);
  },
  due(ref, data, at, day): Announce[] {
    const waiting = data.get(`later:${ref}`);
    if (waiting === null) return [];
    // Booked already by a try the store refused part of: only what is left is done.
    if (data.get(`txn:${ref}`) !== null) {
      data.remove(`later:${ref}`);
      return [];
    }
    const transaction: Record<string, unknown> = { ...(waiting['transaction'] as Record<string, unknown>), date: day(at) };
    const seq = Number(data.meta['seq'] ?? 0) + 1;
    data.meta['seq'] = seq;
    // The transaction first, so that a try the store refuses after it never books it twice.
    data.put({ id: `txn:${ref}`, kind: 'txn', seq, transaction } as RecordValue);
    const account = data.get(`account:${String(transaction['accountId'])}`);
    if (account !== null && transaction['pending'] !== true) data.put({ ...account, balance: cents(Number(account['balance']) + (transaction['amount'] as number)) } as RecordValue);
    data.remove(`later:${ref}`);
    const amount = transaction['amount'] as number;
    return [{ event: 'transactionPosted', payload: { transaction, accountKind: transaction['accountKind'], direction: amount < 0 ? 'out' : 'in' }, person: data.person }];
  },
};

/** A demonstration provider of `com.example.finance:accounts`. */
export function financeDemoProvider(options: DemoOptions): DemoProvider {
  return demoProvider(spec, options);
}

export const FINANCE_DEMO: DemoKind = {
  contract: FINANCE_CONTRACT,
  major: 1,
  holds: 'the accounts with their balances, the transactions booked before and those booked later',
  seedProblems: (seed: unknown, catalog: Catalog) => seedProblems(seed, catalogTypeContext(catalog)),
  provider: financeDemoProvider,
};
