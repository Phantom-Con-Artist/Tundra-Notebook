# Design: Tundra

Revision: D1, 2026-11-30 · Product record: product.md · Live system: design.html (with design.css and design.js)
Status: built. The owner asked for the overhaul from this design on 2026-12-01; the built app awaits their review

Fact ids (F1 and so on) are in product.md. Reasoning with numbers is in design-reasoning.md.

## 0. Premise

**Governing truth.** Tundra remembers the exact code behind every run (F2), so it can say whether the output on screen is still true. Nothing else in a notebook matters as often.

**Relationship in the design.** Light means truth. A ring around the run number closes when output and code agree and opens when they do not (F4, F15). Light falls where you work: code is the brightest surface on a shaded ground (F22). Color is kept for state, syntax, selected text and the user's own content, so anything colored in the frame is asking for something.

**Swap test.** Put another notebook's name on it: the ring would have nothing to close on, because that product does not keep the code that ran. Softer ink for old output, the change note with the old statement and "Run 2 stale" fail for the same reason.

**Counter-argument.** This is VS Code's frame with Jupyter's cells, a nice font and glowing circles.
**Answer.** The frame is conventional on purpose (F6, F18): nobody should relearn a palette or a tab. What is not conventional is what the frame reports. Remove the rings and four counted tasks get longer (section 12). Remove the color rule and the halo means nothing again, which is what the baseline shows (F10).

**Invalidated by.** A ring that cannot be read at 34 px or told apart without color; softer output being read as disabled; a user who wants louder halos; notebooks so large that one arc per cell is noise.

## 1. Brand personality

Evidence: F2, F3, F4, F9, F19, F20, F22.

| Trait | Evidence | Color | Type | Geometry | Motion | Words |
| --- | --- | --- | --- | --- | --- | --- |
| Candid, not alarming | F2, F19 | State hues only where a state is | State word in small capitals | An open or broken ring, never a warning sign | The ring opens as you type | "The code changed after it ran." |
| Still, not empty | F10 | Two neutrals and ink | One weight step for emphasis | No frame around healthy content | Only running code moves | Fresh has no word |
| Exact, not cold | F3 | Warm light on cool shade | Tabular figures; I, l and 1 differ; mono for every path and version | Rings from one 32 unit drawing | 260 ms, never decorative | "ran:", "line 3", "Python 3.14.10" |
| Hospitable, not chatty | F9, F23 | n/a | Humanist forms with Garamond's proportions | Targets of 32 px | Nothing waits | The status bar says which keys work now |

Tone (NN/g dimensions): serious, plainly spoken, respectful, matter of fact. Errors stay calm and name the next step.

| Moment | Words |
| --- | --- |
| First run | "Notebooks that know whether their output is still true." |
| Button | "Run 2 stale" |
| Error | "AssertionError checkout" then "Go to line 3" |
| Empty search | "No notebook matches 'x'. Create 'x'" |

Commitments kept: the name, the halos (F4), Jupyter's habits (F6). Swap test: in section 0.

## 2. Color

Route: `cli` (color-intelligence 0.2.0a1). Evidence: `color/generate-light.json`, `color/generate-dark.json` (comparisons, not used), `color/analyze-light.json`, `color/analyze-dark.json` (the chosen roles), `color/pairs.json`, `color/roles.json`.
Input terms: winter 2, calm 1, technical 1 (light); winter 1, midnight 1, cozy 1, calm 1 (dark). Locked roles: none. Theme: both.
The engine's own palettes tint the whole canvas mint or teal. They were rejected because outputs are read on that canvas.

| Role | Light | Dark | Source and reason | Area |
| --- | --- | --- | --- | --- |
| ground | oklch(0.946 0.0125 247) | oklch(0.188 0.0155 264) | Snow in shade is blue (F22); night | 70% |
| lit | oklch(0.993 0.0035 85) | oklch(0.246 0.0055 72) | Snow in light is warm; a lamp in the dark | 22% |
| hover, pick, line, edge | 0.914, 0.948, 0.868, 0.59 | 0.238, 0.302, 0.318, 0.545 | Steps of the two neutrals; edge is the only one that must reach 3:1 | 2% |
| ink, soft, faint | 0.235, 0.43, 0.495 | 0.935, 0.785, 0.675 | Writing ink; soft is for output from before | 4% |
| error, stale, fresh, running | hues 25, 66 to 82, 158, 248 to 253 | same | Halo order, red inside to blue outside (F15), by how much they need you | under 2% |
| syntax (4) | 0.42 to 0.48 | 0.80 to 0.83 | Low chroma inks, for code only | in code |
| select | oklch(0.868 0.045 245) | oklch(0.36 0.045 248) | Selected text | on demand |

Each state has two values: a **word** color for text (4.5:1 or more) and a **light** color for rings and halos (3:1 or more). This keeps amber bright and stops error and stale collapsing for a red-blind reader.
Certificate: `declared_usages_only`, 120 of 120 pairs pass. Lowest: string on selected text 4.66, not-run word 4.74, stale ring 3.14. Changes by the engine: none. Unresolved: none.
Color-vision distance (Machado, OKLab): the closest light pair is error and fresh for a deutan reader, 0.064, and fresh and running for a tritan reader, 0.036. Shape and word carry both.
Non-color partner for every color: ring shape, word, and position in the margin.
User override recorded: the skill bans outer glow by default; the user asked for color-coded halos (F4). Limits put on it: 20 px blur, state cells only, never over content, no glow on text.
Standard: WCAG 2.2 SC 1.4.1, 1.4.3, 1.4.6, 1.4.11.

## 3. Typography

| Family | For | Source, licence | Scripts | Weights |
| --- | --- | --- | --- | --- |
| Ysabeau Office (variable) | Every word | Fontsource 5.3.0, OFL 1.1 | Latin, Greek, Cyrillic, Vietnamese | 500, 600, 650, 680, 700, italic |
| Commit Mono | Code, outputs, paths, keys, the number in a ring | Fontsource 5.3.0, OFL 1.1 | Latin, Cyrillic | 400, 500, italic 400 |

Why: exact and hospitable. Twelve pairs were set in Tundra's own strings. Ysabeau Office keeps Garamond's proportions without its contrast, has tabular lining figures by default, and draws I, l and 1 apart. Its x-height is small, so the interface is 16 px and nothing in it goes below 14. Pairing principle: proportional voice against fixed-width record; the two are never mixed in one phrase except to quote code.
Loading: WOFF2 bundled with the app, latin subset first, `font-display: swap`; fallbacks Candara, Gill Sans, sans-serif and ui-monospace.

| Role | Step (16 x 1.17^n) | Size | Line height | Tracking | Weight |
| --- | --- | --- | --- | --- | --- |
| Number in a ring | exception | 12 | 1 | -0.02em | 500 mono |
| Meta, state word, key, code | -1 | 14 | 1.4; code 1.6 | word 0.03em | 500; word 700; code 400 |
| Interface | 0 | 16 | 1.4 | 0 | 500, 600, 680 |
| Prose, palette input | 1 | 19 | 1.5 | 0 | 500 |
| Dialog title, h3, vault name | 2 | 22 | 1.2 | 0 | 650 |
| h2, notebook title in the Vault | 3 | 26 | 1.15 | -0.012em | 650 |
| h1 | 5 | clamp(1.625rem, 1.2rem + 1.2vw, 2.1875rem) | 1.05 to 1.12 | -0.012em | 650 |

Measure: 68ch, prose only. Standard: WCAG 1.4.4, 1.4.12; sizes in rem. User math adds its own sizes inside the user's content.

## 4. Spatial and layout

Base 4: `--s1` 4, `--s2` 8, `--s3` 12, `--s4` 16, `--s5` 24, `--s6` 32, `--s7` 48, `--s8` 72. Inside a control 8; between a cell's parts 8; between cells 18 (the insert row); between groups 32 to 48. Proximity ratio 3:1.
Frame: title 44, tabs 44, page, status 36. Go to stands in the middle of the window, whatever is beside it. The frame's words start on one line, 24 px in. Margin column 84 for the ring; right gutter 48 for the cell menu; map 26.
Cells stretch to the window (F5). Code, output and prose share one left edge, 21 px inside the panel. Only prose has a measure.
Hierarchy. Notebook: 1 the cell that needs you or is selected, 2 its ring and word, 3 the truth summary and Run. Vault: 1 the selected notebook's ring and title, 2 the list, 3 places.
Density: rows of 52 in the Vault, 36 in the palette, code at 22.4 px per line.

## 5. Negative space

Macro: one ground from edge to edge; rows of the frame part by a hairline. Docks are outlined panels set in by 8 px, with the surface's corners (the owner's wish, 2026-12-01). Micro: 8 px between a control's parts, 4 between a ring and its word.
Focal point: one per view, as above.
Removed, and where it went: cell outlines (nothing replaced them), cell header bars (the ring and the cell menu), the icon rail (words in the status bar), Save, Cut, Copy, Paste and Fast-forward icons (keys, menus, palette), row rules in the Vault (space), the green accent (ink), the inspector frame (the focal ring).

| Measure | Budget | Why |
| --- | --- | --- |
| Font sizes | 8 | 7 roles, and user math |
| Text colors | 13 | 4 inks, 5 state words, 4 syntax inks |
| Radii | 3 | control 8, surface 14, round |
| Box shadows | 2 | one popover; state halos are pseudo-elements with one recipe |
| Spacing values | 16 | 8 steps, control heights and optical insets |
| Focal candidates | 1 | one large text per view |

First-view ink: notebook 20 to 45%, Vault 18 to 35%. Many actions in the first view are expected in a tool; the ink-filled one is the primary.

## 6. Visual assets

| Asset | Purpose | Route | Source | Licence | Status |
| --- | --- | --- | --- | --- | --- |
| Mark: six cells of the {6,4} hyperbolic tiling around a hexagon with six right angles; every line has the radius of the outer ring (packages/brand/logo) | Says whose window this is | SVG | drawn for Tundra | the project's | new |
| Cell ring, 6 shapes | State of one cell, and its run button | SVG, one circle | drawn | the project's | new |
| Notebook ring | State of a whole notebook, one arc per code cell | SVG | generated from data | the project's | new |
| Utility glyphs: plus, cross, chevron, three dots, play, stop | Familiar controls | SVG | drawn on a 16 grid, 1.6 stroke | the project's | new |
| Agent marks | Recognizing an agent | simple-icons | existing dependency | CC0 | existing |

No photographs, illustration, 3D or stock icons. `lucide-react` leaves the interface. Decorative SVG is hidden from assistive technology; icon-only buttons have names.

## 7. Components

Geometry: controls 8 px, surfaces 14 px, rings round (softened from 6 and 10 at the owner's wish, 2026-12-01). A surface with 6 px of padding holds controls on the same center. A shape means a kind of thing, not a style.

**Cell state**

| State | Ring | Word | Frame | Output | Control |
| --- | --- | --- | --- | --- | --- |
| Not run | dashes, no number | NOT RUN | none | soft ink if saved | Run |
| Queued | dots | QUEUED n | none | soft ink | Run |
| Running | 70% arc, turning | RUNNING | blue edge and light | soft ink until replaced | Stop |
| Fresh | closed, green, number | none | faint green light, no edge | full ink | Run |
| Stale | open toward the code, amber | STALE | amber edge and light | soft ink, "from the code that ran before this edit" | Run |
| Error | broken in three, red | ERROR | red edge and light | message, line, traceback | Run |

Reserved for later stages, not drawn in the app yet: unverified (violet 318), blocked, scratch, ghost.

**Other components**

| Component | Anatomy and behavior | States | Keyboard and target |
| --- | --- | --- | --- |
| Ring button | 34 px; number gives way to play or stop on hover and focus | the six above, hover, focus | in the cell's order; named "Run cell" or "Interrupt" |
| Cell | margin, frame, outputs, foot, menu | selected: 3 px ink bar at the window edge; editing: 1 px ink inside the panel | Jupyter's modes and keys |
| Change note | word, "ran:", old statement, Revert; under 720 px the statement folds away | changed, new, moved, removed | Ctrl+Alt+Z |
| Failure | name and message, then Go to line, Copy, Traceback | folded, open | buttons of 24 px height |
| Button | primary (ink), framed, quiet, danger | hover, focus, disabled | 32 px |
| Run | split: Run, and a menu of ways to run | disabled without a code cell | Shift+Enter |
| Run n stale | framed; only when something is stale | hidden at zero | Ctrl+Shift+Enter |
| Truth | notebook ring and counts; opens a list of what needs you | all current, mixed, running | dialog; Esc returns |
| Tab | ring of the worst state, name, unsaved ring, close | active (2 px ink), hover | Ctrl+Tab, Ctrl+W, double click renames |
| Kernel | ring and word, Python version; opens environment, memory, path and actions | ready, running, starting, stopped, none | menu |
| Go to | palette of cells, notebooks and commands; `>` for commands only | results, none | Ctrl+P, Ctrl+Shift+P, P; combobox pattern (APG) |
| Menus | File, Edit, Run, Kernel, View, Help from the command registry | open, highlighted, disabled | APG menu |
| Status bar | panels, mode, the keys that work now, memory, saved, agents | notebook, Vault | every hint is a button |
| Dock | left: outline, variables, packages; right: agents | closed, open | Ctrl+B, Ctrl+` |
| Vault row | ring, name, title, state in words, time, menu | hover, selected (lit), missing, unreadable | arrows, Enter, F2, Delete |
| Dialog | title, consequence, actions | open | focus kept and returned |
| Notice | ink strip, one sentence, one action | shown, dismissed | status role |
| Title bar | mark, menus, go to, kernel, window buttons | focus and drag regions | 44 px |

Labels are verbs with objects. Errors say what happened, then what to do. Focus: 2 px ink outline, 2 px away, on every control.

## 8. UX and information architecture

Screens: Vault, notebook (with docks), overlays (go to, menus, truth, dialogs). The Vault is the first tab, so there is one place to be lost and one way back.

Primary flow: Vault, open, select, run, look, change, run. States: no kernel (dashes), starting (arc), running, done, failed (line and message), stopped (notice with Restart), out of date (open ring), empty notebook ("Add a code cell").
Recovery: Revert a line; undo a deleted cell; go to the failing line; restart; recover a draft; close with Save or Don't save.

One command registry (id, title, group, keys, run, when) feeds menus, palette, hints and the shortcuts dialog, so one thing has one name everywhere.

| Label | Means | Never called |
| --- | --- | --- |
| Run | send this cell and move on | Execute, Play |
| Stale | code changed after it ran | Dirty, Outdated, Modified |
| Current | output matches code | Clean, Synced, Verified |
| Vault | your folder of notebooks | Home, Library, Workspace |
| Kernel | the running Python | Runtime, Server |
| Agent | a command-line AI in the panel | Copilot, Assistant |

Landmarks: header, nav (menus), nav (open notebooks), main, complementary (docks), footer. One h1: the notebook's own first heading, or the vault's name. A hidden h1 names the notebook when it has none.
Jupyter's habits kept: Esc and Enter; A, B, D D, M, Y, X, C, V, Z, I I, 0 0; Shift, Ctrl and Alt with Enter; the run count in the left margin; the bar on the selected cell; the kernel at the top right.
VS Code's habits kept: Ctrl+P, Ctrl+Shift+P, Ctrl+B, Ctrl+`, F8, change bars in the gutter.

## 9. Responsive

| Width | Change | Why |
| --- | --- | --- |
| over 1180 | Vault shows places, list and preview | room for the preview |
| 1180 and under | preview gives way to a Continue strip | the list needs the room |
| 1080 and under | menus fold into Menu; Python version hidden | title bar |
| 760 and under | tabs and actions stack; docks cover the page; map and hints hidden; Vault in one column | the window's own minimum, and zoom |
| 600 and under | Go to is short | the kernel needs the room |
| 460 and under | kernel is its ring | 400% zoom of 1280 |

Containers: the change note folds by its panel's width. Short height: the page scrolls, frame rows stay. Zoom: Ctrl with plus, minus and 0. Hover only adds; everything is reachable by focus.

## 10. Motion

Tokens: `--m-fast` 120 ms, `--m-appear` 200 ms, `--m-close` 260 ms, `--ease` cubic-bezier(0.2, 0.7, 0.2, 1).

| Moment | Trigger | What it answers | Duration | Interrupted | Reduced motion |
| --- | --- | --- | --- | --- | --- |
| Ring closes or opens | state change | Is it true now? | 260 ms | continues from where it is | changes at once |
| Arc turns | running | Is it still going? | 1.2 s, linear | ends with the run | holds still at 70%, RUNNING stays |
| Halo fades | state change | Which cell? | 260 ms, opacity | reverses | changes at once |
| Hover tint | pointer | Is this a control? | 120 ms | reverses | changes at once |

| Flow: a light leaves a cell along its lines | the cell ran well | Who has its values now? | 1.1 s | ends with its line | not shown |
| Flow: a dot drifts along the selected cell's lines, 12 at most | selection | Which way do values go? | 2.8 s, linear | ends with the selection | not shown |

Nothing else moves. No library. Only stroke, opacity, color and, in Flow, the place of a dot change.

Flow (asked for by the owner, 2026-12-01) colors what a cell does: Files 210, Define 100, Model 352, Show 292; other work stays neutral. Validated on the lit surface, all pairs (light CVD 15.0, dark 9.0). Each has a sign and a word. State keeps the ring, and amber keeps old values.

## 11. Accessibility

Target: WCAG 2.2 AA; 7:1 for code, prose and button labels. No legal context was given.
Keyboard: every command has a key or a palette entry. Cells use one roving tab stop. Focus never leaves a panel because the notebook changed. Esc closes the innermost thing.
Targets 32 px; inline links 24; map lights 26 wide.
Names: the ring button, the truth summary ("1 error, 1 stale, 1 not run"), icon buttons, docks. Status: mode, notices and the truth summary are announced politely.
Forced colors: rings, panels and inputs draw in system colors; hairlines are borders, so they survive.
Plan: keyboard run of the task, axe on each view, 200% zoom, 320 px, forced colors, reduced motion, a grayscale capture. Screen reader: not available here, so it will be reported as not checked.

## 12. Conversion

In this product conversion is finishing the task. Primary action per view: notebook, Run; Vault, Open; first run, New notebook.

| Task | Baseline | This design |
| --- | --- | --- |
| Know whether any open notebook needs you (n tabs) | n - 1 tab switches | 0, the tab rings say it |
| Name every cell that is not current (k cells) | k presses of F8 | 1 click, all listed |
| Put the cursor on the line that failed | read 8 lines, find the line, click it | 1 click |
| Use a command whose key you do not know | open up to 5 menus | Ctrl+P, 3 letters, Enter |
| Find the notebook that failed | read dots without words | read "1 failed" |

Friction audit: run (1 key, unchanged); run all stale (1 key, now also 1 visible button); open by name (Ctrl+P, letters, Enter; before: Vault, search, Enter); new notebook (type a name in Find, Enter; before: button, dialog).
Success measure: the counts above, taken in the built app. No telemetry is added.

## 13. Stack and pipelines

Existing: Electron, React 19, TypeScript, Zustand, CodeMirror 6, Radix menus and dialogs, plain CSS from these tokens. Reason: an established product; nothing here needs more. Alternative: Tailwind utilities, already installed; rejected for the system itself because state, ring and halo rules read better as named CSS.
New dependency: `@fontsource-variable/ysabeau-office` (OFL). Removed: `@fontsource-variable/schibsted-grotesk`, `lucide-react`.
Dimension: 2D, recommended. Reading and editing text is flat work. Pipelines: none.

## 14. Machine-readable tokens

```json design-tokens
{
  "tokens": {
    "--ground": "light-dark(oklch(0.946 0.0125 247), oklch(0.188 0.0155 264))",
    "--lit": "light-dark(oklch(0.993 0.0035 85), oklch(0.246 0.0055 72))",
    "--hover": "light-dark(oklch(0.914 0.0155 248), oklch(0.238 0.016 262))",
    "--pick": "light-dark(oklch(0.948 0.009 250), oklch(0.302 0.009 72))",
    "--line": "light-dark(oklch(0.868 0.0175 250), oklch(0.318 0.015 262))",
    "--edge": "light-dark(oklch(0.59 0.028 252), oklch(0.545 0.02 258))",
    "--ink": "light-dark(oklch(0.235 0.032 264), oklch(0.935 0.008 85))",
    "--soft": "light-dark(oklch(0.43 0.028 258), oklch(0.785 0.01 80))",
    "--faint": "light-dark(oklch(0.495 0.024 256), oklch(0.675 0.012 80))",
    "--select": "light-dark(oklch(0.868 0.045 245), oklch(0.36 0.045 248))",
    "--error": "light-dark(oklch(0.49 0.18 25), oklch(0.735 0.15 25))",
    "--stale": "light-dark(oklch(0.495 0.105 66), oklch(0.845 0.12 82))",
    "--fresh": "light-dark(oklch(0.475 0.095 158), oklch(0.81 0.115 158))",
    "--running": "light-dark(oklch(0.49 0.135 253), oklch(0.77 0.105 248))",
    "--idle": "light-dark(oklch(0.495 0.024 256), oklch(0.7 0.014 255))",
    "--error-light": "light-dark(oklch(0.535 0.2 25), oklch(0.68 0.19 25))",
    "--stale-light": "light-dark(oklch(0.625 0.132 70), oklch(0.82 0.145 78))",
    "--fresh-light": "light-dark(oklch(0.555 0.118 158), oklch(0.775 0.14 158))",
    "--running-light": "light-dark(oklch(0.545 0.15 252), oklch(0.7 0.145 250))",
    "--idle-light": "light-dark(oklch(0.6 0.024 256), oklch(0.58 0.015 255))",
    "--syn-keyword": "light-dark(oklch(0.44 0.12 300), oklch(0.8 0.085 305))",
    "--syn-string": "light-dark(oklch(0.46 0.085 135), oklch(0.83 0.075 135))",
    "--syn-number": "light-dark(oklch(0.48 0.105 12), oklch(0.8 0.085 20))",
    "--syn-function": "light-dark(oklch(0.42 0.085 255), oklch(0.82 0.06 245))",
    "--t-num": "0.75rem",
    "--t-meta": "0.875rem",
    "--t-ui": "1rem",
    "--t-prose": "1.1875rem",
    "--t-h3": "1.375rem",
    "--t-h2": "1.625rem",
    "--t-h1": "clamp(1.625rem, 1.2rem + 1.2vw, 2.1875rem)",
    "--s1": "0.25rem",
    "--s2": "0.5rem",
    "--s3": "0.75rem",
    "--s4": "1rem",
    "--s5": "1.5rem",
    "--s6": "2rem",
    "--s7": "3rem",
    "--s8": "4.5rem",
    "--margin": "5.25rem",
    "--gutter": "3rem",
    "--r-control": "6px",
    "--r-surface": "10px",
    "--r-round": "50%",
    "--m-fast": "120ms",
    "--m-appear": "200ms",
    "--m-close": "260ms",
    "--ease": "cubic-bezier(0.2, 0.7, 0.2, 1)"
  },
  "fonts": ["Ysabeau Office Variable", "Commit Mono"],
  "noise_budget": { "fontSizes": 8, "textColors": 13, "radii": 3, "shadows": 2, "spacingValues": 16, "focalCandidates": 1 }
}
```

## 15. Review ledger

| Revision | Inner evidence | Human feedback (exact words) | Decision | Changes made |
| --- | --- | --- | --- | --- |
| D1 | evidence/sync-design.json; captures in evidence/design (5 widths, reduced motion, both themes); color/pairs.json | none yet | awaiting review | n/a |
| D1 | the same | "Given the design I want you to overhaul the frontend using unparalleled ui skill. Check there is already half of the design is done" (2026-12-01) | taken as approval to build | n/a |
| D1.1, build | evidence/sync-built-notebook.json, evidence/sync-built-vault.json (PASS); axe, keyboard run and 500-cell run in the real app | none yet | awaiting review of the built app | Vault name 35 to 22 px: at 35 it outranked the selected notebook and broke the one-focal budget. Vault rows do not say "edited since they ran": the saved hash is of exact text, so a comment would count as an edit. Under 760 px places fold into one row so the list is in view. The change note shows the first line that differs. |
| D1.2, owner's additions | unit tests, journeys in the real app (2026-12-01) | "highlight it in a rainbow halo animated", "realtime", "not for claude ... generalized for all agents", "just say working", "toggle button to highlight the diffs live in the notebook", "make sure the panels are resizeable", "highlight it in color and in the cell itself display the warning" | built, awaiting review | Rainbow halo: the one light that is not a state, only while an agent works, with words beside it. Variable kinds use the syntax inks, always with a sign and a word. Run health recolors a running cell amber or red, always with MEMORY, LONG RUN or INPUT. Diffs use the fresh and error hues as tints behind + and - signs. |
