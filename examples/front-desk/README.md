# Front desk

> "Make the sign-in screen for our front desk. Visitors come from everywhere, so it should work in English, Arabic and Japanese."

## What it does

The sign-in book at the entrance of an office, the kind of screen where the person in front of it picks their own language. It has two sections. **Sign in** greets the visitor and asks for their name, the person they are visiting and the reason for the visit (a meeting, a delivery, an interview or maintenance). Signing in adds them to the day's list, gives them the next badge number, thanks them by name and clears the form for the next visitor. **Today** shows how many visitors are in the building, how many signed in today and how many this year, a sentence for each count, the day's list with the time each visitor signed in and a Sign out button on each row, and a chart of the visitors by reason. Sign out takes a visitor out of the building and keeps them in the day's count.

The app starts with three visitors already signed in, whose names are written in three scripts, so each language's screen shows names in the other scripts, as a real front desk does. The names are invented.

A person whose browser prefers Japanese sees the app in Japanese at once; one who prefers Arabic sees it in Arabic, from right to left; everyone else sees it in English. The language list in the bar changes it in place, keeping the visitors, the open section and whatever is typed.

## What it asks for

Nothing. It calls no capability, so `sample-data.json` is empty and the app opens without a permission sheet. What it keeps is its own state: the visitors, the next badge number and the year's count, one for everyone who uses the instance.

## Run it

From the repository's root:

```sh
node packages/cli/bin/oad.js run examples/front-desk/front-desk.oad.json
```

Open the address it prints. To see it as a reader of another language at the terminal, add `--language ar-EG` or `--language ja-JP`; in the browser, the language list in the bar does the same.

## What it exercises

- **One table of texts in three languages.** Every text of the app lives in `localization.strings`, under `en` (the default), `ar` and `ja`, and every key has a text in every language. Keys are named for what the text is for (`signIn.title`, `today.inBuilding`, `column.reason`), so the table reads as a list of what the app says.
- **Every place points at the table.** The app's name and description and every description of an action, an input, a state entry and the type are references, written `"=t('key')"`. View titles, section labels, labels, a hint, the options of the choice, column headings, the chart's labels, the empty list's sentence and the messages of `require` call `t('key')` from an expression.
- **Blanks that keep what was typed in one piece.** `signIn.thanks` puts the visitor's name and badge number inside a sentence: `Thank you, {name}. Your badge number is {badge}.` An Arabic name in the English sentence and a Latin name in the Arabic one each stay whole and read in their own direction.
- **Plural forms.** `today.present` and `today.left` choose their text by a count: English has `one` and `other`, Japanese one text, and Arabic all six forms, each written as Arabic grammar asks (no numeral for one and two, the counted noun in the plural after 3 to 10, in the singular accusative after 11 to 99, and in the singular genitive after 100).
- **A code shown in words.** The reason of a visit is stored as `meeting`, `delivery`, `interview` or `maintenance`, which is no language's word, and shown through the forms of `reason.name`, chosen by that code, in the form's options, the table and the chart's categories. After a change of language, the visitors already signed in show their reason in the new language.
- **Figures and dates in the reader's way.** Times are written with `formatDate(…, 'time')`, today's date with `formatDate(env.today, 'long')`, and the year's count is a `core:stat` whose figure the host writes; none is formatted by hand, so a reader of Arabic gets Arabic digits and a reader of Japanese the Japanese date.
- **Direction from the language.** In Arabic the whole app reads right to left; the chart keeps its own direction.
- **Notes for translators.** `localization.notes` explains the texts a translator could misread, such as a button that is a verb and a key that is both a section's name and a page's title.

## The translations

The Arabic and Japanese texts were written for this example: Arabic in the plain polite register of a public notice, Japanese in the polite form of a reception screen. Corrections from native readers are welcome.
