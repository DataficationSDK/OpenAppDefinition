# Expense filing

> An agent says: "File these receipts and flag anything over policy."

## What it does

An app used mostly by an agent, with one small screen for its person. The agent reads the receipts itself and calls `fileExpenses` once with merchant, date, amount, currency and category for each. Every expense is checked against the organization's expense policy: per-item and per-day limits, receipt requirements, currency, and likely duplicates. The receipts of one call are checked once all of them are on file, so two that look alike are both flagged, and so is every meal of a day over its limit. Expenses within policy become ready; the rest are flagged with plain-language problems, and the agent asks the user to justify or withdraw them. `submitClaim` files one claim for everything ready and needs the user's confirmation. While claims are under review, the app checks on them every six hours, marks expenses paid or refused, tells the user when a claim is paid or refused, and reminds them once a few days before the monthly filing deadline. Once the user allows it, this also happens while nobody has the app open.

What the person sees, on one page titled "Expenses":

- figures in the title band: the total ready to claim, how many expenses need a reason, how many are on a claim, and the next filing deadline;
- every filed expense in a table (merchant, status as a badge in words such as "Needs a reason" or "Ready to claim", amount in its own currency, date). Picking one opens it beside the list with its amount, date, purpose, who filed it and when, its receipt and its claim, the policy problems found, and what the person can do: give a reason for an expense outside the policy, or withdraw it;
- a button to file a receipt by hand, and one to file a claim for everything ready, which asks for confirmation in place before anything is sent.

The descriptions of the actions are what a person reads when the agent asks to run one, so each says what it does and what cannot be undone.

## What it asks for

Three permissions: reading the expense policy, following the claims you filed (at most 12 checks a day), and filing claims in your name (at most 5 a day, for 90 days; each claim still needs your confirmation). A host with a real expense system asks for them when the app first opens; the reference hosts answer from a demonstration expense system and give them without asking.

Two more are optional. The reference hosts show reminders inside the app and give them without asking; a host that asks for them asks when something you do first needs one, for example when your agent, acting for you while you have the app open, checks the claims and finds one paid. What your agent did waits for your answer and then goes on: allowed, the reminder is sent; declined, it is not, and you are not asked again; closed without an answer, it is not sent this time; you are asked again the next time something you do yourself needs one, and the next time your agent's work does once the app has started again. A reminder that time brings on its own, such as the filing deadline or the six-hourly check, asks nobody: until you allow reminders it is not sent, and the page does not say so. Running while nobody has the app open is work that time starts on its own, so it too asks nobody: until you turn it on in App info, the six-hourly check and the deadline reminder run only while the app is open. Turn either on in App info.

## Run it

From the repository's root, with an agent beside you:

```sh
node packages/cli/bin/oad.js run examples/expense-agent/expense-agent.oad.json --agent
```

It prints the address of your page, where the agent is served and a client configuration for it. Give the agent receipts to read; the policy and the claims come from `sample-data.json`. When the agent files a claim, you are asked on your page.

## What it exercises

- **An agent surface with a small visual one.** The agent surface narrows tools, resources and events and adds instructions; the visual surface shows the same expenses to the person, with a record opened beside its list and view state for the forms.
- **Typed actions.** `fileExpenses` takes `Receipt[]` and returns `Expense[]`; `submitClaim` returns the catalog's `Claim` type.
- **Policy check as derived state and guards.** `findings` is derived from the sourced `policy` and the open expenses; the `review` collection flow uses it to move each expense to `flagged` or `ready`, and the `justify` transition's `allow` requires a real reason.
- **`confirm` on the consequential action.** `submitClaim` cannot run for an agent without a person confirming.
- **Unattended runs.** `pollClaims` (every six hours) and `deadlineReminder` (daily) are `every` rules, backed by a request on `core:scheduler`, whose contract has the `background` trait.
- **Observable events.** `expenseFiled`, `claimSubmitted`, `claimSettled`, `deadlineApproaching` and `flow:review`.
- **Audit trail.** Each expense records who filed it (`filedBy`), on whose behalf (`onBehalfOf`), through which surface, when, and which policy revision it was checked against; the claim carries `policyVersion`. The host's own audit log covers invocations and transitions; see the friction log for what the definition cannot link to.

## Notes

- Receipts are read by the agent, not by the app. A receipt file handle is optional and is passed through to the claim.
- `sample-data.json` gives the expense system as starting data for the host's demonstration expense system (`$demo`): a policy, three earlier claims, and how a claim filed is reviewed, approved a minute after it is filed and paid a minute later. Each claim filed is a claim of its own, numbered after the earlier ones, with the total and the references of its own lines and the time it was filed; it is kept with the app's data, listed with the earlier ones, and its review raises `claimUpdated`, so the app marks the expenses on it paid and tells you. The sample's dates were written for 13 November 2026 (`$asOf`); on a later day they move forward by whole weeks, so the earlier claims stay inside the 180 days the app lists. `scheduler` has no operations to sample: the app only holds its grant.
- Notifications have no sample: the host's own notification capability sends the reminders of deadlines and the news of claims paid or refused, and each waits in your list of notifications.
