"""Farm Intelligence Center - multi-farm extension of the Smart Farm dashboard.

Imports agricultural data from external farms (CSV, Excel, JSON, PDF or a
manual form), maps it to a common data model, analyses it, compares farms,
answers questions and keeps a history of analysis reports.

External farm data is stored in ``external_farms/`` (one folder per farm) and
is never mixed with the project's simulated dataset ``data/sensor_data.csv``.
It is not connected to the Smart Farm hardware models (LoRa link, VHDL and
SystemC controllers, pump).
"""

from __future__ import annotations

import json
import pathlib
import sys
from typing import Dict, List, Tuple

import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from farm_intel import storage  # noqa: E402
from farm_intel.analysis import FarmAnalysis, analyse, report_markdown  # noqa: E402
from farm_intel.assistant import ask  # noqa: E402
from farm_intel.compare import (SMART_FARM_LABEL, comparison_notes, comparison_table,  # noqa: E402
                                load_internal_reference)
from farm_intel.ingest import IngestError, raw_from_records, read_upload  # noqa: E402
from farm_intel.mapping import MappedDataset, map_dataset  # noqa: E402
from farm_intel.model import CANONICAL_FIELDS, PROVENANCE_LABELS, crop_profile  # noqa: E402

INTERNAL_CSV = pathlib.Path(__file__).resolve().parents[2] / "data" / "sensor_data.csv"
SEVERITY_STYLE = {"critical": ("error", "🔴"), "warning": ("warning", "🟠"),
                  "info": ("info", "🔵"), "good": ("success", "🟢")}
ORIGINS = list(PROVENANCE_LABELS)

st.set_page_config(page_title="Smart Farm | Farm Intelligence Center", page_icon="🧭", layout="wide")
st.title("🧭 Farm Intelligence Center")
st.caption("Import, understand, analyse and compare agricultural data from other farms.")
st.info(
    "**Data separation.** External farm data is stored per farm in `external_farms/` and is never "
    "written into the Smart Farm simulation dataset (`data/sensor_data.csv`). External farms are "
    "**not** connected to the Smart Farm hardware models (LoRa link, VHDL/SystemC controller, pump). "
    "Every dataset is labelled measured, uploaded, estimated or synthetic.",
    icon="🔒",
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
def farm_options() -> Dict[str, str]:
    return {farm["id"]: farm["name"] for farm in storage.list_farms()}


def farm_dataset(farm_id: str) -> Tuple[MappedDataset | None, Dict[str, str]]:
    profile = storage.get_farm(farm_id)
    mapped = storage.combined_dataset(farm_id)
    if mapped is not None and profile.get("crops") and not mapped.farm_info.get("crop"):
        mapped.farm_info["crop"] = profile["crops"]
    return mapped, profile


def analyse_farm(farm_id: str) -> Tuple[FarmAnalysis | None, Dict[str, str]]:
    mapped, profile = farm_dataset(farm_id)
    if mapped is None:
        return None, profile
    crop = mapped.farm_info.get("crop") or profile.get("crops") or None
    return analyse(mapped, farm_name=profile["name"], crop=crop), profile


def show_findings(result: FarmAnalysis) -> None:
    for finding in result.findings:
        kind, icon = SEVERITY_STYLE.get(finding.severity, ("info", "•"))
        body = f"**{finding.title}** — {finding.explanation}"
        if finding.evidence:
            body += f"\n\n*Evidence:* {finding.evidence}"
        if finding.recommendation:
            body += f"\n\n*Recommendation:* {finding.recommendation}"
        body += ("\n\n*Basis:* " + ("measured values in the dataset" if finding.basis == "data"
                                    else "dataset compared with general crop reference ranges"))
        getattr(st, kind)(body, icon=icon)


def understanding_report(mapped: MappedDataset) -> None:
    """Show what the system understood from a dataset."""
    rows = len(mapped.data)
    st.markdown(f"**Source:** `{mapped.source_name}` ({mapped.source_format}) — {rows} row(s), "
                f"{len(mapped.columns)} column(s)")
    left, right = st.columns(2)
    with left:
        st.markdown("**Farm information found**")
        if mapped.farm_info:
            st.dataframe(pd.DataFrame(
                [{"Item": CANONICAL_FIELDS[k].label if k in CANONICAL_FIELDS else k, "Value": v}
                 for k, v in mapped.farm_info.items()]), hide_index=True, key=f"info_{id(mapped)}")
        else:
            st.caption("No farm name, location or crop was found in the file.")
        st.markdown("**Information available, by type**")
        for group, labels in mapped.summary_by_group().items():
            st.markdown(f"- {group}: {', '.join(labels)}")
    with right:
        st.markdown("**Missing information and what it prevents**")
        if mapped.missing:
            for label, why in mapped.missing:
                st.markdown(f"- **{label}** — {why}")
        else:
            st.success("All main types of agricultural information are present.")
    st.markdown("**Detected columns**")
    st.dataframe(pd.DataFrame([{
        "Original column": c.original, "Detected type": c.detected_type,
        "Mapped to": CANONICAL_FIELDS[c.field].label if c.field else "— not used",
        "Unit found": c.unit, "Conversion": c.conversion,
        "Confidence": f"{c.confidence:.0%}" if c.field else "", "Note": c.note,
    } for c in mapped.columns]), hide_index=True, key=f"cols_{id(mapped)}")
    if mapped.issues:
        with st.expander(f"⚠️ {len(mapped.issues)} missing or inconsistent value issue(s)", expanded=True):
            for issue in mapped.issues:
                st.markdown(f"- {issue}")
    if mapped.assumptions:
        with st.expander(f"📝 {len(mapped.assumptions)} assumption(s) made while reading the data"):
            for item in mapped.assumptions:
                st.markdown(f"- {item}")
    for note in mapped.notes:
        st.caption(note)


def series_chart(data: pd.DataFrame, field_name: str, band: Tuple[float, float] | None, title: str) -> go.Figure:
    x = data["timestamp"] if "timestamp" in data.columns and data["timestamp"].notna().any() else data.index
    fig = go.Figure()
    if band:
        fig.add_hrect(y0=band[0], y1=band[1], fillcolor="rgba(39,174,96,0.12)", line_width=0,
                      annotation_text="crop reference range", annotation_position="top left")
    fig.add_trace(go.Scatter(x=x, y=data[field_name], mode="lines+markers", name=title,
                             marker=dict(size=4)))
    spec = CANONICAL_FIELDS[field_name]
    fig.update_layout(template="plotly_white", height=300, margin=dict(l=10, r=10, t=40, b=10),
                      title=title, yaxis_title=f"{spec.label} ({spec.unit})" if spec.unit else spec.label)
    return fig


def safe_csv(frame: pd.DataFrame) -> bytes:
    """CSV export that neutralises spreadsheet formulas (CSV injection)."""
    clean = frame.copy()
    for column in clean.columns:
        if clean[column].dtype == object:
            clean[column] = clean[column].map(
                lambda v: "'" + v if isinstance(v, str) and v[:1] in ("=", "+", "-", "@") else v)
    return clean.to_csv(index=False).encode("utf-8")


# ---------------------------------------------------------------------------
# Tabs
# ---------------------------------------------------------------------------
(tab_upload, tab_profiles, tab_analysis, tab_compare, tab_recommend, tab_assistant,
 tab_history) = st.tabs(["Upload Farm Data", "Farm Profiles", "AI Data Analysis", "Farm Comparison",
                         "Agricultural Recommendations", "Agricultural Assistant",
                         "Historical Analysis Reports"])

# --- Upload -----------------------------------------------------------------
with tab_upload:
    farms = farm_options()
    st.subheader("1. Choose or create a farm profile")
    target = st.radio("Farm", ["Create a new farm", "Add to an existing farm"], horizontal=True,
                      index=0 if not farms else 1, key="upload_target")
    farm_id = None
    new_name = ""
    if target == "Add to an existing farm" and farms:
        farm_id = st.selectbox("Existing farm", list(farms), format_func=farms.get, key="upload_farm")
    else:
        new_name = st.text_input("New farm name (leave empty to use the name found in the file)",
                                 key="upload_new_name")
    origin = st.selectbox("What kind of data is this?", ORIGINS, index=ORIGINS.index("uploaded"),
                          format_func=lambda o: PROVENANCE_LABELS[o], key="upload_origin")

    st.subheader("2. Upload files or enter data manually")
    mode = st.radio("Input", ["Upload a file", "Manual entry form"], horizontal=True, key="upload_mode")

    if mode == "Upload a file":
        uploads = st.file_uploader("CSV, Excel (.xlsx), JSON or PDF — max 20 MB each",
                                   type=["csv", "xlsx", "json", "pdf"], accept_multiple_files=True,
                                   key="uploader")
        for index, upload in enumerate(uploads or []):
            content = upload.getvalue()
            st.markdown(f"#### 📄 {upload.name}")
            try:
                mapped = map_dataset(read_upload(upload.name, content))
            except IngestError as error:
                st.error(str(error))
                continue
            understanding_report(mapped)
            if not mapped.data.empty:
                with st.expander("Preview of the data in the common model"):
                    st.dataframe(mapped.data.head(50), key=f"preview_{index}")
            if st.button(f"Save '{upload.name}' to the farm profile", key=f"save_{index}", type="primary"):
                name = new_name.strip() or mapped.farm_info.get("farm_name") or upload.name.rsplit(".", 1)[0]
                fid = farm_id or storage.create_farm({
                    "name": name, "location": mapped.farm_info.get("location", ""),
                    "crops": mapped.farm_info.get("crop", ""), "soil": mapped.farm_info.get("soil_type", ""),
                    "data_origin": origin})
                storage.save_dataset(fid, mapped, content, origin)
                st.success(f"Saved to farm '{storage.get_farm(fid)['name']}'. The original file is kept unchanged.")
    else:
        with st.form("manual_form"):
            st.markdown("**Farm information**")
            c1, c2, c3 = st.columns(3)
            m_name = c1.text_input("Farm name", value=new_name)
            m_location = c2.text_input("Location")
            m_crop = c3.text_input("Crop type")
            c4, c5 = st.columns(2)
            m_soil = c4.text_input("Soil type")
            m_planting = c5.text_input("Planting date (YYYY-MM-DD)")
            st.markdown("**Readings** — add one row per reading; leave unknown values empty")
            template = pd.DataFrame({
                "Date": pd.Series(dtype="string"), "Soil moisture (%)": pd.Series(dtype=float),
                "Air temperature (°C)": pd.Series(dtype=float), "Air humidity (%)": pd.Series(dtype=float),
                "Rainfall (mm)": pd.Series(dtype=float), "Irrigation (mm)": pd.Series(dtype=float),
                "Growth stage": pd.Series(dtype="string"),
            })
            rows = st.data_editor(template, num_rows="dynamic", key="manual_rows")
            submitted = st.form_submit_button("Analyse and save", type="primary")
        if submitted:
            records = rows.dropna(how="all").to_dict("records")
            metadata = {k: v for k, v in {"Farm name": m_name, "Location": m_location, "Crop": m_crop,
                                          "Soil type": m_soil, "Planting date": m_planting}.items() if v}
            if not (m_name or farm_id):
                st.error("Please enter a farm name.")
            elif not records and not metadata:
                st.error("Nothing was entered.")
            else:
                mapped = map_dataset(raw_from_records(records, metadata))
                fid = farm_id or storage.create_farm({"name": m_name, "location": m_location, "crops": m_crop,
                                                      "soil": m_soil, "data_origin": origin})
                storage.save_dataset(fid, mapped, json.dumps({"metadata": metadata, "records": records},
                                                             default=str).encode("utf-8"), origin)
                st.success(f"Saved to farm '{storage.get_farm(fid)['name']}'.")
                understanding_report(mapped)

# --- Profiles ----------------------------------------------------------------
with tab_profiles:
    farms = farm_options()
    if not farms:
        st.info("No external farm yet. Use **Upload Farm Data** to create one. Example files are in "
                "`examples/external_farms/`.")
    else:
        st.dataframe(pd.DataFrame([{
            "Farm": f["name"], "Location": f.get("location", ""), "Crops": f.get("crops", ""),
            "Data origin": f.get("data_origin", ""), "Datasets": len(storage.list_datasets(f["id"])),
            "Analyses": len(storage.list_analyses(f["id"])), "Updated": f.get("updated", ""),
        } for f in storage.list_farms()]), hide_index=True, key="farm_list")
        pid = st.selectbox("Open farm profile", list(farms), format_func=farms.get, key="profile_farm")
        profile = storage.get_farm(pid)
        with st.form("profile_form"):
            c1, c2 = st.columns(2)
            values = {
                "name": c1.text_input("Farm name", profile.get("name", "")),
                "location": c2.text_input("Location", profile.get("location", "")),
                "crops": c1.text_input("Crop types", profile.get("crops", "")),
                "soil": c2.text_input("Soil information", profile.get("soil", "")),
                "climate": c1.text_input("Climate information", profile.get("climate", "")),
                "sensors": c2.text_input("Sensor information", profile.get("sensors", "")),
                "history": st.text_area("Agricultural history", profile.get("history", "")),
                "notes": st.text_area("Notes", profile.get("notes", "")),
            }
            values["data_origin"] = st.selectbox(
                "Data origin", ORIGINS, index=ORIGINS.index(profile.get("data_origin") or "uploaded"),
                format_func=lambda o: PROVENANCE_LABELS[o])
            if st.form_submit_button("Save profile"):
                if not values["name"].strip():
                    st.error("The farm name cannot be empty.")
                else:
                    storage.update_farm(pid, values)
                    st.success("Profile saved.")
        st.markdown("**Uploaded datasets**")
        datasets = storage.list_datasets(pid)
        if not datasets:
            st.caption("No dataset yet.")
        for report in datasets:
            with st.expander(f"{report['id']} — {report['source_name']} ({report['source_format']}, "
                             f"{report['rows']} rows, {report.get('origin', '')}) — imported {report['imported']}"):
                st.caption(f"SHA-256 of the original file: `{report.get('sha256') or '-'}`")
                st.markdown(f"**Data label:** {PROVENANCE_LABELS.get(report.get('origin', 'uploaded'))}")
                if report.get("missing"):
                    st.markdown("**Missing:** " + ", ".join(m[0] for m in report["missing"]))
                if report.get("original_file"):
                    st.download_button("Download original file",
                                       storage.original_file(pid, report["original_file"]),
                                       report["original_file"], key=f"orig_{pid}_{report['id']}")
        with st.expander("Delete this farm"):
            confirm = st.checkbox(f"Yes, permanently delete '{profile['name']}' and all its data",
                                  key=f"confirm_delete_{pid}")
            if st.button("Delete farm", disabled=not confirm, key=f"delete_{pid}"):
                storage.delete_farm(pid)
                st.success("Farm deleted.")
                st.rerun()

# --- Analysis ----------------------------------------------------------------
with tab_analysis:
    farms = farm_options()
    if not farms:
        st.info("Upload farm data first.")
    else:
        aid = st.selectbox("Farm to analyse", list(farms), format_func=farms.get, key="analysis_farm")
        result, profile = analyse_farm(aid)
        if result is None:
            st.warning("This farm has no dataset yet.")
        else:
            st.caption(f"Data label: **{PROVENANCE_LABELS.get(profile.get('data_origin') or 'uploaded')}**")
            k1, k2, k3, k4 = st.columns(4)
            k1.metric("Readings", result.readings, border=True)
            k2.metric("Crop (reference profile)", f"{result.crop} ({result.crop_profile})", border=True)
            k3.metric("Condition score", f"{result.overall_score:.0f} %" if result.overall_score is not None
                      else "n/a", help="Share of readings inside the crop reference ranges", border=True)
            k4.metric("Harvest readiness", result.harvest.get("status", "unknown"), border=True)
            st.caption(f"Period: {result.period}")
            st.subheader("Findings, explained")
            show_findings(result)
            if result.harvest.get("explanation"):
                st.markdown(f"**Harvest:** {result.harvest['explanation']}")
            mapped, _ = farm_dataset(aid)
            profile_ref = crop_profile(result.crop_profile)
            bands = {"soil_moisture": profile_ref.soil_moisture_optimal, "air_temperature": profile_ref.temp_optimal,
                     "air_humidity": profile_ref.humidity_optimal, "soil_ph": profile_ref.ph_optimal}
            plotted = [f for f in ("soil_moisture", "air_temperature", "air_humidity", "rainfall",
                                   "irrigation_amount", "soil_ph") if f in mapped.data and mapped.data[f].notna().any()]
            if plotted:
                st.subheader("Trends")
                data = mapped.data.sort_values("timestamp") if "timestamp" in mapped.data else mapped.data
                cols = st.columns(2)
                for i, name in enumerate(plotted):
                    with cols[i % 2]:
                        st.plotly_chart(series_chart(data, name, bands.get(name), CANONICAL_FIELDS[name].label),
                                        key=f"trend_{name}")
            st.subheader("Statistics (canonical units)")
            st.dataframe(pd.DataFrame([{"Parameter": k, **v} for k, v in result.statistics.items()]),
                         hide_index=True, key="analysis_stats")
            with st.expander("Assumptions and missing information"):
                for item in result.assumptions:
                    st.markdown(f"- {item}")
                for item in result.missing:
                    st.markdown(f"- **Missing:** {item}")
            if st.button("Save this analysis to the history", key="save_analysis"):
                storage.save_analysis(aid, {**result.to_dict(), "data_origin": profile.get("data_origin")})
                st.success("Analysis saved to Historical Analysis Reports.")

# --- Comparison ---------------------------------------------------------------
with tab_compare:
    farms = farm_options()
    chosen = st.multiselect("Farms to compare", list(farms), default=list(farms)[:4],
                            format_func=farms.get, key="compare_farms")
    include_internal = st.checkbox(f"Include the {SMART_FARM_LABEL} as a reference (synthetic data, read-only)",
                                   value=False, key="compare_internal")
    entries: List[Tuple[str, str, FarmAnalysis]] = []
    series: List[pd.DataFrame] = []
    for fid in chosen:
        result, profile = analyse_farm(fid)
        if result is not None:
            entries.append((result.farm_name, profile.get("data_origin") or "uploaded", result))
            mapped, _ = farm_dataset(fid)
            series.append(mapped.data.assign(Farm=result.farm_name))
    if include_internal and INTERNAL_CSV.is_file():
        internal = load_internal_reference(INTERNAL_CSV)
        entries.append((SMART_FARM_LABEL, "synthetic", analyse(internal, farm_name=SMART_FARM_LABEL)))
        series.append(internal.data.assign(Farm=SMART_FARM_LABEL))
    if len(entries) < 2:
        st.info("Select at least two farms with data (or include the Smart Farm reference).")
    else:
        table = comparison_table(entries)
        for note in comparison_notes(entries):
            st.markdown(f"- {note}")
        score_cols = [c for c in table.columns if c.endswith("score (%)")]
        melted = table.melt(id_vars="Farm", value_vars=score_cols, var_name="Dimension",
                            value_name="Readings in reference range (%)").dropna()
        melted["Dimension"] = melted["Dimension"].str.replace(" score (%)", "", regex=False)
        fig = px.bar(melted, x="Dimension", y="Readings in reference range (%)", color="Farm",
                     barmode="group", template="plotly_white", height=380,
                     title="Growing-condition scores (each farm judged against its own crop)")
        st.plotly_chart(fig, key="compare_scores")
        combined = pd.concat(series, ignore_index=True, sort=False)
        cols = st.columns(3)
        for i, (name, label) in enumerate((("soil_moisture", "Soil moisture (%)"),
                                           ("air_temperature", "Air temperature (°C)"),
                                           ("air_humidity", "Air humidity (%)"))):
            if name in combined.columns and combined[name].notna().any():
                with cols[i]:
                    st.plotly_chart(px.box(combined, x="Farm", y=name, template="plotly_white", height=340,
                                           labels={name: label}, title=label), key=f"compare_box_{name}")
        st.subheader("Side-by-side summary")
        st.dataframe(table, hide_index=True, key="compare_table")
        st.download_button("Download comparison (CSV)", safe_csv(table), "farm_comparison.csv", "text/csv")

# --- Recommendations ------------------------------------------------------------
with tab_recommend:
    farms = farm_options()
    if not farms:
        st.info("Upload farm data first.")
    for fid, name in farms.items():
        result, profile = analyse_farm(fid)
        if result is None:
            continue
        actions = [f for f in result.findings if f.recommendation and f.severity != "good"]
        with st.expander(f"{name} — {len(actions)} recommendation(s)", expanded=bool(actions)):
            if not actions:
                st.success("No action needed based on the available data. Keep monitoring.")
            for priority, finding in enumerate(actions, 1):
                icon = SEVERITY_STYLE.get(finding.severity, ("", "•"))[1]
                st.markdown(f"{priority}. {icon} **{finding.recommendation}**  \n"
                            f"   *Why:* {finding.title.lower()} — {finding.evidence}")
            if result.missing:
                st.caption("Collect this data to improve the advice: "
                           + "; ".join(m.split(':')[0] for m in result.missing))

# --- Assistant ------------------------------------------------------------------
with tab_assistant:
    farms = farm_options()
    st.markdown("Ask a question about the uploaded farms. Answers are built **only from the analysed data**, "
                "and list the evidence, assumptions and missing information. Questions can be in English or Arabic.")
    scope = st.multiselect("Farms the assistant may use", list(farms), default=list(farms),
                           format_func=farms.get, key="assistant_scope")
    use_internal = st.checkbox(f"Also use the {SMART_FARM_LABEL} (synthetic)", key="assistant_internal")
    examples = ["What are the main risks in this dataset?", "Which farm has better growing conditions?",
                "Why is this farm experiencing low soil moisture?", "What improvements do you recommend?",
                "Which crops may need attention?", "Is this farm ready for harvesting?"]
    with st.form("assistant_form", clear_on_submit=False):
        question = st.text_input("Your question", placeholder=examples[0], key="assistant_question")
        asked = st.form_submit_button("Ask")
    st.caption("Examples: " + " · ".join(examples))
    if asked and question.strip():
        analyses = [r for r, _ in (analyse_farm(fid) for fid in scope) if r is not None]
        if use_internal and INTERNAL_CSV.is_file():
            analyses.append(analyse(load_internal_reference(INTERNAL_CSV), farm_name=SMART_FARM_LABEL))
        answer = ask(question, analyses)
        st.session_state.setdefault("assistant_log", []).insert(0, (question, answer.as_markdown()))
    for q, a in st.session_state.get("assistant_log", [])[:10]:
        with st.container(border=True):
            st.markdown(f"**🧑‍🌾 {q}**")
            st.markdown(a)

# --- History --------------------------------------------------------------------
with tab_history:
    farms = farm_options()
    if not farms:
        st.info("No farm yet.")
    else:
        hid = st.selectbox("Farm", list(farms), format_func=farms.get, key="history_farm")
        reports = storage.list_analyses(hid)
        if not reports:
            st.caption("No saved analysis yet. Use **Save this analysis** in the AI Data Analysis tab.")
        for report in reports:
            score = report.get("overall_score")
            with st.expander(f"{report['saved']} — score {score if score is not None else 'n/a'} %, "
                             f"{sum(f['severity'] in ('critical', 'warning') for f in report.get('findings', []))} "
                             "warning/critical finding(s)"):
                markdown = report_markdown(report)
                st.markdown(markdown)
                c1, c2 = st.columns(2)
                c1.download_button("Download report (Markdown)", markdown.encode("utf-8"),
                                   f"farm_report_{report['report_id']}.md", key=f"md_{report['report_id']}")
                c2.download_button("Download report (JSON)",
                                   json.dumps(report, indent=2, ensure_ascii=False, default=str).encode("utf-8"),
                                   f"farm_report_{report['report_id']}.json", key=f"js_{report['report_id']}")
