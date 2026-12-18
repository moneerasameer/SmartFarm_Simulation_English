# Farm Intelligence Center: Multi-Farm Extension

**Project:** Smart Farm Monitoring and Automated Irrigation System
**Component:** `python_dashboard/farm_intel/` (logic) and `python_dashboard/pages/1_Farm_Intelligence_Center.py` (dashboard page)
**Tests:** `python_dashboard/tests/test_farm_intel.py`: **46/46 checks PASS**. The existing dashboard suite `run_tests.py` still passes **13/13**.

---

## 1. Purpose

The original Smart Farm system monitors **one simulated farm**. This extension lets the dashboard also take
agricultural data from **other farms**. It can understand that data even when each farm uses a different file
layout, analyse it, compare farms and answer questions about it.

It is added next to the existing system. Nothing is removed or replaced: the Three.js digital twin, the MATLAB
results, the Streamlit dashboard, the VHDL/GHDL and SystemC models, the LoRa simulation, the CSV replay and
the irrigation controller all keep working unchanged.

## 2. What it is, and what it is not

| It is | It is not |
|---|---|
| A software layer that imports, interprets and analyses farm data files | A connection to any farm's hardware |
| Analysis of other farms' data, kept separate from the Smart Farm data | A replacement for `data/sensor_data.csv` |
| A rule-based assistant that answers from the analysed data | A trained ML model or an online language model |
| Explanations built from general crop reference ranges | Agronomic advice calibrated for a specific variety or region |

> External farm data is **not** connected to the Smart Farm sensors, LoRa link, VHDL/SystemC controller or pump.
> The data is only read from uploaded files.

## 3. Architecture

```
            ┌────────────────────── Streamlit dashboard ──────────────────────┐
            │  app.py  (original Smart Farm monitor, unchanged)               │
            │  pages/1_Farm_Intelligence_Center.py  (new, separate page)      │
            └──────────────┬──────────────────────────────────────────────────┘
                           │
 upload / form ─► ingest.py ─► mapping.py ─► analysis.py ─► compare.py / assistant.py
   CSV XLSX        validate,     common data     explained       multi-farm table,
   JSON PDF        parse         model + units   findings        grounded answers
                                  │
                                  ▼
                           storage.py ─► external_farms/<farm_id>/   (git-ignored)
                                          profile.json
                                          uploads/      original bytes, unchanged
                                          datasets/     mapped CSV + mapping report
                                          analyses/     saved analysis reports

 data/sensor_data.csv ── read-only ──► compare.load_internal_reference()
   (Smart Farm simulation)              labelled "synthetic"; optional reference
                                        in comparisons; never written or merged
```

| Module | Responsibility |
|---|---|
| `model.py` | Common agricultural data model (31 canonical fields with units, valid ranges, English and Arabic synonyms), provenance labels, crop reference profiles (13) |
| `ingest.py` | File validation (type, size ≤ 20 MB, file signature, encoding) and parsing of CSV, XLSX, JSON, PDF and manual-form input |
| `mapping.py` | Column type detection, name-to-field matching, unit detection and conversion, farm information extraction, missing and inconsistent value report |
| `analysis.py` | Findings with explanation, evidence, recommendation and basis; condition scores; trends; anomalies; harvest readiness |
| `compare.py` | Multi-farm comparison table and caveats; read-only adapter for the Smart Farm simulation dataset |
| `assistant.py` | Question answering grounded in the analyses (English and Arabic) |
| `storage.py` | Farm profiles, original-file preservation (SHA-256), datasets, analysis history |

## 4. Features

### 4.1 Importing external farm data
* **Formats:** CSV (`,` `;` tab `|`, decimal commas, metadata lines above the table), Excel `.xlsx` (several
  sheets; a two-column sheet is read as farm information), JSON (record lists, nested `farm` blocks), PDF
  (text layer: `key: value` lines and whitespace-aligned tables).
* **Manual entry form:** farm information plus an editable table of readings.
* Every dataset gets a **data origin label**: *measured*, *uploaded*, *estimated* or *synthetic*.

### 4.2 Automatic data understanding
For each file the page shows what the system understood:
1. the information available, grouped by type (soil, temperature and humidity, weather, irrigation, production, crop, location);
2. each column's detected type (number, date, yes/no, text) and the field it was mapped to, with a confidence;
3. farm name and location, from metadata, information sheets or constant columns, or from coordinates;
4. crop type(s);
5. soil measurements (moisture, temperature, pH, EC, N-P-K, soil type);
6. temperature (mean, min, max) and humidity;
7. rainfall, wind, radiation and weather descriptions;
8. irrigation (amount or pump/valve state) and production (yield, area);
9. missing values, unreadable values, values outside physical ranges, duplicated or unordered dates, time gaps,
   `min > max` and stuck sensors;
10. **what is missing and what it prevents**, for example: *"Crop maturity data: harvest readiness cannot be estimated"*.

Different structures are mapped onto one model. `Temp_F`, `Air Temp (°F)`, `temperature`, `درجة الحرارة` and
`tavg` all become `air_temperature` in °C. A column that is not recognised is **not guessed**: it stays in the
original file and is listed as unused. One exception: a column that contains only dates becomes the time axis.

**Unit handling:** °F/K → °C; fractions → %; inches/cm/m³ha⁻¹ → mm; km/h, mph and knots → m/s;
t/ha, lb/ac and kg/dunum → kg/ha; acres, m² and dunum → ha; µS/cm → dS/m. When a header has no unit, the unit is
inferred from the value range and recorded as an **assumption**. For example, a temperature median of 86 is read
as °F, and soil moisture values between 0 and 1 are read as fractions.

### 4.3 Multi-farm management
Each farm profile stores: name, location, crop types, soil, climate, sensor information, agricultural history,
notes, data origin, uploaded datasets (original files and mapped data) and the analysis history. Each farm has its
own folder, identified by a random ID, so farms never share data.

### 4.4 Intelligent agricultural analysis
Findings cover soil-moisture problems, heat, cold and frost risk, excessive humidity (disease risk), very dry air,
potential crop stress, irrigation problems (irrigating wet soil, dry soil left without irrigation, irrigating on
rainy days), weather risks (heavy rain, long dry spells, strong wind, storms), soil pH and salinity, growing
conditions, harvest readiness (from planting date, crop age or growth stage), unusual readings (robust z-score)
and trends.
Every finding includes a plain-language **explanation**, the **evidence** from the data, a **recommendation**, and
its **basis**: either a direct reading of the data, or the data compared with general crop reference ranges.

### 4.5 Farm comparison
Grouped bar chart of condition scores, box plots of soil moisture, temperature and humidity, and a side-by-side
table (CSV download). Differences between farms are handled in three ways:
* **Units:** everything is converted to the canonical units before comparing.
* **Crops and climate:** each farm is scored against **its own crop's** reference ranges (the share of readings
  in range). A date-palm farm at 38 °C and a lettuce farm at 38 °C are therefore judged differently.
* **Origin and completeness:** the notes warn when data origins are mixed or a farm's data is incomplete.

The Smart Farm simulation can optionally be added as a **synthetic reference** (read-only).

### 4.6 Agricultural assistant
Example questions: *Why is this farm experiencing low soil moisture? Which farm has better growing conditions?
What are the main risks? What improvements do you recommend? Which crops may need attention? Is this farm ready
for harvesting?* Arabic questions also work, for example «ما هي المخاطر؟» and «هل المزرعة جاهزة للحصاد؟».
Every answer is built only from the analyses and lists the **evidence**, the **assumptions** and the **missing
information**. When the data cannot answer the question, the assistant says so.
The assistant is rule-based (intent detection plus templated reasoning over the findings). It is deterministic,
works offline and does not invent values.

### 4.7 Farm Intelligence Center (dashboard page)
Tabs: **Upload Farm Data · Farm Profiles · AI Data Analysis · Farm Comparison · Agricultural Recommendations ·
Agricultural Assistant · Historical Analysis Reports** (saved analyses, downloadable as Markdown or JSON).

## 5. Data processing and security

| Requirement | Implementation |
|---|---|
| Validate uploaded files | Extension allow-list, 20 MB limit, file-signature check (`PK` for xlsx, `%PDF-`), binary check for text formats, JSON nesting limit, row limit (200 000), encrypted PDFs rejected |
| No code execution | Files are only parsed: no macros (`.xlsm` not accepted), no formulas evaluated, no `eval` |
| Different structures and units | Synonym matching, content-based type detection, unit conversion, recorded assumptions |
| Preserve original data | Original bytes stored unchanged with SHA-256; mapped data stored separately |
| Never mix with the simulation | Store is `external_farms/`, outside `data/`; the simulation CSV is only read (a test checks its hash) |
| Label data | measured / uploaded / estimated / synthetic, per farm and per dataset |
| Keep farm profiles separate | One folder per farm, random 12-hex ID, ID validated (path traversal rejected), file names sanitised |
| Privacy | `external_farms/` is git-ignored, so uploaded farm data is never pushed to GitHub |
| Safe exports | CSV downloads neutralise spreadsheet formulas (`=`, `+`, `-`, `@`) |

## 6. Limitations
* Crop reference ranges are **general textbook values**, not calibrated for a variety, soil texture or region.
  Every analysis states this assumption.
* PDF reading is best-effort and needs a text layer. Scanned PDFs (images) are not processed with OCR.
* Harvest readiness is estimated from typical maturity periods and must be confirmed in the field.
* The assistant does not understand free-form questions outside its topics; for those it returns a summary.
* The example farms in `examples/external_farms/` are **synthetic** files used for demonstration and tests.

## 7. How to run

```bash
pip install -r python_dashboard/requirements.txt
streamlit run python_dashboard/app.py        # then open "Farm Intelligence Center" in the sidebar
python python_dashboard/tests/test_farm_intel.py   # 46 checks
python examples/external_farms/make_samples.py     # regenerate the example files
```
