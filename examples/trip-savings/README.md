# Trip savings

> "Help me save $5,000 for a trip by next summer."

## What it does

Tracks money arriving in the user's savings accounts toward a goal in US dollars and a target date. It works out how much to put aside each week, shows whether savings are on an even pace, lets the user count cash saved outside the bank, and notifies them once at the halfway mark, once at the goal, and at most weekly when they fall behind. An agent can set the goal, add or remove cash deposits, and read the progress figures.

What a person sees:

- **Your savings** leads with its figures in the title band (saved so far, still to save, what to put aside each week with whether that is on track, and days to go) and when the bank was last checked. Without a target date, the weekly amount and the days are left out and the goal card offers "Set a date" instead. The date is cleared by emptying it in the goal form.
- A **Goal** card with the progress bar, one sentence on what is left and by when, and the buttons to change the goal or add cash.
- **Deposits**, a table of the twenty most recent bank and cash deposits (date, amount, description, and where it came from as a badge, with deposits the bank is still processing marked as pending). Picking one opens it beside the list with its amount, date, source and whether it counts yet; a cash deposit can be removed there.
- Forms to change the goal and to add cash. A refusal is shown on the form that was refused, and is gone when that form is cancelled or another one opens.
- When a notification could not be sent, the page says that notifications are not reaching you, with the reason, on every device of yours, whoever caused the notice: you or your agent.
- A `summary` card that the trip planner embeds.

Amounts name their currency (`currency: "USD"` on every money format), so they never depend on the host's setting.

## What it asks for

One permission: seeing deposits into savings accounts (only money coming in, only savings accounts), at most 24 reads a day, for a year. A host with a real bank asks for it when the app first opens; the reference hosts answer from a demonstration bank, whose data is nobody's, and give it without asking. If you allow fewer, a read that falls due beyond your limit is put off until the limit allows it: the page keeps the figures of the last read and shows no error, and the read is made then.

Notifications are optional. The reference hosts show them inside the app and give them without asking. A host that asks for them asks when something you do first needs one: a cash deposit that passes the halfway mark, or a goal you change and reach. That holds when your agent does it for you while you have the app open. What you or your agent did waits for your answer and then goes on: allowed, the notice is sent; declined, it is not, and you are not asked again; closed without an answer, it is not sent this time, and you are asked again the next time something you do needs one. A notice that time brings on its own, such as the weekly warning after a bank read, asks nobody: until you allow notifications it is not sent, the page says that notifications are not reaching you, and you turn them on in App info. Declining them changes nothing else.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/trip-savings/trip-savings.oad.json --agent
```

It prints the address to open, where the agent is served and a client configuration for it. Leave out `--agent` to use the app alone. The page opens at once; the figures come from `sample-data.json`.

## What it exercises

- **External data through a capability.** `deposits` is sourced from `bank.listTransactions` (the example finance catalog in `../catalogs/`), refreshed every six hours, on open, when its inputs change and on the bank's `transactionPosted` event.
- **Sourced and derived state.** `bankSaved`, `saved`, `remaining`, `progress`, `perWeek`, `expectedByNow` and `onTrack` are derived; `sources.deposits` drives the loading and error states.
- **Edge-triggered threshold rules.** `celebrateHalfway`, `celebrateGoal` and `warnWhenBehind` use `becomes`, with a stored `celebrated` list so a milestone is announced once even when bank data reloads. `celebrateGoal` holds `state.goal > 0` inside `becomes`, so a goal set from zero to less than what is saved is still an edge. `forgetMilestonesAhead` (a `changes` rule on the goal) forgets the milestones the savings no longer reach, so each is announced again when it is reached again, whether the goal was changed here or by the trip planner.
- **A sensitive permission with tight limits.** `readSavingsDeposits` asks only for `transactions.read`, narrowed by `where` to incoming money on savings accounts, with a `rate` of 24 a day and a one-year `duration`. Deposits are marked `sensitive` and are not an agent resource; only the totals are.
- **Visual and agent surfaces,** plus `exports` (goal and date inputs, progress state, `addCashDeposit`, three events and the `summary` view) so `../trip-planner/` can include it.
- **Shareable.** The file holds no user data. The goal (`5000`) is seed data from the request and the target date is computed at install as the first day of the coming summer, so a shared copy carries no personal information.

## Notes

- `sample-data.json` gives the bank as starting data for the host's demonstration bank (`$demo`): a savings account, a few months of deposits into it, one still pending, and two more deposits that the bank books three and thirty seconds after the app first reads it. The bank answers each read by what it asks (the kind of account, the direction, `since`, `until` and `limit`), so the deposits of the months before do not count: they were booked before the day the app is installed. Three seconds later a $175 transfer is booked that day, the bank says so with `transactionPosted`, and it counts; at thirty seconds a $40 round-up follows. Starting over leaves out everything booked before the new start. The sample's dates were written for 13 November 2026 (`$asOf`); on a later day they move forward by whole weeks.
- Notifications have no sample: the host's own notification capability sends them, and each waits in your list of notifications.
- The target date assumes a northern-hemisphere summer. An agent building this from the request would normally call `setGoal` with an explicit date instead.
