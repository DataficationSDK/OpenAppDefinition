# Trip Savings

> "Help me save $5,000 for a trip by next summer."

## What it does

Tracks money arriving in the user's savings accounts toward a goal and a target date. It works out how much to put aside each week, shows whether savings are on an even pace, lets the user count cash saved outside the bank, and notifies them once at the halfway mark, once at the goal, and at most weekly when they fall behind. A goal and date form, a cash form and a summary card make up the screens; an agent can set the goal, add or remove cash deposits, and read the progress figures.

## What it exercises

- **External data through a capability.** `deposits` is sourced from `bank.listTransactions` (the example finance catalog in `../catalogs/`), refreshed every six hours, on open, when its inputs change and on the bank's `transactionPosted` event.
- **Sourced and derived state.** `bankSaved`, `saved`, `remaining`, `progress`, `perWeek`, `expectedByNow` and `onTrack` are derived; `sources.deposits` drives the loading and error states.
- **Edge-triggered threshold rules.** `celebrateHalfway`, `celebrateGoal` and `warnWhenBehind` use `becomes`, with a stored `celebrated` list so a milestone is announced once even when bank data reloads.
- **A sensitive permission with tight limits.** `readSavingsDeposits` asks only for `transactions.read`, narrowed by `where` to incoming money on savings accounts, with a `rate` of 24 a day and a one-year `duration`. Deposits are marked `sensitive` and are not an agent resource; only the totals are.
- **Visual and agent surfaces,** plus `exports` (goal and date inputs, progress state, `addCashDeposit`, three events and the `summary` view) so `../trip-planner/` can include it.
- **Shareable.** The file holds no user data. The goal (`5000`) is seed data from the request and the target date is computed at install as the first day of the coming summer, so a shared copy carries no personal information.

## Notes

- `sample-data.json` returns a few months of savings deposits, one still pending. A mock provider that ignores `since` will show deposits from before the install date.
- The target date assumes a northern-hemisphere summer. An agent building this from the request would normally call `setGoal` with an explicit date instead.
