---
name: Seeker
description: An auditable job-search record, set out like a plain-language public service.
colors:
  ink-rail: "#0C1716"
  ink-rail-raised: "#232F2E"
  ink-text: "#162120"
  ink-strong: "#0C1716"
  ink-body: "#34413F"
  ink-muted: "#465554"
  ink-subtle: "#5A6967"
  ink-icon: "#6F7E7C"
  line-strong: "#879593"
  line: "#D3DBD9"
  wash: "#E6EBEA"
  ground: "#F2F5F4"
  surface: "#FFFFFF"
  eucalyptus-action: "#0B6E68"
  eucalyptus-deep: "#095A55"
  eucalyptus-pressed: "#0A4844"
  eucalyptus-ink: "#0B3B38"
  eucalyptus-tint: "#D3EDEB"
  eucalyptus-mist: "#ECF7F6"
  eucalyptus-edge: "#A9DBD7"
  wattle: "#FFCD3C"
  sent: "#1B6C3A"
  sent-ink: "#144829"
  sent-tint: "#D4EDDB"
  closing: "#8A4F08"
  closing-ink: "#5E350E"
  closing-tint: "#FEEBC2"
  closing-mark: "#D17E0A"
  stopped: "#B32A23"
  stopped-ink: "#7B1F1B"
  stopped-tint: "#FBDEDB"
  restricted: "#6540B0"
  restricted-ink: "#452D77"
  restricted-tint: "#EAE3F9"
typography:
  page-title:
    fontFamily: "Public Sans Variable, Public Sans, system-ui, Segoe UI, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: "2.125rem"
    letterSpacing: "-0.025em"
  section-title:
    fontFamily: "Public Sans Variable, Public Sans, system-ui, Segoe UI, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: "1.625rem"
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Public Sans Variable, Public Sans, system-ui, Segoe UI, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: "1.5rem"
  stat:
    fontFamily: "Public Sans Variable, Public Sans, system-ui, Segoe UI, sans-serif"
    fontSize: "1.375rem"
    fontWeight: 600
    lineHeight: "1.75rem"
    fontFeature: "\"tnum\" 1"
  body:
    fontFamily: "Public Sans Variable, Public Sans, system-ui, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: "1.25rem"
  body-long:
    fontFamily: "Public Sans Variable, Public Sans, system-ui, Segoe UI, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: "1.5rem"
  label:
    fontFamily: "Public Sans Variable, Public Sans, system-ui, Segoe UI, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: "1rem"
  machine:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: "1rem"
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
spacing:
  hairline: "1px"
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "24px"
  3xl: "32px"
  rail: "240px"
  row: "80px"
  content-max: "1440px"
components:
  button-primary:
    backgroundColor: "{colors.eucalyptus-action}"
    textColor: "{colors.surface}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.eucalyptus-deep}"
  button-primary-active:
    backgroundColor: "{colors.eucalyptus-pressed}"
  button-primary-disabled:
    backgroundColor: "{colors.line}"
    textColor: "{colors.ink-subtle}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-text}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    height: "40px"
  button-secondary-hover:
    backgroundColor: "{colors.ground}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink-body}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-ghost-hover:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink-text}"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.stopped}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
  button-sm:
    padding: "4px 10px"
    height: "32px"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-text}"
    typography: "{typography.body}"
    rounded: "{rounded.sm}"
    padding: "8px 12px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "16px"
  section:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "20px"
  badge-neutral:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink-text}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
  badge-info:
    backgroundColor: "{colors.eucalyptus-mist}"
    textColor: "{colors.eucalyptus-pressed}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
  badge-accent:
    backgroundColor: "{colors.eucalyptus-tint}"
    textColor: "{colors.eucalyptus-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
  badge-success:
    backgroundColor: "{colors.sent-tint}"
    textColor: "{colors.sent-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
  badge-warning:
    backgroundColor: "{colors.closing-tint}"
    textColor: "{colors.closing-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
  badge-danger:
    backgroundColor: "{colors.stopped-tint}"
    textColor: "{colors.stopped-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
  badge-restricted:
    backgroundColor: "{colors.restricted-tint}"
    textColor: "{colors.restricted-ink}"
    typography: "{typography.label}"
    rounded: "{rounded.sm}"
    padding: "2px 6px"
  score-mark-80:
    backgroundColor: "{colors.ink-text}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    size: "40px x 28px"
  score-mark-70:
    backgroundColor: "{colors.eucalyptus-deep}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    size: "40px x 28px"
  score-mark-60:
    backgroundColor: "{colors.eucalyptus-tint}"
    textColor: "{colors.eucalyptus-ink}"
    rounded: "{rounded.md}"
    size: "40px x 28px"
  score-mark-40:
    backgroundColor: "{colors.wash}"
    textColor: "{colors.ink-strong}"
    rounded: "{rounded.md}"
    size: "40px x 28px"
  score-mark-0:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.md}"
    size: "40px x 28px"
  score-mark-estimate:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink-body}"
    rounded: "{rounded.md}"
    size: "40px x 28px"
  rail-link-active:
    backgroundColor: "{colors.ink-rail-raised}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
  table-row:
    backgroundColor: "{colors.surface}"
    height: "80px"
  table-row-selected:
    backgroundColor: "{colors.eucalyptus-tint}"
  table-row-receded:
    backgroundColor: "{colors.wash}"
---

# Design System: Seeker

## Overview

**Creative North Star: "The Plain-Language Public Service"**

Seeker is a record a person audits: every score, document and send has to be traceable to where it came from. The dashboard is therefore set out the way the best Australian public digital services set out a service. Plain words, one heading per thing, a status as a word in a tag, the reasoning kept but put behind a "Why?" disclosure rather than spread across the screen. This is the world the user chose (seed aa411979, ordered option 6); it was built code-first and these rules are read off the shipped code.

The shell is a deep ink rail on the left; the work sits on a cool, faintly green ground with white surfaces divided by 1px rules. One numbered, ink-tinted neutral ramp is the only grey in the product. Action is a deep eucalyptus teal. Focus is a wattle-yellow block with a dark inner ring, and the same yellow marks "you are here" on the rail. State colours do jobs only (sent, closing, stopped, restricted) and always agree with a word. Density is that of a working tool used once or twice a day over thousands of rows: compact, uniform, never decorative.

Scope, stated as a fact of the build: the Jobs page (Roles), its Overnight tab and a role's own page were rebuilt in this world, and the finish review shipped them. Every other screen (Settings, Profile, Launchpad, To do, Special requests, Admin, sign-in and the rest) inherits the world only through the remapped tokens and the removal of small uppercase tracked labels; those screens still carry their older structure and long copy. The app is light only: `color-scheme: light` is declared, no component uses a `dark:` utility, and Tailwind's `darkMode: "media"` setting is therefore inert. There is no dark scheme.

**Key Characteristics:**
- One ink-tinted neutral ramp; every grey on every screen comes from it.
- Eucalyptus for action, wattle for focus and position, state colours only beside their word.
- Public Sans throughout, sentence case, tabular figures in every number.
- Flat white surfaces on a cool ground, 1px rules, one shadow for things that float.
- Fit is drawn as a five-step weight ramp before the number is read; an estimate is hollow and dashed.
- The long explanation lives behind "Why?"; the surface carries a heading and one line.

## Colors

A cool, low-chroma ink ramp carries almost everything; one teal acts, one yellow points, and four state hues speak only when a state is named.

The components still write Tailwind's names (`slate`, `brand`, `emerald`, `amber`, `red`, `violet`, `sky`, `blue`, `indigo`, `yellow`, `rose`). `dashboard/tailwind.config.js` redefines every one of them as this world's ramps, as hex literals that design-lint reads: `slate` is ink; `brand`, `sky`, `blue` and `indigo` are eucalyptus; `emerald` is sent; `amber` and `yellow` are closing; `red` and `rose` are stopped; `violet` is restricted. The full 11-step ramps are in the sidecar.

### Primary
- **Eucalyptus** (eucalyptus-action, brand-600): primary buttons with white text, links, the caret, checkbox and radio accents. Measured 6.1:1 on white. Deepens to eucalyptus-deep on hover and eucalyptus-pressed when pressed.
- **Eucalyptus Tint** (eucalyptus-tint, brand-100): the "accent" tag ground for things that are written, ready, tailored, done or matched; the selected-row tint; the 60 to 69 fit band.

### Secondary
- **Wattle** (wattle): the focus ring, the active rail icon, the rail's count badges and text selection (at 55% alpha). Never a fill for content.

### Tertiary (state)
- **Sent Green** (sent, emerald-600): sent and outcome states only (Interviewing, Offered, a successful night). Not used for "written" or "ready".
- **Closing Amber** (closing, amber-700 for text; closing-mark for the state dot): something is due, paused or waiting on the person.
- **Stopped Red** (stopped, red-600): stopped, refused, rejected, and the danger button's text.
- **Restricted Violet** (restricted, violet-600): a role the person is not eligible for.

### Neutral
- **Ink Rail** (ink-rail, slate-950): the left rail and the bulk-selection bar.
- **Ink** (ink-text, slate-900): body text and the 80+ fit band; ink-strong (slate-950) for titles.
- **Ink Body / Muted / Subtle** (slate-700 / 600 / 500): secondary text steps. slate-500 measures 5.8:1 on white and is the floor for readable text; placeholders use it.
- **Ink Icon** (slate-400): icons and large text only, 4.2:1.
- **Line Strong** (slate-300): input borders and the zero-band outline, 3.1:1 (WCAG 1.4.11). Also the scrollbar thumb.
- **Line** (slate-200): panel borders, table rules, the gap colour behind the task list.
- **Wash** (slate-100): neutral tags, the receding rows during selection.
- **Ground** (slate-50): the page background, table header, hover.
- **Surface** (white): every working panel.

### Named Rules
**The One Grey Rule.** There is exactly one neutral ramp. A screen nobody has redesigned still speaks the same language because its `slate` is this ramp; never add a second grey.

**The Word First Rule.** A state colour never carries meaning alone. Every tag shows its word; every state dot sits beside a sentence (WCAG 1.4.1).

**The Sent Means Sent Rule.** Green is spent on applications that went out and their outcomes. Written, ready, tailored, done and matched are eucalyptus accent; gaps are neutral.

## Typography

**Body Font:** Public Sans Variable (self-hosted via @fontsource-variable, with Public Sans, system-ui, Segoe UI as fallbacks)
**Label/Mono Font:** ui-monospace stack, for machine identifiers only (block ids, outcome codes, tokens)

**Character:** One plain, government-issued sans set without flourish. Hierarchy comes from size and weight steps on a six-step scale (12/14/16/18/22/28, ratio near 1.2), never from case or tracking.

### Hierarchy
- **Page title** (700, 28px / 34px, tight tracking): the page h1 ("Jobs", "Applications") and a role's title on its own page.
- **Section title** (600, 18px / 26px, tight tracking): every Section heading, in sentence case.
- **Stat** (600, 22px / 28px, tabular): figures in a Stat block.
- **Title** (600, 16px / 24px): sub-headings such as "Needs you", card titles, the employer on a role page.
- **Body** (400, 14px / 20px): the working size for tables, panels, hints and buttons.
- **Body long** (400, 16px / 24px): longer reading; prose is held to `max-w-prose`.
- **Label** (600, 12px / 16px): tag text, table header text, the caption under a Stat.
- **Machine** (mono, 12px): identifiers that are copied rather than read.

### Named Rules
**The No Kicker Rule.** A heading is a real heading in sentence case. No small uppercase tracked label above it, anywhere; the rebuild removed them across every screen.

**The Tabular Rule.** Every number lines up: `td`, `th` and `.tabular-nums` set tabular figures, and every count, score, date and distance uses them.

## Layout

The shell is a 240px ink rail beside a content column capped at 1440px (`max-w-[90rem]`), padded 16px on phones and 32px from 768px, with 20px between blocks. Below 768px the rail becomes a horizontal strip across the top that scrolls sideways without a scrollbar and centres the active entry.

The Jobs page reads top to bottom: page title with the updated time and Refresh, one overnight notice line, the view tabs (an underline tab bar, 3px ink underline on the current one), the filters, then the table. Spacing steps that recur are 4, 8, 12, 16, 20, 24 and 32px.

The jobs table never scrolls sideways. It is `table-fixed` with widths on the header cells: Fit (72px), Role (takes the remainder), Employer and Location (16%, 15% from 1280px), Found (from 1280px), Closes (from 1536px), Status (152px). Every row is exactly 80px so the list can be windowed: titles, employers and places clamp to two lines, the distance sits on its own line under the place, and a row never grows. Below 1024px (a `matchMedia` switch, not a CSS hide) the rows render as stacked cards instead.

A role's page opens on its title block, then the task list, then Make my application (one panel: the button, the one sentence naming the step a run has reached, then the finished files, the apply link and "I sent it"), then the sections in a fixed order: documents, Why this score with Gaps, Talking points, the application form, Follow-up, Timeline, then the rest. Paired sections sit two across from 1024px. The task list is one column on phones, two by two from 640px and four across from 1280px.

Breakpoints are Tailwind's defaults: 640, 768, 1024, 1280, 1536px.

## Elevation & Depth

Surfaces are flat. Depth is a white surface on the cool ground with a 1px slate-200 rule, and a grey wash for whatever has receded. The theme sets the default and `sm` shadows to none, so a stray `shadow-sm` draws nothing.

### Shadow Vocabulary
- **Pop** (`box-shadow: 0 12px 32px -12px rgb(12 23 22 / 0.35), 0 2px 6px -2px rgb(12 23 22 / 0.12)`): the one shadow, on dialogs and toasts, the things that float over the page.

### Named Rules
**The Only Things That Float Rule.** A shadow means the element is above the page: dialog or toast. Panels, cards, tables and tags never cast one.

## Shapes

Small, square-shouldered corners: 4px for fields and tags, 6px for buttons, the score mark, rail links and the segmented control, 8px for panels, cards, the table frame and notices. Edges are 1px rules; the task list draws its dividers as 1px gaps over a slate-200 ground. Dashed outlines mean "not a judgement": the estimate score mark, the KW estimate chip and empty states. Full circles are reserved for small marks that are not tags: the task list's check, the state dot in the overnight line, the scrollbar thumb.

**The Square Tag Rule.** A status tag is a 4px-cornered rectangle set in the body face, never a pill.

## Components

### Buttons
Plain and certain; the label says the verb.
- **Shape:** gently squared (6px).
- **Primary:** eucalyptus with white semibold 14px text, 40px tall with 16px sides (32px tall, 10px sides at the small size). Disabled turns slate-200 with slate-500 text.
- **Hover / Focus:** a step deeper on hover, deeper again when pressed; focus is the wattle ring (below).
- **Secondary:** white with a slate-300 border; the border darkens to slate-500 on hover.
- **Ghost:** no ground; a wash on hover.
- **Danger:** white with a red border and red text, and it sits apart from other actions behind empty space (a correspondence entry's Remove sits at the far end of its line).
- **Busy:** a spinner joins the label and the button disables; the label stays so the width does not jump.

### Chips (tags)
- **Style:** the Badge: 12px semibold, 2px by 6px, 4px corners, one of seven tones (neutral, info, accent, success, warning, danger, restricted), each a tint ground with that ramp's dark ink.
- **Status map:** one table, STATUS_TONE: New Match info; Applied accent; Assessment warning; Interviewing and Offered success; Rejected danger; Ghosted, Withdrawn, Archived neutral.
- **Estimate chip:** "KW" is white with a 1px dashed slate-400 outline, matching the estimate score mark.

### Cards / Containers
- **Corner Style:** 8px.
- **Background:** white on the slate-50 ground.
- **Shadow Strategy:** none (see Elevation).
- **Border:** 1px slate-200.
- **Internal Padding:** 16px for a Card, 20px for a Section (24px on a role's title block from 768px).
- **Section:** an h2 in sentence case, an optional one-line hint in slate-600, actions at the right, and an optional "Why?" disclosure (a eucalyptus question icon and chevron opening a slate-50 block of prose).
- **Notice:** one sentence across the top of a screen, its state in the colour and the words, the action at the end; danger notices are `role="alert"`.

### Inputs / Fields
- **Style:** white, 1px slate-300 border, 4px corners, 8px by 12px, 14px text; the border darkens on hover. A visible bold label above, a one-line hint under it.
- **Focus:** the wattle ring.
- **Error / Disabled:** the error is a red sentence under the field; disabled turns slate-50 with slate-500 text.

### Focus
Every link, button, field, summary and tabbable element gets a 3px wattle outline 2px outside, over a 2px dark inner ring (#0C1716). The dark ring meets 3:1 on white, the yellow meets it on the ink rail. Inside a clipping container (the segmented control, the task list) `.focus-inset` draws the ring 5px inside the control with an inset dark ring. A focused text link becomes a wattle block with a 3px dark underline.

### Navigation
- **Rail:** ink (slate-950) with slate-300 text at 14px. The active entry is a slate-800 block, white semibold text and a wattle icon; hover is slate-900. Counts are wattle rectangles with ink figures. The link is `relative` so its screen-reader text cannot widen the page.
- **View tabs:** an underline tab bar on a slate-200 rule; the current tab has a 3px ink underline and semibold text, counts in slate-500 beside each label.
- **Status filter:** a segmented control in a 6px slate-300 frame; the pressed segment is ink with white text, every view shows its count, including zero.

### Score Mark (signature)
The fit score drawn on a fixed five-step weight ramp, so a column of scores ranks itself before any number is read. 80+ is ink with white figures; 70 to 79 eucalyptus-deep with white; 60 to 69 (the tailoring threshold) eucalyptus tint with a eucalyptus-300 inset ring; 40 to 59 wash; under 40 white with a slate-300 ring. An estimate is white with a dashed slate-400 outline at every band. 40 by 28px in tables, 64 by 48px on a role page with "Fit" and the instrument under it. It is the one fit encoding everywhere: the table, the cards, the role page and the Overnight tab's last run and Falling due lists. The default Roles order puts every estimate under every model score.

### Task List (signature)
A role's application as a public-service task list: Resume, Cover letter, Application form, Follow-up. Each line is a button that jumps to its section: a 20px circle (ink with a white check when done, a slate-300 ring when not), the label in semibold, a status tag at the right. The lines sit on a slate-200 ground with 1px gaps as rules.

### Overnight line (signature)
On the Jobs page, last night is one line in a bordered strip: a state dot and a bold sentence, the detail beside it, and the replies waiting as a link. White when all is well, amber tint when paused, red tint when stopped. The Overnight tab holds the full report.

### Jobs table rows
80px, hover slate-50. Selecting rows tints the selected ones eucalyptus tint and washes every other row slate-100 (secondary text stays 4.8:1 on it), and an ink bar appears above the table with the bulk action. The role's title is its primary action.

## Do's and Don'ts

### Do:
- **Do** write `slate`, `brand` and the other remapped names in components; they are this world's ramps. Keep the ramps as hex literals in `tailwind.config.js`.
- **Do** put a word in every tag and beside every state dot.
- **Do** draw fit with the Score Mark, and draw an estimate hollow and dashed.
- **Do** give every Section a sentence-case heading and at most one line of hint; move longer reasoning into "Why?".
- **Do** keep jobs-table rows at exactly 80px and clamp anything that could grow.
- **Do** use `.focus-inset` for controls inside a container that clips.
- **Do** set a danger action apart from the primary actions by empty space.

### Don't:
- **Don't** add small uppercase tracked labels (kickers, eyebrows) above headings.
- **Don't** add a grey outside the ink ramp, or a hex value in a className.
- **Don't** put a shadow on a panel, card, table or tag; `pop` is for dialogs and toasts.
- **Don't** use sent green for "written" or "ready"; that is the eucalyptus accent.
- **Don't** use wattle as a content fill; it is focus and position only.
- **Don't** make a status tag a pill.
- **Don't** let the jobs table scroll sideways.
- **Don't** use `window.confirm`, `window.prompt`, arbitrary text sizes or a removed focus outline (design-lint holds these at zero).
