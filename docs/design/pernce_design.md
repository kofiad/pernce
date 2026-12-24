---
version: alpha
name: Pernce
description: |
  Pernce is a multi-currency personal finance app for iOS, Android and the
  web. Screens are calm and dense with numbers: a true-black (dark) or
  white (light) canvas, cards one surface step up, Inter throughout with
  tabular figures for money, pill-shaped controls and no drop shadows.
  Emerald is the single brand colour; a set of accent colours identifies
  categories, accounts and chart series, and never fills a button.

colors:
  primary: "#0b7a62"
  primary-bright: "#14a37f"
  primary-deep: "#085c4a"
  on-primary: "#ffffff"
  ink: "#161b1a"
  body: "#1d2422"
  charcoal: "#363e3c"
  mute: "#4e5957"
  ash: "#5b6563"
  stone: "#8b9694"
  faint: "#c7cecc"
  on-dark: "#ffffff"
  on-dark-mute: "rgba(255,255,255,0.72)"
  canvas-light: "#ffffff"
  canvas-dark: "#000000"
  surface-soft: "#f2f5f4"
  surface-card: "#ffffff"
  surface-deep: "#0a0c0c"
  surface-elevated: "#151a19"
  surface-tint: "rgba(255,255,255,0.08)"
  hairline-light: "#dde3e1"
  hairline-dark: "rgba(255,255,255,0.12)"
  hairline-strong: "#161b1a"
  divider-soft: "rgba(255,255,255,0.06)"
  accent-teal: "#0e8f8a"
  accent-cyan: "#0f7f9c"
  accent-light-blue: "#2b7fd4"
  accent-blue-link: "#2a63c7"
  accent-steel: "#3f5f8f"
  accent-slate: "#5e6a7e"
  accent-violet: "#7046cc"
  accent-plum: "#96399f"
  accent-magenta: "#b8378a"
  accent-pink: "#d6325f"
  accent-danger: "#d63a3a"
  accent-deep-red: "#8f1b22"
  accent-coral: "#c9562a"
  accent-warning: "#df7a06"
  accent-yellow: "#a68700"
  accent-lime: "#739a10"
  accent-light-green: "#3f8c2c"
  accent-green-text: "#22661b"
  accent-brown: "#8c6656"
  link: "#2a63c7"

typography:
  display-xl:
    fontFamily: Inter
    fontSize: 80px
    fontWeight: 500
    lineHeight: 1.0
    letterSpacing: -0.8px
  display-lg:
    fontFamily: Inter
    fontSize: 48px
    fontWeight: 500
    lineHeight: 1.21
    letterSpacing: -0.48px
  display-md:
    fontFamily: Inter
    fontSize: 40px
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: -0.4px
  heading-lg:
    fontFamily: Inter
    fontSize: 32px
    fontWeight: 500
    lineHeight: 1.19
    letterSpacing: -0.32px
  heading-md:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: 500
    lineHeight: 1.33
    letterSpacing: 0
  heading-sm:
    fontFamily: Inter
    fontSize: 20px
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: 0
  nav-title:
    fontFamily: Inter
    fontSize: 17px
    fontWeight: 600
    lineHeight: 1.41
  body-lg:
    fontFamily: Inter
    fontSize: 18px
    fontWeight: 400
    lineHeight: 1.56
    letterSpacing: -0.09px
  body-md:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0.24px
  body-md-bold:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: 0.16px
  row:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 400
    lineHeight: 1.47
  row-title:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 500
    lineHeight: 1.47
  amount:
    fontFamily: Inter
    fontSize: 15px
    fontWeight: 600
    lineHeight: 1.47
    fontVariant: tabular-nums
  body-sm:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 600
    lineHeight: 1.43
  caption:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.4
  field-label:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 600
    lineHeight: 1.4
  group-label:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.42
    letterSpacing: 0.4px
  button-md:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: 0.24px
  button-sm:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 600
    lineHeight: 1.43
  mono:
    fontFamily: JetBrains Mono
    fontSize: 14px
    fontWeight: 500

rounded:
  sm: 8px
  md: 12px
  lg: 20px
  xl: 28px
  full: 9999px

spacing:
  xxs: 4px
  xs: 6px
  sm: 8px
  md: 14px
  lg: 16px
  gutter: 20px
  xl: 24px
  xxl: 32px
  xxxl: 48px
  block: 80px

components:
  button-primary:
    backgroundColor: "--btn: {colors.canvas-light} dark, {colors.canvas-dark} light"
    textColor: "--btn-t: {colors.canvas-dark} dark, {colors.canvas-light} light"
    typography: "{typography.button-md}"
    rounded: "{rounded.full}"
    padding: 0 28px
    height: 48px
  button-brand:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button-md}"
    rounded: "{rounded.full}"
    height: 48px
  button-outline:
    backgroundColor: transparent
    textColor: "--text"
    border: "1px --out"
    typography: "{typography.button-md}"
    rounded: "{rounded.full}"
    height: 48px
  button-soft:
    backgroundColor: "--soft"
    textColor: "--soft-t"
    typography: "{typography.button-md}"
    rounded: "{rounded.full}"
    height: 48px
  button-danger:
    backgroundColor: transparent
    textColor: "--neg-t"
    border: "1px --hair"
    typography: "{typography.button-md}"
    rounded: "{rounded.full}"
    height: 48px
  button-danger-primary:
    backgroundColor: "--neg"
    textColor: "#ffffff"
    typography: "{typography.button-md}"
    rounded: "{rounded.full}"
    height: 48px
  button-sm:
    typography: "{typography.button-sm}"
    rounded: "{rounded.full}"
    padding: 0 16px
    height: 36px
  chip:
    backgroundColor: "--chip"
    textColor: "--chip-t"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    padding: 0 16px
    height: 36px
  chip-selected:
    backgroundColor: "--chip-on"
    textColor: "--chip-on-t"
    typography: "{typography.label}"
    rounded: "{rounded.full}"
    height: 36px
  segmented:
    backgroundColor: "--chip"
    rounded: "{rounded.full}"
    padding: 4px
    itemHeight: 40px
  text-input:
    backgroundColor: "--field"
    textColor: "--text"
    border: "1px --field-b"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    padding: 0 16px
    height: 56px
  card:
    backgroundColor: "--card"
    border: "1px --card-b"
    rounded: "{rounded.lg}"
    padding: 20px
  group:
    backgroundColor: "--card"
    border: "1px --card-b"
    rounded: "{rounded.lg}"
    padding: 0 16px
    rowHeight: 56px
  inset-card:
    backgroundColor: "--inset"
    rounded: "{rounded.lg}"
    padding: 20px
  badge:
    backgroundColor: "--chip"
    textColor: "--text"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: 4px 12px
  badge-brand:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.caption}"
    rounded: "{rounded.full}"
    padding: 4px 12px
  avatar:
    backgroundColor: "an accent token or a custom #rrggbb"
    textColor: "#ffffff"
    rounded: "{rounded.full}"
  toggle:
    width: 51px
    height: 31px
    rounded: "{rounded.full}"
    on: "--text"
    off: "--track"
  tab-dock:
    backgroundColor: "--card"
    textColor: "--stone"
    activeTextColor: "--text"
    activeIndicator: "--brand at 18%"
    typography: 11px / 14px, weight 600
    rounded: "{rounded.full}"
    height: 64px
    inset: 12px sides; bottom 30px on iOS, the navigation-bar inset + 12px on Android
  nav-rail:
    width: 72px
    backgroundColor: "--bg, 1px --hair right border"
    items: the tab-dock tabs, stacked 16px apart
    addButton: 48px {colors.primary} circle
  side-nav:
    width: 240px
    backgroundColor: "--bg, 1px --hair right border"
    item: 44px tall, {rounded.full}, 15px / 600
    activeIndicator: "--brand at 18%"
  dialog:
    backgroundColor: "--sheet, 1px --hair border"
    rounded: "{rounded.lg}"
    width: 560px for forms, 440px for choices
    backdrop: "rgba(0,0,0,0.5)"
  add-popover:
    backgroundColor: "--sheet, 1px --hair border"
    rounded: "{rounded.lg}"
    width: 320px
---

## Overview

Pernce tracks money that lives in more than one place and more than one
currency. The interface stays out of the way of the numbers:

- **Two modes, one drawing.** Every screen is designed once against
  semantic roles (`--bg`, `--card`, `--text`, …) and the system appearance,
  or Settings → Appearance, swaps their values. Dark is a true-black canvas
  (`{colors.canvas-dark}`); light is white (`{colors.canvas-light}`).
- **Depth from surface steps, not shadows.** Canvas → card → inset. Cards
  sit one step off the canvas (`{colors.surface-elevated}` in dark, white
  with a `{colors.hairline-light}` border in light).
- **One brand colour.** Emerald (`{colors.primary}`) marks the add actions,
  the logo, the active tab, brand badges and the primary chart series.
  It's never a theme wash.
- **Accents identify things.** Categories, accounts and chart series each
  carry an accent colour (white icon on a coloured circle). Accents never
  fill buttons.
- **Inter everywhere**, with tabular figures for every amount, and
  JetBrains Mono only for keys and hex values.
- **Pills and round corners.** Buttons, chips and the tab dock are pills
  (`{rounded.full}`); cards are `{rounded.lg}` (20px); inputs are
  `{rounded.md}` (12px).

`pernce-artboard.html` draws every screen in both modes (M = mobile frames,
W = wide web frames). This document holds the tokens and rules; the
artboard shows them applied. When code and these two disagree, these win.

## Colors

### Brand
- **Primary** (`{colors.primary}` — `#0b7a62`): emerald. The add button and other add actions (`button-brand`), the logo tile and app icon, `badge-brand`, the primary chart series, and the Travel category. White on it is 5.3:1.
- **Primary Bright** (`{colors.primary-bright}` — `#14a37f`): the brand stamp in dark mode (`--brand`: active tab icon, focus ring, selected-row tint), where plain primary would be too dim on black (6.6:1 on black).
- **Primary Deep** (`{colors.primary-deep}` — `#085c4a`): pressed state of brand-filled elements.
- **On-Primary** (`{colors.on-primary}` — `#ffffff`): text and icons on primary.

### Neutrals
A slightly green-tinted grey ramp, so neutrals sit comfortably next to the brand.

| Token | Value | Use |
|---|---|---|
| `{colors.canvas-dark}` | `#000000` | Dark canvas and sheets. True black. |
| `{colors.surface-elevated}` | `#151a19` | Dark cards, fields, the tab dock. |
| `{colors.surface-deep}` | `#0a0c0c` | Dark inset areas. |
| `{colors.surface-tint}` | `rgba(255,255,255,0.08)` | Dark chips, soft buttons, badges. A white wash, so it reads on the canvas and on a card alike. |
| `{colors.on-dark}` | `#ffffff` | Dark-mode text. |
| `{colors.on-dark-mute}` | `rgba(255,255,255,0.72)` | Dark-mode secondary text. |
| `{colors.hairline-dark}` | `rgba(255,255,255,0.12)` | Dark borders. |
| `{colors.divider-soft}` | `rgba(255,255,255,0.06)` | Dark dividers; the dark hover tint. |
| `{colors.canvas-light}` / `{colors.surface-card}` | `#ffffff` | Light canvas and cards. |
| `{colors.surface-soft}` | `#f2f5f4` | Light chips, soft buttons, inset areas. |
| `{colors.hairline-light}` | `#dde3e1` | Light card borders and dividers. |
| `{colors.ink}` / `{colors.hairline-strong}` | `#161b1a` | Light-mode text; selected chips in light mode. |
| `{colors.body}` | `#1d2422` | Long-form text in light mode. |
| `{colors.charcoal}` | `#363e3c` | Muted chart bars (dark). |
| `{colors.mute}` | `#4e5957` | Light-mode secondary text (7.3:1 on white). |
| `{colors.ash}` | `#5b6563` | Light-mode metadata. |
| `{colors.stone}` | `#8b9694` | Dark-mode metadata, placeholders, inactive tabs. |
| `{colors.faint}` | `#c7cecc` | Disabled foreground; muted chart bars (light). |

### Accents
Accents are stored by token name on categories, accounts and budgets, so
**names never change**; values may. Every accent keeps at least 3:1 with a
white icon (the avatar rule) and stays visible on the dark canvas.

| Token | Value | Default use |
|---|---|---|
| `{colors.accent-teal}` | `#0e8f8a` | Utilities, Business & Sales |
| `{colors.accent-cyan}` | `#0f7f9c` | Phone & Internet, Freelance |
| `{colors.accent-light-blue}` | `#2b7fd4` | Transport |
| `{colors.accent-blue-link}` / `{colors.link}` | `#2a63c7` | Insurance; links in light mode |
| `{colors.accent-steel}` | `#3f5f8f` | Rent & Mortgage, Interest & Dividends |
| `{colors.accent-slate}` | `#5e6a7e` | Vehicle Maintenance, Pension, transfers |
| `{colors.accent-violet}` | `#7046cc` | Childcare & Education, Remittances |
| `{colors.accent-plum}` | `#96399f` | Family Support |
| `{colors.accent-magenta}` | `#b8378a` | Subscriptions |
| `{colors.accent-pink}` | `#d6325f` | Shopping |
| `{colors.accent-danger}` | `#d63a3a` | Negative amounts (dots, fills), over budget, errors; Gifts & Donations |
| `{colors.accent-deep-red}` | `#8f1b22` | Negative text in light mode; Debt Repayment |
| `{colors.accent-coral}` | `#c9562a` | Personal Care |
| `{colors.accent-warning}` | `#df7a06` | Warnings, near budget; Dining Out |
| `{colors.accent-yellow}` | `#a68700` | Entertainment, Bonuses |
| `{colors.accent-lime}` | `#739a10` | Groceries |
| `{colors.accent-light-green}` | `#3f8c2c` | Positive amounts (dots, fills); Salary, Sports & Fitness |
| `{colors.accent-green-text}` | `#22661b` | Positive text in light mode |
| `{colors.accent-brown}` | `#8c6656` | Health & Medical, Rental Income |

The colour picker's presets are, in order: yellow, light-blue, pink, teal,
warning, primary, brown, violet. Custom colours are stored as `#rrggbb` and
look the same in both modes.

### Mode mapping
Every screen is drawn against these roles (CSS variables in the artboard,
keys of `mobile/src/lib/theme.ts`):

| Role | Variable | Dark | Light |
|---|---|---|---|
| Canvas | `--bg` | `canvas-dark` | `canvas-light` |
| Alert box | `--bg-2` | `surface-elevated` | `surface-soft` |
| Card | `--card` / `--card-b` | `surface-elevated`, no border | white + `hairline-light` |
| Inset | `--inset` | `surface-deep` | `surface-soft` |
| Text | `--text` | `on-dark` | `ink` |
| Secondary text | `--mute` | `on-dark-mute` | `mute` |
| Metadata | `--stone` | `stone` | `ash` |
| Divider | `--divider` | `divider-soft` | `hairline-light` |
| Border | `--hair` | `hairline-dark` | `hairline-light` |
| Primary button | `--btn` / `--btn-t` | white / black | black / white |
| Outline | `--out` | `on-dark` | `ink` |
| Chip, soft button | `--chip`, `--soft` | `surface-tint` | `surface-soft` |
| Chip selected | `--chip-on` / `--chip-on-t` | white / `ink` | `ink` / white |
| Input | `--field` / `--field-b` | `surface-elevated` / `hairline-dark` | white / `hairline-light` |
| Placeholder | `--ph` | `stone` | `ash` |
| Positive | `--pos` / `--pos-t` | `accent-light-green` / `#5fb04a` | `accent-light-green` / `accent-green-text` |
| Negative | `--neg` / `--neg-t` | `accent-danger` / `#ff6f6f` | `accent-danger` / `accent-deep-red` |
| Link | `--link` | `#5c9df0` | `accent-blue-link` |
| Brand stamp | `--brand` | `primary-bright` | `primary` |
| Sheet | `--sheet` | `canvas-dark` | white |
| Chart grid | `--grid` | `rgba(255,255,255,.08)` | `hairline-light` |
| Muted bar | `--muted-bar` | `charcoal` | `faint` |
| Hover (web) | `--hover` | `rgba(255,255,255,.06)` | `rgba(0,0,0,.04)` |

The dark-mode `--pos-t`, `--neg-t` and `--link` values are lifted versions
of their accents so text clears 4.5:1 on black (7.5:1 or more).

## Typography

**Inter** for everything (`@expo-google-fonts/inter`, weights 400, 500,
600, 700), **JetBrains Mono** 500 for keys and hex values. Both are under
the SIL Open Font License.

| Token | Size / line | Weight | Tracking | Use |
|---|---|---|---|---|
| `{typography.display-xl}` | 80 / 1.0 | 500 | −0.8px | Web onboarding headline (W14). |
| `{typography.display-lg}` | 48 / 1.21 | 500 | −0.48px | Net worth on Home; the phone onboarding headline. |
| `{typography.display-md}` | 40 / 1.2 | 500 | −0.4px | Amount entry, account and budget balances. |
| `{typography.heading-lg}` | 32 / 1.19 | 500 | −0.32px | Page titles (Home, account and budget pages, onboarding). |
| `{typography.heading-md}` | 24 / 1.33 | 500 | 0 | Tab titles; sheet and dialog titles. |
| `{typography.heading-sm}` | 20 / 1.4 | 500 | 0 | Card and section titles. |
| `{typography.nav-title}` | 17 / 1.41 | 600 | 0 | Stack screen headers. |
| `{typography.body-lg}` | 18 / 1.56 | 400 | −0.09px | Onboarding copy. |
| `{typography.body-md}` | 16 / 1.5 | 400 | 0.24px | Default body; input text. |
| `{typography.body-md-bold}` | 16 / 1.5 | 600 | 0.16px | Emphasis. |
| `{typography.row-title}` | 15 / 1.47 | 500 | 0 | Transaction row title. |
| `{typography.row}` | 15 / 1.47 | 400 | 0 | List and settings rows. |
| `{typography.amount}` | 15 / 1.47 | 600 | 0 | Row amounts (tabular). |
| `{typography.body-sm}` | 14 / 1.43 | 400 | 0 | Secondary lines. |
| `{typography.label}` | 14 / 1.43 | 600 | 0 | Chips, segmented control. |
| `{typography.caption}` | 13 / 1.4 | 400 | 0 | Metadata, badges, help text. |
| `{typography.field-label}` | 13 / 1.4 | 600 | 0 | Labels above inputs. |
| `{typography.group-label}` | 12 / 1.42 | 600 | 0.4px | Grouped-list headers. |
| `{typography.button-md}` | 16 / 1.5 | 600 | 0.24px | Button labels. |
| `{typography.button-sm}` | 14 / 1.43 | 600 | 0 | Small button labels. |

### Principles
- Every amount uses tabular figures (`fontVariant: tabular-nums`, `.num` in the artboard) so columns of money line up.
- Display sizes and headings are weight 500 with negative tracking that grows with size. Body is 400 or 600, never 500, except `row-title`.
- React Native needs one font family per weight (`FONT` in `mobile/src/lib/theme.ts`); don't set `fontWeight` on Inter.
- Amounts in another currency show their converted value underneath in `--stone` ("≈ $47.58").
- Decimals follow the currency: 2 for most ("$1,500.00", "XOF 850,000.00"), 3 for BHD, IQD, JOD, KWD, LYD, OMR and TND ("KWD 1.230"). Whole-unit currencies (JPY, KRW, VND and the rest of ISO 4217's zero-decimal list) show none ("JPY 1,500"), except an amount that has cents, which keeps them ("JPY 980.55"). Totals and values converted into a whole-unit currency always show whole units ("−JPY 865"). An amount field in a whole-unit currency has the placeholder "0" and a number pad without a decimal key.

## Layout

- **Spacing scale**: 4 · 6 · 8 · 14 · 16 · 20 · 24 · 32 · 48 · 80 (`{spacing.xxs}` … `{spacing.block}`).
- **Gutter**: 20px side padding on phone screens (`GUTTER`).
- **Cards**: 20px padding; grouped lists use 16px sides and 56px rows; transaction rows are at least 64px.
- **Fields**: 20px between stacked fields; the label sits above in `{typography.field-label}`.
- **Touch targets**: at least 44px at every width. That's the hit area, not the drawing: a 36px chip, swatch or icon button, a 31px toggle or an inline link ("See all", "Set rates") gets padding or a hit slop out to 44×44, and a row holding a checkbox or toggle is tappable as a whole. Neighbouring hit areas don't overlap.

## Elevation & Depth

| Level | Dark | Light | Use |
|---|---|---|---|
| Canvas | `canvas-dark` | `canvas-light` | Screens, sheets. |
| Card | `surface-elevated` | white + `hairline-light` border | Cards, grouped lists, the tab dock. |
| Inset | `surface-deep` | `surface-soft` | Notes and sunken areas inside a page. |
| Dialog | `--sheet` + 1px `--hair` over a 50% black dim | same | Wide-screen modals. |

There are **no drop shadows**. Depth comes from surface steps and borders.

## Shapes

| Token | Value | Use |
|---|---|---|
| `{rounded.sm}` | 8px | Small tags. |
| `{rounded.md}` | 12px | Inputs. |
| `{rounded.lg}` | 20px | Cards, grouped lists, dialogs, sheet top corners. |
| `{rounded.xl}` | 28px | Large containers. |
| `{rounded.full}` | 9999px | Buttons, chips, badges, avatars, the tab dock, toggles. |

### App Icon & Favicon
- Source of truth: `docs/design/icons/` — `pernce-icon.svg` (full-bleed: iOS, Expo, the web's apple-touch and PWA icons), `pernce-favicon.svg` (rounded corners: the web favicon), `pernce-icon-foreground.svg` (transparent, mark scaled to 0.78 for the Android adaptive safe zone; also the monochrome layer).
- The mark is a geometric white "P" on `{colors.primary}`: stem and bowl share one stroke weight (116/1024), and the bowl's counter reads as a coin. A second coin at 40% white sits behind the bowl, separated by a gap in the brand colour, to signal more than one currency.
- In the UI (onboarding, the lock screen, the sidebar and rail) the logo is the same mark, drawn in code from `pernce-favicon.svg` (`BrandMark` in `mobile/src/components/ui/display.tsx`): 32px beside the wordmark, 48px on onboarding, 64px on the lock screen. Never a lettered tile.
- The second coin fades to a smudge at 16px; that's acceptable — the P carries the icon at small sizes. Don't add detail beyond it.
- Re-export the PNGs (`mobile/assets/icon.png`, `android-icon-background.png`, `favicon.png`, and `mobile/public/apple-touch-icon.png`, `icon-192.png`, `icon-512.png`) from these SVGs whenever they change; never edit the PNGs directly. The adaptive foreground and monochrome PNGs are colourless and only change with the mark. The `backgroundColor` in `mobile/app.json` and `theme_color` in `mobile/public/manifest.webmanifest` follow `{colors.primary}`.

## Components

### Buttons
All buttons are 48px pills with 28px sides (`button-sm`: 36px, 16px sides), an optional 8px-gapped leading icon, and full width on phones unless they sit in a row.

- **`button-primary`**: the default action. White on black in dark mode, black on white in light mode — the highest-contrast thing on screen.
- **`button-brand`**: emerald fill, white label. Add actions only: the sidebar's Add pill, the dock's add button and the plus on Categories (which has no dock). Tabs that show the dock carry no header plus: one way to add per screen.
- **`button-outline`**: transparent with a 1px `--out` border. Secondary actions next to a primary.
- **`button-soft`**: `--soft` fill. Tertiary actions and icon buttons (36px circles, 18px glyph).
- Glyphs added for sync v2: `qr` (link code, linking), `scan` (opening the camera) and `laptop` (a web device in a device list), drawn like the rest: 24px grid, 1.8 stroke, round caps and joins.
- **`button-danger`**: transparent, `--neg-t` label, 1px `--hair` border. The entry point to a destructive action ("Archive account", "Delete transaction", "Remove budget"), always last in a group.
- **`button-danger-primary`**: `--neg` fill, white label. The confirm step of a destructive flow (M04), where the destructive action is the main one and must win the squint test over Cancel. Never outside a confirm step.
- Text buttons (`variant="text"`) for low-weight actions in headers.
- **Disabled** (`.btn.off`): any variant at 40% opacity, with no hover or press feedback. Used only where going on would lose something, such as Continue on the recovery key screen (M30) until the key is saved.

### Selection
- **`chip`** / **`chip-selected`**: 36px pills for filters and choices; selected chips invert (`--chip-on`). Horizontal chip rows scroll on phones and wrap on wide screens.
- **`segmented`**: a `--chip` pill holding equal 40px pill items; the selected item takes `--chip-on`. Used for Expense / Income / Transfer and Budgets / Trends.
- **`toggle`**: 51 × 31 pill; `--text` when on, `--track` when off.

### Inputs & Forms

**`text-input`** — 56px, `{rounded.md}`, `--field` with a 1px `--field-b` border. Focused: the border turns `--text` with a 1px ring of the same colour. Error: the border turns `--neg` and the help text below is in `--neg-t`, after a 13px `alert` glyph, so the error never rests on colour. Placeholders (`--ph`) only stand in for an empty value; an example or a hint goes in the help text, and optional fields say "(optional)" in the label.

**`colour-row`** — the colour choice (accounts, categories, budgets, profile)
- 36px swatches, 12px apart; the selected one is ringed (2px canvas gap, 2px `--text`). Up to eight token presets, then the custom swatch: a hue ring around a plus that opens `colour-wheel`. Once a custom colour is picked it fills that last swatch.
- Presets are stored as their token name (`accent-teal`); custom colours as `#rrggbb`. A custom colour is the same in both modes.

**`colour-wheel`** — custom colour sheet (artboard M22a)
- A 248px wheel (hue by angle, saturation by distance from the centre), a 28px brightness slider under it, and a monospace hex field. Knobs are 28px, with a 3px white border.
- The preview is the real avatar (white icon on the colour). If white has less than 3:1 contrast on the colour, a caption under the preview says so; the colour can still be used.

**`icon-row`** / **`icon-pack`** — the icon choice (artboard M22b)
- `icon-row`: a six-column grid of 44px soft plates (selected in `--chip-on`), eleven suggestions and a last, dashed "More" plate with a search icon. Accounts and the profile have an extra first plate with their initials, which is the default.
- `icon-pack`: a sheet with a search field (matches names and keywords), group chips, and the same six-column grid over the whole Lucide set. Picking closes the sheet.
- Pack icons are stored as `lucide:<name>`; built-in ones keep their bare names (`food`, `bag`). Every icon is drawn at the artboard's `.i` stroke widths, so pack and built-in icons look like one set.

### Cards, lists & status
- **`card`**: `--card`, 20px padding, `{rounded.lg}`; in light mode a 1px `hairline-light` border.
- **`group`**: grouped list (Settings and similar): a card with 16px sides and 56px rows separated by `--divider`. A `group-label` sits above it. Destructive rows go last.
- **`about-caption`** (artboard M23, W12): Settings ends with two centred captions under the last group: "Pernce · <version>" in `--stone`, then "Source code" in `--link` followed by "· AGPL-3.0" in `--stone`. Source code opens the GitHub repository in the browser; it must stay on every build, since the AGPL asks that people using the app over a network be offered its source.
- **`inset-card`**: `--inset`, used for notes and empty states inside a page.
- **`avatar`**: a circle in an accent (or custom colour) holding a white icon or initials. Categories, accounts and the profile all use it. Icons need 3:1 against the accent; **initials are text and need 4.5:1**, so behind initials the accent is mixed with black just enough to reach it (core `initialsBackground()`, the artboard's `inkBg()`): the lighter accents such as yellow, orange, teal, blue and brown come out darker, primary and the dark ones are unchanged.
- **`badge`** / **`badge-brand`**: 13px caption pills; brand badges mark something new.
- **Archived rows** (accounts, categories) keep full contrast: the name in `--mute` and an "Archived" `badge`, never a lowered opacity.
- **Progress**: 8px pill track (`--track`); the fill is `--pos` under budget, `--warning` near the limit and `--neg` over it.
- **`rate-note`** (artboard M05g, M05h, M09b): amounts with no exchange rate are left out of a total, never guessed. A caption in `--mute` after a 14px `alert` glyph in `--warning`: "Not included: NGN (no exchange rate)", listing every currency left out, with **Set rates** in `--link`. The whole line opens Exchange rates (M24). It sits under the total it's about, or once above a list or a set of charts. Rules that go with it:
  - A total with nothing in it that can be converted reads "Total unavailable" (a small figure reads "—"), never zero. A row with no rate just has no "≈" line.
  - Whatever the missing part could change is hidden: percentages, shares (and the currency bar, which only shows shares; the donut stays, without them), the savings rate, the monthly pace and how long the balance lasts.
  - A budget's spending is then only the least it can be, so it reads "$30+ / $500". Its status is "Can't tell: no exchange rate" with a dot in `--stone`, unless what's known is already over ("Over by $90+") or past 70% of the budget ("Near limit · up to $45 left"): more spending can only add to it.
- **Past and current rates** (artboard M05i, M10c). What you hold now uses today's rates, and a manual rate wins. Anything dated before today uses the market rate from then: the latest Monday or month end on or before it. So don't call past values daily-accurate.
  - Where a past amount has no rate from then yet, the nearest one stands in. A caption in `--mute` after a 14px `info` glyph in `--mute` says so ("Some past amounts use estimated rates."), in the same places as `rate-note` and under it. It isn't a link.
  - Home's change this month is today's net worth less last month's closing one, currency movements included. It ends "this month · estimated" if either uses an estimate. It's hidden while a rate is missing, and has no percentage when last month closed at zero or less.
  - Market rates are downloaded by each device and don't sync. A device looks for new ones at launch, on coming back to the app (or a browser tab regaining focus or going back online) and while it stays open, whenever its rates are from an earlier day or over 12 hours old, at most every 15 minutes. Home's change line then ends "· Rates today" / "· Rates yesterday" / "· Rates 28 Nov" (artboard M05, M05j): the day of the last download (not the day the service published them, so two devices can still be a day apart around its daily update), a caption in `--mute` that opens Exchange rates (M24). It moves on at local midnight even if nothing else changes. It's left out when market rates can't change the total (every holding is in the base currency, or every currency involved, the base included, has a manual rate), before any rates have been downloaded, and while a `rate-note` replaces the line.
  - Under the net worth trend, captions in `--mute` say when past values use weekly rates, when a manual rate can make the line jump today, and, for This month, when transactions dated after today are left out.
- **`sync-banner`** (artboard M05a, M05b): sync has stopped on this device. A `card` with 16px padding at the top of Home, under the header, 24px above the net worth (on wide pages, the top of the page column, full width). One row, 12px gaps: a 36px soft icon plate with the `alert` glyph in `--warning` (the icon only: `--warning` is under 4.5:1 as text on light), a 15px / 600 title over a caption in `--mute`, and a small primary pill on the right. The whole card opens Sync. With sync v2 (linked devices) it shows when this device was logged out or the cloud copy was reset ("Sync stopped" / "This device was logged out. Link it again to keep it up to date." / "Link again"), when sync is paused because keys don't check out or need renewing ("Sync is paused" / "Open Sync to fix it." / "Open"), and once syncs have failed for more than a day ("Sync isn't working" / "Last synced <date>. Changes stay on this phone." / "Details"). Never dismissible; it goes as soon as sync works.
- **`link-code`** (artboard M29, W29, W33): the QR code a device shows to link. Always dark modules on a white plate (`{rounded.md}`, a 1px `--hair` ring, a quiet zone of 4 modules) in both modes, since scanners need the contrast. The plate is 392px in the dialog (8px a module at error correction L), down to 294px (6px a module) in a short window so the whole code stays in view, and 294px on phones: at 4px a phone couldn't read it off a laptop screen. Under it a caption in `--mute`, "Expires in 2:41", counting down; at zero the code is replaced by "Make a new code" (`button-outline`). It holds a one-time secret, so it is never shown in a screenshot preview or a notification.
- **`matching-code`** (artboard M29b, W33): the 6 digits both devices show in the reverse link direction. The `code6` boxes at 64px, 28px / 600 tabular figures, with a 12px gap after the third digit. The approving side's confirm says "They match: link"; there is no way to approve without seeing it.
- **`scanner`** (artboard M33): the camera, full screen, in the dark shell whatever the mode: a 240px guide drawn as four white corner brackets (4px, rounded), the instruction under it in white, Cancel as a light outline pill at the bottom. A code that isn't Pernce's, or is for another server, says so under the guide and scanning goes on.
- **Unlock-gated actions** (artboard M33a, M33b, M34a, M38): approving a link, logging out a device, renewing keys and making a new recovery key need the phone's own unlock (Face ID, fingerprint or the passcode), because they need the account key the unlock guards. Their primary pill carries the `face` glyph before the label; the OS prompt follows (no frame of our own). On the web there is no unlock: the same pills have no glyph, and the owner gets an email. A request that replaces an existing device is a warning `card` (`--warning` border, `alert` glyph), never a plain row.
- **`error-screen`** (artboard M03a, M03b, M03c, M03d): replaces the whole app when it can't go on. Laid out like the lock screen: centred, a 72px soft icon plate with the `alert` glyph in `--warning`, the title (`heading-md`), a 15px body in `--mute` and an optional caption in `--stone`, 16px apart; full-width pill actions at the bottom, 12px apart. On wide screens the column is at most 480px wide and centred, with no sidebar. Used when a screen fails or its code doesn't load ("Reload" on the web, "Try again" on phones), and, on the web, when saving has stopped ("Reload"), the saved data is damaged ("Start fresh", then "Download damaged copy" as an outline pill) or it couldn't be checked ("Reload", then "Download a copy" as an outline pill).

### Navigation

**`tab-dock`** — app tab bar (mobile app)
- A floating row, not a full-width bar: 12px from each side, 30px above the bottom edge on iOS (clears the home indicator). On Android it sits 12px above the system navigation bar, whatever its height: about 24px of gesture handle, or 48px of Back / Home / Recents buttons, which must never be covered. Scrolling content clears the dock by the same amount. No drop shadow, no top hairline across the screen.
- Left: a 64px-tall capsule (`rounded: {rounded.full}`) on the card surface (`--card`: `{colors.surface-elevated}` dark, white light) with a 1px `--hair` border, holding four equal tabs: Home, Accounts, Activity, Insights. Each is an icon (20px) over a label (11px / 14px, weight 600); the icon sits in a 52×30 indicator pill.
- Inactive: icon and label in `--stone`. Active: label in `--text`, icon in `--brand`, indicator filled with `--brand` at 18%.
- Right, 8px gap: the add button, a 64px `{colors.primary}` circle with a 28px plus, opening the add menu (`add-menu`). It is on every tab and replaces the old floating FAB.
- Four tabs is the cap. Budgets and analytics live together under Insights, switched by a segmented control (Budgets / Trends) at the top of that screen.
- Home's quick actions are four shortcuts, none of them Add (the dock's add button is right there): Transfer, Budgets, Trends, Rates.
- Every tab's header ends in a gear (36px soft icon button, 18px glyph) that opens Settings; it is the right-most action, with the bell (`notification-bell`) to its left. Home has no gear: its profile avatar opens Settings. From 768px the rail or sidebar carries the bell and Settings, so both are dropped.

**`add-menu`** — what the add button opens (mobile app, artboard M14)
- A short choice sheet (`--sheet`, `{rounded.lg}` top corners, grab and close) over the current tab, titled "Add".
- A 3-column grid of 56px soft plates over 13px / 600 labels: Expense (icon in `--neg-t`), Income (icon in `--pos-t`), Transfer on the first row; Account, Budget, Category on the second.
- Each plate goes straight to its own form, already on that type. There is no intermediate quick-entry screen and no on-screen keypad: amount fields use the system number pad.
- The app-icon long-press shortcuts mirror the first row (Expense, Income, Transfer).

**`notification-bell`** and **`notification-panel`** (artboard M05c–M05f, M05k, M06a, M25c, W01b, W01c)
- The bell is a 36px soft icon button (18px glyph, at least a 44px touch target) on every tab: left of the gear, or of the avatar on Home. From 768px it moves above the profile: in `nav-rail` without a label, in `side-nav` as a 44px "Notifications" row.
- While something needs attention, the bell has a 10px `--warning` dot with a 2px ring in `--bg` around it. There is no count. Its accessible name says so too ("Notifications, 1 needs attention"). Opening the panel doesn't clear the dot; fixing the problem does.
- The panel is a sheet on phones, with grab and close, and from 768px a 360px popover (`--sheet`, 1px `--hair`, `{rounded.lg}`) beside the bell, with no dim. Each notification is an `inset-card`: a 36px `--card` plate with the glyph in `--warning`, a 14px / 600 title, a caption in `--mute` and a small primary pill. Problems can't be dismissed; a reminder also has a "Not now" `text` pill beside the first, or under it when both don't fit. Empty: a 44px plate with the bell, "No notifications" and one line of caption.
- "Changes aren't being saved" (web only) shows when browser storage refuses several saves in a row while the data in memory is good. The app stays usable and keeps trying, and "Export data" downloads everything as JSON. The panel opens by itself once when the problem starts, without taking focus, and the problem is announced to screen readers. It waits until nothing is being typed and no form or dialog is open. It goes once a save works. A damaged database still uses `error-screen` (M03b).
- "Back up your data" is a reminder (M05f), for data that is only on this device: sync isn't on, there are at least 10 transactions, something changed since the last export, and 30 days have passed since it (or since the first transaction). It never opens the panel by itself and isn't announced. "Export data" starts the export and clears it; "Not now" hides it for 7 days. Starting an export doesn't prove the file was kept, so the app says "Last export started", never "backed up". On phones the share sheet can't say whether the file was saved or the sheet dismissed, so when it closes the card asks "Did you save the file?" in place of its buttons (M05k, and M25c on Your data): "Yes, I saved it" counts the export, "Not yet" puts the buttons back and changes nothing. On the web a download counts at once.
- **Backup or export.** The JSON file is "Export data" / "Import data (JSON)" and is labelled "Not encrypted: anyone with the file can read it." Never call it a backup: that word is kept for encrypted backups (M25d, M25e): "Encrypted backup", "Back up now", "Restore encrypted backup", a file only the recovery key opens. Once automatic backups to iCloud or Google Drive exist, this reminder offers "Turn on backups" instead.
- **Backup on the Sync screen** (M31, M31a). Because the server keeps synced changes only 30 days and never the whole history, turning sync on is where we ask the user to keep an encrypted backup. The linked Sync screen carries a backup card under the status card, with the same "Back up now" action and the same encrypted file as Your data (sealed to the sync recovery key, so one key opens both). Until the first backup is made (M31a) the card is promoted above the status, outlined in `--primary`, with a primary button and copy that says plainly that Pernce's server never holds your history, so losing every device loses the data without a backup. Once a backup exists (M31) it settles to a quiet card with an outline button and "Last backup …". Where automatic backups exist (iCloud on iPhone, Google Drive on Android and the web), while they're off the card also offers "Turn on backups" (primary, to M39a) above "Back up now" (outline); while they're on, "Back up now" backs up to that cloud.
- **Adding a browser with the recovery key** (W13, W29, W35, W35a; web only). A browser can't scan, so someone with no phone adds it with the email code and the recovery key. "Use your recovery key" sits beside "Link with your phone" on the Sync page and as "No phone? Use your recovery key" under the link code, first-run setup included. It uses recovery's steps but never its words ("recover", "lost"): the other devices stay linked, so "Log out all other devices" is off here, and on in recovery (M35). It never offers to start over; a lost key is replaced from a device that already syncs.
- **Waiting for older history** (M31b, W31b, every platform). A device that joined with the recovery key while others stayed linked has only the last 30 days until another device opens Pernce. Sync shows a plain `card` above the status: "Waiting for older history", what to do, and that balances may be incomplete. It isn't an error or a warning, the app stays usable, and it goes by itself when the history arrives or no other device is linked. Until then the status title is "Recent changes synced", not "Up to date". "I no longer have that device" opens M31c / W31c, the only place that offers a restore here, because a restore overwrites newer changes.
- `sync-banner` stays on Home.

**`backups`** (automatic, to the user's own cloud — artboard M39, M39a–M39h, M40, M40a, M40b; and the catch-up states M38a, M38b). Built for iCloud on iOS (#35), Google Drive on Android and the web (#36), and passkeys (#37). "Protected by" is its own group on every backups frame: "Recovery key" with the value "Always on" in `--stone` (always on, never a control: audit M11), then a "Passkey" toggle (M39e) that adds or removes the passkey; a failure shows an error card under the group and turns the toggle back off (M39f), while closing the system sheet just turns it back off. Where passkeys can't protect backups (iOS 17 or earlier, Android 13 or earlier, a browser without WebAuthn PRF) every passkey control is hidden, with no message (M39g). On restore (M40, and the file restore M25e) "Use a passkey instead" shows only when the backup has a passkey and the device can use one; a passkey that doesn't open it gets an error card that points to the recovery key (M40b). Each platform has one cloud, so M39a shows the one it has (iCloud Drive "On this iPhone", or Google Drive "With your Google account") rather than a choice. A build without a Google client ID (a fork that hasn't set up Google) has none off iOS: the screen and its entry points (a Settings row, a row on Your data, the Sync card, the reminder) are hidden there. Between the written file and iCloud's upload the status card says "Waiting to upload"; a Drive write is the upload, so Drive never waits. Google Drive (M39c) adds the account's address under "Where" and a "Use another account" row; signed out of Google (M39d) the status card's button reads "Sign in to Google" instead of "Try again". In a browser a Google sign-in lasts an hour and needs a click to renew, so automatic backups there run while the token lasts and then ask (M39d's web copy); the sign-in is a full-page trip to Google and back, never a popup, because the web app is cross-origin isolated. Android can't look in Drive before a sign-in, nor can a fresh browser, so the welcome screen has a "Restore from Google Drive" text button (M40a) that signs in, then shows M40; an empty Drive is said in a dialog, which also signs out so a second try shows the account chooser. The copy always leads with why a backup matters — "Pernce's server never holds your history", it keeps synced changes only 30 days — so losing every device loses the data without one. The Backups screen (M39) is a status card (last backup, provider, "Back up now"), an "Automatic backups" toggle, "Where" (iCloud Drive on Apple, Google Drive on Android and the web) and "Protected by" (recovery key, always on, and the passkey toggle, #37). Turning on (M39a) picks the cloud and the protection, making a recovery key first if there isn't one (M30). If the cloud already holds a backup this device didn't write (another device on the account, or before a reinstall), turning on stops first to name it with its date (M39h): "Restore it" (the recovery key or the passkey, as M40; nothing local is deleted), "Replace it", or Cancel, because the next backups would replace it. On Google Drive this check comes right after the sign-in. Failures worth naming (M39b): the cloud is full, and signed out — each keeps the last good backup's date and keeps trying. On a fresh install a found backup offers restore before setup (M40); if it records a sync account, restore and relinking are one flow (M35/M29). No brand logos: a `cloud` glyph with the provider's name. The two sync catch-up states: waiting for a device after `cursor_expired` (M38a, which points to a backup when no device is left) and the handoff transferring (M38b).

**`nav-rail`**: app navigation from 768 to 1023px wide (web, artboard W01a)
- A 72px column on the left edge, with a 1px `--hair` border on its right. From the top: the logo mark, the add button (a 48px `{colors.primary}` circle that opens `add-popover`), then the dock's four tabs stacked 16px apart, drawn exactly as in `tab-dock` (icon in a 52×30 indicator over an 11px label). The bell (`notification-bell`) and then the profile avatar sit at the bottom; the avatar opens Settings. On Settings and the pages under it, it's ringed in `--brand`.

**`side-nav`**: app navigation from 1024px wide (web, artboard W01)
- A 240px column: the logo and wordmark, then a full-width `{colors.primary}` "Add" pill (opens `add-popover`), then the four tabs as 44px rows (20px icon, 15px / 600 label).
- Inactive rows are in `--stone`. The active row takes the dock's active treatment, stretched to a full-row pill: `--brand` at 18%, the icon in `--brand`, the label in `--text`.
- At the bottom, the "Notifications" row (`notification-bell`), then a 56px profile row (avatar, name, "Settings", gear) opens Settings, and takes the same active fill while Settings or a page under it is open; on that fill its "Settings" caption turns `--mute`, since `--stone` drops under 4.5:1 there.

**`dialog`**: sheets on wide screens (web from 768, artboard W09–W11, W13)
- Every modal route (transaction, account, budget and category forms, the sync account flow) and every `ChoiceSheet` opens centred over a 50% black dim instead of sliding up. Forms are 560 wide and choices 440, at most 88% of the window's height.
- Surface `--sheet` with a 1px `--hair` border, `{rounded.lg}` on all corners. The header has the title in `{typography.heading-md}` and the close button. The body scrolls.
- The footer has a `--divider` line on top. Actions are auto-width pills on the right, primary last ("Cancel", then "Save"). A destructive action ("Delete") sits alone on the left, in place of Cancel (the close button still cancels).
- Esc, the close button or a click on the dim closes it. Focus moves into the dialog, stays there, and returns afterwards to whatever opened it. A choice opened from a form stacks on top with its own dim, and picking closes only the choice.

**`add-popover`**: the add menu on wide screens (artboard W02)
- `add-menu`'s six plates in a 320 card (`--sheet`, 1px `--hair`, `{rounded.lg}`) anchored under the sidebar's Add button, or beside the rail's. No title and no dim. Esc or a click outside closes it. Opened from the keyboard, focus starts on Expense, and the arrow keys move between plates.

### Charts

**Trend** — line chart for change over time (Money in vs out, Net worth)
- Gridlines on round values (`--grid`), labelled short ($1k) in a 40px right gutter so labels never cover data; day or month labels underneath.
- One series: a 2.5px `{colors.primary}` line with a fading fill and a dot on the latest point. Several series: 2px lines and a legend with line keys. The axis starts at 0 unless the chart is `fit` (net worth).
- Press and drag (or hover on the web) shows the readout (M10a): it snaps to the nearest point, floats above the plot and lists every series there plus Net.

**`donut`** — spending by category (M10, M10b)
- A ring with 2px gaps between slices, starting at 12 o'clock and running clockwise, beside its legend. Six slices at most; the rest share one (Other).
- Tapping a slice or its legend row picks it: the other slices dim to 30%, their rows' dots to 30% and their text to `--mute` (text never drops below 4.5:1), the picked row turns semibold, and the hole shows the category (`{typography.caption}`, muted), its amount in the base currency (bold, tabular) and its share with a **View** link. A selection haptic ticks on each pick.
- Tapping the hole opens that category's spending in Activity (M07b), for the same period. Tapping the picked slice or row again, or anywhere else on the card, lets it go. Other and Uncategorized have no View.
- On the web, pointing picks with no click, and leaving the donut and legend lets go (W06a). A click on a slice, row or the hole opens its spending. With keyboard focus, the arrow keys step through the slices, Enter opens the picked one, and Esc lets go.

## Do's and Don'ts

### Do
- Draw against the semantic roles (`--card`, `--text`, `--brand`…), never raw hex, so both modes come for free.
- Keep emerald for the brand stamp: add actions, the logo, the active tab, brand badges, the primary chart series.
- Use accents to identify categories, accounts and series, always as a white icon on the colour or as a chart mark.
- Show every amount in tabular figures, with the converted base-currency value beneath foreign amounts.
- Use `--pos-t` / `--neg-t` for coloured amounts; the plain accents fail AA as text on black.
- Keep buttons, chips and badges as pills, cards at 20px and inputs at 12px.

### Don't
- Don't fill buttons with accent colours, or use emerald as a background wash.
- Don't add drop shadows; use a surface step or a border.
- Don't rename colour tokens: users' data stores them. Change values instead, and keep the 3:1 white-icon rule.
- Don't set Inter body text in weight 500.
- Don't use a near-black canvas in dark mode. It's `#000000`; cards carry the lift.
- Don't use `Alert.alert` for messages; use `showAlert()` so they also show on the web.

## Responsive Behavior

Native phones always use the phone layout. The breakpoints below apply only to the web app, by window width.

### Breakpoints

| Name | Width | Navigation | Pages |
|---|---|---|---|
| Compact | < 768px | `tab-dock` | The mobile frames (M01–M38), full width. Sheets and the add menu slide up as on the phone. |
| Medium | 768–1023px | `nav-rail` | Wide pages, padded 32. Sheets become `dialog`s and the add menu an `add-popover`. |
| Expanded | ≥ 1024px | `side-nav` | Wide pages, padded 48, at most 1200 wide, starting at the left. |

### Page types
- **Tab pages** (Home, Accounts, Activity, Insights): wide pages laid out on grids. Two-column rows (`main 1.6fr + side 1fr`) need at least 880 of content width; below that they stack. Card grids run four across for account cards and three across for budgets and KPIs, at most, and drop to two across under 880.
- **Detail pages** (account, budget): the list on the left and a 360 summary column on the right, stacking under 880. A crumb back to the parent tab replaces the back button, and the actions move into the header as auto-width pills.
- **Settings-style pages** (Settings, Categories, Exchange rates, Your data, Sync): centred, at most 720 wide, with the phone's grouped lists. Settings has no back control, because the profile in the nav opens it. The pages under it have a crumb back.
- **First run** (onboarding): from 1024, the headline sits on an `--inset` band beside a 400-wide form (W14). Below 1024, M01 is centred at 480.

### What changes on wide pages
- Horizontal rails (chips, category rails, the accounts rail on Home) wrap or become grids, because a mouse can't swipe them.
- Activity becomes a table (description, category, account, converted, amount) at Expanded. At Medium it keeps M07's rows.
- Activity's search field stays open beside the title.
- Trend charts show their readout (M10a) on hover. It follows the pointer, needs no press, and hides when the pointer leaves the plot. The arrow keys step through a focused chart's points.
- The spending donut picks a slice on hover (W06a) and opens its spending on click; see `donut`.

### Landing page (pernce.com/)
- The public site (S01 desktop, S02 phone, on the artboard's Site page). It lives at `pernce.com/`; the store web app moves to `pernce.com/app`, and every link into the app goes there.
- A marketing page, not an app page: content is 1200 wide and **centred** (app pages start at the left), with 120 between sections (72 under 768) and the 20 gutter on phones. Same tokens, both modes, no shadows.
- One primary action, to `/app`: **"Start free in your browser"** in the hero and the closing section, "Open the app" ("Open app" on phones) in the nav and footer. "View on GitHub" is the outline secondary. Right under the hero buttons: "No sign-up. Your data stays on your device." (`sm`, `--mute`). No pricing, sign-up forms or analytics, and no testimonials until there are real ones, quoted with permission.
- The hero kicker carries the proof that's true today: "Free · Works offline · Open source · No tracking".
- The privacy band answers "Why is it free?" (an `h-sm` under its lead): Pernce runs on the user's devices and sync only relays encrypted changes for 30 days, so there are no servers full of data to pay for and nothing to sell, and the open code keeps it that way.
- The footer links to the privacy notice.
- The privacy notice is its own page, `pernce.com/privacy` (S03 desktop, S04 phone): the same nav without the section links, the same footer, and a 720 wide text column at the start of the content. The title is `d-lg` (`h-lg` under 768). Each part is an `h-sm` title over 16px text in `--mute`, 40px apart (32 under 768). No scripts and no analytics. It must match what the site and the app really send; change it whenever that changes.
- No store badges until there are store listings: one caption, "On Android, download the APK. The iPhone app is on the way." (`cap`, `--stone`, a 13px `phone` glyph; "download the APK" is an underlined `--link` to the latest GitHub release, with a 44px target), so nothing looks like a button that isn't one. No Apple or Google marks.
- The logo is the brand mark (`icons/pernce-favicon.svg`), as everywhere else.
- The landing page has its own frames: S01 (desktop), S01a (features in another state) and S02 (phone). The privacy notice has S03 (desktop) and S04 (phone).
- The hero shot is two whole phones in device bezels on an `--inset` stage: M05 in dark in front, with M09 in light peeking out behind it. Each phone keeps its theme in either page mode, so the page always shows both. Don't crop text mid-word at the stage edges.
- Features follow a GitHub-style tabs + accordion pattern. Pill tabs (`chip` at 44 high) pick an area: Accounts, Net worth, Budgets, Insights. Below them, an `--inset` panel holds an accordion on the left with one item open, marked by a 2px `--brand` bar, with its text and a link. Closed items sit on a `--hair` bar. On the right is the tab's visual, built from live components on a `--card`, not screenshots. Three plain points follow the panel. On the shipped page every figure in the visuals comes from the demo backup (`docs/demo/`), the same data as the hero screenshots, so the page never shows two different net worths. The artboard keeps its own sample data. The Insights legend isn't dimmed (dimmed rows fail 4.5:1); the selected slice is shown by the donut and the bold row. Accordion titles are 44px tap targets. On phones the tabs become a swipeable chip row and the visual sits under the accordion.
- Copy must stay true to the build: offline, no account needed (sync asks only for an email address), AGPL-3.0 (open source), 150+ currencies, English and French. Sync is live and free; describe it as the band does ("Sync, when you want it": linked by QR code, end-to-end encrypted, deleted from the server after 30 days, backups in the user's own iCloud or Google Drive). Never claim nobody holds a copy: the relay keeps encrypted changes for 30 days, so say only your own devices can read them. Plain words: never "ciphertext". Every feature line says what it does for the reader, not just its name.

### Pointer and keyboard (web)
- **Hover**: filled buttons, the add button and plates fade to 88%. Rows, sidebar items, chips and soft or outline buttons take `--hover` (`rgba(255,255,255,.06)` dark, `rgba(0,0,0,.04)` light), a tint laid over the element's own fill so it shows on every surface. Anything clickable shows the pointer cursor.
- **Focus**: keyboard focus (`:focus-visible` only, never on click) draws a 2px `--brand` ring, 2px outside the element's own shape. Inputs keep their existing focused border.
- **Keys**: Esc closes the top dialog or popover. Tab order follows reading order, starting with the nav.
- Touch targets stay at least 44px at every width, because tablets are touch screens.

## Working on the design

1. Change tokens here first, then port them: `core/src/tokens.ts` (colour values), `mobile/src/lib/theme.ts` (mode mapping, radii, spacing, fonts) and the artboard's `:root` / `.t-dark` / `.t-light` blocks.
2. Add or update frames in `pernce-artboard.html` with its `ms()` / `wsx()` templates, in both modes; state variants get a suffix (`M10a`).
3. Reference tokens and component names directly (`{colors.primary}`, `--brand`, `tab-dock`) — don't paraphrase values.
4. Check contrast when changing a colour: text 4.5:1 against its surface, accents 3:1 against a white icon.
5. If the brand colour changes, update the icon SVGs and re-export the PNGs (see App Icon & Favicon).
