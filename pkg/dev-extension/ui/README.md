# Workbench Component Library (`pkg/dev-extension/ui/`)

All UI in `pkg/dev-extension` is composed from two layers inside `ui/`:

- **`ui/layout/`** — Pure structural & spacing primitives (`Stack`, `Row`, `Grid`, `Box`, `Spacer`, `Divider`, `Page`, `PageHeader`, `Section`, `Card`).
- **`ui/base/`** — General-purpose UI primitives (`UiText`, `UiHeading`, `UiLink`, `UiButton`, `UiIconButton`, `UiBadge`, `UiDot`, `UiIcon`, `UiSpinner`, `UiWorking`, `UiLoading`, `UiBanner`, `UiEmptyState`, `UiCode`, `UiField`, `UiInput`, `UiTextarea`, `UiCheckbox`, `UiTabs`, `UiTab`, `UiTable`, `UiPager`, `UiFacts`, `UiMenu`, `UiModal`, `UiDialog`, `UiPopover`, `UiSplitButton`).
- **`ui/tokens/`** — Single source of truth for CSS custom properties (spacing, radii, status colors, control heights).

Import everything from `../ui`:

```js
import { Page, Row, Stack, UiButton, UiText, UiTable } from '../ui';
```

## Rules (enforced by `tests/ui-architecture.test.mjs`, `scripts/lint-ui.mjs`, and `eslint/ui-library-rules.cjs`)

### Outside `ui/` (all pages and feature components)
1. **No `<style>` blocks** — all styling lives in `ui/`.
2. **No inline `style` / `:style` or `class` / `:class`** — express layout and visual variants through component props.
3. **No raw HTML elements** (`<div>`, `<span>`, `<p>`, `<h1>`–`<h6>`, `<button>`, `<a>`, `<input>`, `<i>`, `<table>`, etc.) — compose from `ui/layout` and `ui/base` components.
4. **No prop or event a component does not have**: Vue drops one without a word, and nothing is drawn. The linter reads what each takes from its own file. A native attribute passes where the component's own element has it.

### Inside `ui/` (library hygiene)
1. **General-purpose only** — no one-off feature components and zero imports from domain modules (`api`, `github`, `reviews`, `workspace-*`, `pages/*`, etc.).
2. **Tokens only** — no hardcoded hex (`#...`) or `rgb()`/`rgba()` colors; use CSS custom properties (`var(--...)`).
3. **Cataloged & exported** — every component in `ui/base/` and `ui/layout/` must be exported from `ui/index.ts` and documented in `ui/catalog.json`.
4. **Responsive behavior lives in `ui/`** — mobile breakpoints (`@media (max-width: 760px)`) for layout and base primitives belong inside the primitive itself, not in `design/mobile.css` (which is reserved for Rancher shell overrides and global touch-target backstops).

## Quick Replacement Guide

| Instead of | Use |
| --- | --- |
| `<div style="display: flex; flex-direction: column">` | `<Stack gap="3">` |
| `<div style="display: flex">` | `<Row gap="3" align="center">` |
| `<div style="display: grid">` | `<Grid cols="2" gap="4">` |
| `<div>` / `<section>` wrapper | `<Box pad="4" bordered radius="card">` or `<Section>` |
| `<span>` / `<p>` | `<UiText size="sm" tone="muted">` |
| `<h1>`–`<h6>` | `<UiHeading :level="2">` |
| `<a href>` / `<router-link>` | `<UiLink :to="..." />` |
| `<button>` | `<UiButton>` or `<UiIconButton>` |
| `<input>` / `<textarea>` | `<UiInput>` / `<UiTextarea>` inside `<UiField>` |
| `<hr>` | `<Divider />` |
| `<i>` | `<UiIcon name="icon-..." />` |

## Running the Linter

```bash
node scripts/lint-ui.mjs                          # check all migrated & new files + ui/ hygiene
node scripts/lint-ui.mjs pkg/dev-extension/pages/WorkspacesPage.vue
node --test pkg/dev-extension/tests/ui-architecture.test.mjs
```
