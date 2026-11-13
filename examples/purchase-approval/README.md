# Purchase Approvals

> "Route purchase requests over $500 to my manager, then finance."

## What it does

A team app with one shared list of purchase requests. Anyone can ask to buy something. A request at or under the approval limit is approved at once; one over it goes to the requester's own manager (looked up in the directory), who can approve, send it back with a note, or decline it. After three days with no answer, the manager's own manager is asked too. Approved requests go to finance for the final decision, and finance cannot approve their own requests. Approvers are notified when something waits for them and requesters when their request is decided. Every step is kept in the request's history. Finance also sees a month-to-date overview and sets the limit.

## What it exercises

- **Shared multi-user state.** `requests` is `shared` with `merge` by `id`; `settings` is `shared` with `reject`, so two people changing the limit at once cannot silently overwrite each other.
- **Roles.** `finance` is declared and tested in guards; the manager is a specific person, so manager guards compare `user.id` with the `managerId` stored at submission.
- **A collection flow with branches.** `approval` runs per request; `submit` has three candidate transitions (manager, straight to finance when no manager is on file, or approved under the limit), and `sendBack` returns a request to `draft`.
- **`allow` guards** on every transition, plus `confirm` on approving and declining.
- **A timed escalation.** `managerReview` has `after: P3D`, backed by a `core:scheduler` grant so it fires with nobody using the app.
- **Notifications to other principals** with `notify.sendTo`, to the manager, the escalation contact, the finance team (from `directory.members`) and the requester.
- **Views that differ by role.** "Waiting for you", the decision panel and the finance overview appear only for people who can act on them.

## Notes

- Who holds the approval roles, and who the managers are, comes from the host's directory, never from the file.
- `sample-data.json` gives a manager, three finance members and a notification id.
