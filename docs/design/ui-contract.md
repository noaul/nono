# Shared UI contract (v2 — DaMail Floating Glass Shell)

The canonical visual language for **NoNo Admin** (`/admin/*` Platform Console and `/dashboard/*`
Personal Workspace in `packages/web`), inspired by **DaMail**: an ambient floating Liquid Glass
outer shell paired with a crisp, solid high-readability content canvas and subtle micro-lift active
states.

## Tokens

Every value is exposed as a `--ui-*` custom property in `packages/web/src/styles/design-tokens.css`.
Views and primitives consume `--ui-*` tokens rather than hard-coded hex palettes.

### Surfaces & Ambient Shell

| Token | Light | Dark |
| --- | --- | --- |
| `--ui-canvas` | `#eceef2` | `#0b0b0e` |
| `--ui-surface` | `#ffffff` | `#141519` |
| `--ui-surface-raised` | `#ffffff` | `#1c1d24` |
| `--ui-surface-sunken` | `#f5f7fa` | `rgba(255,255,255,0.04)` |
| `--ui-border` | `rgba(15,23,42,0.09)` | `rgba(255,255,255,0.09)` |
| `--ui-border-strong` | `rgba(15,23,42,0.16)` | `rgba(255,255,255,0.16)` |
| `--ui-glass-bg` | `rgba(255,255,255,0.52)` | `rgba(34,35,42,0.56)` |
| `--ui-glass-border` | `rgba(255,255,255,0.78)` | `rgba(255,255,255,0.10)` |
| `--ui-nav-active` | `rgba(255,255,255,0.94)` | `rgba(255,255,255,0.13)` |

### Ink

| Token | Light | Dark |
| --- | --- | --- |
| `--ui-text` | `#111827` | `rgba(255,255,255,0.92)` |
| `--ui-text-muted` | `#4b5563` | `rgba(255,255,255,0.65)` |
| `--ui-text-subtle` | `#6b7280` | `rgba(255,255,255,0.48)` |

### Accent (DaMail Blue default + 7 switchable presets)

Default accent is crisp DaMail blue (`#1677ff` light / `#4096ff` dark), switchable live via
`data-admin-accent` (`blue`, `teal`, `indigo`, `purple`, `orange`, `green`, `slate`).

| Token | Light | Dark |
| --- | --- | --- |
| `--ui-accent` | `#1677ff` | `#4096ff` |
| `--ui-accent-hover` | `#0958d9` | `#69b1ff` |
| `--ui-accent-ink` | `#ffffff` | `#071936` |
| `--ui-accent-soft` | `rgba(22,119,255,0.10)` | `rgba(64,150,255,0.15)` |
| `--ui-accent-ring` | `rgba(22,119,255,0.34)` | `rgba(64,150,255,0.42)` |

### Status

| Token | Light | Dark |
| --- | --- | --- |
| `--ui-success` | `#16a34a` | `#34d399` |
| `--ui-warning` | `#d97706` | `#fbbf24` |
| `--ui-danger` | `#e11d48` | `#fb7185` |
| `--ui-info` | `#0284c7` | `#38bdf8` |

Status badges use outlined soft-tint pills (`border` + `-soft` fill + colored text).

### Geometry

| Token | Value | Note |
| --- | --- | --- |
| `--ui-radius-sm` | `8px` | inputs, buttons, nav rows |
| `--ui-radius-md` | `10px` | segmented tracks, inner cards |
| `--ui-radius-lg` | `12px` | cards, dialogs, drawers |
| `--ui-radius-shell` | `20px` | floating rail, sider, and main canvas |
| `--ui-shell-gap` | `8px` | floating gap between shell surfaces |
| `--ui-rail-w` | `68px` | desktop left icon rail |
| `--ui-sidebar-w` | `228px` | resizable floating secondary sidebar (`200px`–`340px`) |
| `--ui-topbar-h` | `60px` | sticky canvas header |
| `--ui-content-max` | `1280px` | centred content column |
| `--ui-control-h` | `36px` | balanced-compact control height |
| `--ui-control-h-sm` | `30px` | dense toolbars and row actions |
| `--ui-icon-btn` | `34px` | square icon buttons |

### Spacing

`--ui-space-1: 4px` · `2: 8px` · `3: 12px` · `4: 16px` · `5: 24px` · `6: 32px`.

### Motion

| Token | Value |
| --- | --- |
| `--ui-dur-fast` | `120ms` |
| `--ui-dur-base` | `200ms` |
| `--ui-dur-slow` | `280ms` |
| `--ui-ease` | `cubic-bezier(0.2, 0, 0, 1)` |

All motion collapses under `prefers-reduced-motion: reduce`.

### Shell Architecture (DaMail Pattern)

- **Floating Icon Rail (`--ui-rail-w: 68px`)**: glass rounded surface (`--ui-radius-shell`) on desktop, housing the accent-gradient brand mark, quick console shortcuts, sidebar collapse toggle, and appearance trigger.
- **Floating Secondary Sidebar (`--ui-sidebar-w: 228px`)**: resizable (`200px`–`340px`) and collapsible glass panel separated by `--ui-shell-gap` (`8px`). Active nav items use an elevated solid/frosted card (`--ui-nav-active` + `--ui-nav-active-shadow`) with `--ui-accent` icon tint rather than heavy solid-black blocks.
- **Floating Solid Reading Canvas (`.workbench-main`)**: solid `--ui-surface` with `--ui-radius-shell`, crisp `--ui-glass-border` and dual-layer shadow, housing a sticky page header (`.workbench-topbar`, single `<h1>`) and independently scrolling `.workbench-stage`.
- **Segmented Tabs & Outlined Tags**: `AdminTabs` and `ContentManagementTabs` use recessed tracks (`--ui-nav-hover`) with elevated active segments (`--ui-nav-active`).
- **Responsive**: Below `768px` (`@media (max-width: 767px)`), the outer ambient shell flattens to full-bleed solid surface, the icon rail hides, and `.workbench-sidebar` becomes an accessible slide-over drawer (`role="dialog"`, `aria-modal="true"`, `inert` on main).

### Shared preferences

- `nono:color-mode` — `'system' | 'light' | 'dark'`
- `nono:locale` — `'zh' | 'en'`
- `nono:admin-appearance` — JSON `{ accent, glass, border, radius, density, siderCollapsed, siderWidth }`, restored synchronously in `public/color-mode-bootstrap.js` before first paint.
