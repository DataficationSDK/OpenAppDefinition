# Trip planner

> "Add my budget app to my trip planner."

## What it does

Plans a trip: destination, dates, travelers, expected costs by category, and a short list of things to do before leaving. It includes `../trip-savings/` as a part named `savings`. The savings goal is the trip's total cost and the savings deadline is the departure date, so adding a hotel raises the goal and moving the trip moves the deadline. The trip planner shows the part's summary card, lets the user add cash savings through the part, tells them when the trip is paid for or savings fall behind, and reminds them two weeks before departure of what is still open.

What a person sees, on one page titled by the trip ("Trip to Lisbon", or "Plan a trip" before there is one):

- the days to go, the total cost and what is still to save as figures in the title band, with the dates, the number of nights and travelers under the title;
- a **Costs** card: a table of the costs with their amount in US dollars, their category in words and whether they are booked. Picking a cost opens it beside the list, where it can be marked booked or removed;
- the savings part's **Savings** card (what is saved, a progress bar and what is left), with a button to add cash;
- a **Before you go** checklist with how many of its tasks are done, and a chart of where the money goes once there are costs in more than one category.

## What it asks for

One permission when the app first opens, asked by the included part through the planner: seeing deposits into savings accounts (only money coming in, only savings accounts), at most 8 reads a day, for nine months. Notifications are optional and are asked the first time the planner has one to send.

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
- `sample-data.json` repeats the Trip savings data, because the part's bank calls go through the parent's `bank`.
