"""Self-checking tests for the Multi-Farm Intelligence extension.

    python python_dashboard/tests/test_farm_intel.py

Uses a temporary farm store (SMARTFARM_FARM_STORE), so the real
``external_farms/`` folder and ``data/sensor_data.csv`` are never touched.
"""

from __future__ import annotations

import hashlib
import json
import os
import pathlib
import sys
import tempfile

import pandas as pd

APP_DIR = pathlib.Path(__file__).resolve().parents[1]
ROOT = APP_DIR.parent
sys.path.insert(0, str(APP_DIR))
sys.path.insert(0, str(ROOT / "examples" / "external_farms"))

TMP_STORE = tempfile.mkdtemp(prefix="farm_store_")
os.environ["SMARTFARM_FARM_STORE"] = TMP_STORE

from farm_intel import storage  # noqa: E402
from farm_intel.analysis import analyse, report_markdown  # noqa: E402
from farm_intel.assistant import ask, detect_intent  # noqa: E402
from farm_intel.compare import comparison_table, load_internal_reference  # noqa: E402
from farm_intel.ingest import IngestError, raw_from_records, read_upload  # noqa: E402
from farm_intel.mapping import map_dataset  # noqa: E402

EXAMPLES = ROOT / "examples" / "external_farms"
INTERNAL_CSV = ROOT / "data" / "sensor_data.csv"
RESULTS = []


def check(name: str, passed: bool, detail: str = "") -> None:
    RESULTS.append((name, passed, detail))
    print(f"[{'PASS' if passed else 'FAIL'}] {name}" + (f" -> {detail}" if detail else ""))


def load(name: str):
    path = EXAMPLES / name
    return map_dataset(read_upload(name, path.read_bytes()))


def test_formats_and_mapping() -> None:
    csv = load("green_valley_tomato.csv")
    check("CSV: metadata lines give farm, location, crop",
          csv.farm_info.get("farm_name") == "Green Valley" and csv.farm_info.get("location") == "Jenin, Palestine"
          and csv.farm_info.get("crop") == "Tomato", str(csv.farm_info))
    temps = csv.data["air_temperature"].dropna()
    check("CSV: °F converted to °C", 15 < temps.mean() < 40, f"mean {temps.mean():.1f}")
    check("CSV: fractional soil moisture converted to %", csv.data["soil_moisture"].max() > 1.5)
    check("CSV: inches of rain converted to mm",
          any(c.field == "rainfall" and c.conversion == "in → mm" for c in csv.columns))
    check("CSV: non-numeric value reported", any("not numbers" in i for i in csv.issues), str(csv.issues[:2]))
    check("CSV: inferred unit recorded as assumption", any("fraction" in a for a in csv.assumptions))

    js = load("olive_hills.json")
    check("JSON: nested farm block and readings list",
          js.farm_info.get("farm_name") == "Olive Hills" and len(js.data) == 30, str(js.farm_info))
    check("JSON: area in dunum converted to hectares", js.farm_info.get("area") == "4.000")

    xl = load("jericho_palms.xlsx")
    check("Excel: information sheet + Arabic column names",
          xl.farm_info.get("crop") == "date palm"
          and {"timestamp", "air_temperature", "soil_moisture", "irrigation_on"} <= set(xl.data.columns),
          str(list(xl.data.columns)))
    check("Excel: day-first dates read in chronological order",
          xl.data["timestamp"].is_monotonic_increasing and xl.data["timestamp"].iloc[12].day == 13)

    pdf = load("north_plains_wheat.pdf")
    check("PDF: table and farm information extracted",
          len(pdf.data) == 20 and pdf.farm_info.get("crop") == "Wheat", f"{pdf.data.shape} {pdf.farm_info}")

    check("Missing information is explained",
          any(label == "Yield / production" and "production" in why for label, why in pdf.missing))


def test_validation() -> None:
    for name, content, expected in (
        ("virus.exe", b"MZ...", "unsupported"),
        ("empty.csv", b"", "empty"),
        ("fake.xlsx", b"not a zip", "valid .xlsx"),
        ("fake.pdf", b"hello", "valid PDF"),
        ("bad.json", b"{not json", "not valid JSON"),
    ):
        try:
            read_upload(name, content)
            check(f"rejects {name}", False, "accepted")
        except IngestError as error:
            check(f"rejects {name}", expected in str(error), str(error)[:80])
    try:
        read_upload("big.csv", b"a,b\n" + b"1,2\n" * (11 * 1024 * 1024 // 2))
        check("rejects files over 20 MB", False)
    except IngestError as error:
        check("rejects files over 20 MB", "limit" in str(error))

    odd = ("Fecha;Temp (C);Humidity;Soil water;Operator\n2026-01-01;20,5;60;0.3;Ali\n"
           "2026-01-02;-;65;0.32;Sara\n2026-01-03;19,0;700;0.31;Ali\n")
    mapped = map_dataset(read_upload("semicolon.csv", odd.encode()))
    check("semicolon separator + decimal comma", abs(mapped.data["air_temperature"].iloc[0] - 20.5) < 1e-9,
          str(mapped.data.get("air_temperature", pd.Series()).tolist()))
    check("out-of-range humidity set aside and reported",
          pd.isna(mapped.data["air_humidity"].iloc[2]) and any("outside" in i for i in mapped.issues))
    check("unnamed date column recognised from its contents",
          "timestamp" in mapped.data and mapped.data["timestamp"].notna().all())
    check("unknown column kept unmapped, not guessed", "Operator" in mapped.unmapped, str(mapped.unmapped))


def test_analysis_and_assistant() -> None:
    tomato = analyse(load("green_valley_tomato.csv"))
    titles = [f.title for f in tomato.findings]
    check("heat stress detected", "Heat stress risk" in titles, str(titles[:4]))
    check("dry soil detected", "Soil is too dry for the crop" in titles)
    check("findings explain, not only numbers", all(f.explanation for f in tomato.findings))
    check("harvest readiness from planting date", tomato.harvest.get("status") == "approaching",
          str(tomato.harvest))
    olive = analyse(load("olive_hills.json"))
    check("harvest unknown without maturity data", olive.harvest.get("status") == "unknown")

    internal = analyse(load_internal_reference(INTERNAL_CSV), farm_name="Smart Farm")
    table = comparison_table([("Green Valley", "uploaded", tomato), ("Olive Hills", "uploaded", olive),
                              ("Smart Farm", "synthetic", internal)])
    check("comparison table, one row per farm, origin labelled",
          len(table) == 3 and table["Data origin"].tolist() == ["uploaded", "uploaded", "synthetic"])

    answer = ask("Which farm has better growing conditions?", [tomato, olive])
    check("assistant: best farm uses the scores", "Olive Hills" in answer.answer.split("**")[1], answer.answer[:90])
    answer = ask("Is this farm ready for harvesting?", [olive])
    check("assistant: says when data is missing", "cannot be determined" in answer.answer and answer.missing)
    answer = ask("Why is this farm experiencing low soil moisture?", [tomato])
    check("assistant: explains causes from data", "because" in answer.answer and answer.evidence)
    check("assistant: Arabic questions", detect_intent("ما هي المخاطر؟") == "risks"
          and detect_intent("هل المزرعة جاهزة للحصاد؟") == "harvest")
    check("assistant: no data -> no invented answer", "no analysed farm data" in ask("risks?", []).answer)
    check("markdown report renders", "Heat stress" in report_markdown(tomato.to_dict()))


def test_storage_separation() -> None:
    before = hashlib.md5(INTERNAL_CSV.read_bytes()).hexdigest()
    content = (EXAMPLES / "olive_hills.json").read_bytes()
    a = storage.create_farm({"name": "Farm A", "data_origin": "measured"})
    b = storage.create_farm({"name": "Farm B"})
    storage.save_dataset(a, map_dataset(read_upload("olive_hills.json", content)), content, "measured")
    manual = map_dataset(raw_from_records([{"Date": "2026-01-01", "Soil moisture (%)": 30}], {"Crop": "tomato"}))
    storage.save_dataset(b, manual, b"{}", "estimated")
    reports = storage.list_datasets(a)
    original = storage.original_file(a, reports[0]["original_file"])
    check("original upload preserved byte-for-byte",
          original == content and reports[0]["sha256"] == hashlib.sha256(content).hexdigest())
    check("farms are stored separately",
          len(storage.combined_dataset(a).data) == 30 and len(storage.combined_dataset(b).data) == 1)
    check("data origin label stored", reports[0]["origin"] == "measured")
    check("simulation dataset untouched", hashlib.md5(INTERNAL_CSV.read_bytes()).hexdigest() == before)
    check("store is outside data/", not str(storage.store_root()).startswith(str(ROOT / "data")))
    try:
        storage.get_farm("../../etc")
        check("path traversal rejected", False)
    except ValueError:
        check("path traversal rejected", True)
    storage.save_analysis(a, {**analyse(storage.combined_dataset(a)).to_dict()})
    check("analysis history saved", len(storage.list_analyses(a)) == 1)


def test_page() -> None:
    from streamlit.testing.v1 import AppTest

    page = APP_DIR / "pages" / "1_Farm_Intelligence_Center.py"
    app = AppTest.from_file(str(page), default_timeout=180).run()
    check("page renders with stored farms", not list(app.exception), str(list(app.exception))[:200])
    check("seven Farm Intelligence tabs", len(app.tabs) == 7, str(len(app.tabs)))
    check("analysis charts rendered", len(app.get("plotly_chart")) >= 3, str(len(app.get("plotly_chart"))))
    app.text_input(key="assistant_question").set_value("What are the main risks in this dataset?")
    app.button[[b.label for b in app.button].index("Ask")].click().run()
    text = " ".join(m.value for m in app.markdown)
    check("assistant answers in the page", not list(app.exception) and "Farm A" in text)

    original = APP_DIR / "app.py"
    main = AppTest.from_file(str(original), default_timeout=180).run()
    check("original dashboard still runs unchanged", not list(main.exception) and len(main.tabs) == 6)


def main() -> int:
    test_formats_and_mapping()
    test_validation()
    test_analysis_and_assistant()
    test_storage_separation()
    test_page()
    failed = [name for name, passed, _ in RESULTS if not passed]
    print(f"\n{len(RESULTS) - len(failed)}/{len(RESULTS)} checks passed")
    if failed:
        print("Failed checks: " + ", ".join(failed))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
