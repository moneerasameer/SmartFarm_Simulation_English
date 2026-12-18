"""Comparison of several farms.

Raw values are only compared when they are in the same canonical unit (the
mapping step converts them). Because farms may grow different crops, the main
comparison uses *condition scores*: the share of readings inside each farm's
own crop reference range. A tomato farm at 30 °C and a date-palm farm at 30 °C
are therefore judged against different ranges.
"""

from __future__ import annotations

import pathlib
from typing import Dict, List, Tuple

import pandas as pd

from .analysis import FarmAnalysis, analyse
from .mapping import MappedDataset

SMART_FARM_LABEL = "Smart Farm (internal simulation)"


def load_internal_reference(csv_path: pathlib.Path) -> MappedDataset:
    """Read-only view of the project's own simulated dataset, labelled synthetic.

    The file is only read; it is never modified or merged with external data.
    """
    raw = pd.read_csv(csv_path)
    data = pd.DataFrame({
        "sample": pd.to_numeric(raw["Sample"], errors="coerce"),
        "soil_moisture": pd.to_numeric(raw["Soil moisture (%)"], errors="coerce"),
        "air_temperature": pd.to_numeric(raw["Temperature (°C)"], errors="coerce"),
        "air_humidity": pd.to_numeric(raw["Air humidity (%)"], errors="coerce"),
        "irrigation_on": raw["Pump"].astype(str).str.upper().eq("ON"),
    })
    return MappedDataset(
        source_name=csv_path.name, source_format="Smart Farm simulation", data=data,
        farm_info={"farm_name": SMART_FARM_LABEL, "location": "virtual (simulation)"},
        assumptions=["Smart Farm values are synthetic simulation outputs, not field measurements."],
        missing=[("Crop type", "general reference ranges are used")],
    )


def comparison_table(analyses: List[Tuple[str, str, FarmAnalysis]]) -> pd.DataFrame:
    """One row per farm: origin, crop, key means and condition scores."""
    rows = []
    for name, origin, result in analyses:
        stats = result.statistics
        def mean(label: str):
            return stats.get(label, {}).get("mean")
        row = {
            "Farm": name, "Data origin": origin, "Crop": result.crop,
            "Reference profile": result.crop_profile, "Readings": result.readings,
            "Soil moisture mean (%)": mean("Soil moisture"),
            "Air temperature mean (°C)": mean("Air temperature"),
            "Air humidity mean (%)": mean("Air humidity"),
            "Rainfall mean (mm)": mean("Rainfall"),
            "Irrigation total (mm)": stats.get("Irrigation applied", {}).get("total"),
            "Yield mean (kg/ha)": mean("Yield"),
        }
        for key, value in result.condition_scores.items():
            row[f"{key} score (%)"] = value
        row["Overall condition score"] = result.overall_score
        row["Critical findings"] = sum(f.severity == "critical" for f in result.findings)
        row["Warnings"] = sum(f.severity == "warning" for f in result.findings)
        row["Harvest"] = result.harvest.get("status", "unknown")
        rows.append(row)
    return pd.DataFrame(rows)


def comparison_notes(analyses: List[Tuple[str, str, FarmAnalysis]]) -> List[str]:
    """Plain-language caveats and a short summary of the comparison."""
    notes: List[str] = []
    profiles = {result.crop_profile for _, _, result in analyses}
    if len(profiles) > 1:
        notes.append("The farms grow different crops, so each farm is scored against its own crop "
                     "reference range. Compare the 'in range' scores rather than raw averages.")
    origins = {origin for _, origin, _ in analyses}
    if len(origins) > 1:
        notes.append("The farms mix data origins (" + ", ".join(sorted(origins)) + "). Synthetic or "
                     "estimated data is less reliable than measured data.")
    scored = [(name, result.overall_score) for name, _, result in analyses if result.overall_score is not None]
    if len(scored) >= 2:
        best = max(scored, key=lambda item: item[1])
        worst = min(scored, key=lambda item: item[1])
        notes.append(f"Best overall growing conditions: {best[0]} ({best[1]:.0f} % of readings in range). "
                     f"Most in need of attention: {worst[0]} ({worst[1]:.0f} %).")
    for name, _, result in analyses:
        if result.missing:
            notes.append(f"{name}: some data is missing ({len(result.missing)} item(s)); "
                         "its comparison is partial.")
    return notes


def analyse_many(datasets: Dict[str, Tuple[str, MappedDataset]]) -> List[Tuple[str, str, FarmAnalysis]]:
    return [(name, origin, analyse(mapped, farm_name=name)) for name, (origin, mapped) in datasets.items()]
