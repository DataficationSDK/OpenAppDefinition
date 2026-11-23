# Trip savings

> "Help me save $5,000 for a trip by next summer."

## What it does

Tracks money arriving in the user's savings accounts toward a goal in US dollars and a target date. It works out how much to put aside each week, shows whether savings are on an even pace, lets the user count cash saved outside the bank, and notifies them once at the halfway mark, once at the goal, and at most weekly when they fall behind. An agent can set the goal, add or remove cash deposits, and read the progress figures.

What a person sees:

- **Your savings** leads with its figures in the title band (saved so far, still to save, what to put aside each week with whether that is on track, and days to go) and when the bank was last checked. Without a target date, the weekly amount and the days are left out and the goal card offers "Set a date" instead.
- A **Goal** card with the progress bar, one sentence on what is left and by when, and the buttons to change the goal or add cash.
- **Deposits**, a table of the twenty most recent bank and cash deposits (date, amount, description, and where it came from as a badge, with deposits the bank is still processing marked as pending). Picking one opens it beside the list with its amount, date, source and whether it counts yet; a cash deposit can be removed there.
- Forms to change the goal and to add cash, and a `summary` card that the trip planner embeds.

Amounts name their currency (`currency: "USD"` on every money format), so they never depend on the host's setting.

## What it asks for

One permission when the app first opens: seeing deposits into savings accounts (only money coming in, only savings accounts), at most 24 reads a day, for a year. Notifications are optional and are asked for the first time the app has one to send; declining them changes nothing else.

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
