# Expense filing

> An agent says: "File these receipts and flag anything over policy."

## What it does

A headless app for an agent. The agent reads the receipts itself and calls `fileExpenses` once with merchant, date, amount, currency and category for each. Every expense is checked against the organization's expense policy: per-item and per-day limits, receipt requirements, currency, and likely duplicates. Expenses within policy become ready; the rest are flagged with plain-language problems, and the agent asks the user to justify or withdraw them. `submitClaim` files one claim for everything ready and needs the user's confirmation. While claims are under review, the app checks on them every six hours, marks expenses paid or refused, and reminds the user once a few days before the monthly filing deadline, all without anyone having the app open.

## What it exercises

- **Agent surface only.** No visual or voice surface; the agent surface narrows tools, resources and events and adds instructions.
- **Typed actions.** `fileExpenses` takes `Receipt[]` and returns `Expense[]`; `submitClaim` returns the catalog's `Claim` type.
- **Policy check as derived state and guards.** `findings` is derived from the sourced `policy` and the open expenses; the `review` collection flow uses it to move each expense to `flagged` or `ready`, and the `justify` transition's `allow` requires a real reason.
- **`confirm` on the consequential action.** `submitClaim` cannot run for an agent without a person confirming.
- **Unattended runs.** `pollClaims` (every six hours) and `deadlineReminder` (daily) are `every` rules, backed by a request on `core:scheduler`, whose contract has the `background` trait.
- **Observable events.** `expenseFiled`, `claimSubmitted`, `claimSettled`, `deadlineApproaching` and `flow:review`.
- **Audit trail.** Each expense records who filed it (`filedBy`), on whose behalf (`onBehalfOf`), through which surface, when, and which policy revision it was checked against; the claim carries `policyVersion`. The host's own audit log covers invocations and transitions; see the friction log for what the definition cannot link to.

## Notes

- Receipts are read by the agent, not by the app. A receipt file handle is optional and is passed through to the claim.
- `sample-data.json` gives a policy, three earlier claims and the claim a submission returns. `scheduler` has no operations to sample: the app only holds its grant.
