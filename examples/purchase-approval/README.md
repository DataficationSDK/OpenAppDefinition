# Purchase approvals

> "Route purchase requests over $500 to my manager, then finance."

## What it does

A team app with one shared list of purchase requests. Anyone can ask to buy something. A request at or under the approval limit is approved at once; one over it goes to the requester's own manager (looked up in the directory), who can approve, send it back with a note, or decline it. After three days with no answer, the manager's own manager is asked too. Approved requests go to finance for the final decision, and finance cannot approve their own requests. Approvers are notified when something waits for them and requesters when their request is decided. Every step is kept in the request's history. Finance also sees a month-to-date overview and sets the limit.

What a person sees:

- **Your requests**, the start: the limit in words ("Requests over $500 need your manager's approval"), a "New request" button, a card of requests waiting for your decision when there are any, and your own requests with their status as a badge ("With your manager", "Approved", "Declined"). Picking a request opens it beside the list, titled by what is being bought, with its amount, vendor, requester, manager, the date it is needed by and when it was submitted, the reason, the buttons for what you may do with it (approve, send back, decline; or submit, change and withdraw your own) and its history in words.
- **Finance**, offered only to members of finance: the month's figures in the title band (approved this month, waiting for a decision, waiting over five days), every request waiting for a decision with its stage, and the approval limit in a section of its own.

Amounts are shown in the currency the team's settings name (US dollars to start), never the host's.

## What it asks for

Three permissions, all when the app first opens, answered once by the person who installs it for the team: looking people up in the directory (managers and finance, never a search by name), sending notifications to other people, and running the three-day escalation while nobody has the app open. With the sample's people, who are nobody real, the reference hosts give the directory without asking and ask for the other two. They are asked together on purpose: several people share the app and only its owner can answer, so a permission asked later would leave everyone else's requests stuck without anyone noticing. Nothing is asked later.

## Run it

From the repository's root, for a team of four, each at an address of their own:

```sh
node packages/cli/bin/oad.js run examples/purchase-approval/purchase-approval.oad.json \
  --person 'u-0177:Dmitri Holt' --person 'u-0412:Marisol Vega' \
  --person 'u-0388:Sam Ortiz' --person 'u-0219:Aisha Bello:finance'
```

It prints one address per person. Open each in its own browser window:

- **Dmitri Holt**, the owner, sets the app up: his page asks for the three permissions. He holds every role, so he also sees Finance, decides last on requests over the limit and can change the limit. As Aisha's manager, he decides first on hers.
- **Marisol Vega** is at the top of the sample directory and manages Sam and Dmitri. Their requests over the limit wait for her decision on her page, and so does a request of Aisha's that Dmitri has left for three days. Nobody manages her, so her own requests over the limit go straight to finance.
- **Sam Ortiz** asks to buy things and follows his requests. He sees only Your requests.
- **Aisha Bello** is in finance, and Dmitri is her manager. She sees Finance too, and decides what finance gets, including Dmitri's own requests.

The others' pages wait until Dmitri has answered, and say so.

## What it exercises

- **Shared multi-user state.** `requests` is `shared` with `merge` by `id`; `settings` is `shared` with `reject`, so two people changing the limit at once cannot silently overwrite each other.
- **Roles and people.** `finance` is declared and tested in guards. Asking is something an agent may do for its person, so filing, changing, submitting and withdrawing compare `user.person.id` with the stored `requesterId`, and a request Sam's agent files is Sam's. Deciding is the person's own act, so approving, sending back and declining compare `user.id` with the `managerId` (or `escalatedTo`) stored on the request, finance's decisions and the limit need a person who holds the role, and an agent that tries is refused before anyone is asked; when the request waits for its person as manager, the refusal says that only that person can decide it.
- **A collection flow with branches.** `approval` runs per request; `submit` has three candidate transitions (manager, straight to finance when no manager is on file, or approved under the limit), and `sendBack` returns a request to `draft`.
- **`allow` guards** on every transition, plus `confirm` on approving and declining. The actions that move a request carry the same checks as `require` entries: who may decide it in its present state, and the note that sending back and declining need. Someone who may not decide, or left the note out, is told why in words before anyone is asked to confirm.
- **A timed escalation.** `managerReview` has `after: P3D`, backed by a `core:scheduler` grant so it fires with nobody using the app.
- **Notifications to other principals** with `notify.sendTo`, to the manager, the escalation contact, the finance team (from `people.members`) and the requester.
- **Views that differ by role.** "Waiting for your decision", the decision panel and the Finance section (`navigation` with `when`) appear only for people who can act on them.

## Notes

- Who holds the approval roles, and who the managers are, comes from the host's directory, never from the file.
- `sample-data.json` gives the directory of the team in the run line above under `$people`: Marisol Vega at the top, managing Sam Ortiz and Dmitri Holt, and Dmitri managing Aisha Bello; Dmitri and Aisha are in finance. The host's directory provider answers from those people, so each person's manager is their own and Marisol has none.
- Notifications are sent by the host's own notification capability, so each one waits in its recipient's list of notifications. It reaches only the people of the instance, so in a run with fewer people a notice to someone left out is refused, and the request's history says so.
