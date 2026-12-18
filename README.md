# Smart Farm Monitoring and Automated Irrigation System

**Using IoT, LoRa, MATLAB, Python, VHDL and SystemC: a software-only simulation (no hardware required)**

This project simulates a smart-agriculture system: soil and air sensors, a **virtual LoRa link**, a
**hysteresis irrigation controller** (pump ON below 30 % soil moisture, OFF above 40 %, previous state held on
packet loss), dashboards, and hardware-level models in VHDL and SystemC. It also includes a
**Farm Intelligence Center** that imports, analyses and compares data from **other farms**.

> **Software only.** No ESP32, sensor, LoRa radio, gateway, pump, relay or FPGA was connected or measured.
> Sensor values are synthetic, and RSSI/SNR values are model estimates. External farm data is analysed from
> uploaded files and is **not** connected to the Smart Farm hardware models.

- **Live 3D dashboard:** <https://moneerasameer.github.io/SmartFarm_Simulation_English/web3d/>
- **Repository:** <https://github.com/moneerasameer/SmartFarm_Simulation_English>

---

## Project documents

Start with the **Final Project Report**: it is the authoritative technical document.

| Document | Contents |
|---|---|
| [Final Project Report](FINAL_PROJECT_REPORT.md) | Complete technical report: problem, architecture, every component, results, limitations, references |
| [Data Analysis](DATA_ANALYSIS.md) | Integrity checks and statistics of `data/sensor_data.csv` (120 samples, 116 received / 4 lost packets) |
| [MATLAB Results](MATLAB_RESULTS.md) | MATLAB simulation: algorithms, irrigation strategies, communication-failure stress test, 22 self-checks |
| [LoRa Simulation](LORA_SIMULATION.md) | Link-level LoRa model: time on air, link budget, distance sweep, failure scenarios, controller impact |
| [Integration Report](INTEGRATION_REPORT.md) | How the components connect, the shared golden scenario, cross-component results |
| [Presentation Content](PRESENTATION_CONTENT.md) | Slide-by-slide content and speaker notes for the 18-slide defense presentation |
| [Farm Intelligence Center](FARM_INTELLIGENCE.md) | Multi-farm extension: import, data understanding, analysis, comparison, assistant |

Verification reports:

| Document | Contents |
|---|---|
| [VHDL Test Report](VHDL_TEST_REPORT.md) | GHDL compilation, synthesis and 69/69 testbench assertions |
| [SystemC Test Report](SYSTEMC_TEST_REPORT.md) | SystemC model build and 14/14 checks |
| [Final QA Report](FINAL_QA_REPORT.md) | Independent examiner-style review: findings, test results, completion checklist |
| [Archived first audit](docs/archive/PROJECT_AUDIT.md) | First-stage audit and change log (historical; most findings since fixed) |

Presentation and office files:

| File | Status |
|---|---|
| `Smart_Farm_Graduation_Defense.pptx` | **Current** 18-slide defense deck (content in `PRESENTATION_CONTENT.md`) |
| `Smart_Farm_Presentation_EN.pptx` | Legacy 11-slide deck, superseded by the defense deck |
| `Smart_Farm_Technical_Report_EN.docx` | Legacy Word report, superseded by `FINAL_PROJECT_REPORT.md` |

## Results and figures

All generated outputs are in [`results/`](results/):

| Result | Files |
|---|---|
| Sensor trends | `Fig1_soil_moisture.png`, `Fig2_air_temperature.png`, `Fig3_air_humidity.png` |
| Irrigation control | `Fig4_pump_timeline.png`, `Fig7_irrigation_comparison.png`, `irrigation_mode_comparison.csv` |
| Packet delivery | `Fig5_packet_reception.png`, `Fig6_packet_performance.png`, `Fig8_communication_failure.png`, `packet_loss_events.csv` |
| LoRa link model | `Fig9`–`Fig12`, `lora_config.csv`, `lora_distance_sweep.csv`, `lora_scenarios.csv`, `lora_controller_comparison.csv`, `lora_link_trace.csv` |
| Dashboards | `Fig13_dashboard_overview.png`, `Fig14_dashboard_irrigation.png` |
| Summary | `smart_farm_summary.csv`, `golden_matlab.csv` |
| Simulation logs | `vhdl_simulation.log`, `systemc_simulation.log`, `integration_report.txt` |

## Repository structure

```
data/sensor_data.csv        Recorded (synthetic) sensor dataset: the single shared input
matlab/                     MATLAB analysis, irrigation control and LoRa link model (+ functions/)
python_dashboard/           Streamlit dashboard (app.py) + Farm Intelligence Center (pages/, farm_intel/)
web3d/                      Three.js 3D digital twin with guided presentation mode
vhdl/                       RTL irrigation controller + self-checking GHDL testbench
systemc/                    SystemC system-level model (sensor → LoRa → gateway → controller → pump)
integration/                Golden scenario and cross-component checks
examples/external_farms/    Synthetic example files for the Farm Intelligence Center (CSV, XLSX, JSON, PDF)
results/                    Figures, CSV outputs and simulation logs
docs/archive/               Historical documents
```

## How to run

### Python dashboard and Farm Intelligence Center
```bash
pip install -r python_dashboard/requirements.txt
streamlit run python_dashboard/app.py
```
The sidebar has two pages. **app** is the original Smart Farm monitor, which replays `data/sensor_data.csv`.
**Farm Intelligence Center** handles external farms. Tests:
```bash
python python_dashboard/tests/run_tests.py        # 13 dashboard checks
python python_dashboard/tests/test_farm_intel.py  # 46 Farm Intelligence checks
```

### 3D digital twin (Three.js)
```bash
./web3d/run_web.sh        # serves http://localhost:8080/web3d/
```
It replays `data/sensor_data.csv`, joins the MATLAB link-budget trace (`results/lora_link_trace.csv`), animates
the LoRa packets through a 3D farm, runs the irrigation law (100 % agreement with the recorded pump column), and
provides history charts, alerts, packet logs and self-diagnostics. A ten-stage **guided presentation mode**
(English content with Arabic presenter notes) explains the system step by step. An **autonomous intelligence
layer** (Farm AI tab) adds crop health monitoring, harvest readiness prediction, weather risk and a rule-based
decision engine that explains every recommendation, on top of — never in place of — the verified irrigation law.
See `web3d/README.md`, `web3d/docs/ARCHITECTURE.md` for how a real ESP32 could be connected over Web Serial or
MQTT, and `web3d/docs/AUTONOMOUS_INTELLIGENCE.md` for the intelligence layer.

![Smart Farm 3D dashboard](web3d/assets/dashboard-overview.png)

### MATLAB
```bash
matlab -batch "run('matlab/smart_farm_complete.m')"   # main analysis: 8 figures + CSVs in results/
matlab -batch "run('matlab/lora_link_simulation.m')"  # LoRa link model: 4 figures + 5 CSVs
```

### VHDL (GHDL) and SystemC
```bash
./vhdl/run_ghdl.sh         # analyse, elaborate, simulate: 69 assertions
./systemc/run_systemc.sh   # build and run: 14 checks (needs SystemC 2.3.x, see systemc/README.md)
```

### Full integration run
```bash
./integration/run_integration.sh   # MATLAB + VHDL + SystemC + Python against the golden scenario
```

## Farm Intelligence Center (multi-farm extension)

Lets users upload data from other farms (**CSV, Excel, JSON, PDF** or a manual form), creates **farm profiles**,
and detects columns, data types, units, location, crop, soil, climate, weather, irrigation and production data.
It converts everything to one common data model and **explains what is missing**. The analysis covers moisture,
heat, humidity, irrigation, weather, crop stress, harvest readiness and unusual trends. Farms can be **compared**
(each against its own crop's needs), and an **agricultural assistant** answers questions in English or Arabic
from the data only.
External data is stored per farm in `external_farms/` (git-ignored), never mixed with the simulation dataset, and
labelled *measured / uploaded / estimated / synthetic*. Details: [FARM_INTELLIGENCE.md](FARM_INTELLIGENCE.md).

## Project scope

The professor's topic sheet describes the Smart Farm topic as **"Applicazioni in agricoltura, protocollo LoRa"**
(applications in agriculture, LoRa protocol). It marks three broad areas:
1. FPGA/VHDL, microcontrollers, MATLAB and SystemC programming;
2. SystemC and MATLAB simulation;
3. artificial intelligence, machine learning and cloud-related topics.

The sheet does not specify mandatory software, a required board or detailed deliverables. This project therefore
provides software examples across MATLAB, VHDL, SystemC, Python and Three.js dashboards and a virtual LoRa model.
It should not be presented as confirmed compliance with requirements the professor has not stated. No hardware is
required. Physical FPGA execution and real LoRa radio communication are outside its scope.

## Limitations

- Sensor values are synthetic, not measured. The CSV is a frozen recorded trace.
- LoRa is a software model (link budget and packet error model). There is no RF transmission, and RSSI/SNR are estimates.
- The `ML advice` column in the dataset is precomputed. The dashboard displays it; no model is trained at run time.
- MATLAB, VHDL and SystemC are compared after each run against a shared golden scenario. This is not a runtime co-simulation.
- The Farm Intelligence analysis uses general crop reference ranges and a rule-based assistant. It does not give calibrated agronomic advice.
- The 3D dashboard's autonomous intelligence layer never claims harvest readiness from soil moisture or temperature alone, and clearly tags recorded telemetry, live forecast and simulated-scenario weather data separately (`web3d/docs/AUTONOMOUS_INTELLIGENCE.md`).
- Real LoRa range, energy consumption and field performance cannot be validated without hardware.

## CI and GitHub Pages

- `.github/workflows/ci.yml` runs on every push. It covers the web3d static checks, browser logic tests (13/13),
  guided presentation tests (29/29), dashboard checks (17/17), the autonomous intelligence tests (34/34), the
  Streamlit tests and the Farm Intelligence tests.
- `.github/workflows/pages.yml` publishes `web3d/`, `data/` and `results/` to GitHub Pages on every push to
  `main`. To enable it once: **Settings → Pages → Build and deployment → Source: GitHub Actions**.
