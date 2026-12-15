# Maharashtra Geo-Intelligence MCP — Build Plan

Status: planning · Date: 2026-12-13 · Owner: Parag

A Python MCP server that turns any Maharashtra place name or `lat,lon` into a structured, source-cited geographic profile, plus an optional interactive map. This document is the phase-wise build plan, the structural plan and the tech stack.

---

## 1. Positioning and principles

**What this is:** an LLM-facing data layer. The value is clean, cross-source, provenance-tagged JSON that an assistant can reason over. The map is a convenience, not the product (Bhuvan NextGen already offers a human map UI with ten themes for a searched location).

**Non-negotiables**

1. **Zero-key by default.** A fresh clone must return useful output with no environment variables set.
2. **Every value carries provenance.** Source, retrieval time, data date, and a `kind` tag (measured, modeled, climatology, mapped, cited, inferred).
3. **Failure is a normal result.** A layer that fails or has no data returns a typed status, never an exception, and never blocks the other layers.
4. **No private land records.** No 7/12, no sale deeds, no owner names, no PII. Ever.
5. **Compact by default.** Tools return summaries sized for an LLM context. Full detail is opt-in.
6. **Never present inference as fact.** Soil class and crop suitability are labelled `inferred`.

**Out of scope for v1:** all 36-district exhaustive datasets beyond minerals, offline tile hosting, user accounts, any write operation against government systems, non-Maharashtra states.

---

## 2. Tech stack

| Concern | Choice | Why | Alternative considered |
|---|---|---|---|
| Language | Python 3.11+ | Your strongest option, best MCP SDK support | TypeScript SDK (more boilerplate for you) |
| MCP framework | `mcp[cli]` with `FastMCP` | Decorator-based tools, stdio transport, works in Claude Desktop, Cursor, Windsurf | Raw protocol implementation (no benefit) |
| HTTP | `httpx.AsyncClient` | Async, per-request timeouts, HTTP/2, easy to mock | `aiohttp` |
| Models / validation | `pydantic` v2 | Typed tool outputs, JSON schema for free | dataclasses |
| Retry / backoff | `tenacity` | Declarative retries per provider | hand-rolled loops |
| Cache (hot) | `cachetools.TTLCache` | In-process, zero setup | none |
| Cache (persistent) | SQLite via stdlib `sqlite3` in a thread executor (or `aiosqlite`) | Survives restarts, no server | Redis (overkill) |
| Geometry | `shapely` + `pyproj` (optional extra) | Haversine, buffers, point-in-polygon, bbox | pure-Python haversine for v1 |
| GeoJSON | plain dicts, validated by pydantic | Avoids a heavy dependency | `geojson` package |
| Map | Leaflet 1.9.x, vendored and inlined into one HTML file | Works offline except for tiles; no CDN failure | MapLibre (heavier) |
| Packaging | `uv` + `pyproject.toml` (hatchling) | Fast, reproducible, `uvx` run-without-install | poetry |
| Lint / types | `ruff`, `pyright` (or `mypy`) | Fast, catches async mistakes | flake8 |
| Tests | `pytest`, `pytest-asyncio`, `respx` | `respx` mocks httpx cleanly; recorded fixtures | `responses` (sync only) |
| CI | GitHub Actions | Free for public repos | none |
| Logging | stdlib `logging` to **stderr** | stdout is the MCP channel in stdio mode | print (breaks the protocol) |

### Data sources (verify each in Phase 0 before relying on it)

| Layer | Primary source | Key? | Reliability | Fallback |
|---|---|---|---|---|
| Geocoding | OSM Nominatim | none | medium (1 req/s, needs User-Agent, patchy for tiny villages) | PIN lookup via India Post API, manual `lat,lon` |
| Terrain | Open-Meteo elevation (Copernicus DEM 90 m) | none | high | none needed |
| AQI | Open-Meteo Air Quality (CAMS, modeled) | none | high | CPCB via data.gov.in only if an API resource is confirmed |
| Wind | Open-Meteo forecast (10 m, 80 m, gusts) + NASA POWER climatology | none | high | none needed |
| Rainfall | NASA POWER monthly normals | none | high | IMD district rainfall only if IP-whitelisted |
| Surface water, forest, infra | OSM Overpass (one combined query, mirrors) | none | medium (rate limits, timeouts) | mirror rotation, smaller radius |
| Minerals | Built-in JSON, each row cited to DGM / IBM / GSI | none | high if sourced, dangerous if not | optional local GSI Bhukosh file |
| Groundwater | GSDA telemetry via NWDP, India-WRIS | none, may need Indian IP | low | return `no_data` with reason |
| Crops, mandi | data.gov.in resources | free key | medium (demo key capped at 10 records per request) | return `skipped: key missing` |
| Forest / LULC overlay | Bhuvan WMS | none | medium (slow, layer names may change) | overlay hidden, profile unaffected |
| Soil | SoilGrids REST v2.0 | none | low (beta, no uptime guarantee, 5 calls per minute fair use) | static district soil table, then `no_data` |
| IMD warnings | IMD APIs | IP whitelist, organisational request | gated | skipped by default |

**Known facts to design around:** IMD APIs require your public IP to be whitelisted, so there is no simple `IMD_API_KEY`. SoilGrids REST is beta with a 5 calls per minute fair-use limit. Bhuvan layer names follow a pattern like `lulc:XX_LULC50K_YYZZ`, but read GetCapabilities at runtime rather than hardcoding the Maharashtra names.

---

## 3. Structural plan

### 3.1 Repository layout

```
maharashtra-geo-mcp/
├── pyproject.toml
├── README.md
├── LICENSE
├── .env.example
├── .github/workflows/ci.yml
├── src/maharashtra_geo_mcp/
│   ├── __init__.py
│   ├── __main__.py            # CLI: --test, --map, --probe
│   ├── server.py              # FastMCP app, tool registration only (thin)
│   ├── config.py              # env vars, timeouts, TTLs, mirrors
│   ├── models.py              # pydantic: LayerResult, Provenance, Place, Profile
│   ├── cache.py               # TTLCache + SQLite, get_or_fetch()
│   ├── http.py                # shared AsyncClient, retry policy, User-Agent
│   ├── geo.py                 # haversine, bbox, ring, 5-point stencil
│   ├── catalog.py             # registry of ministry APIs, WMS layers, portals
│   ├── profile.py             # runs all layers concurrently, merges results
│   ├── map_builder.py         # Leaflet HTML + GeoJSON export
│   ├── clients/
│   │   ├── nominatim.py       # geocoding
│   │   ├── open_meteo.py      # elevation, AQI, wind, soil moisture
│   │   ├── nasa_power.py      # rainfall and wind climatology
│   │   ├── overpass.py        # infra, forest, water in one query
│   │   ├── bhuvan.py          # WMS capabilities and overlay URLs
│   │   ├── water_gsda.py      # GSDA / NWDP / India-WRIS
│   │   ├── data_gov.py        # crops, mandi, optional CPCB
│   │   ├── soilgrids.py       # soil with cache and fallback
│   │   └── imd.py             # optional, whitelist only
│   ├── layers/                # one module per layer: fetch + normalise
│   │   ├── aqi.py  wind.py  rainfall.py  groundwater.py  minerals.py
│   │   └── infra.py  forest.py  soil.py  surface_water.py  crops.py
│   ├── data/
│   │   ├── mh_minerals.json   # every row has a source citation
│   │   ├── mh_districts.json  # 36 districts, centroids, bboxes
│   │   └── mh_soil_by_district.json   # static soil fallback
│   └── static/leaflet/        # vendored leaflet.js and leaflet.css
└── tests/
    ├── conftest.py
    ├── fixtures/              # recorded real responses, per provider
    ├── test_clients_*.py
    ├── test_layers_*.py
    ├── test_profile.py
    ├── test_map_builder.py
    └── test_regions.py        # Waksai, Chandrapur, Ratnagiri
```

**Layering rule:** `server.py` calls `profile.py` and `layers/*`. Layers call `clients/*`. Clients only do I/O and return raw parsed data. Layers normalise into `LayerResult`. Nothing in `clients/` knows about MCP.

### 3.2 Core data contract

Every layer returns the same envelope. This is what makes the output trustworthy.

```json
{
  "layer": "aqi",
  "status": "ok",
  "summary": "PM2.5 38 µg/m³ (moderate), modeled",
  "value": { "pm2_5": 38, "pm10": 61, "no2": 14, "o3": 52 },
  "provenance": {
    "source": "Open-Meteo Air Quality (CAMS)",
    "url": "https://air-quality-api.open-meteo.com/",
    "kind": "modeled",
    "retrieved_at": "2026-12-13T09:10:00Z",
    "as_of": "2026-12-13T09:00:00Z",
    "license": "per provider terms",
    "confidence": "medium"
  },
  "warnings": ["No CPCB station within 25 km; value is modeled, not measured"]
}
```

`status` is one of `ok`, `partial`, `no_data`, `skipped`, `error`. `kind` is one of `measured`, `modeled`, `climatology`, `mapped`, `cited`, `inferred`.

### 3.3 Request flow

```
Client (Claude / Cursor)
   │  get_maharashtra_area_profile("Waksai, Maharashtra")
   ▼
server.py ── resolve place ──► clients/nominatim ──► cache
   │                                   (ambiguous? return candidates)
   ▼
profile.py ── asyncio.gather(return_exceptions=True) ──┐
   │                                                   │
   ├─ layers/aqi ──► clients/open_meteo ──► cache      │
   ├─ layers/wind, rainfall, infra, forest, ...        │  per-provider timeout
   └─ layers/groundwater ──► clients/water_gsda        │  Overpass semaphore
                                                       ▼
                         merge LayerResults ──► compact Profile JSON
```

### 3.4 Resilience rules

- Per-provider timeouts: 8 s for Open-Meteo and NASA POWER, 25 s for Overpass, 12 s for government endpoints.
- **Total budget under 30 s** for the profile tool. Some MCP clients give up near 60 s, so return partial results instead of waiting.
- One shared Overpass query per profile, guarded by a semaphore, with mirror rotation on 429 or 504.
- Cache TTLs: 24 h climate, 30 days soil and terrain, 1 h live AQI, wind and Overpass, 7 days geocoding. Serve stale data with a warning if the live call fails.
- Nominatim: 1 request per second, descriptive User-Agent, cache aggressively.
- Never write to stdout. Log to stderr.

### 3.5 MCP tool surface

| Tool | Purpose | Phase |
|---|---|---|
| `geocode_maharashtra_area` | Place or PIN to candidates with lat, lon, district | 1 |
| `get_mh_terrain` | Elevation, slope, aspect from 5 points | 1 |
| `get_mh_aqi` | Air quality | 1 |
| `get_mh_wind` | Live wind plus climatology | 1 |
| `get_mh_rainfall` | Monthly normals, monsoon share | 1 |
| `get_mh_infra` | Highways, rail, hospitals, substations, MIDC | 1 |
| `get_mh_forest` | Forests, sanctuaries, protected areas | 1 |
| `get_mh_surface_water` | Rivers, dams, lakes, canals | 1 |
| `get_mh_minerals` | District mineral belt, cited | 1 |
| `get_maharashtra_area_profile` | All Phase 1 layers, one compact JSON | 1 |
| `generate_maharashtra_map` | Writes HTML, returns path and stats | 2 |
| `get_mh_crops` | Production, mandi prices, suitability | 3 |
| `get_mh_groundwater` | Nearest station telemetry | 3 |
| `query_data_gov_in`, `list_gov_ministry_datasets`, `load_local_geojson_layer` | Discovery and drop-ins | 3 |
| `get_mh_soil` | Texture, pH, organic carbon, inferred class | 4 |

All tools take `place_or_coords` plus optional `radius_km` (default 2) and `detail` (default false).

---

## 4. Phase-wise build plan

Time estimates assume part-time work around coursework. Treat them as ranges, not promises.

### Phase 0 — Verify and scaffold (2–3 days)

**Goal:** stop building on assumptions.

- Create the repo with `uv`, `pyproject.toml`, ruff, pyright, pytest, CI.
- Write a `--probe` CLI that calls every provider once and prints status, latency and a sample.
- Confirm, with real calls: Nominatim for Waksai, Chandrapur, Ratnagiri; Open-Meteo elevation, air quality, forecast; NASA POWER monthly normals; Overpass on two mirrors; Bhuvan GetCapabilities for the actual Maharashtra layer names; SoilGrids current availability; whether the CPCB AQI resource on data.gov.in actually exposes an API; NWDP reachability from your IP.
- Record real responses into `tests/fixtures/`.
- Check each provider's terms (Open-Meteo free-tier conditions, OSM ODbL attribution, SoilGrids CC BY, NASA POWER, IMD attribution) and note them in `catalog.py`.

**Exit criteria:** a table of "works / flaky / gated" per provider, backed by saved fixtures. Anything flaky or gated is moved out of Phase 1.

### Phase 1 — Spine and zero-key layers (week 1–2)

**Goal:** a working MCP that answers well with no keys.

- `models.py`, `config.py`, `http.py`, `cache.py`, `geo.py`.
- Geocoding with ambiguity handling (return candidates, never guess silently) and a Maharashtra viewbox.
- Layers: terrain, AQI, wind, rainfall, infra, forest, surface water, minerals.
- Minerals dataset: source every row from DGM, IBM or GSI and store the citation in the JSON. A row with no citation does not ship.
- `profile.py` with `asyncio.gather(return_exceptions=True)` and the 30 s budget.
- `server.py` registering the Phase 1 tools; CLI `--test "Waksai, Maharashtra"`.
- Tests: respx-mocked clients, layer normalisation, failure paths (timeout, 429, empty result, malformed JSON).

**Exit criteria:** `--test` succeeds on all three regions with no env vars; killing the network for one provider degrades only that layer; all tool outputs under roughly 4 KB by default.

### Phase 2 — Map and export (week 3)

**Goal:** a good-looking, honest map. Only start once Phase 1 is solid.

- `map_builder.py`: one self-contained HTML file, vendored Leaflet, data embedded as GeoJSON.
- Basemaps: OSM, Esri Satellite, OpenTopoMap, CartoDB Light. Admin bounding box, radius ring, 5-point terrain stencil, colour-coded pins from Phase 1 layers, click-to-inspect, Export GeoJSON.
- Sidebar tabs: Layers, Profile (with provenance chips), Gov APIs (from `catalog.py`).
- Required footer attribution for every source used.
- `generate_maharashtra_map` tool and `--map` CLI flag.

**Exit criteria:** HTML opens offline apart from tiles; GeoJSON loads in QGIS; empty layers display as "no data", not as missing.

### Phase 3 — Keyed and best-effort layers (week 4)

**Goal:** add what needs a key, an Indian IP, or tolerates being slow.

- `data_gov.py` with the free key from `DATA_GOV_IN_API_KEY`; crops, mandi prices; clear `skipped: key missing` status.
- Bhuvan WMS: read GetCapabilities at startup (cached), expose overlay URLs, add the opacity-slider overlay to the map. Image only, no point queries.
- Groundwater: nearest GSDA or WRIS station; `no_data` with a reason when unreachable. Never fabricate a "nearest" value from far away; state the distance.
- Crop suitability: simple, documented rules from rainfall, elevation and soil, labelled `inferred`.
- `load_local_geojson_layer` for GSI Bhukosh and NDAP drop-ins; `list_gov_ministry_datasets` and `query_data_gov_in`.

**Exit criteria:** with no keys the server still works and says exactly what is skipped; with a key, crops return real rows.

### Phase 4 — Fragile and gated (week 5)

**Goal:** add the layers most likely to break, behind safeguards.

- SoilGrids: aggressive caching (soil barely changes), request spacing under the 5 calls per minute limit, static district-level fallback table, `inferred` soil-class mapping with a low-confidence flag. Texture does not map cleanly to Regur or lateritic classes, so say so in the output.
- IMD: optional module that activates only if the user's IP is whitelisted and configured; district rainfall and warnings.
- Optional: CPCB measured AQI where a confirmed API and a nearby station exist.

**Exit criteria:** SoilGrids being down never delays or breaks the profile; the output states which tier of data it used.

### Phase 5 — Hardening and release (week 6)

- Region test suite for Waksai (Western Ghats), Chandrapur (Vidarbha, coal and forest), Ratnagiri (Konkan, laterite and coast), asserting structure and status, not exact numbers.
- README: install with `uvx`, ready-to-paste Claude Desktop and Cursor configs, a table of what works without keys, known limitations, attribution list.
- Packaging to PyPI, version 0.1.0, GitHub release, demo GIF or recording.
- Security pass: no secrets in logs, input sanitisation for output paths in `generate_maharashtra_map`, refuse paths outside a configured output directory.

**Exit criteria:** a stranger can install and get a profile in under five minutes.

---

## 5. Testing strategy

- **Unit:** clients against recorded fixtures via `respx`; layers against normalisation edge cases.
- **Failure injection:** every provider tested for timeout, 429, 500, empty body, schema drift.
- **Contract:** every tool output validates against its pydantic model and stays under the size budget.
- **Live smoke (manual or nightly):** `--probe` against real endpoints, never in normal CI.
- **Golden regions:** the three test places, asserting structure, provenance presence, and that `no_data` layers explain why.
- **LLM evaluation:** ten natural-language questions ("is this area flood-prone", "what mineral belt is this in") run through Claude with the MCP; check it cites provenance and does not overclaim.

---

## 6. Configuration

```
# .env.example — everything optional
DATA_GOV_IN_API_KEY=
OVERPASS_URLS=https://overpass-api.de/api/interpreter,https://overpass.kumi.systems/api/interpreter
MH_GEO_CACHE_DIR=~/.cache/maharashtra-geo-mcp
MH_GEO_OUTPUT_DIR=~/maharashtra-geo-maps
MH_GEO_USER_AGENT=maharashtra-geo-mcp/0.1 (contact: you@example.com)
IMD_ENABLED=false
```

### MCP client configs (for the README)

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "maharashtra-geo": {
      "command": "uvx",
      "args": ["maharashtra-geo-mcp"],
      "env": { "DATA_GOV_IN_API_KEY": "" }
    }
  }
}
```

Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "maharashtra-geo": {
      "command": "uvx",
      "args": ["maharashtra-geo-mcp"]
    }
  }
}
```

---

## 7. Risk register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| LLM-written code calls endpoints that do not exist | High | High | Phase 0 probing and recorded fixtures before any layer is written |
| "Verified" minerals data is actually unverified | High | High | Per-row citations; no citation, no row |
| SoilGrids REST down or rate-limited | High | Medium | Cache, spacing, static fallback, Phase 4 only |
| Overpass 429 or timeout | High | Medium | One combined query, semaphore, mirrors, stale cache |
| IMD and WRIS inaccessible to most users | High | Low | Optional and off by default |
| CPCB stations are urban; rural AQI is modeled | Certain | Medium | Always label `modeled`; say how far the nearest station is |
| Profile output bloats the LLM context | Medium | Medium | Compact default, `detail` flag, size tests |
| Nominatim misses small villages or returns the wrong one | Medium | Medium | Return candidates, support raw `lat,lon`, PIN fallback |
| Provider terms change or forbid use | Low | High | Record terms in `catalog.py`, attribute in output and map |
| Scope creep into a full GIS platform | High | High | Phases gated by exit criteria; map stays Phase 2 |

---

## 8. Definition of done for v0.1

- Phase 1 and Phase 2 complete; Phase 3 layers present but optional.
- Works with zero configuration on all three test regions.
- Every value in every output has provenance and a `kind`.
- Failures degrade one layer, never the whole call.
- README with install, configs, a keyless-capability table, limitations and attribution.
- No private land or personal data anywhere.

## 9. Immediate next steps

1. Create the repo and the `--probe` command.
2. Run the probe from your own network and save fixtures.
3. Decide, from the probe results, the final Phase 1 layer list.
4. Source the minerals JSON from DGM, IBM or GSI with citations.
5. Build the envelope models and the cache, then the first layer (terrain), end to end through a tool.
