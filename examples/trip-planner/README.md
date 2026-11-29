# Trip planner

> "Add my budget app to my trip planner."

## What it does

Plans a trip: destination, dates, travelers, expected costs by category, and a short list of things to do before leaving. It includes `../trip-savings/` as a part named `savings`. The savings goal is the trip's total cost and the savings deadline is the departure date, so adding a hotel raises the goal and moving the trip moves the deadline. The trip planner shows the part's summary card, lets the user add cash savings through the part, tells them when the trip is paid for or savings fall behind, and reminds them two weeks before departure of what is still open.

What a person sees, on one page titled by the trip ("Trip to Lisbon", or "Plan a trip" before there is one):

- the days to go, the total cost and what is still to save as figures in the title band, with the dates, the number of nights and travelers under the title;
- when one of the planner's notifications could not be sent, a line saying that notifications are not reaching you, and why, on every device of yours, until one is sent;
- a **Costs** card: a table of the costs with their amount in US dollars, their category in words and whether they are booked. Picking a cost opens it beside the list, where it can be marked booked or removed;
- the savings part's **Savings** card (what is saved, a progress bar and what is left), with a button to add cash;
- a **Before you go** checklist with how many of its tasks are done, and a chart of where the money goes once there are costs in more than one category;
- forms for the trip's details, a new cost and cash savings. A refusal is shown on the form that was refused, and is gone when that form is cancelled or another one opens.

The trip is paid for each time savings reach its cost: also when the first cost is below what is already saved, and again when a cost is raised and then saved for.

## What it asks for

One permission, asked for by the included part through the planner: seeing deposits into savings accounts (only money coming in, only savings accounts), at most 8 reads a day, for nine months. A host with a real bank asks for it when the app first opens; the reference hosts answer from a demonstration bank and give it without asking. If you allow fewer, a read that falls due beyond your limit is put off until the limit allows it: the savings card keeps the figures of the last read and shows no error, and the read is made then.

Notifications are optional. The reference hosts show them inside the app and give them without asking. A host that asks for them asks when something you do first needs one: a cost or cash that pays for the trip, or a departure date two weeks away or less. That holds when your agent does it for you while you have the app open. What you or your agent did waits for your answer and then goes on: allowed, the notice is sent; declined, it is not, and you are not asked again; closed without an answer, it is not sent this time, and you are asked again the next time something you do needs one. A notice that time brings on its own, such as the reminder when departure comes within two weeks or the warning after a bank read shows savings falling behind, asks nobody: until you allow notifications it is not sent, and the page says that notifications are not reaching you. Turn them on in App info.

## Run it

From the repository's root, with the folder that holds Trip savings as a registry, so the included part is found:

```sh
node packages/cli/bin/oad.js run examples/trip-planner/trip-planner.oad.json --registry examples/trip-savings
```

Add `--agent` to serve an agent beside you. The page first asks for the part's bank permission; the figures come from `sample-data.json`.

## What it exercises

- **Exported inputs:** `with` drives the part's `goal` from `state.tripCost` and its `targetDate` from `state.departs`.
- **Exported state:** `parts.savings.state.remaining` and `perWeek` feed the parent's derived `savingsLeft` and `savingsPerWeek`, and `funded`.
- **Exported actions:** `saveCash` runs `savings.addCashDeposit`.
- **Exported events:** rules trigger on `savings.goalReached`, `savings.milestoneReached` and `savings.fellBehind`.
- **Exported view:** `{ "part": "savings", "view": "summary" }` on the home view.
- **Capability mapping:** the part's `bank` and `notify` map to the parent's.
- **Attenuated grants:** the part's bank grant is limited to 8 reads a day and nine months; its notification grant is declined, because the parent sends its own notices.
- **Pinned digest:** `uses.definitions.tripSavings.digest` pins the exact Trip savings document beside it (checked by the tests).

## Notes

- The parent declares `bank` only to pass it to the part; it has no bank grant of its own, so every bank read in the app is the part's attenuated request.
- `sample-data.json` repeats the Trip savings bank, because the part's bank calls go through the parent's `bank`: starting data for the host's demonstration bank (`$demo`), which answers each read by what it asks. The sample's earlier deposits were booked before the day the planner is installed and do not count; the two the bank books three and thirty seconds after it first reads it ($175 and $40) count toward the trip. The sample's dates were written for 13 November 2026 (`$asOf`) and move forward by whole weeks on a later day.
- Notifications have no sample: the host's own notification capability sends the planner's, and each waits in your list of notifications.
