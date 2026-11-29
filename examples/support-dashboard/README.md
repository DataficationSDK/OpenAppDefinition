# Support dashboard

> "Show our support tickets by priority, refreshing hourly."

## What it does

A team dashboard over the help desk's ticket collection, with two sections.

- **Tickets** leads with four figures in its title band (open, urgent and unassigned tickets, and the age of the oldest one) and when they were last updated. Below them, the list can be narrowed by priority, status and words in the subject, ordered by subject, requester, assignee or last activity, and paged. Priority and status are badges in words ("High", "Waiting on customer"). Picking a row opens the ticket beside the list, titled by its subject, with its requester, assignee, the date it was opened, how it came in, its number and its last activity.
- **Overview** shows the same figures and a stacked bar chart of open tickets by priority, split into those waiting on the team and those waiting on the customer. Picking a bar narrows the list to that priority and goes to Tickets.

Both the counts and the list refresh every hour while the dashboard is open. The app never changes a ticket. An agent gets one tool, `findTickets`, and the counts as resources. `findTickets` refuses a priority or a status the page does not offer, as the page's filters do.

## What it asks for

One permission: reading the help desk's tickets, at most 600 reads an hour. A host with a real help desk asks for it when the app first opens; the sample tickets are nobody's, so the reference hosts give it without asking. If you allow fewer, a refresh beyond your limit is put off until the limit allows it: the page keeps the last counts and the last page of tickets and shows no error. Nothing else is asked, then or later.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/support-dashboard/support-dashboard.oad.json
```

Open the address it prints and allow reading the tickets; they come from `sample-data.json`. Add `--agent` to serve an agent with `findTickets`.

## What it exercises

- **Main sections.** `navigation` lists Tickets and Overview, so a host draws them as the app's own sections; the ticket is a view opened from the list, beside it where there is room.
- **Sourced state with scheduled refresh.** `overview` and `ticketPage` are sourced from `core:records` `list`, each with `refresh.every: PT1H`; `ticketPage` also re-reads when its filter, sort or cursor changes.
- **Grouping and aggregation in expressions.** `byPriority` is a `groupBy`; `priorityChart`, `urgentCount`, `unassignedCount` and `oldestOpenDays` use `count`, `minBy` and `size`.
- **Formatting for people.** `relativeTime` for "Updated a minute ago" and the last activity, `formatDate` for the opening date, `plural` for "1 day" and "31 days", and stored values such as `pending` or `web` shown as words.
- **A chart** (`core:chart`, stacked bar) whose `select` handler narrows the list and replaces the section with Tickets (`navigate: back` followed by `navigate: home`).
- **A table sized for thousands of rows.** Filtering, ordering and paging happen in the help desk, not in expressions: the table is `complete: false`, its `sort` and `page` events run internal actions that change the query, and the help desk's cursors are kept per page visited. Only 50 rows travel per page. The counts use one separate read of up to 500 open tickets. Priority and status cells are drawn by the table's `cell` slot as badges with a tone.
- **Loading and error states** from `sources.overview` and `sources.ticketPage`.
- **Internal actions run from the app's own handlers** (`filterTickets`, `sortTickets`, `goToPage`, `clearFilters`), so view plumbing never becomes an agent tool.

## Notes

- Counting is capped at the 500 most recently updated open tickets: the figures and the chart are worked out in expressions from one `list` read, and a source is a single call. The records contract also has `count` and `aggregate`, which count in the help desk itself; this app does not use them. When there are more than 500 open tickets, the Overview says so under the chart. See the friction log.
- `sample-data.json` gives the help desk's tickets under `$records`: 240 tickets, 190 of them open, every priority and status among them, and no urgent ticket closed. The host's own records provider answers every read from them, so the filters, the search, the order and the pages show what a help desk holding those tickets would. The header then reads 190 open, 9 urgent and 34 unassigned.
- Priority and status cannot be ordered: the help desk would order their stored words as text (high, low, normal, urgent), which means nothing to a person. Both remain filters.
- The tickets' dates were written for 13 November 2026, and the sample says so (`$asOf`). On a later day the host moves every date the `Ticket` type declares (`createdAt` and `updatedAt`) forward by the whole weeks since, once, when it first fills the collection, so the newest ticket is a few days old and the oldest open one about three weeks, as on that day. A date written in a ticket's subject is text and stays as written.
