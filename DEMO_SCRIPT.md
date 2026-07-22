# AirAction AI — presenter's demo script

**Total running time: 3 minutes.** Ten steps, one click to start.

Open `index.html`, wait for the boot screen to finish training the model
(~2 seconds), then click **▶ Evening Pollution Surge** in the header.

Navigate with `→` / `←` or the **Next** / **Back** buttons. `Esc` exits.
The narration panel sits bottom-right and never blocks the interface — the
point is that the audience watches the *real* command centre respond behind it.

---

## Before you start (15 s)

> "Most air-quality platforms show you a number. The question a municipal
> commissioner actually has is not *what is the AQI* — it's *who do I send
> where, and will it help?* That's what this answers."

Point at the header: the permanent **SIMULATED DATA** chip. Say it out loud —
being upfront about it buys credibility for everything that follows.

Optionally point at the boot screen line: *"the forecasting model trained in
your browser just now — that MAE is from this run, not a slide."*

---

## Step 1 — Sensor and satellite signals show pollution rising (15 s)

**Screen:** Command Centre, observed conditions.

> "Thirty sensors — six CAAQMS reference stations and twenty-four low-cost IoT
> nodes. PM2.5 has climbed sharply over three hours while the boundary layer
> collapses after sunset. Notice the system has already flagged nodes it does
> not trust — drift, dropout, stuck readings. It down-weights them; it does not
> silently delete them."

**Point at:** the left rail feed status with per-adapter freshness, and the
ward alert list.

---

## Step 2 — Severe AQI predicted within six hours (20 s)

**Screen:** map switches to the forecast horizon.

> "The gradient-boosted model puts the worst ward well into Very Poor within
> the hour, and it shows an 80% interval — because a point forecast alone isn't
> an honest basis for sending an inspector."

**Point at:** the ward panel's forecast chart with its shaded uncertainty band,
and the `Forecast` data-class marker.

> "That interval isn't an assumption. It's the empirical residual spread from a
> held-out window the model never trained on."

---

## Step 3 — Attribution points to traffic and construction (25 s)

**Screen:** Attribution & Dispersion.

> "Now the question that matters: *why*. Traffic and construction dust lead,
> with a confidence score — and crucially, an evidence trail."

**Point at three specific evidence lines:**

- *NO₂:PM2.5 ratio* — "nitrogen dioxide is a combustion tracer. A high ratio
  means fresh vehicle exhaust, not dust."
- *PM10:PM2.5 coarse fraction* — "a wide spread is the mechanical-dust
  fingerprint."
- *Permits without declared dust control* — "that's from the BBMP permit
  registry, by permit number."

**Then point at the amber disclaimer:**

> "And this is the important part — it says explicitly this is probabilistic
> intelligence requiring field verification, not legally established
> attribution. The system will never accuse a named business."

Scroll to **Confidence breakdown** if you have a moment: five components, so
the operator can see *why* the number is 84% and not 95%.

---

## Step 4 — The plume drifts toward schools and a hospital (20 s)

**Screen:** returns to the Command Centre with the dispersion plume overlaid.

> "Gaussian plume from the dominant source, under the current wind and mixing
> height. You can see the affected zone crossing into neighbouring wards — and
> the school and hospital markers sitting inside it."

**Point at the "Explain this model" panel** (back on the Attribution tab):

> "Every assumption is listed — including the ones that make it wrong. No plume
> rise, no chemistry, flat terrain, and it tells you plume theory is unreliable
> below one metre per second. That's the difference between a model you can
> defend in a hearing and one you can't."

---

## Step 5 — The multi-agent system calculates health impact (25 s)

**Screen:** Agents. The pipeline runs live.

> "Eight agents, in sequence — and each genuinely consumes the previous one's
> output. Watch them light up."

Let it run. It takes ~5 seconds.

> "Sensor validation, satellite retrieval, attribution, forecasting, health
> exposure, enforcement planning, citizen communication — then a coordinator
> that reconciles them."

**Scroll to the coordinator's conflicts section:**

> "This is my favourite part. The coordinator found that the highest
> *enforcement* priority isn't the highest *health severity* ward — and it
> resolved that explicitly: send the inspector where intervention can change
> the outcome, send advisories where the load isn't locally actionable. It
> shows you the conflict and the reasoning, as evidence cards. Not a hidden
> chain of thought."

---

## Step 6 — Enforcement intelligence prioritises the top hotspot (20 s)

**Screen:** Mission Control.

> "Hotspots ranked on eight weighted criteria — predicted severity, attribution
> confidence, population, schools and hospitals, how long exposure lasts, prior
> violations, inspector proximity, and expected intervention effectiveness."

**Hover a table row:**

> "Hover any row and you get that ward's component scores. The weights are
> printed underneath. Nothing is a black box."

---

## Step 7 — Inspector routes are optimised (15 s)

**Screen:** deployment re-optimises, routes draw on the map.

> "Available inspectors matched to the highest-impact targets — weighting
> travel time, whether they carry the right equipment, and current workload."

**Point at the inspector-minutes saved tile:**

> "And it measures what it saved against unoptimised assignment. That number
> appears on the metrics page as an operational KPI."

---

## Step 8 — The officer approves and dispatches (20 s)

**Screen:** mission transitions pending → approved → dispatched.

> "Nothing has left the building yet. Every mission sits in PENDING."

**Pause here. This is the most important slide for a government buyer.**

> "The system proposes. A human decides. Sending an inspector to a named site
> is itself an enforcement action against an identifiable operator, so it
> requires authorisation — and that's enforced in the state machine, not just
> written in the copy."

**Then flip to Audit & Data:**

> "And the approval is written to a hash-chained log with the officer's
> identity, the target, and the evidence behind it."

---

## Step 9 — Multilingual advisories are generated (20 s)

**Screen:** Citizen Advisories.

> "Eighteen messages — English, Hindi and Kannada, across six audiences: the
> general public, schools, elderly residents, people with respiratory
> conditions, hospitals and outdoor workers. Each renders into five channels
> with real character limits."

**Switch language to Kannada and audience to schools.**

**Then point at the fact sheet table and the ALL GROUNDED badge:**

> "Here's the safety mechanism. The language layer receives only this closed
> fact sheet — twenty-odd slots, each with a provenance line. Then every
> numeric token in every generated message is checked against it. If a message
> contains a number that can't be traced to a verified slot, it's blocked, not
> sent. The model physically cannot invent a measurement."

---

## Step 10 — Before and after: what the intervention buys (20 s)

**Screen:** Intervention Optimiser.

> "Finally — was it worth doing? 'Do nothing' on the left, the recommended
> action on the right. Expected PM2.5 reduction as a range, population
> protected, cost per person, time to implement, confidence, and whether it
> needs statutory approval."

**Point at the before/after simulation:**

> "And because the dispersion model carries pollution between wards, the
> neighbouring wards benefit too — that's counted."

---

## Closing (15 s)

> "So the chain is complete, and every link is visible:
> **sensor and satellite evidence → source attribution → ward forecast →
> health impact → inspector deployment → citizen communication → estimated
> outcome.**
>
> Not a dashboard. A decision-intelligence layer that turns monitoring into
> municipal action — with an evidence trail you can defend."

---

## If you have extra time

| Ask | Go to | Show |
|---|---|---|
| "How accurate is it really?" | Model Performance | MAE vs persistence, event recall, per-horizon table, **and the limitations panel** — lead with the limitations, it lands better |
| "What if conditions change?" | Attribution → Scenario simulation | Run *Low-wind winter inversion* or *Traffic +40%*, watch exposed population move |
| "Is this Bengaluru-specific?" | Architecture | City-to-city scalability — a new city needs ward polygons, a sensor registry and a population grid |
| "What's real vs mocked?" | Architecture | The implemented / simulated / future matrix — being explicit here is a strength, not an apology |
| "Can it use our data?" | Audit & Data | Adapter table with the named production API for each feed |

## Recovery

If anything looks wrong mid-demo, **reload the page**. Everything is seeded
from a fixed constant, so the demo is byte-identical on every run and every
machine. Press `Esc` to leave the demo and drive the interface manually — every
screen works standalone.
