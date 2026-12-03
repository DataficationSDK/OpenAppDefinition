# Book club

> "Make a reading list for our book club, and put my goal card at the top so it counts the books we finish."

## What it does

A club's reading list, in two sections. **Books** has the [`goal`](../goal) card at the top, counting the books the club has finished toward its goal for the year, and under it the books by stage: **Reading now**, with a Finished button; **Up next**, each with a Start button and an Add a book button at the head of the list; and **Finished**, the last finished first. Each book shows its title, its author and the member who picked it. Finishing a book moves it to Finished, and the card's bar and words move with it. The goal itself is set in the card, and it stays as the person set it while books are added, started and finished. Once the club has finished as many books as the goal, the club says so: "Time to pick the next one". **Members** lists the members with how many books each has picked, and a form adds a new one.

The app starts with eight books (one being read, two up next and five finished) and four members, so there is something to look at; with the card's goal of 8, finishing the three books still open reaches it. The books are well-known works long in the public domain; the members' names are invented.

## What it asks for

Nothing. Neither the club nor the card calls a capability or names a web address, so `sample-data.json` is empty and the app opens with no permission question, here and anywhere else. What it keeps is its own state: the books and the members, one list for everyone who uses the instance, and in the card, the goal.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/book-club/book-club.oad.json
```

Open the address it prints. The card is found by the relative hint of the reference, `../goal/goal.oad.json`, so the two folders run as the pair as they lie.

## How the pair travels

To hand the club to someone else, press Download in App info on the page `oad run` serves. The line under the button says what the file holds before you press: `Saved as com.example.book-club.oad.json. The file holds the app and the app it includes, not what anyone entered in it.` From the command line, `oad pack` writes the same file, byte for byte:

```sh
node packages/cli/bin/oad.js pack examples/book-club/book-club.oad.json --out book-club-to-share.oad.json
```

That one file carries a copy of Goal in its `included` member, and nothing of the format itself: the core catalog and the default design system are every host's own. It opens alone, also from an empty folder on another computer, and its digest is the club's own, because the digest leaves `included` out. Building goes on with the two separate files here: an edit to `goal.oad.json` reaches the club the next time it runs, and `oad pack` writes the one file again.

Someone who received the one file and wants to build on it takes it apart:

```sh
node packages/cli/bin/oad.js unpack book-club-to-share.oad.json --out book-club
```

The folder `book-club` then holds `book-club.oad.json` without its copy and `com.example.goal-1.0.0.oad.json`, which run as the pair from there.

## What it exercises

- **One app inside another on the core catalog alone:** `uses.definitions.goalCard` names Goal by `id`, a range of versions (`^1.0.0`) and a relative `source` hint, and `parts.goal` draws it. The reference pins no digest. A pinned `digest` would hold the club to the exact Goal it was written with: a changed Goal beside it would be refused instead of drawn, and a carried copy would be checked against the pin. That is what `trip-planner` does with Trip savings.
- **Driving the part's inputs:** `parts.goal.with` gives the card `count` from the club's derived `state.finished`, and a fixed `label` and `unit`.
- **Reading the part's value:** the alert on the Books view is drawn `when` `parts.goal.state.reached`, the one value Goal exports.
- **The part's view:** `{ "part": "goal", "view": "card" }` draws the card at the top of the Books view. Because the count is given, the card draws no steppers; its goal field is still its own.
- **Selectors in steps:** `startBook` and `finishBook` set `state.books[id=input.id].stage`; `finishBook` then moves the book to the end of the list, so the Finished list, shown in reverse, has the last finished first.
- **View state for forms:** the Add a book form and the new member form keep what is typed in `view` state, and each shows the refusal of its action on the form.
- **The one file:** `oad pack` and Download write the club with Goal in `included`; the tests run that file alone from an empty folder and take it apart again with `oad unpack`.
