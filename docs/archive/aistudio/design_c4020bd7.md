# Maharashtra Geo-Intelligence MCP — Design System (`design.md`)

## 1. Design Direction & Philosophy

- **Visual Theme:** Cartographic Daylight — warm-stone neutral chrome with a single cobalt accent (`#1d4ed8`) so the interactive Maharashtra map and its 10 thematic data layers remain the primary visual focus.
- **Core Layout Principle:** **Zero permanent sidebars.** The map occupies `100%` width × `100vh` height (`min-height: 560px`). All search, layer controls, telemetry, charts, and MCP JSON inspection live inside compact floating pills and expandable popover sheets that stay collapsed until needed.
- **Component Inspiration:** Built around floating, tactile patterns inspired by [21st.dev](https://www.google.com/search?q=https%3A%2F%2F21st.dev%2F) — specifically the **Expanding `⌘K` Spotlight Command Pill**, **Bottom Floating Pill Dock**, **Apple-style Toggle Switches**, and **Expandable Accordion Sheets**.
- **Anti-Clutter Rules:**
  - Single brand accent color (`--accent`) for interactive states; semantic colors are reserved exclusively for the 10 geographical data layers.
  - Strict `4px` spacing grid (`4px`, `6px`, `8px`, `10px`, `12px`, `14px`, `16px`, `20px`).
  - `font-variant-numeric: tabular-nums` (`.tabular`) on all live telemetry readouts, KPI tiles, and opacity percentages to prevent layout jitter.
  - Zero decorative gradients, pulsing badges, glow effects, or emoji icons; crisp `lucide` 14px–16px stroke icons throughout.

---

## 2. Color Tokens

### Surfaces, Text & Borders

| Token | Value | Usage |
| :--- | :--- | :--- |
| `--bg` | `#f4f4f1` | Warm-stone page fallback behind map tiles |
| `--surface` | `rgba(255, 255, 255, 0.94)` | Translucent floating pills, dock, and sheets (`backdrop-filter: blur(16px–20px)`) |
| `--surface-solid` | `#ffffff` | Solid inner cards, inputs, switch rows, accordion items, chart frame |
| `--surface-muted` | `#f2f2ee` | Segmented control track, KPI tiles, WMS bar, `⌘K` badge, JSON code box |
| `--surface-hover` | `#eaeae5` | Subtle neutral hover fill |
| `--ink` | `#141619` | Primary headings, active dock pill fill, brand icon fill, KPI values |
| `--ink-secondary` | `#434954` | Secondary labels, accordion body copy, inactive dock buttons |
| `--ink-muted` | `#6c7380` | Captions, placeholders, telemetry labels, accordion metadata |
| `--border` | `rgba(20, 22, 25, 0.10)` | Hairline borders on pills, sheets, cards, and dividers |
| `--border-strong` | `rgba(20, 22, 25, 0.18)` | Form inputs, selects, and secondary buttons |
| `--accent` | `#1d4ed8` | Primary CTA button, checked Apple switches, focus ring, monsoon rainfall bars |
| `--accent-soft` | `#e8efff` | Active preset chip background |
| `--accent-ink` | `#ffffff` | Text/icons on `--accent` and `--ink` fills |
| `--switch-track` | `#d4d7dd` | Off-state track for Apple toggle switches |
| `--switch-thumb` | `#ffffff` | Thumb knob for Apple toggle switches |
| `--toast-bg` / `--toast-ink` | `#141619` / `#ffffff` | High-contrast transient notification pill |

### Semantic Layer Palette (10 Maharashtra Sectors)

| Layer ID | Label | Token | Hex | Primary Data Source |
| :--- | :--- | :--- | :--- | :--- |
| `aqi` | AQI | `--layer-aqi` | `#dc2626` | CPCB / Open-Meteo |
| `wind` | Wind | `--layer-wind` | `#0284c7` | Open-Meteo / NASA POWER |
| `rainfall` | Rainfall | `--layer-rain` | `#2563eb` | IMD / NASA POWER |
| `groundwater` | Groundwater | `--layer-gw` | `#0d9488` | GSDA Maharashtra (NWDP) |
| `minerals` | Minerals | `--layer-minerals` | `#b45309` | MH Mining Dept / GSI |
| `infra` | Infra (public) | `--layer-infra` | `#4f46e5` | OSM / Bhuvan Built-up |
| `forest` | Forest | `--layer-forest` | `#15803d` | ISRO Bhuvan / OSM |
| `soil` | Soil type | `--layer-soil` | `#854d0e` | SoilGrids / Open-Meteo |
| `surface_water` | Surface water | `--layer-water` | `#0369a1` | OSM / India-WRIS |
| `crops` | Crops | `--layer-crops` | `#65a30d` | Agmarknet / Bhuvan |

---

## 3. Typography & Elevation

### Font Stacks

- **UI Sans (`--font-sans`):** `"Inter", -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif`
- **Monospace (`--font-mono`):** `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace`

### Type Scale

| Role | Size | Weight | Notes |
| :--- | :--- | :--- | :--- |
| KPI Value (`.kpi-v`) | `15px` | `600` | Tabular numerals |
| Sheet Header (`.sheet-title`) | `14px` | `600` | Section title inside floating sheets |
| Brand & Spotlight Text | `13.5px` | `600` / `500` | Tight `-0.01em` tracking on brand; single-line ellipsis on Spotlight |
| Body, Dock, Buttons, Accordions | `13px` | `500` | `line-height: 1.5` inside expanded accordion content |
| Switch Labels & Telemetry Values | `12.5px` | `500` / `600` | Compact control density |
| Segmented Buttons & Metadata | `12px` | `500` | Secondary metadata and base-map labels |
| JSON Inspector (`.json-box`) | `11.5px` | `400` | Monospace, `line-height: 1.5`, `max-height: 300px` |
| Micro Labels (`.tele-label`, `.kpi-k`, `.kbd`) | `10.5px–11px` | `400` | Muted uppercase-free captions |

### Radii & Shadows

| Token | Value | Usage |
| :--- | :--- | :--- |
| `--radius-sm` | `8px` | Inputs, buttons, preset chips, segmented active tab, `⌘K` badge |
| `--radius-md` | `12px` | Switch cards, KPI tiles, WMS bar, chart container, accordions, JSON box |
| `--radius-lg` | `18px` | Expanded Spotlight dropdown and floating sheets |
| `--radius-pill` | `999px` | Top HUD pills, bottom dock, dock buttons, Apple switches, toast |
| `--shadow-sm` | `0 2px 8px rgba(20, 22, 25, 0.08)` | Top HUD pills, active segmented tab, switch thumb |
| `--shadow-lg` | `0 14px 36px rgba(20, 22, 25, 0.14)` | Floating dock, expanded sheets, Spotlight dropdown, toast |

---

## 4. Spatial Architecture & Z-Index Stack

```
Layer 1200 │ Toast Notification (.toast) — fixed top: 72px, centered
Layer  950 │ Bottom Floating Dock + Expandable Sheets (.dock-wrap) — bottom: 20px, centered
Layer  900 │ Top Floating HUD (.hud-top) — top: 16px, left/right: 16px
Layer    1 │ Full-Bleed Leaflet Map Canvas (#map) — 100% × 100vh
```

- **Pointer Pass-Through:** Both `.hud-top` and `.dock-wrap` use `pointer-events: none` on the wrapper and `pointer-events: auto` on direct child controls so users can pan and click the map freely between floating pills.
- **Single-Sheet Rule:** Only one bottom floating sheet (`Layers`, `Insights`, or `MCP JSON`) is open at a time, anchored directly above the dock (`width: min(560px, calc(100% - 24px))`, `max-height: 62vh`) to keep the map visible around it.

---

## 5. Component Specifications

### 5.1 Top Floating HUD (`.hud-top`)
1. **Brand Pill (`.brand-pill`):** `44px` height, pill radius, `28px` circular `--ink` compass badge + `Maharashtra Geo MCP` label.
2. **Expanding Spotlight Command Pill (`.spotlight-anchor`):**
   - Collapsed trigger: `44px` height, `flex: 0 1 420px` (`min-width: 240px`), search icon + active location label + `⌘K` monospace badge.
   - Expanded panel (`.spotlight-panel`): Drops down at `top: 52px` (`180ms` opacity + `translateY(-6px) scale(0.98)` → `0 / 1`). Contains a text/coordinate search form (`Go` accent CTA) and a 3-column grid of Maharashtra preset chips (**Waksai**, **Chandrapur**, **Ratnagiri**).
3. **Compact Telemetry Pill (`.telemetry-pill`):** `44px` height button showing 3 live tabular readouts (**Elevation**, **Live AQI**, **Wind**). Clicking it directly opens the **Insights** sheet.

### 5.2 Bottom Floating Pill Dock (`.dock`)
- Centered horizontal pill bar (`padding: 6px`, `gap: 4px`) containing:
  - **Layers** (`data-sheet="layers"`)
  - **Insights** (`data-sheet="insights"`)
  - **MCP JSON** (`data-sheet="mcp"`)
  - Vertical `1px × 20px` hairline divider (`.dock-sep`)
  - **GeoJSON** one-click export action (`#export-geojson-btn`)
- Active sheet button switches to solid `--ink` fill with `--accent-ink` text.

### 5.3 Expandable Floating Sheets (`.floating-sheet`)
- **Sheet 1 — Layers & ISRO Bhuvan WMS (`#sheet-layers`):**
  - Header with `Toggle all` batch button and `28px` circular close button.
  - 4-column segmented base-map switcher (`Street`, `Satellite`, `Topo`, `Minimal`) backed by keyless Esri ArcGIS tiles.
  - **ISRO Bhuvan 1:50K LULC** bar with an Apple toggle switch (`lulc:MH_LULC50K_1516`) and live opacity range slider (`10%–95%`, default `55%`).
  - 2-column grid (`.switch-grid`) of **10 Apple-style toggle switches** (`34px × 20px` track, `16px` sliding thumb with `translateX(14px)` checked transition) paired with `10px × 10px` semantic layer swatches.
- **Sheet 2 — Area Insights (`#sheet-insights`):**
  - 4-column tabular KPI strip (Elevation/Slope, Live AQI, Wind 10m/80m, Annual Rainfall/Monsoon share).
  - `152px` Chart.js 12-month rainfall bar chart highlighting Jun–Sep monsoon months in `--accent` (`#1d4ed8`).
  - 10 native `<details>` **Expandable Accordions** (`.acc-item`), collapsed by default to eliminate wall-of-text clutter; each summary shows the layer swatch, sector name, and concise headline value.
- **Sheet 3 — MCP Tool Inspector (`#sheet-mcp`):**
  - Monospace dropdown selecting `get_maharashtra_area_profile` or any of the 10 individual `get_mh_*` tools, paired with a `Copy` button and scrollable `<pre class="json-box">` payload preview.

### 5.4 Map Cartography & Custom Markers
- **Base Layers:** Esri World Street, Esri World Imagery (Satellite), Esri World Topo, Esri Light Gray Canvas (`{z}/{y}/{x}` tile coordinates).
- **Live Government Overlay:** ISRO Bhuvan OGC WMS (`https://bhuvan-vec2.nrsc.gov.in/bhuvan/lulc/wms`, layer `lulc:MH_LULC50K_1516`, transparent PNG).
- **Center Location Marker:** Inline SVG `L.divIcon` (`#1d4ed8` ring with white core) to avoid broken external PNG marker assets.
- **Sector Overlays:** Radius rings, directional wind vector, and color-coded circle markers with interactive popups mapped to each of the 10 toggle switches.

---

## 6. Interaction, Motion & Accessibility

### Keyboard Shortcuts & Interactions

| Trigger | Behavior |
| :--- | :--- |
| `⌘K` / `Ctrl+K` | Toggles the top Spotlight Command Pill and focuses the search input |
| `Escape` | Closes any open floating sheet or Spotlight dropdown |
| Click anywhere on map | Fetches live Open-Meteo (AQI, weather, wind, soil, elevation) and NASA POWER climatology for that coordinate, updates telemetry pill, map pin, charts, and MCP JSON |
| Click Telemetry Pill | Opens the `Insights` floating sheet |

### Responsive Breakpoints (`@media (max-width: 780px)`)

- Hides `.brand-pill` and `.telemetry-pill` so `.spotlight-anchor` expands to `flex: 1` across the full top bar.
- Collapses `.kpi-strip` from `4` columns to `2` columns.
- Collapses `.switch-grid` from `2` columns to `1` column.
- Converts `.dock-btn` to icon-only pills (`padding: 0 12px`) so all 4 dock actions fit comfortably on mobile viewports.

### Accessibility & Motion Hygiene

- **Focus Rings:** Global `:focus-visible` uses a `2px solid var(--accent)` outline with `2px` offset.
- **ARIA Semantics:** `role="application"` on `#map`, `aria-expanded` + `aria-controls` on `#spotlight-trigger`, `role="dialog"` on `#spotlight-panel`, `role="status"` + `aria-live="polite"` on `.toast`, and explicit `aria-label` on all icon-only close buttons and sliders.
- **Reduced Motion:** `@media (prefers-reduced-motion: reduce)` disables all transitions across Spotlight, sheets, dock buttons, Apple switches, and toast notifications.
