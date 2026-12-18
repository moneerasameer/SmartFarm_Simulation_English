# Smart Farm 3D — Autonomous Intelligence Layer

This document describes the crop-intelligence layer added on top of the
verified 30 %/40 % irrigation law: crop health monitoring, harvest readiness
prediction, weather intelligence, a rule-based decision engine, smart alerts
and the digital-twin visualisation of all four. It is written so the same
honesty standard as the rest of the dashboard applies: every number is traced
to a recorded value, a crop-science reference range, or a clearly labelled
synthetic/simulated input — never presented as a physical measurement it is
not.

---

## 1. Why a separate layer

The irrigation law in `js/logic/irrigation.js` is the **verified baseline**:
it reproduces the recorded `Pump` column of the dataset with 100 % agreement
and matches the MATLAB/VHDL/SystemC models. It must never be replaced by a
heuristic. The autonomous intelligence layer therefore sits **on top of it**,
not instead of it:

```
                 ┌────────────────────────────────────────────┐
 telemetry frame │  verified law (irrigation.js)                │──► baseline decision
      ──────────►│  100 % agreement with the recorded dataset   │       │
                 └────────────────────────────────────────────┘       │
                                                                       ▼
                 ┌────────────────────────────────────────────────────────┐
                 │ DecisionEngine (js/intel/engine.js)                      │
                 │  advisory   – explains only, never changes the pump      │
                 │  supervised – may only make the baseline SAFER (never ON)│
                 │  autonomous – per-field crop-specific control            │
                 └────────────────────────────────────────────────────────┘
                     ▲                 ▲                  ▲
                     │                 │                  │
              crop health      harvest prediction     weather risk
           (health.js)            (harvest.js)         (weather.js)
                     │                 │                  │
                     └─────────── crop knowledge base ─────┘
                                  (crops.js)
```

A lost or invalid frame keeps the verified controller's own behaviour (hold,
or fail-safe OFF after the watchdog) in **every** engine mode — the
intelligence layer never overrides the data-safety rule.

---

## 2. Module map

| Module | Responsibility |
|---|---|
| `js/intel/crops.js` | Crop reference ranges (soil, temperature, humidity, growth duration, maturity indicator) for 6 crops; growth-stage calendar; default field set-up. Explicitly a **textbook reference**, not a calibrated model. |
| `js/intel/harvest.js` | Harvest readiness. Never concludes "ready" from soil moisture or air temperature alone — it requires a crop-specific maturity indicator (manual entry or image analysis) or, failing that, reports a low-confidence calendar estimate labelled *"likely — inspect"*. |
| `js/intel/health.js` | Crop health status (Healthy / Needs Attention / Critical / Ready for Harvest) from soil band, temperature/humidity stress and harvest state. |
| `js/intel/weather.js` | Weather risk (dryness, excess moisture, heavy rain, heat, waterlogging, humidity/disease). Recorded telemetry, a live Open-Meteo forecast and a simulated scenario are kept in separate fields and never merged. |
| `js/intel/engine.js` | `DecisionEngine` — the three modes above, plus a full rule trace (`R1`…`R6`, which fired, with what values) for every evaluation. |
| `js/intel/vision.js` | Optional colour-heuristic (HSV segmentation) estimate of fruit/husk colour from a photo. Explicitly a heuristic, not a trained model; always asks for field confirmation. |
| `js/intel/farm-intel.js` | `FarmIntelligence` orchestrator (per-field state, one `step()` per telemetry frame) and `NotificationCenter` (smart alerts). Pure logic, no DOM. |
| `js/ui/farm-intel-view.js` | Renders the **Farm AI** tab (field cards, decision explanation + rule trace, weather panel) and the **Notifications** tab. |
| `js/scene/world.js` (`setFarmIntel`/`selectField`/`pickField`/`updateFarmIntel`) | Digital-twin visuals: per-field soil-bed colour, crop maturity tint, status beacon, flood overlay, rain/heat particle effects, click-to-select. |

---

## 3. Crop health monitoring

`assessCropHealth()` combines, for each field independently:

* **soil band** — below the crop's dry threshold, above its wet threshold, or
  within range;
* **environmental stress** — air temperature outside `[coldStress, heatStress]`
  or humidity outside the crop's optimal band;
* **harvest state** — a field with harvest readiness ≥ 100 % is reported as
  *Ready for Harvest* regardless of soil/temperature, since by that point the
  recommendation is to harvest, not irrigate.

Status is one of **Healthy / Needs Attention / Critical / Ready for Harvest**,
each with the specific stress reasons listed (e.g. *"soil 18.4 % is below the
tomato dry threshold (30 %)"*), never just a number.

---

## 4. Harvest readiness (and its explicit limit)

**Soil moisture and air temperature alone cannot tell a crop is ripe.** The
module enforces this:

1. If a crop-specific **maturity indicator** has been recorded — manually
   (e.g. "72 % of fruit at red-ripe colour") or from a photo via the vision
   heuristic — and it meets the crop's threshold, the field is marked
   **Ready for Harvest** with **high confidence** and the indicator is cited.
2. If an indicator has been recorded but has not yet met the threshold, the
   dashboard reports **% of the way there** with **medium confidence**.
3. If no indicator has been recorded, the field falls back to the planting
   calendar (`growthDays` for the crop) and reports **low confidence** —
   *"likely ready — inspect"* or *"overdue — inspect"* — explicitly asking for
   human/visual confirmation rather than claiming certainty.

No code path in this module ever derives "ready for harvest" from soil
moisture or temperature by themselves.

---

## 5. Weather intelligence

Three sources are kept separate and separately tagged:

| Source | Tag | Meaning |
|---|---|---|
| Recorded telemetry | `SIMULATED` / `MEASURED` | the dataset's own temperature/humidity/rain column, same honesty rule as the rest of the dashboard |
| Live forecast | `FORECAST (API)` | a real call to the free Open-Meteo API (no key required) for the entered latitude/longitude |
| Scenario | `SIMULATED FORECAST` | a hand-picked scenario (heavy rain / heat wave / dry spell / mild) for reproducible classroom demonstration when no network forecast is available |

`evaluateWeather()` raises a risk (dryness, excess moisture, heavy rain, heat,
waterlogging, high humidity) per field or globally, each carrying its own
source tag so a viewer can never mistake a simulated scenario for a sensor
reading or a real forecast for a recorded measurement.

---

## 6. Decision engine

`DecisionEngine.evaluate()` runs six rules every frame and records which
fired:

| Rule | Checks |
|---|---|
| R1 | Telemetry fresh & valid (data-safety gate; always the verified controller's own behaviour) |
| R2 | Soil already above the crop's wet threshold |
| R3 | Heavy rain (recorded or forecast) **and** soil already wet enough |
| R4 | Heat stress (air temperature above the crop's heat limit) |
| R5 | Soil below the crop's dry threshold (raised during heat stress in autonomous mode) |
| R6 | Crop maturity criteria met |

All thresholds (`dry`, `wet`, heat limit) come from the field's own crop
configuration — **configurable per field**, not a single global pair.

* **Advisory** — the verified law drives the pump; the engine only explains
  and recommends.
* **Supervised** (default) — the verified law drives the pump; the engine may
  only make it **safer**: suspend irrigation on heavy rain + wet-enough soil,
  or on waterlogging. It can never force the pump ON.
* **Autonomous** — each field's own crop-specific threshold drives its own
  valve; the pump runs while at least one valve is open. The same safety
  rules (rain suspension, waterlogging, fail-safe on lost data) still apply.

Every decision carries a plain-language headline, a reasoned explanation, and
the full rule trace — so the **Farm AI** tab shows not just *what* the system
decided but *why*.

---

## 7. Smart alerts

`NotificationCenter` raises/resolves notifications (key-based, so repeats
update a counter instead of flooding the list) for: harvest-ready fields,
critically dry soil, each weather risk, a safety-overridden irrigation
suspension, and an "optimal conditions" acknowledgement. They appear in the
**Notifications** tab (separate from the **Alerts** tab, which reports
low-level telemetry/link issues) and as toasts.

---

## 8. Digital twin integration

`setFarmIntel()` applies one snapshot to the 3D scene: soil-bed colour shows
moisture relative to the field's own crop range, crop head colour tints
toward a ripe colour as harvest readiness increases, a status beacon
(healthy/attention/critical/ready) pulses above each field, a translucent
flood overlay appears if a field is waterlogged, and drip-line emission
brightens while a field is irrigating. Rain and heat-haze particle systems
reflect the weather layer. Clicking a field bed in the 3D view (or its card in
the **Farm AI** tab) selects it in both places and shows its own crop
information and recommendations — never another field's.

---

## 9. Testing

`tests/intel-test.html` runs 34 assertions covering: crop health classification
in every status, harvest prediction with and without an indicator, each
weather risk, all three engine modes, the fail-safe watchdog preserved in
every mode, and — the load-bearing regression check — that in **supervised**
mode with no active rain scenario the engine's pump output matches the
verified law on **all 120 recorded frames**, exactly as before this layer was
added. `js/ui/diagnostics.js` adds four runtime self-checks (field
configuration, per-field health/harvest evaluation, rule-trace production,
notification wiring) to the System tab's existing suite.

---

## 10. Honesty notes

* The crop reference ranges in `crops.js` are standard agronomic textbook
  figures, not values calibrated against this project's hardware.
* The vision-based ripeness estimate is a colour heuristic (HSV segmentation),
  not a trained computer-vision model; lighting and framing change the
  result, which is why it is always labelled `IMAGE ANALYSIS` with a
  confidence level and the dashboard still asks for field confirmation.
* No weather value is ever presented as a sensor reading when it came from a
  forecast API call or a simulated scenario, and vice versa.
* The autonomous engine never claims harvest readiness from soil moisture or
  temperature alone (see section 4).
* In Advisory and Supervised mode the verified law's pump output is
  unchanged by this layer except for the explicit safety overrides listed in
  section 6; Autonomous mode is an independent, opt-in control path and is
  not the dashboard's default.
