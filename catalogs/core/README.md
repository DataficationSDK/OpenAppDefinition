# OAD Core catalog

Baseline controls and capabilities that every host is expected to understand: layout, content, input, action, data and freeform drawing controls, plus typed access to notifications, background timing, the network, files, device media, location, people, record collections, sharing and the clipboard.

| | |
| --- | --- |
| Catalog id | `org.openappdefinition.core` |
| Version | `0.1.0` |
| Format | `oadCatalog` 0.1 |
| License | Apache-2.0 |
| Files | `core.oadcatalog.json` (the catalog), `default.oaddesign.json` (the default design system) |

Every contract here is descriptor-only: the catalog ships no implementations, and each host supplies its own. This file is a reading aid generated from `core.oadcatalog.json`; where they differ, the JSON is authoritative.

Reference a contract from a definition through a catalog alias, for example `core:button` after `"uses": { "catalogs": { "core": { "id": "org.openappdefinition.core", "version": "^0.1.0" } } }`.

## Contracts

| Name | Kind | Intent |
| --- | --- | --- |
| [`stack`](#stack) | control | Arrange parts one after another, down the view or across it. |
| [`grid`](#grid) | control | Arrange parts in equal columns, filling row by row. |
| [`group`](#group) | control | A titled section that gathers related parts, such as the fields of an address or the figures for one month. |
| [`tabs`](#tabs) | control | Show one of several panels at a time, with a named tab for each. |
| [`dialog`](#dialog) | control | Ask for a person's attention or a short decision on top of the current view, without leaving it. |
| [`divider`](#divider) | control | Separate groups of content with a visible break. |
| [`text`](#text) | control | Show a piece of text, such as a sentence, a value or a note. |
| [`heading`](#heading) | control | Title a view or a section of one, so people can scan and navigate by headings. |
| [`image`](#image) | control | Show a picture, such as a photo, an illustration or a picked image file. |
| [`icon`](#icon) | control | Show a small symbol named by meaning, such as add, delete, warning or search. |
| [`badge`](#badge) | control | Mark something with a short status or count, such as New, Overdue or 3. |
| [`stat`](#stat) | control | Show one key figure with its name and, optionally, which way it is moving. |
| [`progress`](#progress) | control | Show progress toward a numeric target, or that work is under way when the amount is unknown. |
| [`textInput`](#textinput) | control | Let a person enter text: a name, an email address, a note or a longer description. |
| [`numberInput`](#numberinput) | control | Let a person enter a number, such as an amount of money, a quantity or a percentage. |
| [`dateInput`](#dateinput) | control | Let a person choose a calendar date, such as a due date or a birthday. |
| [`toggle`](#toggle) | control | Let a person turn one setting on or off. |
| [`choice`](#choice) | control | Let a person pick exactly one option from a list. |
| [`multiChoice`](#multichoice) | control | Let a person pick any number of options from a list, such as tags or days of the week. |
| [`slider`](#slider) | control | Let a person set a number within a fixed range by feel, such as volume, a rating or a budget split. |
| [`fileInput`](#fileinput) | control | Let a person attach files, or take a photo or recording with the device, for example to add a receipt to an expense. |
| [`form`](#form) | control | Gather related inputs into one unit that is submitted together, and report whether every input is acceptable. |
| [`button`](#button) | control | Let a person start something: save, send, add, delete, start a game. |
| [`link`](#link) | control | Take a person somewhere: another view of this app, or a web address outside it. |
| [`list`](#list) | control | Show a collection of items one after another, each drawn by the item template, and let a person pick one. |
| [`table`](#table) | control | Show records as rows with named columns so people can compare, sort, select and page through them. |
| [`chart`](#chart) | control | Show how numbers compare or change, drawn from a list of records. |
| [`map`](#map) | control | Show records as markers on a map, such as stores, deliveries or sightings, and let a person pick one. |
| [`canvas`](#canvas) | control | A drawing surface for casual games and custom visuals. |
| [`notify`](#notify) | capability | Send a notification to the person using the app, or to another named person, such as a reminder, an alert or a request for approval. |
| [`scheduler`](#scheduler) | capability | Let the app keep time while nobody has it open. |
| [`http`](#http) | capability | Read from or send to one web service. |
| [`files`](#files) | capability | Work with the user's own files: ask them to choose files, read what they chose, and save new files where they decide. |
| [`media`](#media) | capability | Capture a photo or a short audio clip with the device, with the user taking the photo or making the recording themselves. |
| [`location`](#location) | capability | Find where the device is right now, once per request. |
| [`directory`](#directory) | capability | Look up people and their roles: who the current user is, who their manager is, who holds a role, and who matches a name. |
| [`records`](#records) | capability | Read and change a collection of records kept somewhere else, such as tickets in a tracker, rows in a spreadsheet or rows in a database table. |
| [`share`](#share) | capability | Hand text, a link or files to the device's share mechanism, so the user picks where they go. |
| [`clipboard`](#clipboard) | capability | Copy text to the clipboard, and, with a separate and more sensitive permission, read what is on it. |

## Shared types

Named types defined under `types` in the catalog and referenced by the contracts below. A field marked optional may be absent.

| Type | Description |
| --- | --- |
| `Spacing` | A named amount of space. The design system decides how much each name means. Values: `small`, `medium`, `large`. |
| `Emphasis` | How much attention a part should draw relative to its neighbors. Use high for the one main thing on a view. Values: `high`, `medium`, `low`. |
| `Tone` | The meaning a status carries. Hosts present each tone consistently so people learn to recognize it. Values: `neutral`, `info`, `success`, `warning`, `danger`. |
| `NumberFormat` | How a number is meant to be read: a plain quantity, an amount of money, or a percentage. Percent values are fractions, so 0.25 reads as 25%. Values: `plain`, `currency`, `percent`. |
| `SortKey` | One field to order by and the direction to order it in. Fields: `field`, `direction`. |
| `ChoiceOption` | One option a person can pick. Fields: `value`, `label`, `description` (optional). |
| `Trend` | Which way a figure is moving and whether that is good news. Fields: `direction`, `label` (optional), `sentiment` (optional). |
| `TableColumn` | One column of a table: which field of each item it shows and how to read it. Fields: `field`, `label`, `format` (optional), `currency` (optional), `sortable` (optional). |
| `ChartSeries` | One set of values plotted in a chart, taken from a numeric field of each item. Fields: `field`, `label`, `color` (optional). |
| `Shape` | One element of a canvas scene. Positions are fractions of the canvas: x runs from 0 at the left edge to 1 at the right, y from 0 at the top to 1 at the bottom. Values outside 0 to 1 are allowed and are clipped. Lengths that do not follow one axis (radius, stroke width, text size) are fractions of the canvas width. Shapes are drawn in list order, so later shapes appear on top. Fields: `kind`, `id` (optional), `x` (optional), `y` (optional), `width` (optional), `height` (optional), `x2` (optional), `y2` (optional), `r` (optional), `fill` (optional), `stroke` (optional), `strokeWidth` (optional), `text` (optional), `size` (optional), `align` (optional), `source` (optional), `rotation` (optional), `opacity` (optional). |
| `FileKind` | A broad kind of file, used to say what may be chosen. Hosts map each kind to concrete formats. Values: `image`, `video`, `audio`, `document`, `spreadsheet`, `text`, `any`. |
| `FileRef` | A handle to one file the user gave the app or the app created. It identifies the file without containing it. Handles are issued by the host and are meaningful only to that host. Fields: `id`, `name`, `mediaType`, `size` (optional), `uri` (optional). |
| `GeoPoint` | A position on Earth in WGS 84 coordinates. Fields: `latitude`, `longitude`, `accuracy` (optional). |
| `Principal` | A person, agent or app known to the directory. Fields: `id`, `kind`, `name`, `roles`. |
| `Record` | One record in a collection: an object with a stable id and any other fields the collection defines. Fields: `id`. |
| `RecordCondition` | One test a record must pass to be listed. Conditions in a list must all pass. Fields: `field`, `op`, `value`. |
| `RecordPage` | One page of records from a list operation. Fields: `items`, `next` (optional), `total` (optional). |
| `HttpResponse` | The answer a web service gave. Fields: `status`, `headers`, `body` (optional). |

## Controls

Every control also accepts the common props `variant` (a design system variant name), `hidden` and `disabled`, which are not repeated below. Input controls expose their value as the bindable prop `value` and raise `change` with `{ value }`.

### stack

Arrange parts one after another, down the view or across it. The basic layout container; reach for it first.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `direction` | `"vertical" \| "horizontal"` | `"vertical"` | vertical places children one below another; horizontal places them side by side. A horizontal stack that does not fit may wrap. |
| `gap` | `Spacing` | `"medium"` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `"stretch"` | How children line up across the stacking direction. stretch makes each child as wide (or tall) as the stack. |
| `label` | `string` | optional | Optional name for the arrangement, announced to assistive technology. Leave it out when the stack is only visual arrangement. |

**Children:** many.

**Surfaces:** visual full: Children are shown in order along the direction. voice full: Children are presented in order; direction and gap have no spoken form.

**Accessibility:** role `group`, name from `label`.

### grid

Arrange parts in equal columns, filling row by row. Use for dashboards and galleries. On narrow screens the host may use fewer columns.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `columns` | `integer 1..6` | `2` | How many columns the layout intends when there is room. The host reduces the count when space is short. |
| `gap` | `Spacing` | `"medium"` | Space between cells. |
| `label` | `string` | optional | Optional name for the arrangement, announced to assistive technology. |

**Children:** many.

**Surfaces:** visual full: Responsive collapse to fewer columns is up to the host. voice degraded: Children are presented in reading order, row by row; the column structure is not spoken.

**Accessibility:** role `group`, name from `label`.

### group

A titled section that gathers related parts, such as the fields of an address or the figures for one month.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `title` | `string` | required | Section title, shown and announced before the contents. |
| `description` | `string` | optional | Optional sentence under the title explaining the section. |
| `emphasis` | `Emphasis` | `"medium"` | How prominently the section stands apart from its surroundings. |

**Children:** many.

**Surfaces:** visual full: Presented as a distinct section with its title. voice full: The title is spoken before the contents.

**Accessibility:** role `group`, name from `title`.

### tabs

Show one of several panels at a time, with a named tab for each. Each child is one panel, and its tab caption is the child's accessible label (for a group child, its title).

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `selected` (bindable) | `integer` | `0` | Position of the panel being shown, counting from 0. Bind it to remember or control the open tab. |
| `label` | `string` | optional | Optional name for the set of tabs, announced to assistive technology. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: integer }` | The person switched to another tab. |

**Children:** many.

**Surfaces:** visual full: Tabs are shown together; only the selected panel is shown. voice degraded: Panel captions are offered as choices; only the selected panel is read.

**Accessibility:** role `tablist`, name from `label`. Keyboard: ArrowLeft: Moves to the previous tab; ArrowRight: Moves to the next tab; Home: Moves to the first tab; End: Moves to the last tab.

### dialog

Ask for a person's attention or a short decision on top of the current view, without leaving it. Shown while open is true.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `open` (bindable) | `boolean` | `false` | Whether the dialog is showing. Bind it so the host can write false when the person dismisses it. |
| `title` | `string` | required | What the dialog is about, shown at its top and announced when it opens. |
| `dismissible` | `boolean` | `true` | Whether the person may close it without choosing anything inside. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `dismiss` | `{}` | The person closed the dialog without using its contents. |

**Children:** many.

**Surfaces:** visual full: Shown above the view; the rest of the view is unavailable until it closes. voice degraded: Spoken as a prompt: the title, then the contents, then the available actions.

**Accessibility:** role `dialog`, name from `title`. Keyboard: Escape: Dismisses the dialog when it is dismissible; Tab: Moves focus among the dialog's contents without leaving it.

### divider

Separate groups of content with a visible break.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | optional | Optional short text naming the break, such as a date between messages. |

**Children:** none.

**Surfaces:** visual full: Shown as a separator, with its label when given. voice none: Not spoken; nothing is lost when it is omitted.

**Accessibility:** role `separator`, name from `label`.

### text

Show a piece of text, such as a sentence, a value or a note.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | required | The text to show. |
| `style` | `"body" \| "caption" \| "emphasis"` | `"body"` | body for ordinary text, caption for secondary detail, emphasis for text that should stand out. |

**Children:** none.

**Surfaces:** visual full: Style is realized by the design system. voice full: The text is spoken; captions may be skipped in brief replies.

**Accessibility:** role `paragraph`, name from `value`.

### heading

Title a view or a section of one, so people can scan and navigate by headings.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | required | The heading text. |
| `level` | `integer 1..3` | `2` | 1 for the view's main title, 2 for a section, 3 for a subsection. |

**Children:** none.

**Surfaces:** visual full: Size follows the level through the design system. voice full: Spoken as the start of a section.

**Accessibility:** role `heading`, name from `value`.

### image

Show a picture, such as a photo, an illustration or a picked image file.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `source` | `string` | required | Address of the image, or the uri of a FileRef. |
| `alt` | `string` | required | What the image shows, for people who cannot see it. Use an empty string only for purely decorative images. |
| `fit` | `"contain" \| "cover"` | `"contain"` | contain shows the whole image; cover fills the space and may crop the edges. |
| `size` | `"small" \| "medium" \| "large" \| "fill"` | `"fill"` | How much room the image takes: small for thumbnails and avatars, fill to use the available width. |

**Children:** none.

**Surfaces:** visual full: Loaded and scaled by the host. voice degraded: The alt text is spoken in place of the image.

**Accessibility:** role `img`, name from `alt`.

### icon

Show a small symbol named by meaning, such as add, delete, warning or search. Hosts map names to their own symbol set.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | string matching `^[a-z][a-zA-Z0-9]*$` | required | Meaning of the symbol in camelCase. Names every host should know: add, remove, edit, delete, close, check, search, filter, sort, menu, more, back, forward, up, down, home, settings, user, users, calendar, clock, location, camera, image, file, attach, download, upload, share, copy, link, mail, phone, chat, notification, star, heart, info, help, warning, error, success, lock, play, pause, stop, refresh. Unknown names show a neutral placeholder. |
| `label` | `string` | optional | What the symbol means in this place, for people who cannot see it. Leave it out when nearby text already says the same thing. |

**Children:** none.

**Surfaces:** visual full: Drawn from the host's symbol set. voice degraded: The label is spoken; icons without a label are skipped.

**Accessibility:** role `img`, name from `label`.

### badge

Mark something with a short status or count, such as New, Overdue or 3.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | required | The short text or number to show. |
| `tone` | `Tone` | `"neutral"` | What the status means. The design system gives each tone a consistent look. |

**Children:** none.

**Surfaces:** visual full: Shown as a compact marker. voice full: The label is spoken.

**Accessibility:** role `note`, name from `label`.

### stat

Show one key figure with its name and, optionally, which way it is moving. The building block of dashboards.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | required | What the figure measures. |
| `value` | `any` | required | The figure: a number, formatted according to format, or text that is already formatted. |
| `format` | `NumberFormat` | `"plain"` | How a numeric value is read. |
| `currency` | string matching `^[A-Z]{3}$` | optional | ISO 4217 currency code when format is currency. Defaults to the user's currency. |
| `trend` | `Trend` | optional | Optional direction of change and whether it is good news. |

**Children:** none.

**Surfaces:** visual full: The value is prominent; the label and trend support it. voice full: Spoken as label, value, then trend.

**Accessibility:** role `group`, name from `label`.

### progress

Show progress toward a numeric target, or that work is under way when the amount is unknown.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `number?` | optional | Current amount. Leave it out or null when progress cannot be measured yet. |
| `max` | `number` | `100` | The target amount that counts as complete. |
| `label` | `string` | required | What is progressing; the accessible name and visible caption. |

**Children:** none.

**Surfaces:** visual full: Shown as a measure filled toward the target. voice degraded: Spoken as a percentage.

**Accessibility:** role `progressbar`, name from `label`.

### textInput

Let a person enter text: a name, an email address, a note or a longer description.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `string?` | optional | The entered text. Bind it to keep what the person types. |
| `label` | `string` | required | What to enter; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the input, such as an example of what to type. |
| `multiline` | `boolean` | `false` | Whether the text may span several lines, for notes and descriptions. |
| `kind` | `"text" \| "email" \| "phone" \| "url" \| "secret"` | `"text"` | What sort of text is expected, so the host can offer a fitting keyboard and check the format. secret hides what is typed. |
| `required` | `boolean` | `false` | Whether a value must be entered before an enclosing form can submit. |
| `maxLength` | `integer 1..` | optional | Most characters allowed. |
| `error` | `string?` | optional | A problem with the current value, in plain language. When present the input is shown as invalid and an enclosing form will not submit. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: string? }` | The person changed the text. |

**Children:** none.

**Surfaces:** visual full: Shown as a text field, or a larger area when multiline. voice full: Filled by dictation and read back for confirmation; secret values are never read back.

**Accessibility:** role `textbox`, name from `label`.

### numberInput

Let a person enter a number, such as an amount of money, a quantity or a percentage.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `number?` | optional | The entered number. Bind it to keep what the person enters. |
| `label` | `string` | required | What to enter; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the input. |
| `min` | `number` | optional | Smallest allowed value. |
| `max` | `number` | optional | Largest allowed value. |
| `step` | `number 0..` | optional | Increment used when stepping up or down, and the precision values are rounded to. |
| `format` | `NumberFormat` | `"plain"` | How the number is read and shown. |
| `currency` | string matching `^[A-Z]{3}$` | optional | ISO 4217 currency code when format is currency. Defaults to the user's currency. |
| `required` | `boolean` | `false` | Whether a value must be entered before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the current value, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: number? }` | The person changed the number. |

**Children:** none.

**Surfaces:** visual full: Shown as a numeric field formatted for the user's locale. voice full: Spoken numbers are accepted and read back in the declared format.

**Accessibility:** role `spinbutton`, name from `label`. Keyboard: ArrowUp: Increases the value by one step; ArrowDown: Decreases the value by one step.

### dateInput

Let a person choose a calendar date, such as a due date or a birthday.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `date?` | optional | The chosen date. Bind it to keep the choice. |
| `label` | `string` | required | What the date is for; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the input. |
| `min` | `date` | optional | Earliest allowed date. |
| `max` | `date` | optional | Latest allowed date. |
| `required` | `boolean` | `false` | Whether a date must be chosen before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the current value, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: date? }` | The person chose a different date. |

**Children:** none.

**Surfaces:** visual full: The host chooses between typing and a calendar picker. voice full: Spoken dates, including relative ones such as next Friday, are resolved by the host and read back.

**Accessibility:** role `textbox`, name from `label`. Keyboard: Escape: Closes an open calendar picker without changing the value.

### toggle

Let a person turn one setting on or off.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `boolean` | `false` | Whether the setting is on. Bind it to keep the choice. |
| `label` | `string` | required | What the setting controls; the accessible name and visible caption. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: boolean }` | The person turned the setting on or off. |

**Children:** none.

**Surfaces:** visual full: Shown as a switch or checkbox, at the host's choice. voice full: Set by saying on or off; the new state is read back.

**Accessibility:** role `switch`, name from `label`. Keyboard: Space: Turns the setting on or off.

### choice

Let a person pick exactly one option from a list. The host decides whether to show all options at once or in a drop-down.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `string?` | optional | The value of the picked option. Bind it to keep the choice. |
| `options` | `ChoiceOption[]` | required | The options, in the order they should be offered. |
| `label` | `string` | required | What is being chosen; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the options. |
| `required` | `boolean` | `false` | Whether an option must be picked before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the current choice, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: string? }` | The person picked a different option. |

**Children:** none.

**Surfaces:** visual full: Shown as radio buttons, a drop-down or a segmented control, depending on the number of options and space. voice full: The options are read and the person says one.

**Accessibility:** role `listbox`, name from `label`. Keyboard: ArrowDown: Moves to the next option; ArrowUp: Moves to the previous option; Enter: Picks the focused option.

### multiChoice

Let a person pick any number of options from a list, such as tags or days of the week.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `string[]` | `[]` | Values of the picked options. Bind it to keep the choice. |
| `options` | `ChoiceOption[]` | required | The options, in the order they should be offered. |
| `label` | `string` | required | What is being chosen; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the options. |
| `required` | `boolean` | `false` | Whether at least one option must be picked before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the current choice, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: string[] }` | The person picked or unpicked an option. |

**Children:** none.

**Surfaces:** visual full: Shown as checkboxes, chips or a multi-select list, at the host's choice. voice degraded: Long lists are read in short runs; options are added or removed one at a time by name.

**Accessibility:** role `listbox`, name from `label`. Keyboard: ArrowDown: Moves to the next option; ArrowUp: Moves to the previous option; Space: Picks or unpicks the focused option.

### slider

Let a person set a number within a fixed range by feel, such as volume, a rating or a budget split.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `number` | `0` | The current setting. Bind it to keep the choice. |
| `label` | `string` | required | What is being set; the accessible name and visible caption. |
| `min` | `number` | `0` | Lowest value. |
| `max` | `number` | `100` | Highest value. |
| `step` | `number 0..` | `1` | Increment between allowed values. |
| `format` | `NumberFormat` | `"plain"` | How the value is read and shown. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: number }` | The person moved the slider. |

**Children:** none.

**Surfaces:** visual full: Shown as a track with a handle. voice degraded (degrades to `numberInput`): Spoken as a number entry within the range.

**Accessibility:** role `slider`, name from `label`. Keyboard: ArrowRight: Increases the value by one step; ArrowLeft: Decreases the value by one step; Home: Sets the lowest value; End: Sets the highest value.

### fileInput

Let a person attach files, or take a photo or recording with the device, for example to add a receipt to an expense. Choosing is the person's own act; reading the file's contents still goes through a capability.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `FileRef[]` | `[]` | The files chosen so far. Bind it to keep them. |
| `label` | `string` | required | What to attach; the accessible name and visible caption. |
| `accept` | `FileKind[]` | `["any"]` | Kinds of file that may be chosen. |
| `multiple` | `boolean` | `false` | Whether more than one file may be chosen. |
| `capture` | `"none" \| "camera" \| "microphone"` | `"none"` | A hint that the device camera or microphone is the expected source, as when photographing a receipt. Hosts without one fall back to choosing a file. |
| `required` | `boolean` | `false` | Whether a file must be chosen before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the chosen files, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: FileRef[] }` | The person added or removed files. |

**Children:** none.

**Surfaces:** visual full: Shown as a button that opens the system file chooser or camera, with the chosen file names. voice none: Files cannot be chosen by voice; offer another way to provide them.

**Accessibility:** role `button`, name from `label`. Keyboard: Enter: Opens the file chooser; Space: Opens the file chooser.

### form

Gather related inputs into one unit that is submitted together, and report whether every input is acceptable.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | optional | Optional name of the form, announced to assistive technology. |
| `submitLabel` | `string` | optional | Wording of the submit action the host provides, such as Save or Send. When absent the host uses its own wording. |
| `cancelLabel` | `string` | optional | When present, the host also offers a cancel action with this wording, which raises cancel. |
| `valid` (bindable) | `boolean` | `true` | Whether every input inside currently meets its constraints (required, min, max, maxLength, kind, and no error). The host writes it; bind it to state to react to validity. Values set by the app are ignored. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `submit` | `{}` | The person submitted the form and every input inside it is acceptable. While any input is not, the host shows the problems and does not raise submit. Read the entered values from the state the inputs are bound to. |
| `cancel` | `{}` | The person chose the cancel action. |

**Children:** many.

**Surfaces:** visual full: Inputs are shown in order with the submit action after them. voice full: Each input is asked in turn, then the answers are summarized and confirmed before submitting.

**Accessibility:** role `form`, name from `label`. Keyboard: Enter: Submits the form from a single-line input.

### button

Let a person start something: save, send, add, delete, start a game. Attach the action to its press event.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | required | What pressing it does, as a short verb phrase. |
| `emphasis` | `Emphasis` | `"medium"` | high for the main action of a view, medium for ordinary actions, low for minor ones. |
| `icon` | string matching `^[a-z][a-zA-Z0-9]*$` | optional | Optional symbol name shown beside the label, from the icon vocabulary. |
| `destructive` | `boolean` | `false` | Whether the action removes something or cannot be undone. Hosts present such buttons with caution. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `press` | `{}` | The person activated the button. |

**Children:** none.

**Surfaces:** visual full: Prominence follows emphasis through the design system. voice full: Activated by saying its label or a close paraphrase.

**Accessibility:** role `button`, name from `label`. Keyboard: Enter: Activates the button; Space: Activates the button.

### link

Take a person somewhere: another view of this app, or a web address outside it. Give exactly one of view or url.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | required | Where the link goes, in words. |
| `view` | `string` | optional | Name of a view in this app to open. |
| `input` | `any` | optional | Values passed to the view as its input. |
| `url` | `string` | optional | Absolute address outside the app. The host shows where it leads before leaving. |

**Children:** none.

**Surfaces:** visual full: Shown as a link; external addresses are marked as leaving the app. voice full: Followed by saying its label; external addresses are offered to open on another device.

**Accessibility:** role `link`, name from `label`. Keyboard: Enter: Follows the link.

### list

Show a collection of items one after another, each drawn by the item template, and let a person pick one. Use for feeds, inboxes and simple records.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `any[]` | optional | The items to show, in order. May be left out when the node repeats its template with each instead. |
| `itemKey` | `string` | `"id"` | Name of the field that identifies each item, so the host can keep track of items as the list changes. |
| `label` | `string` | optional | Optional name of the list, announced to assistive technology. |
| `empty` | `string` | optional | What to show when there are no items, such as No deposits yet. When absent the host shows its own empty state. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `select` | `{ item: any, index: integer }` | The person picked an item. |

**Slots**

| Slot | Scope | Description |
| --- | --- | --- |
| `item` | `item: any, index: integer` | Template drawn once per item. |

**Children:** none.

**Surfaces:** visual full: Long lists scroll; the host may load rows as they come into view. voice degraded: Read a few items at a time; the person can ask for more or pick one by name or number.

**Accessibility:** role `list`, name from `label`. Keyboard: ArrowDown: Moves to the next item; ArrowUp: Moves to the previous item; Enter: Picks the focused item.

### table

Show records as rows with named columns so people can compare, sort, select and page through them. Use for ledgers, inventories and reports.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `any[]` | required | The records to show, one per row. |
| `columns` | `TableColumn[]` | required | The columns, in order. |
| `label` | `string` | required | What the table lists; the accessible name and caption. |
| `itemKey` | `string` | `"id"` | Name of the field that identifies each record. |
| `complete` | `boolean` | `true` | true when items holds every record: the host sorts and pages them itself. false when items holds only the current page in display order: the host does not reorder it, and the app answers sort and page events, usually by changing the query of a sourced state value. |
| `sort` (bindable) | `SortKey?` | optional | The current ordering. Bind it to keep or control the order. |
| `pageSize` | `integer 1..` | optional | How many rows to show at a time. When absent the host decides whether to page. |
| `page` (bindable) | `integer 1..` | `1` | Which page is shown, counting from 1. Bind it to keep or control the page. |
| `total` | `integer 0..` | optional | Total number of records when complete is false and the count is known. |
| `selection` | `"single" \| "multiple"` | `"single"` | single lets a person pick one row at a time; multiple lets them pick several for a bulk action. |
| `selected` (bindable) | `any[]` | `[]` | Keys (values of itemKey) of the selected rows. Bind it to keep or clear the selection. |
| `empty` | `string` | optional | What to show when there are no records. When absent the host shows its own empty state. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `select` | `{ item: any, index: integer, selected: any[] }` | The person picked or unpicked a row. |
| `sort` | `{ field: string, direction: "asc" \| "desc" }` | The person asked to order rows by a column. |
| `page` | `{ page: integer }` | The person moved to another page. |

**Slots**

| Slot | Scope | Description |
| --- | --- | --- |
| `cell` | `item: any, index: integer, column: TableColumn, value: any` | Template for cells in columns whose format is custom, such as a status badge or a row action button. |

**Children:** none.

**Surfaces:** visual full: On narrow screens the host may show each row as a stacked card. voice degraded: Read row by row using column labels; sorting and paging are offered on request.

**Accessibility:** role `table`, name from `label`. Keyboard: ArrowDown: Moves to the next row; ArrowUp: Moves to the previous row; Enter: Picks the focused row, or sorts by the focused column heading; Space: Toggles the focused row when selection is multiple.

### chart

Show how numbers compare or change, drawn from a list of records. Say which field names each category and which fields hold values; the host draws the chart.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `kind` | `"bar" \| "line" \| "area" \| "pie" \| "scatter"` | required | bar to compare categories, line or area for change over time, pie for parts of a whole (one series), scatter for the relation between two numbers. |
| `items` | `any[]` | required | The records to plot, one per category or point, in order. |
| `category` | `string` | required | Name of the field that labels each record: the horizontal axis for bar, line and area, the slice for pie, and the numeric horizontal value for scatter. |
| `series` | `ChartSeries[]` | required | The value fields to plot. pie uses only the first. |
| `label` | `string` | required | What the chart shows; the accessible name and title. |
| `stacked` | `boolean` | `false` | For bar and area: stack series on top of each other instead of side by side. |
| `format` | `NumberFormat` | `"plain"` | How values are read. |
| `currency` | string matching `^[A-Z]{3}$` | optional | ISO 4217 currency code when format is currency. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `select` | `{ item: any, series: string }` | The person picked a bar, point or slice. |

**Children:** none.

**Surfaces:** visual full: Axes, legend and colors are chosen by the host and design system. The host should offer the data as a table for people who cannot see the chart. voice degraded: Spoken as a short summary: what is shown, the highest and lowest values, and the overall direction.

**Accessibility:** role `figure`, name from `label`. Keyboard: ArrowRight: Moves to the next data point; ArrowLeft: Moves to the previous data point; Enter: Picks the focused data point.

### map

Show records as markers on a map, such as stores, deliveries or sightings, and let a person pick one.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `any[]` | required | The records to place on the map. |
| `positionField` | `string` | `"position"` | Name of the field of each record that holds its GeoPoint. |
| `titleField` | `string` | `"title"` | Name of the field of each record used as the marker's title. |
| `itemKey` | `string` | `"id"` | Name of the field that identifies each record. |
| `label` | `string` | required | What the map shows; the accessible name. |
| `center` | `GeoPoint` | optional | Where to center the map. When absent the host fits all markers in view. |
| `scale` | `"street" \| "city" \| "region" \| "country" \| "world"` | optional | How much area to show around the center. When absent the host fits all markers in view. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `select` | `{ item: any, index: integer }` | The person picked a marker. |

**Children:** none.

**Surfaces:** visual full: Map imagery comes from the host. A host without maps should show the markers as a list of titles. voice degraded: Markers are read as a list of titles, nearest first when the user's position is known to the host.

**Accessibility:** role `region`, name from `label`. Keyboard: Tab: Moves between markers; Enter: Picks the focused marker; ArrowUp: Pans the map; the other arrow keys pan in their own directions; +: Zooms in; -: Zooms out.

### canvas

A drawing surface for casual games and custom visuals. The app describes what is on it as a list of simple shapes, usually derived from state, and the canvas reports where the person points and which keys they press. Motion and timing come from rules with an every trigger that update state; the canvas has no clock of its own.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `scene` | `Shape[]` | required | Everything drawn on the canvas, in drawing order. Normally an expression over state, so the drawing follows the app's state as rules and actions change it. |
| `label` | `string` | required | What the canvas is, such as Snake game board; the accessible name. |
| `summary` | `string` | optional | A short description of what is currently on the canvas, for people who cannot see it, such as Score 12, snake heading left. |
| `aspect` | `number 0.1..10` | `1` | Width divided by height. The host fits the canvas into the available space keeping this shape. |
| `background` | `string` | optional | Color token name for the canvas background. When absent the design system's surface color is used. |
| `keys` | `string[]` | `[]` | Keys the canvas should receive while it has focus, using W3C UI Events key values with Space for the space bar (for example ArrowLeft, Space, a). Other keys keep their usual meaning. Tab is never captured. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `pointer` | `{ phase: "down" \| "move" \| "up" \| "cancel", x: number, y: number, target: string? }` | The person touched, clicked or dragged on the canvas. Moves are reported only while pressed. |
| `key` | `{ key: string, phase: "down" \| "up", repeat: boolean }` | The person pressed or released one of the keys listed in keys while the canvas had focus. |

**Children:** none.

**Surfaces:** visual full: Shapes are drawn with design system colors; hosts that render visual surfaces should keep up with rules firing every 16 ms. voice none: A canvas has no spoken form. Expose the same moves as actions so voice and agent users can still play or act.

**Accessibility:** role `application`, name from `label`. Keyboard: Tab: Moves focus out of the canvas; never delivered as a key event; Keys listed in keys: Delivered to the app as key events while the canvas has focus.

## Capabilities

Inputs marked `?` are optional; the full field descriptions are in the JSON. Each operation names the scope a grant must include to call it and its effect: `read` (no outside change; usable as a state source), `write` (changes data the capability manages) or `external` (acts in the world).

### notify

Send a notification to the person using the app, or to another named person, such as a reminder, an alert or a request for approval.

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `send` | `{ title: string, body?: string, view?: string, urgency?: "low" \| "normal" \| "high" }` | `string` | `notify.self` | external | Notify the current user. Returns an identifier for the notification. |
| `sendTo` | `{ to: string, title: string, body?: string, view?: string, urgency?: "low" \| "normal" \| "high" }` | `string` | `notify.others` | external | Notify another principal, by id, on the current user's behalf. Returns an identifier for the notification. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `notify.self` | low | Send you notifications. |
| `notify.others` | medium | Send notifications to other people on your behalf. |

### scheduler

Let the app keep time while nobody has it open. Holding a grant on this capability permits timers, every rules and flow deadlines to run unattended. It can also wake the app once at a chosen moment.

**Traits:** `background`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `wakeAt` | `{ at: datetime, key: string }` | `datetime` | `scheduler.background` | write | Wake the app once at the given time, raising the wake event. Returns the time the host will actually wake the app, which may be later than asked where the platform limits background work. |
| `cancel` | `{ key: string }` | `boolean` | `scheduler.background` | write | Cancel a pending wake-up by its key. Does nothing if none is pending. |

**Events**

| Event | Payload | Scope | Description |
| --- | --- | --- | --- |
| `wake` | `{ key: string, at: datetime }` | `scheduler.background` | A scheduled wake-up arrived. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `scheduler.background` | medium | Run this app's timers and rules while you are not using it. |

### http

Read from or send to one web service. Each use names a single origin in its config, so a grant always covers exactly one service.

**Config**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `origin` | string matching `^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$` | required | The service's origin: https, host name and optional port, with no path, such as https://api.example.com. Requests never leave this origin and redirects to other origins are not followed. |
| `auth` | `"none" \| "host"` | `"none"` | host means the host attaches credentials the user or their organization connected for this origin. The definition never contains credentials. |

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `get` | `{ path?: string matching `^/`, query?: map of string, headers?: map of string }` | `HttpResponse` | `http.read` | read | Fetch a resource from the service without changing anything. |
| `send` | `{ method?: "POST" \| "PUT" \| "PATCH" \| "DELETE", path?: string matching `^/`, query?: map of string, headers?: map of string, body?: any, encoding?: "json" \| "form" \| "text" }` | `HttpResponse` | `http.send` | external | Send data to the service, such as submitting a form or creating an item there. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `http.read` | high | Read data from the named web service, which can see that this app is asking. |
| `http.send` | high | Send data from this app to the named web service. |

### files

Work with the user's own files: ask them to choose files, read what they chose, and save new files where they decide.

**Traits:** `offline`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `pick` | `{ accept?: FileKind[], multiple?: boolean }` | `FileRef[]` | `files.pick` | read | Ask the user to choose one or more files. Returns an empty list if they cancel. Prompts the user, so it is not suited to a state source. |
| `read` | `{ file: FileRef, as?: "text" \| "json" \| "records" \| "base64" }` | `any` | `files.read` | read | Read the contents of a file the user chose or the app saved. |
| `save` | `{ name: string, content: any, as?: "text" \| "json" \| "records" \| "base64", mediaType?: string }` | `FileRef?` | `files.save` | write | Save a new file to a place the user chooses. Returns null if they cancel. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `files.pick` | low | Ask you to choose files for this app. |
| `files.read` | medium | Read the contents of files you choose. |
| `files.save` | medium | Save files to a place you choose. |

### media

Capture a photo or a short audio clip with the device, with the user taking the photo or making the recording themselves.

**Traits:** `offline`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `capturePhoto` | `{ facing?: "any" \| "front" \| "back" }` | `FileRef?` | `media.camera` | read | Open the camera for the user to take one photo. Returns null if they cancel. Prompts the user, so it is not suited to a state source. |
| `captureAudio` | `{ maxDuration?: duration }` | `FileRef?` | `media.microphone` | read | Let the user record one audio clip. Returns null if they cancel. Prompts the user, so it is not suited to a state source. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `media.camera` | high | Use your camera when you choose to take a photo. |
| `media.microphone` | high | Use your microphone when you choose to record. |

### location

Find where the device is right now, once per request. A grant can be limited to approximate positions with a where condition on precision.

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `current` | `{ precision?: "approximate" \| "precise", maxAge?: duration }` | `GeoPoint` | `location.current` | read | Get the device's current position. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `location.current` | high | See where your device is when the app asks. |

### directory

Look up people and their roles: who the current user is, who their manager is, who holds a role, and who matches a name. Needed for approvals, assignments and team apps.

**Traits:** `multiUser`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `me` | `{}` | `Principal` | `directory.self` | read | Get the current user as the directory knows them. |
| `get` | `{ id: string }` | `Principal?` | `directory.read` | read | Get a principal by id. Returns null if there is none. |
| `manager` | `{ of?: string }` | `Principal?` | `directory.read` | read | Get the manager of a principal, or of the current user when of is absent. Returns null if they have none. |
| `members` | `{ role: string }` | `Principal[]` | `directory.read` | read | List the principals that hold a role. |
| `find` | `{ text: non-empty string, limit?: integer 1..100 }` | `Principal[]` | `directory.read` | read | Find people whose name matches some text, for choosing an assignee or approver. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `directory.self` | low | See your own name and roles. |
| `directory.read` | medium | See the names, roles and reporting lines of people in your organization. |

### records

Read and change a collection of records kept somewhere else, such as tickets in a tracker, rows in a spreadsheet or rows in a database table. Adapters to those systems implement this contract. Some providers also work offline, queueing changes until they reconnect.

**Config**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `collection` | `string` | required | Which collection to use, in the provider's terms: a table, sheet, project or list name. |

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `list` | `{ filter?: RecordCondition[], sort?: SortKey[], limit?: integer 1..500, cursor?: string? }` | `RecordPage` | `records.read` | read | List records that pass every condition, in the requested order, one page at a time. |
| `get` | `{ id: string }` | `Record?` | `records.read` | read | Get one record by id. Returns null if there is none. |
| `create` | `{ fields: object }` | `Record` | `records.write` | write | Add a new record. The provider assigns its id. |
| `update` | `{ id: string, fields: object }` | `Record` | `records.write` | write | Change some fields of a record. Fields not given are left unchanged. |
| `delete` | `{ id: string }` | `boolean` | `records.delete` | write | Remove a record. Returns false if there was none. |

**Events**

| Event | Payload | Scope | Description |
| --- | --- | --- | --- |
| `changed` | `{ id: string, change: "created" \| "updated" \| "deleted", record?: Record? }` | `records.read` | A record in the collection was added, changed or removed, by this app or anyone else. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `records.read` | medium | Read records in the collection. |
| `records.write` | medium | Add and change records in the collection. |
| `records.delete` | high | Remove records from the collection. |

### share

Hand text, a link or files to the device's share mechanism, so the user picks where they go.

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `send` | `{ title?: string, text?: string, url?: string, files?: FileRef[] }` | `boolean` | `share.send` | external | Open the share mechanism with the given content. Give at least one of text, url or files. Returns false if the user cancelled, when the platform can tell. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `share.send` | low | Offer content from this app for you to share wherever you choose. |

### clipboard

Copy text to the clipboard, and, with a separate and more sensitive permission, read what is on it.

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `write` | `{ text: string }` | `boolean` | `clipboard.write` | write | Put text on the clipboard, replacing what was there. Returns true when the text was copied. |
| `read` | `{}` | `string?` | `clipboard.read` | read | Get the text currently on the clipboard, or null if it holds no text. |

**Scopes**

| Scope | Sensitivity | Shown to approvers |
| --- | --- | --- |
| `clipboard.write` | low | Copy text to your clipboard. |
| `clipboard.read` | high | Read whatever text is on your clipboard, which may have come from other apps. |

## Default design system

`default.oaddesign.json` (`org.openappdefinition.design.default`, version `0.1.0`). A neutral, accessible house style for apps built from the OAD core catalog. Quiet surfaces, one accent color, a distinct color per status tone, and a color-blind-safe palette for chart series and canvas shapes.

| Token group | Names |
| --- | --- |
| `color` | `surface`, `surfaceRaised`, `surfaceSunken`, `text`, `textMuted`, `border`, `outline`, `accent`, `onAccent`, `focus`, `neutral`, `info`, `success`, `warning`, `danger`, `category1`, `category2`, `category3`, `category4`, `category5`, `category6`, `category7`, `category8` |
| `space` | `small`, `medium`, `large` |
| `type` | `body`, `caption`, `emphasis`, `heading1`, `heading2`, `heading3`, `figure` |
| `radius` | `small`, `medium`, `large` |
| `motion` | `quick`, `standard`, `slow` |

The `space` names match the `Spacing` type, the status colors match the `Tone` type, and `category1` to `category8` are a color-blind-safe palette for chart series and canvas shapes. Text styles map to `text` styles (`body`, `caption`, `emphasis`), heading levels (`heading1` to `heading3`) and the `stat` value (`figure`).

| Control | Variants |
| --- | --- |
| `button` | `primary` sets `emphasis` to `"high"`; `secondary` sets `emphasis` to `"medium"`; `quiet` sets `emphasis` to `"low"`; `danger` sets `emphasis` to `"high"`, `destructive` to `true` |
| `stack` | `row` sets `direction` to `"horizontal"`, `align` to `"center"`; `toolbar` sets `direction` to `"horizontal"`, `gap` to `"small"`, `align` to `"center"`; `section` sets `direction` to `"vertical"`, `gap` to `"large"` |
| `grid` | `dashboard` sets `columns` to `3`, `gap` to `"medium"`; `gallery` sets `columns` to `4`, `gap` to `"small"` |
| `group` | `card` sets `emphasis` to `"high"`; `plain` sets `emphasis` to `"low"` |
| `text` | `caption` sets `style` to `"caption"`; `emphasis` sets `style` to `"emphasis"` |
| `badge` | `info` sets `tone` to `"info"`; `success` sets `tone` to `"success"`; `warning` sets `tone` to `"warning"`; `danger` sets `tone` to `"danger"` |
| `image` | `thumbnail` sets `size` to `"small"`, `fit` to `"cover"`; `hero` sets `size` to `"fill"`, `fit` to `"cover"` |
