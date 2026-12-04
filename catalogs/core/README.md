# OAD Core catalog

Part of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0.

Baseline controls and capabilities that every host is expected to understand: layout, content, input, action, data and freeform drawing controls, plus typed access to notifications, background timing, the network, files, device media, location, people, record collections, sharing and the clipboard.

| | |
| --- | --- |
| Catalog id | `org.openappdefinition.core` |
| Version | `0.2.0` |
| Format | `oadCatalog` 0.2 |
| License | Apache-2.0 |
| Files | `core.oadcatalog.json` (the catalog), `default.oaddesign.json` (the default design system) |

Every contract here is descriptor-only: the catalog ships no implementations, and each host supplies its own. This file is a reading aid generated from `core.oadcatalog.json`; where they differ, the JSON is authoritative. How the controls and capabilities behave where their declarations do not say is settled by sections 8 and 9 of `contracts.md`, and the descriptions below say the same.

The scopes `files.pick`, `files.read`, `files.save`, `media.camera`, `media.microphone` and `share.send` are given by use (`consent: "use"`): under them nothing happens unless a person does it themselves at that moment in the host's own interface, or the app reads a file a person gave it. A request for those scopes alone is not put to anyone, since the person's own act each time is the consent: the host issues the grant without a question and still lists it among what the app can do. Every other scope is asked.

Reference a contract from a definition through a catalog alias, for example `core:button` after `"uses": { "catalogs": { "core": { "id": "org.openappdefinition.core", "version": "^0.2.0" } } }`.

## Contracts

| Name | Kind | Intent |
| --- | --- | --- |
| [`stack`](#stack) | control | Arrange parts one after another, down the view or across it. |
| [`grid`](#grid) | control | Arrange parts in equal columns, filling row by row. |
| [`group`](#group) | control | A titled section that gathers related parts, such as the fields of an address or the figures for one month. |
| [`tabs`](#tabs) | control | Show one of several panels at a time, with a tab for each that its panel names, so each child is usually a group whose title names its tab. |
| [`dialog`](#dialog) | control | Ask for a person's attention or a short decision on top of the current view, without leaving it. |
| [`divider`](#divider) | control | Separate groups of content with a visible break. |
| [`text`](#text) | control | Show a piece of text, such as a sentence, a value or a note. |
| [`heading`](#heading) | control | Title a view or a section of one, so people can scan and navigate by headings. |
| [`image`](#image) | control | Show a picture, such as a photo, an illustration or a picked image file. |
| [`icon`](#icon) | control | Show a small symbol named by meaning, such as add, delete, warning or search. |
| [`badge`](#badge) | control | Mark something with a short status or count, such as New, Overdue or 3. |
| [`stat`](#stat) | control | Show one key figure with its name and, optionally, which way it is moving. |
| [`progress`](#progress) | control | Show progress toward a numeric target, or that work is under way when the amount is unknown. |
| [`alert`](#alert) | control | Tell a person something important in place: that an action failed, that something needs attention, or that something worked. |
| [`textInput`](#textinput) | control | Let a person enter text: a name, an email address, a note or a longer description. |
| [`numberInput`](#numberinput) | control | Let a person enter a number, such as an amount of money, a quantity or a percentage. |
| [`dateInput`](#dateinput) | control | Let a person choose a calendar date, a date and time, or a time of day, such as a due date, an appointment or an alarm. |
| [`toggle`](#toggle) | control | Let a person turn one setting on or off. |
| [`choice`](#choice) | control | Let a person pick exactly one option from a list. |
| [`multiChoice`](#multichoice) | control | Let a person pick any number of options from a list, such as tags or days of the week. |
| [`slider`](#slider) | control | Let a person set a number within a fixed range by feel, such as volume, a rating or a budget split. |
| [`fileInput`](#fileinput) | control | Let a person attach files, or take a photo or recording with the device, for example to add a receipt to an expense. |
| [`form`](#form) | control | Gather related inputs into one unit that is submitted together, and report whether every input is acceptable. |
| [`button`](#button) | control | Let a person start something: save, send, add, delete, start a game. |
| [`link`](#link) | control | Take a person somewhere: another view of this app, or a web address outside it. |
| [`list`](#list) | control | Show a collection of items one after another, each drawn by the item template, and let a person pick one, or move one to another list. |
| [`table`](#table) | control | Show records as rows with named columns so people can compare, sort, select and page through them. |
| [`chart`](#chart) | control | Show how numbers compare or change, drawn from a list of records. |
| [`canvas`](#canvas) | control | A drawing surface for casual games and custom visuals. |
| [`diagram`](#diagram) | control | Explain how parts connect: an architecture, a flow or a process. |
| [`notify`](#notify) | capability | Send a notification to the person using the app, or to another named person, such as a reminder, an alert or a request for approval. |
| [`scheduler`](#scheduler) | capability | Let the app run while nobody has it open. |
| [`http`](#http) | capability | Read from or send to one web service. |
| [`files`](#files) | capability | Work with the user's own files: ask them to choose files, read what they chose, and save new files where they decide. |
| [`media`](#media) | capability | Capture a photo or a short audio clip with the device, with the user taking the photo or making the recording themselves. |
| [`location`](#location) | capability | Find where the device is right now, once per request. |
| [`directory`](#directory) | capability | Look up people and their roles: who the current user is, who their manager is, who holds a role, and who matches a name. |
| [`records`](#records) | capability | Read and change a collection of records kept somewhere else, such as tickets in a tracker, rows in a spreadsheet or rows in a database table. |
| [`share`](#share) | capability | Hand text, a link or files to the device's share mechanism, so the user picks where they go. |
| [`clipboard`](#clipboard) | capability | Copy text to the clipboard, and, with a separate and more sensitive permission, read what is on it. |

## Shared types

Named types defined under `types` in the catalog and referenced by the contracts below. Fields marked ? may be absent. A definition refers to them through its alias for this catalog, for example `core:FileRef`, and so does another catalog through its own `uses`.

| Type | Description |
| --- | --- |
| `Spacing` | A named amount of space. The design system decides how much each name means. Values: `small`, `medium`, `large`. |
| `Emphasis` | How much attention a part should draw relative to its neighbors. Use high for the one main thing on a view. Values: `high`, `medium`, `low`. |
| `Tone` | The meaning a status carries. Hosts present each tone consistently so people learn to recognize it. Values: `neutral`, `info`, `success`, `warning`, `danger`. |
| `IconName` | A symbol named by its meaning, in camelCase, such as add, delete, warning or search. The names listed as known are the icon vocabulary: every host knows them and draws each with a symbol of its own set, and a host may know more. A name the host does not know is still a valid value and shows no symbol. A string matching `^[a-z][a-zA-Z0-9]*$`. Known values: `add`, `remove`, `edit`, `delete`, `close`, `check`, `search`, `filter`, `sort`, `menu`, `more`, `back`, `forward`, `up`, `down`, `home`, `settings`, `user`, `users`, `calendar`, `clock`, `location`, `camera`, `image`, `file`, `attach`, `download`, `upload`, `share`, `copy`, `link`, `mail`, `phone`, `chat`, `notification`, `star`, `heart`, `info`, `help`, `warning`, `error`, `success`, `lock`, `play`, `pause`, `stop`, `refresh`, `chart`, `dashboard`, `list`, `table`, `folder`, `tag`, `inbox`, `money`, `undo`, `redo`, `eraser`, `line`, `rectangle`, `ellipse`, `text`, `pointer`, `hand`, `fill`; any other string matching the pattern is allowed. |
| `NumberFormat` | How a number is meant to be read: a plain quantity, an amount of money, or a percentage. Percent values are fractions, so 0.25 reads as 25%. Values: `plain`, `currency`, `percent`. |
| `SortKey` | One field to order by and the direction to order it in. Fields: `field`, `direction`. |
| `ChoiceValue` | The value of a choice option: a string, a number or a boolean. Options are compared with ==, so 1 and "1" are different options. One of: `string`, `number`, `boolean`. |
| `ChoiceOption` | One option a person can pick. Fields: `value`, `label`, `description`?, `icon`?, `swatch`?. |
| `Trend` | Which way a figure is moving and whether that is good news. Fields: `direction`, `label`?, `sentiment`?. |
| `TableColumn` | One column of a table: which field of each item it shows and how to read it. Fields: `field`, `label`, `format`?, `currency`?, `sortable`?. |
| `ChartSeries` | One set of values plotted in a chart, taken from a numeric field of each item. Fields: `field`, `label`, `color`?, `format`?, `unit`?. |
| `ChartGoal` | A value the figures are measured against, such as a target or a limit, drawn as a quiet dashed line across the plot. Fields: `value`, `label`?. |
| `ChartValue` | One value a chart draws as a bar, a point or a slice, named by the record it comes from and its series, such as `{ "item": "Mar", "series": "hours" }`. Fields: `item`, `series`. |
| `PathPoint` | One point of a path, placed as every position of a scene. The segment that ends at it is straight, or curved when it also gives control points, placed as x and y are: cx and cy for one (a quadratic curve), or c1x, c1y, c2x and c2y for two (a cubic curve, used when both are given). The curve leaves the point before toward the first control point and arrives from the last. A curved point counts as one point. A control point given only in part bends nothing, and the canvas is reported as degraded. Other fields are ignored. Fields: `x`, `y`, `cx`?, `cy`?, `c1x`?, `c1y`?, `c2x`?, `c2y`?. Fields marked ? are optional. |
| `Shape` | One element of a canvas scene, told apart by kind. Positions are fractions of the canvas: x runs from 0 at the left edge to 1 at the right, y from 0 at the top to 1 at the bottom; inside a group or a symbol both are fractions of the canvas width, measured from its origin. Values outside 0 to 1 are allowed and are clipped. Lengths that do not follow one axis (every radius, stroke width, text size) are fractions of the canvas width, so hit testing uses the canvas aspect. Colors are design token names; an unknown name falls back to the host's nearest default and the canvas is reported as degraded. Shapes are drawn in list order, so later shapes appear on top. A canvas draws at most 5000 shapes and 50000 path points in all, counted in drawing order and each as often as it is drawn: a group and a placement of a symbol count as one shape each, and the shapes they hold count again for every placement; what lies beyond is not drawn, and the canvas is reported as degraded with how many shapes and path points were left out. Variants by `kind`: `rect` (`id`?, `x`, `y`, `width`, `height`, `radius`?, `fill`?, `stroke`?, `strokeWidth`?, `dash`?, `cap`?, `join`?, `rotation`?, `opacity`?, `motion`?, `shadow`?); `circle` (`id`?, `x`, `y`, `r`, `fill`?, `stroke`?, `strokeWidth`?, `dash`?, `cap`?, `opacity`?, `motion`?, `shadow`?); `ellipse` (`id`?, `x`, `y`, `radiusX`, `radiusY`, `fill`?, `stroke`?, `strokeWidth`?, `dash`?, `cap`?, `rotation`?, `opacity`?, `motion`?, `shadow`?); `arc` (`id`?, `x`, `y`, `radius`, `from`, `to`, `stroke`?, `strokeWidth`?, `fill`?, `dash`?, `cap`?, `join`?, `opacity`?, `motion`?, `shadow`?); `line` (`id`?, `x`, `y`, `x2`, `y2`, `stroke`?, `strokeWidth`?, `dash`?, `cap`?, `opacity`?, `motion`?, `shadow`?); `path` (`id`?, `points`, `stroke`?, `strokeWidth`?, `fill`?, `closed`?, `dash`?, `cap`?, `join`?, `opacity`?, `motion`?, `shadow`?); `text` (`id`?, `x`, `y`, `text`, `size`?, `align`?, `weight`?, `fill`?, `rotation`?, `opacity`?, `motion`?, `shadow`?); `image` (`id`?, `x`, `y`, `width`, `height`, `source`, `rotation`?, `opacity`?, `motion`?, `shadow`?); `group` (`id`?, `x`?, `y`?, `scale`?, `rotation`?, `opacity`?, `motion`?, `shadow`?, `shapes`); `use` (`symbol`, `id`?, `color`?, `x`?, `y`?, `scale`?, `rotation`?, `opacity`?, `motion`?, `shadow`?). Fields marked ? are optional. |
| `Fill` | How a shape is filled: a color token name, or a gradient that runs between colors across the shape's own box. A gradient is linear (along angle, in degrees clockwise: 0 runs from left to right, 90, the default, from top to bottom, from one corner of the box to the other) or radial (from the middle of the box out to its farthest edge), through two to eight stops; there are no color codes, pixel positions, focus points or repeats. A stroke stays one color. A host that cannot draw a gradient fills the shape with its first stop's color at that stop's opacity, so write the main color first. Use a gradient for light that falls on something (a fill that runs from a color to a deeper one) or a shine (a color fading to nothing over a plain fill), on a few shapes; it spoils a drawing when every shape has one, or when it runs between unrelated colors. A color token name, or a gradient with fields `gradient`, `angle`?, `stops`. Fields marked ? are optional. |
| `GradientStop` | One color of a gradient: a color token name, or an object with the color, its opacity and where it sits. Inside a symbol the name given takes the color of the placement, as a plain fill does. Stops that do not say where they sit are spread evenly between those that do, the first at the start and the last at the end; a stop never sits before the one ahead of it. A color token name, or an object with fields `color`, `opacity`?, `at`?. Fields marked ? are optional. |
| `Shadow` | How far a shape, a group or a placement seems lifted from the canvas, as a soft shadow under it: low, medium or high. The design system says what each level looks like (its shadow tokens), in the mode the scene is drawn in; the shadow never moves anything or changes what is under the pointer, and a host that draws no shadows draws the shape without one. Use it to lift the few things a person picks up or acts on, such as a card, a tile or a piece in play, and keep one level for things of one kind; shadows on everything, or high ones on small shapes, make a drawing look heavy. |
| `Motion` | How a shape that stays in a canvas's scene when it changes gets from its old values to its new ones: none, at once; the name of a motion token of the design system, such as quick, standard or slow, over that long and eased so that it starts fast and settles; or an object with over, a duration, and ease. |
| `DiagramBox` | One part shown in a diagram: a component, a person, a place data is kept, or a system outside what is shown. The host decides its size, place and colours. Fields: `id`, `label`, `detail`?, `group`?, `kind`?. |
| `DiagramConnection` | A line from one box to another, such as a call, a message or data that flows. The host routes it. Fields: `from`, `to`, `label`?, `id`?, `style`?, `arrows`?. |
| `DiagramGroup` | A named band of a diagram that holds the boxes that name it, such as a layer or a team. Fields: `id`, `label`. |
| `FileKind` | A broad kind of file, used to say what may be chosen. Hosts map each kind to concrete formats. Values: `image`, `video`, `audio`, `document`, `spreadsheet`, `text`, `any`. |
| `FileRef` | A handle to one file the user gave the app or the app created. It identifies the file without containing it. Handles are issued by the host to one app instance, which can read only the handles issued to it, and a handle stays readable for as long as the instance's stored state holds it. Any operation input typed as this type, at any depth, is resolved by the host so the provider can read the file. Fields: `id`, `name`, `mediaType`, `size`?, `uri`?. |
| `GeoPoint` | A position on Earth in WGS 84 coordinates. Fields: `latitude`, `longitude`, `accuracy`?. |
| `Principal` | A person, agent or app as the directory knows it, with the fields of the user value that expressions see other than person. Fields: `id`, `kind`, `name`, `roles`, `onBehalfOf`. |
| `Record` | One record in a collection: an object with a stable id and any other fields the collection defines. Fields: `id`. |
| `RecordCondition` | One test a record must pass. Conditions in a list must all pass. `eq`, `ne` and `in` compare exactly; `lt`, `lte`, `gt` and `gte` hold only between two numbers or two strings; `contains` holds between two strings when the field contains the value once both are mapped to lower case by the Unicode default case conversion with no locale (`String.prototype.toLowerCase`), with no normalization and no folding of accents, so `"Refund for a cancelled booking"` contains `"REFUND"` but not `"réfund"`. Fields: `field`, `op`, `value`. |
| `RecordPage` | One page of records from a list operation. Fields: `items`, `next`?, `total`?. |
| `RecordCount` | How many records pass a filter. Fields: `count`. |
| `RecordMeasure` | One value computed over the records of a group, told apart by op. sum and avg use only number values; min and max use the record sort order over values that are not null. Variants by `op`: `count` (`field`?); `sum` (`field`); `min` (`field`); `max` (`field`); `avg` (`field`). Fields marked ? are optional. |
| `RecordAggregate` | The groups of an aggregate operation, with the measures computed for each. Fields: `groups`, `truncated`. |
| `HttpResponse` | The answer a web service gave. Redirects are never followed, set-cookie headers are removed, and a credential the host attached that the service echoes back is replaced with [withheld]. Fields: `status`, `headers`, `body`. |

## Controls

Every control also accepts the common props `variant` (a design system variant name), `hidden` and `disabled`, which are not repeated below. Input controls expose their value as the bindable prop `value` and raise `change` with `{ value }`. Props marked (remote) can make the host fetch from the network: a remote address in them needs an `http.read` grant for its origin, while file references returned by a capability need none.

These rules hold for every control:

- A host raises a control's events only for something the person did. A renderer identifies what the person picked by position or key, and the host supplies the rest of the payload from the control's current props; payload fields the host supplies are ignored if a renderer sends them.
- A value from the person that the control's own props rule out is not written and raises no event.
- A node whose `when` is not true does not exist: it is not drawn, raises no events, writes no outputs, loads nothing and counts toward no form, and what the host held for it, such as the text in an unbound input, is discarded.
- A node with `hidden: true` keeps its place and whatever the host holds for it, but it is not drawn or announced, loads nothing remote, raises no events, and its inputs count toward no form. Its children and slots are hidden with it.
- A node with `disabled: true`, and every node inside it, is shown as unavailable, raises no events from the person, and its inputs count toward no form. A node inside cannot undo this with `disabled: false`.
- A node repeated with `each` counts as one node per element wherever controls count nodes: each is a panel of `tabs` and an input of a `form`.
- Controls that show numbers take a `NumberFormat` and, for `currency`, a currency code, which defaults to `env.currency`. With no code and `env.currency` `null`, a currency value is shown as a plain number.
- A prop that names a design token, such as a chart series `color`, a canvas shape's `fill` (or each stop of a gradient) and `stroke`, or a canvas `background`, takes a token name. An unknown name falls back to the host's nearest default, and the node is reported as `degraded`.
- The keyboard listed for a control describes it in its role. A host that presents it in one of its other roles follows the keyboard conventions of that role instead.
- The voice support level describes how a voice host that presents views reads the control out. It is independent of voice intents.

### stack

Arrange parts one after another, down the view or across it. The basic layout container; reach for it first.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `direction` | `"vertical" \| "horizontal"` | `"vertical"` | vertical places children one below another; horizontal places them side by side. A horizontal stack that does not fit may wrap. In a horizontal stack the first child, when it is a text, a heading or a stack, takes the room the others leave, so the children after it sit at the trailing end, as a title with a button after it; children that one each repeats are laid out alike, the first among them too. |
| `gap` | `Spacing` | `"medium"` | Space between children. |
| `align` | `"start" \| "center" \| "end" \| "stretch"` | `"stretch"` | How children line up across the stacking direction. stretch makes each child as wide (or tall) as the stack. |

**Children:** many.

**Surfaces:** visual full: Children are shown in order along the direction. voice full: Children are presented in order; direction and gap have no spoken form.

**Accessibility:** role `generic`, name from content or none.

### grid

Arrange parts in equal columns, filling row by row. Use for dashboards and galleries. On narrow screens the host may use fewer columns.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `columns` | `integer 1..6` | `2` | How many columns the layout intends when there is room. The host reduces the count when space is short. |
| `gap` | `Spacing` | `"medium"` | Space between cells. |

**Children:** many.

**Surfaces:** visual full: Responsive collapse to fewer columns is up to the host. voice degraded: Children are presented in reading order, row by row; the column structure is not spoken.

**Accessibility:** role `generic`, name from content or none.

### group

A titled section that gathers related parts, such as the fields of an address or the figures for one month.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `title` | `string` | required | Section title, shown and announced before the contents. |
| `description` | `string` | optional | Optional sentence under the title explaining the section. |
| `emphasis` | `Emphasis` | `"medium"` | How prominently the section stands apart from its surroundings. |
**Slots**

| Slot | Required | Scope | Description |
| --- | --- | --- | --- |
| `actions` | no | none | What a person can do with this section, such as edit it or add to it: one node, usually a button or a horizontal stack of a few, drawn at the end of the line of its title. It reads the same names as a child at the same place would. |

**Children:** many.

**Surfaces:** visual full: Presented as a distinct section with its title. voice full: The title is spoken before the contents; its actions are offered after the title, by their labels.

**Accessibility:** role `group` (the host may use `region` for another presentation), name from `title`.

### tabs

Show one of several panels at a time, with a tab for each that its panel names, so each child is usually a group whose title names its tab. Each child is one panel, counted as drawn after when and each, and its tab caption is the child's accessible label: a group's title, an embedded part view's title, and otherwise Tab followed by its position counted from 1.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `selected` (bindable) | `integer` | `0` | Position of the panel being shown among the panels as drawn, counting from 0. Bind it to remember or control the open tab. |
| `label` | `string` | optional | Optional name for the set of tabs, announced to assistive technology. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: integer }` | The person switched to another tab. |

**Children:** many.

**Surfaces:** visual full: Tabs are shown together; only the selected panel is shown. voice degraded: Panel captions are offered as choices; only the selected panel is read.

**Accessibility:** role `tablist`, name from `label`. Keyboard: ArrowLeft: Moves to the previous tab; ArrowRight: Moves to the next tab; Home: Moves to the first tab; End: Moves to the last tab.

### dialog

Ask for a person's attention or a short decision on top of the current view, without leaving it. Shown while open is true; only the app opens it.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `open` (bindable) | `boolean` | `false` | Whether the dialog is showing. Only the app opens it, by making this true. When the person dismisses it the host writes false if open is bound; otherwise the dialog stays open until the app makes open false, usually in its dismiss handler. |
| `title` | `string` | required | What the dialog is about, shown at its top and announced when it opens. |
| `dismissible` | `boolean` | `true` | Whether the person may close it without choosing anything inside. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `dismiss` | `{}` | The person closed the dialog without using its contents. The host also writes false to open when it is bound. |

**Children:** many.

**Surfaces:** visual full: Shown above the view, or inside the app's own region; either way the rest of the view is unavailable while it is open. voice degraded: Spoken as a prompt: the title, then the contents, then the available actions.

**Accessibility:** role `dialog` (the host may use `alertdialog` for another presentation), name from `title`. Keyboard: Escape: Dismisses the dialog when it is dismissible; Tab: Moves focus among the dialog's contents without leaving it.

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
| `style` | `"body" \| "caption" \| "emphasis"` | `"body"` | body for ordinary text, caption for secondary detail, emphasis for text that should stand out. It sets the size and weight of ordinary text in both formats. |
| `format` | `"plain" \| "markdown"` | `"plain"` | plain shows the value as it is. markdown reads a small subset of Markdown, the same on every host: paragraphs and line breaks, strong, emphasis and code in a line, headings, lists, blocks of code, quotations, rules, links and pipe tables; anything else, HTML and images included, is shown as its characters. Use markdown for text that arrives formatted, such as a model's reply, notes people write or a description from a service; keep the app's own words plain. A link in it follows the rules of a link with a url, and the text never opens a view, runs an action or loads anything. |

**Children:** none.

**Surfaces:** visual full: Style is realized by the design system. A markdown text is drawn with its headings, lists, code, quotations, rules, tables and links; a surface that cannot format shows the text without its markup. voice full: The text is spoken; captions may be skipped in brief replies. A markdown text is spoken without its markup, whose symbols are never read aloud: a heading starts a part, list items are read in turn, and a table is summarized by its columns and the number of its rows.

**Accessibility:** role `paragraph`, name from content or none.

### heading

Title a view or a section of one, so people can scan and navigate by headings.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` | required | The heading text. |
| `level` | `integer 1..3` | `2` | 1 for the view's main title, 2 for a section, 3 for a subsection. |

**Children:** none.

**Surfaces:** visual full: Size follows the level through the design system. voice full: Spoken as the start of a section.

**Accessibility:** role `heading`, name from content or none.

### image

Show a picture, such as a photo, an illustration or a picked image file.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `source` (remote) | `string` | required | Where the image comes from: asset: followed by the name of a picture the app carries in its assets, such as asset:logo, or the uri of a file reference returned by a capability, neither of which needs a grant; or an absolute http or https address, which the host loads only when the app holds an http.read grant for that origin. Any other value is not loaded, and a refused image shows its alt text. |
| `alt` | `string` | required | What the image shows, for people who cannot see it. Use an empty string only for a purely decorative image, which the host then hides from assistive technology. |
| `fit` | `"contain" \| "cover"` | `"contain"` | contain shows the whole image; cover fills the space and may crop the edges. |
| `size` | `"small" \| "medium" \| "large" \| "fill"` | `"fill"` | How much room the image takes: small for thumbnails and avatars, fill to use the available width. |

**Children:** none.

**Surfaces:** visual full: Loaded and scaled by the host. voice degraded: The alt text is spoken in place of the image.

**Accessibility:** role `img` (the host may use `none` for another presentation), name from `alt`.

### icon

Show a small symbol named by meaning, such as add, delete, warning or search. Hosts map names to their own symbol set.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | `IconName` | required | Meaning of the symbol, a name of the icon vocabulary. A name the host does not know shows no symbol; the label, if any, is still given to assistive technology. |
| `label` | `string` | optional | What the symbol means in this place, for people who cannot see it. Leave it out when nearby text already says the same thing; the icon is then hidden from assistive technology. |

**Children:** none.

**Surfaces:** visual full: Drawn from the host's symbol set. voice degraded: The label is spoken; icons without a label are skipped.

**Accessibility:** role `img` (the host may use `none` for another presentation), name from `label`.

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
| `value` | `number \| string` | required | The figure: a number, formatted according to format, or text that is already formatted. |
| `format` | `NumberFormat` | `"plain"` | How a numeric value is read. |
| `currency` | string matching `^[A-Z]{3}$` | optional | ISO 4217 currency code when format is currency. Defaults to env.currency; with neither, the value is shown as a plain number. |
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
| `format` | `NumberFormat` | `"plain"` | How the amounts are read and shown. |
| `currency` | string matching `^[A-Z]{3}$` | optional | ISO 4217 currency code when format is currency. Defaults to env.currency; with neither, the amounts are shown as plain numbers. |

**Children:** none.

**Surfaces:** visual full: Shown as a measure filled toward the target. voice degraded: Spoken as a percentage.

**Accessibility:** role `progressbar`, name from `label`.

### alert

Tell a person something important in place: that an action failed, that something needs attention, or that something worked. More prominent than a badge, and shown in the flow of the view rather than on top of it.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `title` | `string` | required | Short summary of what happened; the accessible name. |
| `message` | `string` | optional | Optional detail, such as what to do next. |
| `tone` | `Tone` | `"info"` | What the alert means. warning and danger are announced to assistive technology at once; other tones wait for a pause. |
| `dismissible` | `boolean` | `false` | Whether the person may dismiss it. The alert does not hide itself: handle dismiss, usually by changing the state its node's when reads. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `dismiss` | `{}` | The person dismissed the alert. |
**Slots**

| Slot | Required | Scope | Description |
| --- | --- | --- | --- |
| `actions` | no | none | What a person can do about what the alert says, such as Retry or Undo: one node, usually a button or a horizontal stack of a few, drawn after the message. It reads the same names as a child at the same place would. |

**Children:** none.

**Surfaces:** visual full: Shown inline with the tone's color and a matching symbol, so the tone never depends on color alone. voice full: Spoken when it appears, title first; its actions are offered after the message, by their labels; dismissed by saying so when dismissible.

**Accessibility:** role `status` (the host may use `alert` for another presentation), name from `title`.

### textInput

Let a person enter text: a name, an email address, a note or a longer description.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `string?` | optional | The entered text. Bind it to keep what the person types; the host writes it at least when the person pauses or leaves the field, and may do so at every keystroke. |
| `label` | `string` | required | What to enter; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the input, such as an example of what to type. |
| `multiline` | `boolean` | `false` | Whether the text may span several lines, for notes and descriptions. |
| `kind` | `"text" \| "email" \| "phone" \| "url" \| "secret"` | `"text"` | What sort of text is expected, so the host can offer a fitting keyboard and check the format. The checks for email, phone and url are the host's and accept any value a person could reasonably mean; secret hides what is typed. |
| `required` | `boolean` | `false` | Whether a value must be entered before an enclosing form can submit. Text holding only white space counts as empty. |
| `maxLength` | `integer 1..` | optional | Most characters allowed. |
| `error` | `string?` | optional | A problem with the current value, in plain language. When present the input is shown as invalid and an enclosing form will not submit. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: string? }` | The person changed the text. Raised at least when they pause or leave the field, and possibly at every keystroke. |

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
| `min` | `number` | optional | Smallest allowed value. A smaller number from the person is refused: it is not written and raises no event. |
| `max` | `number` | optional | Largest allowed value. A larger number from the person is refused: it is not written and raises no event. |
| `step` | `number 0..` | optional | Increment used when stepping up or down. A number from the person that is not min (or 0 without min) plus a whole number of steps is refused, as one outside min and max is. |
| `format` | `NumberFormat` | `"plain"` | How the number is read and shown. |
| `currency` | string matching `^[A-Z]{3}$` | optional | ISO 4217 currency code when format is currency. Defaults to env.currency; with neither, the value is shown as a plain number. |
| `required` | `boolean` | `false` | Whether a value must be entered before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the current value, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: number? }` | The person changed the number. |

**Children:** none.

**Surfaces:** visual full: Shown as a numeric field formatted for the user's locale. voice full: Spoken numbers are accepted and read back in the declared format.

**Accessibility:** role `spinbutton` (the host may use `textbox` for another presentation), name from `label`. Keyboard: ArrowUp: Increases the value by one step; ArrowDown: Decreases the value by one step.

### dateInput

Let a person choose a calendar date, a date and time, or a time of day, such as a due date, an appointment or an alarm.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `string?` | optional | The chosen value in the form mode sets: YYYY-MM-DD for date, the canonical UTC datetime YYYY-MM-DDTHH:MM:SSZ for datetime, and HH:MM on a 24-hour clock, with no date or zone, for time. Bind it to keep the choice; a state entry of type date or datetime can be bound in those modes. |
| `mode` | `"date" \| "datetime" \| "time"` | `"date"` | date for a calendar day; datetime for a moment, shown in the user's time zone and stored in UTC; time for a time of day with no date. |
| `label` | `string` | required | What the date is for; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the input. |
| `min` | `string` | optional | Earliest allowed value, in the form mode sets, as for value. |
| `max` | `string` | optional | Latest allowed value, in the form mode sets, as for value. |
| `required` | `boolean` | `false` | Whether a value must be chosen before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the current value, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: string? }` | The person chose a different value. |

**Children:** none.

**Surfaces:** visual full: The host chooses between typing and a calendar or clock picker. voice full: Spoken dates and times, including relative ones such as next Friday at 3, are resolved by the host and read back.

**Accessibility:** role `textbox` (the host may use `combobox` or `group` for another presentation), name from `label`. Keyboard: Escape: Closes an open calendar picker without changing the value.

### toggle

Let a person turn one setting on or off.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `boolean` | `false` | Whether the setting is on. Bind it to keep the choice. |
| `label` | `string` | required | What the setting controls; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the setting. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: boolean }` | The person turned the setting on or off. |

**Children:** none.

**Surfaces:** visual full: Shown as a switch or checkbox, at the host's choice. voice full: Set by saying on or off; the new state is read back.

**Accessibility:** role `switch` (the host may use `checkbox` for another presentation), name from `label`. Keyboard: Space: Turns the setting on or off.

### choice

Let a person pick exactly one option from a list. The host decides whether to show all options at once or in a drop-down.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `ChoiceValue?` | optional | The value of the picked option, with that option's type. Bind it to keep the choice. |
| `options` | `ChoiceOption[]` | required | The options, in the order they should be offered. Values are compared with ==, and a value that is not among the options is not written. |
| `label` | `string` | required | What is being chosen; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the options. |
| `required` | `boolean` | `false` | Whether an option must be picked before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the current choice, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: ChoiceValue? }` | The person picked a different option. |

**Children:** none.

**Surfaces:** visual full: Shown as radio buttons, a drop-down or a segmented control, depending on the number of options and space, and as a palette of symbols or colors when every option has an icon or a swatch. voice full: The options are read and the person says one.

**Accessibility:** role `listbox` (the host may use `radiogroup` or `combobox` for another presentation), name from `label`. Keyboard: ArrowDown: Moves to the next option; ArrowUp: Moves to the previous option; Enter: Picks the focused option.

### multiChoice

Let a person pick any number of options from a list, such as tags or days of the week.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `ChoiceValue[]` | `[]` | Values of the picked options, each with its option's type. Bind it to keep the choice. |
| `options` | `ChoiceOption[]` | required | The options, in the order they should be offered. Values are compared with ==, and a value that is not among the options is not written. |
| `label` | `string` | required | What is being chosen; the accessible name and visible caption. |
| `hint` | `string` | optional | Optional guidance shown with the options. |
| `required` | `boolean` | `false` | Whether at least one option must be picked before an enclosing form can submit. |
| `error` | `string?` | optional | A problem with the current choice, in plain language. When present the input is shown as invalid. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: ChoiceValue[] }` | The person picked or unpicked an option. |

**Children:** none.

**Surfaces:** visual full: Shown as checkboxes, chips or a multi-select list, at the host's choice. voice degraded: Long lists are read in short runs; options are added or removed one at a time by name.

**Accessibility:** role `listbox` (the host may use `group` for another presentation), name from `label`. Keyboard: ArrowDown: Moves to the next option; ArrowUp: Moves to the previous option; Space: Picks or unpicks the focused option.

### slider

Let a person set a number within a fixed range by feel, such as volume, a rating or a budget split.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `number` | `0` | The current setting. Bind it to keep the choice. |
| `label` | `string` | required | What is being set; the accessible name and visible caption. |
| `min` | `number` | `0` | Lowest value. A lower number from the person is refused: it is not written and raises no event. |
| `max` | `number` | `100` | Highest value. A higher number from the person is refused: it is not written and raises no event. |
| `step` | `number 0..` | `1` | Increment between allowed values. A number from the person that is not min plus a whole number of steps is refused, as one outside min and max is. |
| `format` | `NumberFormat` | `"plain"` | How the value is read and shown. |
| `currency` | string matching `^[A-Z]{3}$` | optional | ISO 4217 currency code when format is currency. Defaults to env.currency; with neither, the value is shown as a plain number. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `change` | `{ value: number }` | The person moved the slider. |

**Children:** none.

**Surfaces:** visual full: Shown as a track with a handle. voice degraded (degrades to `numberInput`): Spoken as a number entry within the range.

**Accessibility:** role `slider`, name from `label`. Keyboard: ArrowRight: Increases the value by one step; ArrowLeft: Decreases the value by one step; Home: Sets the lowest value; End: Sets the highest value.

### fileInput

Let a person attach files, or take a photo or recording with the device, for example to add a receipt to an expense. Choosing a file, or taking a photo or recording, is the person's own act and needs no grant; reading the file's contents goes through a capability.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `value` (bindable) | `FileRef[]` | `[]` | The files chosen so far. The file references in it come only from the host, from its file chooser or a capture. Bind it to keep them. |
| `label` | `string` | required | What to attach; the accessible name and visible caption. |
| `accept` | `FileKind[]` | `["any"]` | Kinds of file that may be chosen. A file of a kind it excludes is refused. |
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

**Outputs** (read-only; receive one by naming it in `bind`)

| Name | Type | Description |
| --- | --- | --- |
| `valid` | `boolean` | Whether every input that counts toward the form currently meets its constraints (required, min, max, maxLength, kind, and no error), at all times. An input counts toward the innermost form that contains it, through children and slots, while it is present, not hidden and not disabled; inputs inside an embedded part view do not count. Bind it to state to enable or explain actions based on validity. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `submit` | `{}` | The person submitted the form and every input that counts toward it is acceptable. When some input is not, the host shows the problems at the inputs and does not raise submit. Read the entered values from the state the inputs are bound to. |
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
| `icon` | `IconName` | optional | Optional symbol shown beside the label, a name of the icon vocabulary. |
| `destructive` | `boolean` | `false` | Whether the action removes something or cannot be undone. Hosts present such buttons with caution. |
| `iconOnly` | `boolean` | `false` | Whether the button shows its icon without its label, for a compact place such as the actions of a chart or a table. The label stays the accessible name and is shown when the pointer rests on the button or keyboard focus is on it. Needs icon. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `press` | `{}` | The person activated the button. |

**Children:** none.

**Surfaces:** visual full: Prominence follows emphasis through the design system. While the handler of a press runs, the button shows that it is working and takes no second press. voice full: Activated by saying its label or a close paraphrase, also when only its icon is shown.

**Accessibility:** role `button`, name from `label`. Keyboard: Enter: Activates the button; Space: Activates the button.

### link

Take a person somewhere: another view of this app, or a web address outside it. Give exactly one of view or url.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `label` | `string` | required | Where the link goes, in words. |
| `view` | `string` | optional | Name of a view in this app to open. Following the link opens it with input, as a navigate step would: a view the app's navigation offers as a section, with that section's input, is that section chosen, and any other view opens on top of the current one with a way back. |
| `input` | `any` | optional | Values passed to the view as its input. |
| `url` | `string` | optional | Absolute address outside the app. A person must activate it; the host shows where it leads before leaving and does not fetch it beforehand. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `activate` | `{}` | The person followed the link. For a view link the host opens the view; for a url link it shows the destination before leaving the app. |

**Children:** none.

**Surfaces:** visual full: Shown as a link; external addresses are marked as leaving the app. voice full: Followed by saying its label; external addresses are offered to open on another device.

**Accessibility:** role `link`, name from `label`. Keyboard: Enter: Follows the link.

### list

Show a collection of items one after another, each drawn by the item template, and let a person pick one, move one to another list, or put one at a place of their choosing. Use for feeds, inboxes, simple records, the columns of a board and lists a person orders, such as priorities. Pass the items as a prop; repeating the node itself with each would make several lists.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `any[]` | required | The items to show, in order, each drawn with the item template. |
| `itemKey` | `string` | `"id"` | Name of the field that identifies each item, so the host can keep track of items as the list changes. |
| `label` | `string` | optional | Optional name of the list, announced to assistive technology. |
| `empty` | `string` | optional | What to show when there are no items, such as No deposits yet. When absent the host shows its own empty state. |
| `moveGroup` | `string` | optional | A name the app chooses for lists whose items a person may move between, such as tasks. Lists of one view that share it and handle move take items from each other: the host lets the person drag an item onto another list of the group and offers, from each item, a way to move it to each other list without dragging, naming each by its label. An item moves only by its itemKey; one without a key of its own stays where it is. |
| `reorderable` | `boolean` | `false` | Whether a person may put an item of this list at a place of their choosing, such as the order of a to-do list or of the cards of one column. A reorderable list that handles move takes part in moving items even without a moveGroup, and then moves its items only within itself: the host lets the person drag an item to its new place, showing where it will stand, and offers, from each item, a way to move it one place earlier or later without dragging. The list shows its items in the order the app passes them, so the handler keeps the order move gives. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `select` | `{ item: any, index: integer }` | The person picked an item. |
| `move` | `{ item: any, index: integer?, order: any[]? }` | The person moved an item here from another list of the same moveGroup, or to another place in this list when it is reorderable, by dragging it or without dragging. It is raised by the list the item lands in, so the handler reads this list's names, and usually changes the field the lists filter their items on. In a list that is not reorderable, where the item lands means nothing; the app orders its lists itself. In a reorderable list, index and order say where it stands, and nothing is raised when the item would stay where it was. |

**Slots**

| Slot | Required | Scope | Description |
| --- | --- | --- | --- |
| `item` | yes | `item: any, index: integer` | Template drawn once per item. |
| `actions` | no | none | What a person can do with this list, such as add an item: one node, usually a button or a horizontal stack of a few, drawn at the end of a line with its label as a title. It reads the same names as a child at the same place would. |

**Children:** none.

**Surfaces:** visual full: Long lists scroll; the host may load rows as they come into view. With actions, the label is shown as the list's title. With moveGroup, each item offers to move to the other lists of its group, and the host may let the person drag it. With reorderable, each item offers to move one place earlier or later, and the host may let the person drag it to a new place. voice degraded: Read a few items at a time; the person can ask for more or pick one by name or number. Its actions are offered after the list is named, by their labels. With moveGroup, the person can move an item to another list of its group by that list's label. With reorderable, the person can move an item earlier or later, or to the first or last place.

**Accessibility:** role `list` (the host may use `listbox` for another presentation), name from `label`. Keyboard: ArrowDown: Moves to the next item; ArrowUp: Moves to the previous item; Enter: Picks the focused item.

### table

Show records as rows with named columns so people can compare, sort, select and page through them. Use for ledgers, inventories and reports.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `any[]` | required | The records to show, one per row. |
| `columns` | `TableColumn[]` | required | The columns, in order. |
| `label` | `string` | required | What the table lists; the accessible name and caption. |
| `itemKey` | `string` | `"id"` | Name of the field that identifies each record. |
| `complete` | `boolean` | `true` | true when items holds every record: the host sorts and pages them itself, ordering numbers by size and text without regard to case, putting missing and null values last, keeping ties in their original order, and returning to page 1 after sorting. false when items is the current page in display order: the host shows it as given, neither sorts nor slices it, and raises sort and page for the app to answer, usually by changing the query of a sourced state value. |
| `sort` (bindable) | `SortKey?` | optional | The current ordering. Bind it to keep or control the order. |
| `pageSize` | `integer 1..` | optional | How many rows to show at a time. When absent, a table of more than 100 rows is shown 50 at a time, and a table of 100 or fewer is not paged. |
| `page` (bindable) | `integer 1..` | `1` | Which page is shown, counting from 1. Bind it to keep or control the page. |
| `total` | `integer 0..` | optional | Total number of records when complete is false and the count is known. Together with pageSize it tells the host how many pages to offer; without total the host offers a next page while the current one is full. |
| `selection` | `"single" \| "multiple"` | `"single"` | single lets a person pick one row at a time, and picking the selected row again unpicks it; multiple lets them pick several for a bulk action. A host that lets people select rows presents the table in the grid role. |
| `selected` (bindable) | `any[]` | `[]` | Keys (values of itemKey) of the selected rows. When the person picks a row the host works out the new selection and writes it here when this is bound. Bind it to keep or clear the selection. |
| `empty` | `string` | optional | What to show when there are no records. When absent the host shows its own empty state. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `select` | `{ item: any, index: integer, selected: any[] }` | The person picked or unpicked a row. The payload carries the row and the new selection, which the host has worked out. |
| `sort` | `{ field: string, direction: "asc" \| "desc" }` | The person asked to order rows by a column. With complete false the app answers it by supplying the rows in the new order. |
| `page` | `{ page: integer }` | The person moved to another page. With complete false the app answers it by supplying that page's rows. |

**Slots**

| Slot | Required | Scope | Description |
| --- | --- | --- | --- |
| `cell` | no | `item: any, index: integer, column: TableColumn, value: any` | Template for cells in columns whose format is custom, such as a status badge or a row action button. Without it, such cells show their values as text. |
| `actions` | no | none | What a person can do with this table, such as add a record or export the rows: one node, usually a button or a horizontal stack of a few, drawn at the end of a line with its label as a title. It reads the same names as a child at the same place would. |

**Children:** none.

**Surfaces:** visual full: On narrow screens the host may show each row as a stacked card. With actions, the label is shown as the table's title. voice degraded: Read row by row using column labels; sorting and paging are offered on request. Its actions are offered after the table is named, by their labels.

**Accessibility:** role `table` (the host may use `grid` for another presentation), name from `label`. Keyboard: ArrowDown: Moves to the next row; ArrowUp: Moves to the previous row; Enter: Picks the focused row, or sorts by the focused column heading; Space: Toggles the focused row when selection is multiple.

### chart

Show how numbers compare or change, drawn from a list of records. Say which field names each category and which fields hold values; the host draws the chart. The plot is drawn left to right in every language; its title, legend and data table follow the direction of the app.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `kind` | `"bar" \| "line" \| "area" \| "pie" \| "scatter"` | required | bar to compare categories, line or area for change over time, pie for parts of a whole (one series), scatter for the relation between two numbers. |
| `items` | `any[]` | required | The records to plot, one per category or point, in order. |
| `category` | `string` | required | Name of the field that labels each record: the horizontal axis for bar, line and area, the slice for pie, and the numeric horizontal value for scatter. |
| `series` | `ChartSeries[]` | required | The value fields to plot. pie uses only the first. |
| `label` | `string` | required | What the chart shows; the accessible name and title. |
| `stacked` | `boolean` | `false` | For bar and area: stack series on top of each other instead of side by side. |
| `format` | `NumberFormat` | `"plain"` | How values are read, for every series that does not set its own format. |
| `currency` | string matching `^[A-Z]{3}$` | optional | ISO 4217 currency code for values whose format is currency. Defaults to env.currency; with neither, they are shown as plain numbers. |
| `unit` | string of 1 to 24 characters | optional | What the plain numbers count, such as hours or kg, shown after each value as written: never translated or made plural by the host. A series may set its own. Values formatted as currency or percent are shown without it. |
| `categoryLabel` | string of 1 to 80 characters | optional | What the categories are, such as Month: the title of the category axis (the horizontal number for scatter) and the heading of the first column of the data's table. A pie draws no axis; it is still read aloud and heads the table. |
| `valueLabel` | string of 1 to 80 characters | optional | What the values are, such as Hours worked: the title of the value axis, read aloud with the chart. A pie draws no axis; it is still read aloud. |
| `orientation` | `"vertical" \| "horizontal"` | `"vertical"` | For bar: horizontal lays the bars on their side, categories down the side with the first at the top and values along the bottom, as for a ranking or long category names. Ignored for other kinds. |
| `goal` | `ChartGoal` | optional | For bar, line and area: a value to measure the figures against, such as `{ "value": 40, "label": "Weekly target" }`, drawn as a dashed line across the plot and read aloud. The value axis always reaches it. Ignored for pie and scatter. |
| `selected` (bindable) | `ChartValue?` | `null` | The value selected, or null for none, such as `{ "item": "Mar", "series": "hours" }`. Pressing a bar, a point or a slice selects it, and pressing it again clears it; pressing empty space changes nothing. The host draws the selected value outlined and says that it is selected. A selection that names a record or a series the chart does not draw now marks nothing, and marks it again when it is drawn. Bind it to keep, set or clear the selection. |
| `itemKey` | `string` | optional | Name of the field that identifies each record, as selected names it. When absent the category field does, and records that share a category are selected together. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `select` | `{ item: any, series: string, selected: ChartValue? }` | The person pressed a bar, a point or a slice, or cleared the selection with Escape. The host works out the new selection and writes it to selected when selected is bound. Escape is heard only by an app that gives selected; for one that does not, the host clears its own mark without calling the handler. |
**Slots**

| Slot | Required | Scope | Description |
| --- | --- | --- | --- |
| `actions` | no | none | What a person can do with this chart, such as export it or choose its period: one node, usually a button or a horizontal stack of a few, drawn at the end of the line of its title, the label. It reads the same names as a child at the same place would. |

**Children:** none.

**Surfaces:** visual full: Axes, legend and colors are chosen by the host and design system. The host should offer the data as a table for people who cannot see the chart. voice degraded: Spoken as a short summary: what is shown, the highest and lowest values, the overall direction, and the value selected when there is one; its actions are offered after the summary, by their labels. A unit is spoken after each value as written, such as 38 hours, and a goal by its label and value with how the figures stand against it, such as: the weekly target of 40 hours was passed in March.

**Accessibility:** role `figure` (the host may use `img` for another presentation), name from `label`. Keyboard: ArrowRight: Moves to the next data point; in a horizontal bar chart, to the next series of the same category; ArrowLeft: Moves to the previous data point; in a horizontal bar chart, to the previous series of the same category; ArrowDown: Moves to the next series of the same data point; in a horizontal bar chart, to the next category; ArrowUp: Moves to the previous series of the same data point; in a horizontal bar chart, to the previous category; Enter: Selects the focused data point, or clears the selection when it is the selected one; Space: Selects the focused data point, or clears the selection when it is the selected one; Escape: Clears the selection.

### canvas

A drawing surface for casual games and custom visuals. The app describes what is on it as a list of simple shapes, usually derived from state, and the canvas reports where the person points and which keys they press. Timing comes from rules with an every trigger that update state; the canvas has no clock the app sees. A figure drawn many times is a symbol placed by use shapes, and a shape that changes can glide to its new place with motion, so a rule fires only as often as the state changes. A canvas is never mirrored: in an app read from right to left it draws the same picture.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `scene` (remote) | `Shape[]` | required | Everything drawn on the canvas, in drawing order. Normally an expression over state, so the drawing follows the app's state as rules and actions change it. The source of an image shape may be asset: followed by the name of a picture the app carries, which needs no grant. Only that source can cause a fetch: a remote address loads only when the app holds an http.read grant for that origin, and file references returned by a capability need none. |
| `label` | `string` | required | What the canvas is, such as Snake game board; the accessible name. |
| `summary` | `string` | optional | A short description of what is currently on the canvas, for people who cannot see it, such as Score 12, snake heading left. |
| `aspect` | `number 0.1..10` | `1` | Width divided by height. The host fits the canvas into the available space keeping this shape. |
| `background` | `string` | optional | Color token name for the canvas background. When absent the design system's surface color is used; an unknown name falls back to the host's nearest default and the canvas is reported as degraded. |
| `mode` | `"light" \| "dark"` | optional | Keeps the scene in one mode of the design system: its background and every color its shapes name are drawn in that mode's values whatever the page's mode, for a drawing whose colors mean something by themselves, such as one that must print as it shows. When absent the scene follows the page's mode, as every other control does. A design system without that mode gives its base values. The card around the canvas, its title, tools and settings follow the page. |
| `keys` | `string[]` | `[]` | Keys the canvas should receive while it has focus, using W3C UI Events key values with Space for the space bar (for example ArrowLeft, Space, a). Other keys keep their usual meaning. Tab is never captured. |
| `symbols` (remote) | `{ [name]: Shape[] }` | optional | Drawings made once and placed many times by use shapes, by name: each a list of shapes in the space a group gives its shapes, around its origin at 0, 0. A shape of a symbol whose fill or stroke is the name given is drawn in the color of the placement. A symbol may place other symbols, as groups nest. Use one for a figure a scene shows many times, such as a block of a game with its light and shade, a playing piece or a marker: the scene then says only where each one is and in what color. The source of an image shape may be asset: and the name of a picture the app carries, and only that source can cause a fetch, as in scene. |
| `motion` | `Motion` | `"none"` | How a shape that stays in the scene when it changes gets from its old values to its new ones. A shape stays when the scene after the change has a shape of the same kind with its id at the same level: in the scene, or among the shapes of the same group with an id; of two with one id the first is matched. What moves is every number that places or sizes the shape (x, y, x2, y2, width, height, r, radius, radiusX, radiusY, from, to, rotation, scale, opacity, strokeWidth, size) and the points of a path whose number of points stays the same; rotation takes the shorter way round. Everything else, such as colors and text, changes at once. A shape that appears or goes does so at once, a shape without an id never moves smoothly, and a change while a shape moves starts from where it is drawn. The host is the clock: the app is not told about frames, and pointer events report shapes where the scene says they are. A person who asks their system for less motion sees every change at once, and so does a canvas that is not shown. Once a motion ends the canvas shows exactly what it would without it. A shape's own motion overrides this one. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `pointer` | `{ phase: "down" \| "move" \| "up" \| "cancel", x: number, y: number, target: string? }` | The person touched, clicked or dragged on the canvas. Moves are reported only while pressed. |
| `key` | `{ key: string, phase: "down" \| "up", repeat: boolean }` | The person pressed or released one of the keys listed in keys while the canvas had focus. |
**Slots**

| Slot | Required | Scope | Description |
| --- | --- | --- | --- |
| `actions` | no | none | What a person can do with this canvas, such as start again or pause: one node, usually a button or a horizontal stack of a few, drawn at the end of a line with its label as a title. It reads the same names as a child at the same place would. |
| `tools` | no | none | The tools of a drawing and their settings: one node, or a vertical stack of a few, in order. A choice whose options carry an icon or a swatch and an icon-only button are tools; any other control, such as a slider for a pen size, is a setting of them. Both are drawn outside the surface. A tool choice's own label is not shown and stays its accessible name. It reads the same names as a child at the same place would. |

**Children:** none.

**Surfaces:** visual full: Shapes are drawn with design system colors; hosts that render visual surfaces should keep up with rules firing every 16 ms. Groups and symbols are drawn by every host. Motion, gradients and shadows are the parts a host may leave out, and what it draws then is always a correct picture: each change at once, a fill in its first stop's color at that stop's opacity, and no shadow. With actions, the label is shown as the canvas's title, in a bar on top of the surface; the tools and their settings are drawn outside the surface too. None of them changes the positions a pointer event carries. A canvas that has drawn keeps showing its last picture, at its size, for a short time while its scene cannot be drawn (the node is then a placeholder), and draws again once a scene can be; when no scene can be drawn within that time, the placeholder is shown. voice none: A canvas has no spoken form. Expose the same moves as actions so voice and agent users can still play or act. Its actions are still offered, by their labels.

**Accessibility:** role `application` (the host may use `img` for another presentation), name from `label`. Keyboard: Tab: Moves focus out of the canvas; never delivered as a key event. Keys named in the keys prop are delivered to the app as key events while the canvas has focus.

### diagram

Explain how parts connect: an architecture, a flow or a process. The app gives the boxes and the connections between them, never positions, sizes or colours; the host lays them out, routes the lines and fits the drawing to the space it has. Use canvas only for drawings that are not boxes and connections. The layout is the same in every language.

**Props**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `boxes` | `DiagramBox[]` | required | The parts to show, such as [{id: 'web', label: 'Web app', group: 'front'}, {id: 'db', label: 'Orders', kind: 'store'}]. At most 60 are drawn; the rest are left out, the host says how many, and the diagram is reported as degraded. |
| `connections` | `DiagramConnection[]` | `[]` | The lines between boxes, such as [{from: 'web', to: 'api', label: 'REST calls'}]. Without groups, a box is drawn below the boxes that lead to it, and a connection that closes a loop is drawn going back up. At most 120 are drawn. A connection that names a box the diagram does not have is left out. |
| `groups` | `DiagramGroup[]` | optional | Optional bands that hold boxes, shown in this order from the top, such as [{id: 'front', label: 'Front end'}, {id: 'back', label: 'Back end'}]. A box names its group by id; one that names no group, or a group the diagram does not have, is drawn in a band without a name below the others. At most 12 are drawn. |
| `selected` (bindable) | `string?` | `null` | id of the selected box, or null for none, such as api. Pressing a box selects it, and pressing it again or pressing empty space clears it; the host draws the selected box ringed, keeps what it connects to strong and dims the rest. Bind it to keep or set the selection. |
| `highlight` | `string[]` | `[]` | ids of boxes and connections to show strongly while the rest is dimmed, such as ['web', 'api', 'webToApi'] for one step of a story. A connection without an id counts as named when both its boxes are. Empty shows everything at full strength. |
| `label` | `string` | required | What the diagram shows, such as How an order is placed; the accessible name and title. |
| `summary` | `string` | optional | A short sentence about what the diagram shows now, for people who cannot see it, such as Step 2 of 5: the API saves the order. |

**Events**

| Event | Payload | Description |
| --- | --- | --- |
| `select` | `{ box: DiagramBox?, selected: string? }` | The person pressed a box, pressed the selected box again, or pressed empty space. The host works out the new selection and writes it to selected when selected is bound. |

**Slots**

| Slot | Required | Scope | Description |
| --- | --- | --- | --- |
| `actions` | no | none | What a person can do with this diagram, such as export it or choose what it shows: one node, usually a button or a horizontal stack of a few, drawn at the end of the line of its title, the label. It reads the same names as a child at the same place would. |

**Children:** none.

**Surfaces:** visual full: Layout, routing, shapes and colours are the host's; each kind of box has a shape of its own. The host offers the same content as a list for people who cannot see the diagram. voice degraded: Read as a list: each group, its boxes and what each connects to; its actions are offered after the list, by their labels.

**Accessibility:** role `figure` (the host may use `img` for another presentation), name from `label`. Keyboard: ArrowRight: Moves to the next box; ArrowLeft: Moves to the previous box; ArrowDown: Moves to the nearest box below; ArrowUp: Moves to the nearest box above; Enter: Selects the focused box, or clears the selection when it is the selected one; Space: Selects the focused box, or clears the selection when it is the selected one; Escape: Clears the selection.

## Capabilities

Inputs marked `?` are optional; the full field descriptions are in the JSON. Each operation names the scope a grant must include to call it and its effect: `read` (no outside change; usable as a state source unless interactive), `write` (changes data the capability manages) or `external` (acts in the world). A `write` or `external` operation receives the `once` key of a call that gives one. Operations marked interactive ask the person for something: they are asked of the person the app is acting for, on a surface of theirs that is active, fail with `capability.unavailable` when there is none, and cannot be a state source. Operations marked paged return their results in pages, which a caller or a state source follows while `next` is present and not `null`.

Capabilities with the `personal` trait act for one person: their device, their accounts, their files. Each person answers grant requests on them for themselves, and a grant covers only what is done on that person's behalf. Where a contract speaks of the current user, it means the person the acting principal is or acts for; an agent or the app is never the current user, and when the acting principal has no person the operation fails with `capability.failed`.

### notify

Send a notification to the person using the app, or to another named person, such as a reminder, an alert or a request for approval.

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `send` | `{ title: string, body?: string, view?: string, viewInput?: object, urgency?: "low" \| "normal" \| "high" }` | `string` | `notify.self` | external | Notify the current user: the person the acting principal is or acts for, never an agent or the app. Fails with capability.failed when the acting principal has no person; otherwise returns an identifier for the notification. |
| `sendTo` | `{ to: string, title: string, body?: string, view?: string, viewInput?: object, urgency?: "low" \| "normal" \| "high" }` | `string` | `notify.others` | external | Notify another principal, by id, on behalf of the current user: the person the acting principal is or acts for, never an agent or the app. Fails with capability.failed when the acting principal has no person; otherwise returns an identifier for the notification. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `notify.self` | low | asked | Send you notifications. |
| `notify.others` | medium | asked | Send notifications to other people on your behalf. |

### scheduler

Let the app run while nobody has it open. Holding a grant on this capability permits every rules, flow after timers and timed source refreshes to run unattended, and lets rules fire on capability events and changes of the environment while no session is open. It can also wake the app at chosen moments, for the person on whose behalf each wake was scheduled.

**Traits:** `background`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `wakeAt` | `{ at: datetime, key: string }` | `datetime` | `scheduler.background` | write | Wake the app once at the given time, raising the wake event on behalf of the person for whom it is scheduled. Wakes are kept by the instance, not by a session; a time that has passed is due at once, and a key that is already pending replaces the earlier wake. Within the instance, a wake belongs to the definition whose steps scheduled it, the app itself or one of its parts, and its wake event reaches only that definition's rules. Returns the time the wake is due: the current time for a time that has passed, and otherwise possibly later than asked where the platform limits background work. A host supports at least 100 pending wakes per instance and times up to ten years ahead; a request beyond what it supports fails with capability.failed. |
| `cancel` | `{ key: string }` | `boolean` | `scheduler.background` | write | Cancel a pending wake by its key. Does nothing if none is pending. |

**Events**

| Event | Payload | Scope | Description |
| --- | --- | --- | --- |
| `wake` | `{ key: string, at: datetime }` | `scheduler.background` | A scheduled wake arrived. Each wake is delivered once and belongs to the person on whose behalf it was scheduled: the rules it fires act for that person, with the values of one of their active sessions when there is one, and otherwise with no session, the app running unattended under the scheduler grant. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `scheduler.background` | medium | asked | Let this app run while nobody has it open: its repeating rules, deadlines and scheduled data refreshes run unattended, it responds to events from its other capabilities and to changes such as coming back online, and it can wake itself at times it sets. Unattended, it acts for the owner of the app, or for the person a deadline, an event or a wake concerns. |

### http

Read from or send to one web service. Each use names a single origin in its config, so a grant always covers exactly one service. A grant on http.read also lets the host show images and other remote content from that origin.

**Traits:** `egress`

**Config**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `origin` | string matching `^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$` | required | The service's origin: https, host name and optional port, with no path, such as https://api.example.com. Just before sending, the host checks that the address it built has this origin, and redirects are never followed. |
| `auth` | `"none" \| "host"` | `"none"` | host means the host attaches credentials that the owner of the app instance, or their organization, connected for this origin. Every call the app makes under the grant carries them, whoever is using the app. The definition never contains credentials. |

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `get` | `{ path?: string matching `^/`, query?: map of string, headers?: map of string }` | `HttpResponse` | `http.read` | read | Fetch a resource from the service without changing anything. A redirect is not followed: a 3xx response is returned as it is, and where the platform cannot return it the call fails with capability.failed. |
| `send` | `{ method?: "POST" \| "PUT" \| "PATCH" \| "DELETE", path?: string matching `^/`, query?: map of string, headers?: map of string, body?: any, encoding?: "json" \| "form" \| "text" }` | `HttpResponse` | `http.send` | external | Send data to the service, such as submitting a form or creating an item there. A redirect is not followed: a 3xx response is returned as it is, and where the platform cannot return it the call fails with capability.failed. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `http.read` | high | asked | Read data from the named web service, and show images and other content from it in this app. The service can see each request. |
| `http.send` | high | asked | Send data from this app to the named web service. |

### files

Work with the user's own files: ask them to choose files, read what they chose, and save new files where they decide.

**Traits:** `offline`, `personal`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `pick` | `{ accept?: FileKind[], multiple?: boolean }` | `FileRef[]` | `files.pick` | read, interactive | Ask the person the app is acting for to choose one or more files, on a surface of theirs that is open; with none, the call fails with capability.unavailable. Returns an empty list if they cancel. |
| `read` | `{ file: FileRef, as?: "text" \| "json" \| "records" \| "base64" }` | `any` | `files.read` | read | Read the contents of a file whose reference the host issued to this app instance: by pick, by save, by a capture, or for a file an agent handed to the host. Any other reference fails with capability.failed, as if the file were not available. |
| `save` | `{ name: string, content: any, as?: "text" \| "json" \| "records" \| "base64", mediaType?: string }` | `FileRef?` | `files.save` | write, interactive | Ask the person the app is acting for to choose a place, on a surface of theirs that is open, and save a new file there; with no such surface, the call fails with capability.unavailable. Returns a reference to the saved file, or null if they cancel. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `files.pick` | low | given by use | Ask you to choose files for this app. |
| `files.read` | medium | given by use | Read the contents of files given to this app: files you choose, photos and recordings you take, files it saved, and files that other people using it shared with you. |
| `files.save` | medium | given by use | Save files to a place you choose. |

### media

Capture a photo or a short audio clip with the device, with the user taking the photo or making the recording themselves.

**Traits:** `offline`, `personal`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `capturePhoto` | `{ facing?: "any" \| "front" \| "back" }` | `FileRef?` | `media.camera` | read, interactive | Open the camera for the person the app is acting for to take one photo, on a surface of theirs that is open; with none, the call fails with capability.unavailable. Returns null if they cancel. |
| `captureAudio` | `{ maxDuration?: duration }` | `FileRef?` | `media.microphone` | read, interactive | Let the person the app is acting for record one audio clip, on a surface of theirs that is open; with none, the call fails with capability.unavailable. Returns null if they cancel. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `media.camera` | high | given by use | Use your camera when you choose to take a photo. |
| `media.microphone` | high | given by use | Use your microphone when you choose to record. |

### location

Find where the device is right now, once per request. A grant can be limited to approximate positions with a where condition on precision.

**Traits:** `personal`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `current` | `{ precision?: "approximate" \| "precise", maxAge?: duration }` | `GeoPoint` | `location.current` | read | Get the device's current position. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `location.current` | high | asked | See where your device is when the app asks. |

### directory

Look up people and their roles: who the current user is, who their manager is, who holds a role, and who matches a name. Needed for approvals, assignments and team apps.

**Traits:** `multiUser`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `me` | `{}` | `Principal` | `directory.self` | read | Get the current user as the directory knows them: the person the acting principal is or acts for, never an agent or the app. Fails with capability.failed when the acting principal has no person. |
| `get` | `{ id: string }` | `Principal?` | `directory.read` | read | Get a principal by id. Returns null if there is none. |
| `manager` | `{ of?: string }` | `Principal?` | `directory.read` | read | Get the manager of a principal, or, when of is absent, of the current user: the person the acting principal is or acts for, never an agent or the app. Returns null if they have none; without of, fails with capability.failed when the acting principal has no person. |
| `members` | `{ role: string }` | `Principal[]` | `directory.read` | read | List the principals that hold a role. |
| `find` | `{ text: non-empty string, limit?: integer 1..100 }` | `Principal[]` | `directory.read` | read | Find people whose name matches some text, for choosing an assignee or approver. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `directory.self` | low | asked | See your own name and roles. |
| `directory.read` | medium | asked | See the names, roles and reporting lines of people in your organization. |

### records

Read and change a collection of records kept somewhere else, such as tickets in a tracker, rows in a spreadsheet or rows in a database table. Adapters to those systems implement this contract. Some providers also work offline, queueing changes until they reconnect.

**Config**

| Name | Type | Default | Description |
| --- | --- | --- | --- |
| `collection` | `string` | required | Which collection to use, in the provider's terms: a table, sheet, project or list name. |

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `list` | `{ filter?: RecordCondition[], sort?: SortKey[], limit?: integer 1..500, cursor?: string? }` | `RecordPage` | `records.read` | read, paged | List records that pass every condition, in the requested order, one page at a time. A record that exists throughout the paging and keeps its sort values is listed exactly once. |
| `get` | `{ id: string }` | `Record?` | `records.read` | read | Get one record by id. Returns null if there is none. |
| `count` | `{ filter?: RecordCondition[] }` | `RecordCount` | `records.read` | read | Count the records that pass every condition. |
| `aggregate` | `{ filter?: RecordCondition[], groupBy?: string[], measures: map of RecordMeasure, limit?: integer 1..1000 }` | `RecordAggregate` | `records.read` | read | Group the records that pass every condition and compute measures for each group. Groups come in ascending order of their keys, in the order list sorts by, and truncated says when more groups existed than limit. |
| `create` | `{ fields: object }` | `Record` | `records.write` | write | Add a new record. The provider assigns its id. |
| `update` | `{ id: string, fields: object }` | `Record` | `records.write` | write | Change some fields of a record. Fields not given are left unchanged. |
| `delete` | `{ id: string }` | `boolean` | `records.delete` | write | Remove a record. Returns false if there was none. |

**Paging:** `list` takes the cursor of the following page in `cursor`, returns it in `next` (`null` on the last page), and returns the page's list in `items`.

**Events**

| Event | Payload | Scope | Description |
| --- | --- | --- | --- |
| `changed` | `{ id: string, change: "created" \| "updated" \| "deleted", record?: Record? }` | `records.read` | A record in the collection was added, changed or removed, by this app or anyone else. It is delivered after the write that caused it. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `records.read` | medium | asked | Read records in the collection. |
| `records.write` | medium | asked | Add and change records in the collection. |
| `records.delete` | high | asked | Remove records from the collection. |

### share

Hand text, a link or files to the device's share mechanism, so the user picks where they go.

**Traits:** `personal`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `send` | `{ title?: string, text?: string, url?: string, files?: FileRef[] }` | `boolean` | `share.send` | external, interactive | Open the share mechanism with the given content for the person the app is acting for, on a surface of theirs that is open; with none, the call fails with capability.unavailable. Give at least one of text, url or files. Returns false if the person cancelled, when the platform can tell. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `share.send` | low | given by use | Offer content from this app for you to share wherever you choose. |

### clipboard

Copy text to the clipboard, and, with a separate and more sensitive permission, read what is on it.

**Traits:** `personal`

**Operations**

| Operation | Input | Output | Scope | Effect | Description |
| --- | --- | --- | --- | --- | --- |
| `write` | `{ text: string }` | `boolean` | `clipboard.write` | write | Put text on the clipboard, replacing what was there. Returns true when the text was copied. |
| `read` | `{}` | `string?` | `clipboard.read` | read | Get the text currently on the clipboard, or null if it holds no text. |

**Scopes**

| Scope | Sensitivity | Consent | Description |
| --- | --- | --- | --- |
| `clipboard.write` | low | asked | Copy text to your clipboard. |
| `clipboard.read` | high | asked | Read whatever text is on your clipboard, which may have come from other apps. |

## Default design system

`default.oaddesign.json` (`org.openappdefinition.design.default`, version `0.2.0`). A calm data workspace for apps built from the OAD core catalog: a cool ground behind white surfaces, dark ink, one deep teal accent, pill buttons, generous radii and hierarchy made with type and space. Text is set in Inter and headings and figures in Space Grotesk. Each status tone has a tint and an ink of its own hue, a categorical palette for chart series and canvas shapes keeps neighbouring series apart by lightness and under common color vision deficiencies, and a dark mode keeps the same contrast.

| Token group | Names |
| --- | --- |
| `color` | `surface`, `surfaceRaised`, `surfaceSunken`, `text`, `textMuted`, `border`, `outline`, `accent`, `onAccent`, `focus`, `neutral`, `info`, `success`, `warning`, `danger`, `category1`, `category2`, `category3`, `category4`, `category5`, `category6`, `category7`, `category8` |
| `space` | `small`, `medium`, `large` |
| `type` | `body`, `caption`, `emphasis`, `heading1`, `heading2`, `heading3`, `figure` |
| `radius` | `small`, `medium`, `large` |
| `motion` | `quick`, `standard`, `slow` |
| `shadow` | `low`, `medium`, `high` |

Mode `dark` overrides `color.surface`, `color.surfaceRaised`, `color.surfaceSunken`, `color.text`, `color.textMuted`, `color.border`, `color.outline`, `color.accent`, `color.onAccent`, `color.focus`, `color.neutral`, `color.info`, `color.success`, `color.warning`, `color.danger`, `color.category1`, `color.category2`, `color.category3`, `color.category4`, `color.category5`, `color.category6`, `color.category7`, `color.category8`, `shadow.low`, `shadow.medium`, `shadow.high`.

Colors are `#rrggbb`; `space`, `radius` and type `size` are density-independent units; type `lineHeight` is a multiple of `size`; `motion` is in milliseconds; a `shadow` level gives `offset` (how far down it falls) and `blur` in density-independent units and `opacity` from 0 to 1, and is drawn in the design's ink, or in black in a mode whose ink is lighter than its ground. The dark mode raises each level's opacity, so a shadow stays as visible on the dark ground. `surface` is the color of cards, fields and tables, and `surfaceSunken` the ground behind them; `border` is for hairlines and `outline` for the edges of fields. Text, muted text, accent and every tone color reach at least 4.5:1 on `surface` and on `surfaceSunken` in both modes, `outline` at least 3:1 on `surface`, and `onAccent` at least 4.5:1 on `accent`. Every `category` color reaches at least 3:1 on `surface` in both modes, so a series drawn in it can be told from the ground.

`body`, `caption` and `emphasis` name the families `Inter`; `heading1` to `heading3` and `figure` name `Space Grotesk`. A host that does not serve these typefaces falls back to its system fonts; the reference web host bundles both under the SIL Open Font License and serves them from its own origin.

The `space` names match the `Spacing` type, the status colors match the `Tone` type, and `category1` to `category8` are the categorical palette for chart series and canvas shapes, assigned in order: muted hues that sit with the accent, with neighbouring slots told apart by lightness and under common color vision deficiencies in both modes. Text styles map to `text` styles (`body`, `caption`, `emphasis`), heading levels (`heading1` to `heading3`, with `heading1` also used for a view's title) and the `stat` value (`figure`).

| Control | Variants |
| --- | --- |
| `button` | `primary` sets `emphasis` to `"high"`; `secondary` sets `emphasis` to `"medium"`; `quiet` sets `emphasis` to `"low"`; `danger` sets `emphasis` to `"high"`, `destructive` to `true` |
| `stack` | `row` sets `direction` to `"horizontal"`, `align` to `"center"`; `toolbar` sets `direction` to `"horizontal"`, `gap` to `"small"`, `align` to `"center"`; `section` sets `direction` to `"vertical"`, `gap` to `"large"` |
| `grid` | `dashboard` sets `columns` to `3`, `gap` to `"medium"`; `gallery` sets `columns` to `4`, `gap` to `"small"` |
| `group` | `card` sets `emphasis` to `"high"`; `plain` sets `emphasis` to `"low"` |
| `text` | `caption` sets `style` to `"caption"`; `emphasis` sets `style` to `"emphasis"` |
| `badge` | `info` sets `tone` to `"info"`; `success` sets `tone` to `"success"`; `warning` sets `tone` to `"warning"`; `danger` sets `tone` to `"danger"` |
| `alert` | `error` sets `tone` to `"danger"`; `notice` sets `tone` to `"warning"`, `dismissible` to `true`; `confirmation` sets `tone` to `"success"`, `dismissible` to `true` |
| `image` | `thumbnail` sets `size` to `"small"`, `fit` to `"cover"`; `hero` sets `size` to `"fill"`, `fit` to `"cover"` |
