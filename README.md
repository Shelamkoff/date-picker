# @shelamkoff/date-picker

A dependency-free, framework-agnostic date and time picker written in TypeScript.

**Live demo:** https://shelamkoff.github.io/date-picker/

## Features

- zero runtime dependencies;
- standalone DOM widgets and DOM-independent controllers;
- calendar mode: single date, date range, multiple dates, inline and popover presentation;
- optional two-month calendar and direct month/year navigation;
- standalone time and period pickers, editable date, range, time and period inputs;
- date-only and date-time modes;
- min/max constraints applied to every wheel;
- configurable minute step;
- month wheels with long, short, narrow, numeric, two-digit or custom labels;
- direct keyboard entry in the focused day, month, year, hour and minute wheel;
- optional cyclic wheel scrolling;
- smooth mouse-wheel input and native touch scrolling;
- reduced-motion support;
- local civil-time handling, including DST gaps and repeated wall-clock times;
- keyboard interaction, accessible listboxes and Shadow DOM-safe events;
- viewport-aware popup flipping and horizontal collision correction;
- dark defaults, built-in light theme and CSS custom-property theming.

## Installation

The examples in this branch target **0.2.0**. Editable inputs, time and period pickers require 0.2.0 or later.
If you use 0.1.0, follow the [0.1.0 documentation](https://www.npmjs.com/package/@shelamkoff/date-picker/v/0.1.0).

```bash
npm install @shelamkoff/date-picker@^0.2.0
```

If that version is not available in your registry yet, run `npm ci` and `npm pack` in this checkout, then install the resulting `.tgz` in your project.

## DOM widget

```ts
import { DatePicker } from '@shelamkoff/date-picker'
import '@shelamkoff/date-picker/style.css'

const host = document.querySelector<HTMLElement>('#date')!

const picker = new DatePicker(host, {
  value: null,
  enableTime: true,
  minuteStep: 5,
  monthDisplay: 'long',
  clearable: true,
  showNow: true,
  loop: true,
  onChange(value, reason) {
    console.log(value, reason)
  },
})
```

When a direct wheel or calendar popup opens, it focuses its initial control unless the host has already transferred focus to another control. A queued focus operation from an older opening does not override the newer focus owner.

The widget owns only the subtree it creates inside the supplied host. Calling `destroy()` removes that subtree and releases document, viewport and media-query listeners. Open direct popups recalculate their viewport placement when their anchor changes size, including a container resize without a window resize.

### Widget options

| Option | Type | Default | Purpose |
|---|---|---:|---|
| `value` | `Date \| null` | `null` | Initial value. It is normalized to picker precision and constraints. |
| `enableTime` | `boolean` | `false` | Show hour and minute wheels. |
| `minDate` / `maxDate` | `Date \| null` | `null` | Inclusive selectable bounds. |
| `pastYears` | `number` | `100` | Years before the active year, capped at 200. |
| `futureYears` | `number` | `20` | Years after the active year, capped at 200. |
| `minuteStep` | `1…30` | `1` | Regular minute grid. Exact min/max boundary minutes are also exposed when necessary. |
| `monthDisplay` | `long \| short \| narrow \| numeric \| 2-digit` | `short` | Standard localized month labels used by the month wheel. |
| `formatMonth` | `(month, locale) => string` | `null` | Custom month-wheel formatter. It takes precedence over `monthDisplay`. |
| `loop` | `boolean` | `false` | Wrap each wheel from its last available value to its first and vice versa. |
| `clearable` | `boolean` | `false` | Show the clear button when a value exists. |
| `showNow` | `boolean` | `false` | Show the “Now” action. |
| `disabled` | `boolean` | `false` | Disable the widget. |
| `locale` | `string` | `en-US` | Locale used for labels and formatted output. |
| `popoverAlign` | `start \| end` | `start` | Preferred horizontal popup alignment. |
| `formatValue` | `(Date) => string` | built-in | Custom trigger formatter. |
| `onChange` | `(Date \| null, reason) => void` | `null` | Called only when the value actually changes. |

Disabled inline wheels expose their disabled state to assistive technologies and leave the sequential Tab order; explicit programmatic value assignments remain available.

Generated IDs for popup, calendar and wheel ARIA references avoid IDs already present in the containing document or shadow tree when a widget is created, including child widgets built before the editable input is mounted. Application-supplied IDs remain unchanged; later DOM ID edits must still preserve uniqueness.

All user-facing labels and ARIA references can be overridden through `placeholder`, `nowLabel`, `clearLabel`, `pickerLabel`, `dayLabel`, `monthLabel`, `yearLabel`, `hourLabel`, `minuteLabel`, `ariaLabel`, `ariaLabelledby` and `ariaDescribedby`.

### Instance API

```ts
picker.open()
picker.close()
picker.toggle()
picker.setValue(new Date())
picker.update({ minuteStep: 15, loop: false })
picker.selectNow()
picker.clear()
picker.focus()
picker.destroy()

console.log(picker.value)
console.log(picker.isOpen)
console.log(picker.snapshot)
```

`value`, `setValue()`, `selectNow()` and user selections use minute precision. Date-only values are normalized to the first representable local minute of the selected civil day. Values outside the configured bounds are clamped. With `minuteStep > 1`, values are aligned to the nearest selectable step; exact bound minutes remain selectable so narrow ranges cannot become empty.

### Direct wheel input

When a wheel has focus, type its value directly. Numeric input works for day, month, year, hour and minute even when the month wheel displays names. Text input matches localized month labels case-insensitively, so typing `jul` selects July in an English `long` or `short` month wheel.

Multi-character values are buffered briefly. `Backspace` edits the buffer, `Delete` cancels it, `Enter` commits it immediately, and `Tab` commits before moving focus. Arrow keys, Page Up/Down, Home and End remain available. Invalid, disabled or unavailable values are not committed. If a pointer gesture abandons a pending typing preview without selecting or scrolling, the wheel recenters its last committed option.

For a negative Gregorian year, type a leading ASCII minus (`-`) or Unicode minus (`−`) before its digits. The signed year stays buffered until confirmation or the typing timeout. A sign alone or an unavailable signed prefix is discarded rather than treated as a positive year.

Month labels and the trigger value can be formatted independently:

```ts
new DatePicker(host, {
  monthDisplay: '2-digit',
  formatMonth(month, locale) {
    return new Intl.NumberFormat(locale, {
      minimumIntegerDigits: 2,
      useGrouping: false,
    }).format(month)
  },
  formatValue(value) {
    return value.toLocaleString('ru-RU')
  },
})
```

For standard localized labels, omit `formatMonth` and choose one of:

```ts
picker.update({ monthDisplay: 'long' })    // January
picker.update({ monthDisplay: 'short' })   // Jan
picker.update({ monthDisplay: 'narrow' })  // J
picker.update({ monthDisplay: 'numeric' }) // 1
picker.update({ monthDisplay: '2-digit' }) // 01
```

### DOM event

The host dispatches a bubbling, composed `date-picker-change` event after a real value change:

```ts
host.addEventListener('date-picker-change', event => {
  const { value, reason } = event.detail
})
```

`reason` is `select`, `now` or `clear`. The event carries cloned `Date` instances and is safe to receive across a Shadow DOM boundary. Canceling a user click before it reaches an option, Clear, Now or Today control also cancels that selection action; direct programmatic calls remain unaffected.

## Headless controller

```ts
import { createDatePicker } from '@shelamkoff/date-picker/core'

const controller = createDatePicker({
  enableTime: true,
  minuteStep: 5,
})

controller.open()
console.log(controller.snapshot.columns)
controller.select('minute', 30)
```

The controller contains no DOM references. Snapshots and returned dates are defensive copies.

## Local time and DST

The picker uses the host environment’s local civil time and the Gregorian calendar. It rejects nonexistent local minutes, preserves representable occurrences during repeated wall-clock times and filters every wheel through the active bounds. The public API intentionally uses `Date`; timezone selection is outside this package’s scope.

## Localization

```ts
new DatePicker(host, {
  locale: 'ru-RU',
  placeholder: 'Выберите дату',
  nowLabel: 'Сейчас',
  clearLabel: 'Очистить дату',
  pickerLabel: 'Выбор даты',
  dayLabel: 'День',
  monthLabel: 'Месяц',
  yearLabel: 'Год',
  hourLabel: 'Часы',
  minuteLabel: 'Минуты',
})
```

## Theming

The default palette is dark. Add `sdp-theme-light` or `data-sdp-theme="light"` to the host for the built-in light palette:

```html
<div id="date" class="sdp-theme-light"></div>
```

The stylesheet exposes namespaced `--sdp-*` properties, including colors, control height, radii, shadow, font, month-wheel width and z-index. It has no dependency on an external design system.

## Browser and accessibility notes

The distributed JavaScript targets ES2022 and requires modern DOM, `Intl.DateTimeFormat`, `Intl.NumberFormat` and `requestAnimationFrame` support. Mouse-wheel events are consumed only while a non-looping wheel can move; at its first or last value, scrolling can continue on the surrounding page. Touch scrolling remains native. Users who enable `prefers-reduced-motion` receive immediate wheel positioning without inertial animation.

Focused wheels use their current listbox option as the input target; direct typing does not add a separate form field or change the public value until a valid option is committed. When the public value is empty, clicking the displayed enabled draft option, confirming it with Enter or Space, or completing valid direct typing selects that value even if the wheel does not have another available option. Confirming an already committed value does not emit another change.

## Development

```bash
npm ci
npm run typecheck
npm test
npx playwright install chromium firefox webkit
npm run test:browser
BROWSER=firefox npm run test:browser
BROWSER=webkit npm run test:browser
npm run test:package
```

The tests cover value normalization, bounds, minute-step boundary values, month-label modes, direct wheel entry, duplicate change suppression, defensive snapshots, partial DST gaps, pointer interactions and generation-safe wheel motion. Browser tests start an isolated local demo server automatically and cover lifecycle, callback failures, keyboard focus, range/multiple events and responsive layout. `AUDIT_URL` can target an existing demo server; `BROWSER_EXECUTABLE` can select an installed browser executable. The package check installs an actual tarball in a temporary consumer, checks ESM/SSR imports and CSS, and compiles both DOM-widget types and headless types without the DOM library.

## Calendar view: single, range and multiple selection

The existing `DatePicker` wheel widget and `createDatePicker()` headless wheel controller are unchanged. Use `CalendarDatePicker` for a month-grid calendar, or `createDatePickerWidget()` to select the view at construction time.

```ts
import { CalendarDatePicker, createDatePickerWidget } from '@shelamkoff/date-picker'
import '@shelamkoff/date-picker/style.css'

// One day. Default calendar picker mode.
const single = new CalendarDatePicker(document.querySelector('#single')!, {
  mode: 'single', locale: 'en-GB', clearable: true,
  onChange(value, reason) { console.log(value, reason) },
})

// Inclusive range. Two clicks select start and end; a third restarts.
const range = createDatePickerWidget(document.querySelector('#range')!, {
  view: 'calendar',
  mode: 'range',
  minRangeDays: 2,
  maxRangeDays: 30,
  disabledDate: day => day.getDay() === 0,
  onChange(value) { console.log(value) }, // { start: Date|null, end: Date|null }
})

// Multi-date toggles, no duplicates, sorted ascending.
const multiple = new CalendarDatePicker(document.querySelector('#multiple')!, {
  mode: 'multiple', maxSelections: 7, clearable: true,
  closeOnSelect: false,
})

// Always-visible month grid (no trigger/popover).
const inline = new CalendarDatePicker(document.querySelector('#inline')!, {
  mode: 'range', inline: true, showWeekNumbers: true,
})
```

Calendar options: `mode` (`single`, `range`, `multiple`), inclusive `minDate`/`maxDate`, `disabledDate(date)`, `minRangeDays`/`maxRangeDays`, `maxSelections`, `weekStartsOn` (0=Sunday), `fixedWeeks` (always 6 rows), `inline`, `showOutsideDays`, `showWeekNumbers`, `locale`, `readOnly`, `disabled`, `clearable`, `showToday`, `closeOnSelect`, `formatValue`, `onChange`, and optional accessible button labels. The month header has previous/next buttons. Keyboard: arrow keys, Home/End, Page Up/Down (Shift for years), Enter/Space to select and Escape to close a popover. Tab and Shift+Tab move between the popover controls; leaving the widget closes the popover. When a grid rebuild removes the focused date, focus is restored only if it was actually lost. A surviving host focus transfer, including into an enclosing shadow tree or another document, is preserved. Range selection previews the interval on pointer hover and keyboard focus. Completed ranges mark interior grid cells as selected for assistive technologies. In right-to-left layouts, horizontal arrow keys follow the visual direction of the calendar. A selected value is cloned before being returned; boundaries are local calendar dates (not UTC timestamps), so date comparisons survive DST transitions.

`CalendarDatePicker.value` and `setValue()` use `Date | null` in single mode, `{start: Date|null, end: Date|null}` in range mode and `readonly Date[]` in multiple mode. The first range click emits a partial range; the second emits the completed range. `update()`, `open()`, `close()`, `toggle()`, `clear()`, `selectToday()`, `navigate(months)`, `focus()`, and `destroy()` are available. The bubbling `date-picker-change` event includes `detail.value`, `detail.reason` and `detail.mode`; `onChange` runs only on a value change. Programmatic `setValue()` does not emit user-change events.

The independent, DOM-free `CalendarSelectionController` is exported from `@shelamkoff/date-picker/core`. It supports the same selection, bounds, range checks and month calculation, with `subscribe()` and defensive snapshots. All modes share calendar civil-date arithmetic; the original wheel controller remains responsible for local times and minute precision.

Calendar `update({ minDate, value })` applies the new constraints and an explicit value atomically: an invalid requested value leaves both the previous value and constraints unchanged. In the headless controller, use `update(options, { value })` for the same transaction. Constraint-only updates can clear previously selected dates if those dates become unavailable; these programmatic changes do not fire the user-facing `onChange` callback. `canSelectToday()` reports whether the Today action is possible under the current bounds, disabled-day predicate, range length, and multiple-selection limit.

If the host timezone changes while a calendar is alive, its existing selection follows the new local dates of the stored instants. Each date becomes the first representable minute of its new local day, which need not be midnight. Coincident multiple selections merge; a selection that no longer meets the civil bounds or range limits clears. Reading the selection does not call `disabledDate` or emit change events. Call `update({})` to recheck a dynamic predicate.

Range validation checks every interior civil day for unavailable dates, including dates skipped by timezone transitions. Its first validation is linear in the requested span. Repeated overlapping long previews without a predicate reuse a bounded contiguous civil-day cache for the current host timezone. A custom `disabledDate` callback runs for each checked day and is never cached. There is no implicit span limit. The optional `rangeValidationBudget` (default `null`) bounds each synchronous validation when an application explicitly supplies a positive safe integer; longer spans are rejected before evaluating interior days, including previews. Set `maxRangeDays` for a separate business limit. With no predicate, UTC ranges need no interior checks and other zones use a fast exact-noon existence check with a fallback for exceptional days. Keep date predicates and formatters synchronous and inexpensive. Calendar model clock and disabled-day callbacks must not mutate or recursively evaluate the same controller while it evaluates them. Wheel clock callbacks likewise must not mutate their controller while being evaluated. Change subscribers run after the mutation and may initiate another action. Nested notifications are delivered in FIFO order after the current notification reaches its subscribers. If a subscriber throws, the exception propagates and pending notifications are discarded.

Home and End focus the first and last available days of the current week. Other date-navigation keys skip unavailable dates within a 366-day search window. If an application disables a longer consecutive interval, use the month navigation buttons to reach later dates.

The calendar uses locale-native numerals for day, year and ISO week labels, and chooses non-ambiguous compact weekday names where possible. Compact labels use complete localized grapheme prefixes and extend them when needed to distinguish weekdays. Platforms without `Intl.Segmenter` use native narrow or full short weekday names rather than truncating written characters; longer labels wrap inside their own columns. Inline calendars shrink with their containers; for mobile popovers, the actions remain reachable and the time-wheel columns fit in the available width. At 320px, a seven-day week including optional week numbers fits at normal text size. When root text is enlarged to 200%, the calendar keeps legible cells and scrolls the two-dimensional date grid horizontally inside the widget, without scrolling the entire document. This is a text-size test, not a claim of full browser-zoom or WCAG conformance. Full-date accessibility labels use the Gregorian calendar even for locales whose default calendar differs. `destroy()` removes event listeners so previously retained DOM references no longer operate a destroyed widget.

## Extended calendar navigation

`CalendarDatePicker` accepts `months: 1 | 2` (default 1) and `monthYearNavigation: boolean` (default false). When enabled, the month/year caption opens a period picker and returns focus to the calendar on selection or cancellation. Disabling month/year navigation while its caption or chooser has focus restores an available calendar control if the calendar remains enabled and the caller has not already transferred focus; the active popup stays open. The two-month layout collapses to one month in narrow containers. Range selection and preview share one model across both grids. The second grid does not expose duplicate outside-month days as selectable dates. Empty or hidden outside-day placeholders preserve grid geometry but have no accessibility selection state. When the second month is hidden by the responsive layout, visible outside days in the first grid follow ordinary single-month availability and `showOutsideDays`, including their selection state.

`CalendarSelectionController.getMonth(offset = 0)` returns a snapshot of the requested relative month without changing the current selection or viewed month. The offset must be a safe integer.

`monthLabel`, `yearLabel`, `backToCalendarLabel`, `previousYearLabel`, `nextYearLabel`, `previousYearsLabel` and `nextYearsLabel` localize the period navigation.

## Editable fields and period selection

`createDatePickerInput(host, config)` adds an editable text field with a panel that opens on click. Set `config.view` to `wheel`, `calendar`, `time`, or `period`. `config.format` accepts `locale`, `iso`, `dmy`, or `mdy` for date input. Calendar ranges can be typed with an en dash or a comma between dates. Set `config.options.inline` to keep the panel visible. An open floating panel follows changes to the input's measured size and to the widget's natural content size, including calendar navigation or a container resize without a viewport resize. Editable date values use four-digit Gregorian years (0000–9999); the panel is constrained to that domain. Optional `name` and `form` integrate the formatted text with HTML forms. Invalid drafts prevent native submission, `requestSubmit()` commits pending valid text, and native reset restores the initial value with reason `reset` after the cancelable native event and its default action. If current calendar constraints reject that initial selection, reset keeps the last committed selection and restores its formatted text without emitting a change. A newer successful update or text edit supersedes an older pending reset; a canceled reset does not change the picker model. A subsequent native `requestSubmit()` reconciles completed pending resets before reading the draft. If a picker callback changes the raw text of this or another editable picker participating in the native submission, or adds an editable picker to the same form during reconciliation, the new draft is reconciled in the same request; invalid drafts and nonconvergent reentrant edits cancel submission. At most 64 additional reconciliations per submit event are allowed, apart from the ordinary first pass of each binding. Direct `form.submit()` bypasses submit handlers; it is not a supported way to force picker reconciliation. Typed dates/times outside selectable bounds or off the minute grid are rejected rather than silently clamped. An application can set its own validation error through `binding.input.setCustomValidity(message)`. That message takes priority over an invalid picker draft and remains until the application explicitly clears it; clearing it reveals an existing invalid-draft error. Picker edits, selections, programmatic values and form reset do not clear application errors. Native `noValidate` and `formNoValidate` bypass application/native constraints but invalid picker drafts still do not commit. On destruction the input retains its application error, if any, and its original native method.

An effectively disabled editable field (including a native disabled fieldset, outside its first legend) cannot open its panel or accept new user selections from an already open panel. Pending wheel typing or scrolling is discarded if the native field is disabled or readonly when the selection would commit, and the wheel returns to its last committed position without changing the model or taking focus back. Explicit assignments to the binding's value remain supported.

After a calendar or period selection, focus normally returns to the editable field. If `onChange` moves focus to the next control, the picker leaves it there. Enter and outside interactions close only their original panel after committing a text draft. A panel explicitly reopened in that commit's `onChange` callback stays open until a subsequent close or outside event.

```ts
import { createDatePickerInput, createPeriodPicker } from '@shelamkoff/date-picker'

const date = createDatePickerInput(dateHost, {
  label: 'Date', format: 'dmy', value: new Date(1995, 3, 2),
  options: { loop: true, visibleRows: 5, enableTime: true },
})
const month = createPeriodPicker(monthHost, {
  precision: 'month', view: 'calendar', value: '2026-11',
})
```

`createPeriodPicker` accepts `view: 'calendar' | 'wheel'`. Choose `precision: 'month'` for `YYYY-MM` or `precision: 'year'` for `YYYY`. In the month grid, the year caption opens the year grid. The `min` and `max` options use the same format as the value. Both views support years 0001–9999, reject unavailable explicit values, clear an existing value that becomes unavailable on a constraints-only update, and support switching precision via `update()`. Programmatic updates are silent; a user selection publishes a period string through `onChange` and `onSelect`. Time and period widgets dispatch one bubbling `date-picker-change` event with the same string (or null) and change reason as their public callback. Month/year navigation inside a calendar is not a date selection event. Wheel views in `DatePicker`, `TimePicker` and `createPeriodPicker` accept `visibleRows` (odd counts from 3 to 15, default 3) and `loop`.

## Run the demo locally

```bash
npm ci
npm run build
python3 -m http.server 4173
```

Run `npm run demo:prepare` before opening the demo. This builds the pinned public Palm UI tokens, styles, core and native Select using the project's TypeScript compiler. Git is required for the initial download. These assets are demo-only and are not part of the npm library.

Open http://127.0.0.1:4173/. CSS is served directly from `src/style.css` and `demo.css`, without generated root-level files. GitHub Pages publishes these assets with versioned library paths.

## License

MIT

The headless wheel controller follows the host's default timezone. If that zone changes while a controller is alive, the next state access or mutation recomputes normalized bounds, values, drafts and columns using the new local fields. Date-only values are re-normalized to the start of their new local civil day; this environment-driven refresh does not emit a user-change event.

Editable inputs rebind form listeners on interaction after a tree move. When moving a field or its ancestor programmatically between document/shadow trees, call `inputBinding.refreshFormOwner()` before an immediate programmatic submit or reset without user interaction. This also supports closed shadow roots.

For synchronous consumers of `new FormData(form)` immediately after `form.reset()`, call the editable binding's `flushFormReset()` first. It reconciles completed pending resets without committing an unvalidated text draft, and never settles a reset event still being dispatched. For several picker fields, flush each binding before constructing FormData. This does not intercept FormData or mutate other controls, including controls sharing the same name.
