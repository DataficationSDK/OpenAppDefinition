# Support Dashboard

> "Show our support tickets by priority, refreshing hourly."

## What it does

A team dashboard over the help desk's ticket collection. Stat tiles show open, urgent and unassigned tickets and the age of the oldest one; a stacked bar chart shows open tickets by priority, split into those waiting on the team and those waiting on the customer, and picking a bar filters the list. Below, a ticket list can be filtered by priority, status and words in the subject, ordered by any column and paged. Both the counts and the list refresh every hour while the dashboard is open. The app never changes a ticket. An agent gets one tool, `findTickets`, and the counts as resources.

## What it exercises

- **Sourced state with scheduled refresh.** `overview` and `ticketPage` are sourced from `core:records` `list`, each with `refresh.every: PT1H`; `ticketPage` also re-reads when its filter, sort or cursor changes.
- **Grouping and aggregation in expressions.** `byPriority` is a `groupBy`; `priorityChart`, `urgentCount`, `unassignedCount` and `oldestOpenDays` use `count`, `minBy` and `size`.
- **A chart** (`core:chart`, stacked bar) with a `select` handler.
- **A table sized for thousands of rows.** Filtering, ordering and paging happen in the help desk, not in expressions: the table is `complete: false`, its `sort` and `page` events run internal actions that change the query, and the help desk's cursors are kept per page visited. Only 50 rows travel per page. The counts use one separate read of up to 500 open tickets.
- **Loading and error states** from `sources.overview` and `sources.ticketPage`, including a "minutes since update" line.
- **Internal actions run from the app's own handlers** (`filterTickets`, `sortTickets`, `goToPage`, `clearFilters`), so view plumbing never becomes an agent tool.

## Notes

- Counting is capped at the 500 most recently updated open tickets, because a source is a single call and the records contract has no count or aggregate operation. When there are more, the dashboard says so under the chart. See the friction log.
- `sample-data.json` returns one 60-ticket page with a next cursor and a total of 2,847. A mock provider serves it for every `list` call, so the counts and the list show the same rows.
