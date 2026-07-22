# AirAction AI

**Urban Air Quality Intelligence & Intervention Platform for Indian cities.**

> *"Predict pollution, identify probable causes and deploy the right intervention before citizens are exposed."*

Most air-quality systems stop at showing you the current AQI. AirAction AI is a
**decision-intelligence layer**: it connects sensor and satellite evidence to a
ranked source attribution, a ward-level forecast, a population-exposure
estimate, an inspector deployment plan, multilingual citizen advisories, and an
estimate of what the intervention actually buys — with an auditable chain of
evidence at every step.

---

## Run it

```bash
# Open index.html in any modern browser. That's it.
```

There is **no build step, no server, no npm install and no network access
required.** Double-click `index.html`, or:

```bash
# Windows
start index.html
# macOS
open index.html
# Linux
xdg-open index.html
```

The boot screen is not decorative — the gradient-boosted forecasting model is
genuinely trained in your browser at startup (~0.5 s on 11,200 rows), and the
metrics you see on the Model Performance page come from that training run.

> If you prefer to serve it over HTTP (identical behaviour):
> `python -m http.server 8000` then visit `http://localhost:8000`.

### Requirements

A current version of Chrome, Edge, Firefox or Safari. Nothing else. The map is
drawn as inline SVG rather than using a tile server, so the whole application
works fully offline.

---

## The three-minute demo

Click **▶ Evening Pollution Surge** in the header. Ten narrated steps drive the
real interface — the panel narrates while the actual command centre responds
behind it. Use `→` / `←` or the buttons to move; `Esc` exits.

See [`DEMO_SCRIPT.md`](DEMO_SCRIPT.md) for the presenter's script with timings.

---

## What is actually here

| Module | Where | What it does |
|---|---|---|
| Live city intelligence map | Command Centre | 16 wards, 13 toggleable layers, AQI choropleth, wind field, plume raster, inspector routes, time slider (now / +6 / +12 / +24 / +48 / +72 h) |
| Source attribution | Attribution & Dispersion | Ranked shares with confidence, decomposed confidence score, full evidence trail per source |
| Dispersion modelling | Attribution & Dispersion | Gaussian plume, Briggs urban coefficients, "Explain this model" assumptions panel, 8 scenarios |
| Ward forecasting | Forecast | Histogram GBM to +72 h, 80% intervals, peak time, category, driver ablation |
| Multi-agent system | Agents | 8 agents, evidence cards, coordinator conflict resolution, human approval gate |
| Enforcement intelligence | Mission Control | Weighted hotspot ranking, inspector matching, routes, ETAs, evidence checklists, approve → dispatch → resolve |
| Intervention optimiser | Intervention Optimiser | Ranked actions vs "do nothing", cost per person protected, before/after simulation |
| Citizen communication | Citizen Advisories | 3 languages × 6 audiences × 5 channels, enforced grounding contract |
| Model performance | Model Performance | MAE, RMSE, improvement over persistence, event precision/recall, false-alert rate, and 6 operational metrics |
| Explainability & audit | Audit & Data | Hash-chained audit log, adapter provenance table, sensor health, trust controls |
| Architecture | Architecture | Layered system diagram, data/AI pipeline diagram, implemented/simulated/future matrix, business impact |

---

## How the numbers are produced

**No LLM computes any measurement, forecast or attribution.** That is a hard
architectural boundary, not a convention.

### Forecasting — `js/models.js`

A **histogram gradient-boosting machine written from scratch** (LightGBM-style:
32-bin quantile pre-binning, exact split scan over histograms, depth-limited
trees, shrinkage). 130 rounds, depth 4, 26 engineered features per ward-hour.

Evaluated on a **chronological 75/25 split** — every test row is strictly later
than every training row, so there is no look-ahead leakage. Compared against a
persistence baseline (tomorrow = now), the standard honest benchmark.

Typical run:

| Metric | Model | Persistence baseline |
|---|---|---|
| MAE | ~6 µg/m³ | ~29 µg/m³ |
| RMSE | ~10 µg/m³ | ~44 µg/m³ |
| High-pollution event recall | ~0.91 | — |
| Event precision | ~0.87 | — |
| False-alert rate | ~0.03 | — |

Prediction intervals are **empirical residual quantiles from the held-out
window**, not an assumed distribution.

### Source attribution

Evidence-weighted apportionment across five categories. Evidence lines include:

- **Chemical tracers** — NO₂:PM2.5 ratio (fresh combustion vs dust),
  PM10:PM2.5 coarse fraction (mechanical dust), SO₂ above urban baseline
- **Wind transport** — upwind industrial estates weighted by a directional
  transport kernel derived from the current wind field
- **Registries** — active BBMP construction permits, whether dust control was
  declared, KSPCB consent records, corridor AADT and congestion
- **Satellite** — Sentinel-5P NO₂ column (QA-filtered), MODIS AOD₅₅₀,
  MODIS/VIIRS thermal anomalies
- **Citizen reports** — waste-burning complaints, weighted by recency and
  whether they were field-verified

Confidence is **decomposed into five visible components** (sensor coverage and
health, evidence breadth, cross-feed corroboration, source separation, wind
steadiness) so an operator can see exactly why a number is or is not
trustworthy.

### Dispersion

Steady-state Gaussian plume with **Briggs urban σy/σz coefficients** and
Pasquill–Gifford stability classing derived from wind speed and insolation.
Includes ground reflection and switches to the uniform-slab limit once σz
approaches the mixing height. Every assumption — including the ones that make
it *wrong* (no plume rise, no chemistry, flat terrain, unreliable below 1 m/s
wind) — is listed in the "Explain this model" panel.

### Counterfactuals

Scenarios and intervention impact use a **ward box model** that shares its
baseline with the observation generator, so a before/after difference reflects
only the change you selected rather than re-rolled noise.

---

## The grounding contract

The requirement "the LLM must not invent environmental measurements" is
enforced **mechanically**, not by prompt instruction:

1. Models produce a **closed fact sheet** — a fixed set of named slots, each
   with a provenance string.
2. The language layer receives only that sheet and may only reformulate it.
3. `Comms.validateGrounding()` scans every rendered message and **every numeric
   token must trace back to a slot value**. Numerals that are fixed literals in
   the precaution templates ("N95", "SWM Rules 2016") are declared in an
   explicit, auditable allow-list rather than silently skipped.
4. A message that fails is **blocked, not published** — the UI shows it as
   blocked.

You can see this working: the self-test feeds the validator a tampered message
("AQI will reach 999") and asserts it is rejected.

In production, step 2 is an LLM call with structured output at temperature 0.
In this prototype it is a deterministic renderer so the demo runs offline — the
contract and the validation gate are identical either way.

---

## Verify it yourself

Two test suites, both runnable:

```bash
node selftest.js     # 80 assertions — no dependencies
```

Covers CPCB AQI breakpoint maths against known category ceilings, data
integrity, forecast skill vs baseline, attribution share error against the
simulator's known ground truth (~6 pp mean absolute error), plume physics
(upwind receptors get zero, concentration decays downwind), scenario
directionality, the enforcement approval gate, agent execution, and the
grounding validator's accept **and reject** paths.

```bash
npm install jsdom --no-save
node uitest.js       # 77 assertions — drives the real UI headlessly
```

Boots the actual page, renders all ten views, clicks wards, moves the time
slider, toggles layers, runs the agent pipeline, walks the approval workflow,
switches language/audience/channel, executes all ten demo steps, and checks
accessibility basics. Any runtime error anywhere fails the run.

*(`node_modules/` is only needed for `uitest.js`. The application itself has
zero dependencies.)*

---

## Project layout

```
index.html          Application shell and view containers
css/styles.css      Command-centre theme, responsive + accessible
js/core.js          Deterministic RNG, CPCB AQI maths, geo + formatting
js/data.js          Seeded city data + 11 replaceable source adapters
js/models.js        GBM, forecasting, attribution, dispersion, box model,
                    exposure, enforcement ranking, intervention optimiser
js/comms.js         Fact sheet, multilingual templates, grounding validator
js/agents.js        8-agent orchestration + hash-chained audit log
js/ui.js            SVG map renderer, chart primitives, DOM helpers
js/app.js           View controllers, interactions, demo scenario
selftest.js         Headless model tests (no dependencies)
uitest.js           Headless UI tests (needs jsdom)
DEMO_SCRIPT.md      Presenter's script
```

Load order matters — each layer builds on the one above it, and the service
boundaries in the architecture diagram map directly onto these files.

---

## Replacing simulated data with live feeds

Every feed sits behind an adapter with a declared production replacement.
Open **Audit & Data → Data source adapters** to see the full table. To go live,
replace an adapter's `fetch()` with an HTTP client — nothing above the adapter
boundary changes.

| Adapter | Production replacement |
|---|---|
| `cpcb` | CPCB CCR REST API + station master list |
| `iot` | MQTT/Kafka consumer → TimescaleDB hypertable |
| `s5p` | openEO / Sentinel Hub statistical API |
| `modis` | NASA FIRMS area API + LAADS DAAC |
| `weather` | Open-Meteo / IMD AWS ingest |
| `traffic` | HERE/TomTom flow API or ITMS feed |
| `permits` | BBMP e-Khata / BPAS export |
| `industry` | KSPCB XGN consent export |
| `osm` | Overpass API → PostGIS |
| `census` | WorldPop 100 m raster zonal stats |
| `complaints` | Sahaaya API + moderated social ingest |

---

## Honest limitations

These are stated in the interface too, on the Model Performance and
Architecture pages — not buried here.

- **All data is simulated.** Every feed is a seeded generator. The interface
  labels this everywhere, including a permanent `SIMULATED DATA` chip in the
  header.
- **Weather at the target hour is treated as perfectly known.** This is the
  single biggest optimism in the evaluation: it keeps long-horizon skill high
  and prediction intervals flat. With real NWP error the +48 h and +72 h bands
  would be materially wider and the headline improvement over persistence would
  shrink.
- **Attribution accuracy is measured against the simulator**, which is not
  reality. It demonstrates internal consistency, not real-world accuracy.
- **Population figures are ward totals**, not plume-intersected counts.
  Sub-ward disaggregation needs a 100 m WorldPop raster.
- **Inspector routing is straight-line** with waypoints, not a road-network
  solve. Assignment is greedy, not a capacitated VRP.
- **Intervention effectiveness ranges** are planning figures from dust and
  traffic control literature, deliberately shown as ranges rather than point
  estimates. The prototype does not yet measure realised outcomes.
- **Ward boundaries** are a jittered regular grid standing in for real BBMP
  ward polygons.

---

## Trust and safety posture

- Confidence or an interval on **every** estimate — no bare point claims
- Data-class markers distinguish **observation / forecast / simulation /
  decision** so they are never silently mixed
- Feed freshness shown in the header rail, feed table and tooltips
- Unreliable sensors are **down-weighted, never silently dropped** — the Audit
  view shows exactly what the system chose to ignore and why
- Append-only, hash-chained audit log for every agent run, approval and dispatch
- **Human approval is required before any dispatch.** The system proposes; an
  authorised officer decides. This is enforced in the state machine, not just
  the copy.
- Attribution names **source categories and registry entries** — it never
  asserts culpability against a named operator, and every mission card repeats
  that field verification is required
- Model assumptions and limitations are surfaced in-product

---

## Licence & attribution

Prototype built for demonstration. AQI mathematics follow the CPCB *National
Air Quality Index* (2014) technical report. Dispersion coefficients follow
Briggs (1973) urban parameterisation. Ward names are real Bengaluru localities;
all measurements, permits, consent records, complaints, inspectors and
violations are **synthetic**.
