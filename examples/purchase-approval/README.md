# Purchase approvals

> "Route purchase requests over $500 to my manager, then finance."

## What it does

A team app with one shared list of purchase requests. Anyone can ask to buy something. A request at or under the approval limit is approved at once; one over it goes to the requester's own manager (looked up in the directory), who can approve, send it back with a note, or decline it. After three days with no answer, the manager's own manager is asked too. Approved requests go to finance for the final decision, and finance cannot approve their own requests. Approvers are notified when something waits for them and requesters when their request is decided. Every step is kept in the request's history. Finance also sees a month-to-date overview and sets the limit.

What a person sees:

- **Your requests**, the start: the limit in words ("Requests over $500 need your manager's approval"), a "New request" button, a card of requests waiting for your decision when there are any, and your own requests with their status as a badge ("With your manager", "Approved", "Declined"). Picking a request opens it beside the list, titled by what is being bought, with its amount, vendor, requester, manager, the date it is needed by and when it was submitted, the reason, the buttons for what you may do with it (approve, send back, decline; or submit, change and withdraw your own) and its history in words.
- **Finance**, offered only to members of finance: the month's figures in the title band (approved this month, waiting for a decision, waiting over five days), every request waiting for a decision with its stage, and the approval limit in a section of its own.

Amounts are shown in the currency the team's settings name (US dollars to start), never the host's.

## What it asks for

Three permissions, all when the app first opens, answered once by the person who installs it for the team: looking people up in the directory (managers and finance, never a search by name), sending notifications to other people, and running the three-day escalation while nobody has the app open. They are asked together on purpose: several people share the app and only its owner can answer, so a permission asked later would leave everyone else's requests stuck without anyone noticing. Nothing is asked later.

## What it exercises

- **Shared multi-user state.** `requests` is `shared` with `merge` by `id`; `settings` is `shared` with `reject`, so two people changing the limit at once cannot silently overwrite each other.
- **Roles.** `finance` is declared and tested in guards; the manager is a specific person, so manager guards compare `user.id` with the `managerId` stored at submission.
- **A collection flow with branches.** `approval` runs per request; `submit` has three candidate transitions (manager, straight to finance when no manager is on file, or approved under the limit), and `sendBack` returns a request to `draft`.
- **`allow` guards** on every transition, plus `confirm` on approving and declining.
- **A timed escalation.** `managerReview` has `after: P3D`, backed by a `core:scheduler` grant so it fires with nobody using the app.
- **Notifications to other principals** with `notify.sendTo`, to the manager, the escalation contact, the finance team (from `directory.members`) and the requester.
- **Views that differ by role.** "Waiting for your decision", the decision panel and the Finance section (`navigation` with `when`) appear only for people who can act on them.

## Notes

- Who holds the approval roles, and who the managers are, comes from the host's directory, never from the file.
- `sample-data.json` gives a manager, three finance members and a notification id.
