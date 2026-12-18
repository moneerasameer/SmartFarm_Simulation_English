"""Agricultural analysis of a mapped farm dataset.

Each finding is a short explanation in plain language, the evidence behind it
(numbers from the data), a recommendation, and its basis: "data" when it is a
direct reading of the dataset, "reference" when it compares the data with the
general crop reference ranges in ``model.CROP_PROFILES``.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

from .mapping import MappedDataset
from .model import CANONICAL_FIELDS, CropProfile, crop_profile

SEVERITY_ORDER = {"critical": 0, "warning": 1, "info": 2, "good": 3}


@dataclass
class Finding:
    category: str
    severity: str  # critical, warning, info, good
    title: str
    explanation: str
    evidence: str = ""
    recommendation: str = ""
    basis: str = "data"

    def to_dict(self) -> Dict[str, str]:
        return asdict(self)


@dataclass
class FarmAnalysis:
    farm_name: str
    crop: str
    crop_profile: str
    readings: int
    period: str
    statistics: Dict[str, Dict[str, float]] = field(default_factory=dict)
    condition_scores: Dict[str, float] = field(default_factory=dict)
    findings: List[Finding] = field(default_factory=list)
    harvest: Dict[str, str] = field(default_factory=dict)
    assumptions: List[str] = field(default_factory=list)
    missing: List[str] = field(default_factory=list)

    @property
    def overall_score(self) -> Optional[float]:
        values = [v for v in self.condition_scores.values() if v is not None]
        return round(float(np.mean(values)), 1) if values else None

    def to_dict(self) -> Dict[str, object]:
        data = asdict(self)
        data["overall_score"] = self.overall_score
        return data


def _series(data: pd.DataFrame, name: str) -> pd.Series:
    if name not in data.columns:
        return pd.Series(dtype=float)
    return pd.to_numeric(data[name], errors="coerce").dropna()


def _share(series: pd.Series, low: float, high: float) -> float:
    if series.empty:
        return float("nan")
    return float(((series >= low) & (series <= high)).mean() * 100.0)


def _trend(data: pd.DataFrame, name: str) -> Optional[Dict[str, float]]:
    """Linear trend of a field, per day when timestamps exist, else per reading."""
    if name not in data.columns:
        return None
    frame = data[[name] + (["timestamp"] if "timestamp" in data.columns else [])].dropna(subset=[name])
    if len(frame) < 6:
        return None
    if "timestamp" in frame.columns and frame["timestamp"].notna().sum() >= 6:
        frame = frame.dropna(subset=["timestamp"])
        x = (frame["timestamp"] - frame["timestamp"].min()).dt.total_seconds() / 86400.0
        per = "day"
    else:
        x = pd.Series(np.arange(len(frame)), index=frame.index, dtype=float)
        per = "reading"
    if x.nunique() < 3:
        return None
    slope, _ = np.polyfit(x.astype(float), frame[name].astype(float), 1)
    span = float(x.max() - x.min())
    return {"slope": float(slope), "per": per, "change": float(slope * span)}


def _anomalies(series: pd.Series) -> int:
    """Count robust outliers (modified z-score > 3.5)."""
    if len(series) < 8:
        return 0
    median = series.median()
    mad = (series - median).abs().median()
    if mad == 0:
        return 0
    return int(((series - median).abs() / (1.4826 * mad) > 3.5).sum())


def _longest_run(mask: pd.Series) -> int:
    best = current = 0
    for value in mask.tolist():
        current = current + 1 if value else 0
        best = max(best, current)
    return best


def analyse(mapped: MappedDataset, farm_name: str = "", crop: Optional[str] = None) -> FarmAnalysis:
    """Analyse one farm dataset and return explained findings."""
    data = mapped.data.copy()
    if "timestamp" in data.columns and data["timestamp"].notna().any():
        data = data.sort_values("timestamp").reset_index(drop=True)
    crop_name = crop or mapped.farm_info.get("crop") or ""
    profile = crop_profile(crop_name.split(",")[0] if crop_name else None)
    period = "not available"
    if "timestamp" in data.columns and data["timestamp"].notna().any():
        stamps = data["timestamp"].dropna()
        period = f"{stamps.min():%Y-%m-%d} to {stamps.max():%Y-%m-%d}"
    result = FarmAnalysis(
        farm_name=farm_name or mapped.farm_info.get("farm_name", "Unnamed farm"),
        crop=crop_name or "not specified",
        crop_profile=profile.name,
        readings=int(len(data)),
        period=period,
        assumptions=list(mapped.assumptions),
        missing=[f"{label}: {why}" for label, why in mapped.missing],
    )
    if profile.name == "generic":
        result.assumptions.append(
            "No known crop type was given, so general reference ranges were used "
            f"(temperature {profile.temp_optimal[0]}-{profile.temp_optimal[1]} °C, soil moisture "
            f"{profile.soil_moisture_optimal[0]}-{profile.soil_moisture_optimal[1]} %).")
    result.assumptions.append(
        f"Reference ranges for '{profile.name}' are general agronomic values, not calibrated for this "
        "farm's variety, soil texture or region.")

    for name in data.columns:
        spec = CANONICAL_FIELDS.get(name)
        if spec and spec.kind == "number" and name not in ("sample", "latitude", "longitude"):
            series = _series(data, name)
            if not series.empty:
                result.statistics[spec.label] = {
                    "unit": spec.unit, "mean": round(float(series.mean()), 2),
                    "min": round(float(series.min()), 2), "max": round(float(series.max()), 2),
                    "latest": round(float(series.iloc[-1]), 2), "count": int(series.count()),
                }

    _soil(data, profile, result)
    _temperature(data, profile, result)
    _humidity(data, profile, result)
    _weather(data, result)
    _irrigation(data, profile, result)
    _soil_chemistry(data, profile, result)
    _crop_growth(result, profile)
    _harvest(data, mapped, profile, result)
    _patterns(data, result)

    if mapped.issues:
        result.findings.append(Finding(
            "Data quality", "info", f"{len(mapped.issues)} data-quality issue(s) found",
            "Some values were missing, unreadable or implausible. They were left out of the analysis "
            "but remain in the original uploaded file.",
            "; ".join(mapped.issues[:4]) + (" ..." if len(mapped.issues) > 4 else ""),
            "Check the sensors or data entry that produced these values."))
    result.findings.sort(key=lambda f: SEVERITY_ORDER.get(f.severity, 9))
    return result


def _soil(data: pd.DataFrame, profile: CropProfile, result: FarmAnalysis) -> None:
    soil = _series(data, "soil_moisture")
    if soil.empty:
        return
    low, high = profile.soil_moisture_optimal
    share = _share(soil, low, high)
    result.condition_scores["Soil moisture"] = round(share, 1)
    dry = float((soil < low).mean() * 100)
    wet = float((soil > high).mean() * 100)
    latest = soil.iloc[-1]
    evidence = (f"mean {soil.mean():.1f} %, latest {latest:.1f} %, {dry:.0f} % of readings below "
                f"{low} %, {wet:.0f} % above {high} %")
    if dry >= 30 or latest < low * 0.8:
        trend = _trend(data, "soil_moisture")
        falling = trend and trend["slope"] < 0
        result.findings.append(Finding(
            "Soil moisture", "critical" if dry >= 50 or latest < low * 0.7 else "warning",
            "Soil is too dry for the crop",
            f"Soil moisture is often below the {low}-{high} % range expected for {profile.name}. "
            "Roots cannot take up enough water, which slows growth and can reduce yield."
            + (" The level is still falling over time." if falling else ""),
            evidence,
            "Increase irrigation frequency or duration, irrigate early morning or evening to reduce "
            "evaporation, and consider mulching to keep moisture in the soil.", "reference"))
    elif wet >= 30:
        result.findings.append(Finding(
            "Soil moisture", "warning", "Soil is wetter than needed",
            f"Soil moisture is frequently above {high} %. Waterlogged soil reduces oxygen for the roots, "
            "encourages root diseases and wastes water and fertiliser.",
            evidence,
            "Reduce irrigation amount, check drainage, and skip irrigation after rain.", "reference"))
    else:
        result.findings.append(Finding(
            "Soil moisture", "good", "Soil moisture is mostly in a good range",
            f"{share:.0f} % of readings are inside the {low}-{high} % range for {profile.name}.",
            evidence, "Keep the current irrigation schedule and continue monitoring.", "reference"))


def _temperature(data: pd.DataFrame, profile: CropProfile, result: FarmAnalysis) -> None:
    temp = _series(data, "air_temperature")
    tmax = _series(data, "temp_max")
    tmin = _series(data, "temp_min")
    if temp.empty and tmax.empty and tmin.empty:
        return
    low, high = profile.temp_optimal
    base = temp if not temp.empty else (tmax if not tmax.empty else tmin)
    result.condition_scores["Temperature"] = round(_share(base, low, high), 1)
    hot_source = tmax if not tmax.empty else base
    cold_source = tmin if not tmin.empty else base
    hot = hot_source > profile.temp_stress_high
    cold = cold_source < profile.temp_stress_low
    frost = cold_source < 2.0
    if hot.any():
        run = _longest_run(hot)
        result.findings.append(Finding(
            "Temperature", "critical" if hot.mean() > 0.2 or run >= 3 else "warning",
            "Heat stress risk",
            f"Temperatures exceed {profile.temp_stress_high} °C, above which {profile.name} suffers heat "
            "stress (flower drop, poor fruit set, faster water loss)."
            + (f" The longest hot spell lasted {run} consecutive readings." if run >= 2 else ""),
            f"{int(hot.sum())} of {len(hot)} readings above {profile.temp_stress_high} °C; "
            f"maximum {hot_source.max():.1f} °C",
            "Use shade nets during the hottest hours, irrigate in the early morning, and avoid "
            "fertilising or spraying during heat waves.", "reference"))
    if frost.any():
        result.findings.append(Finding(
            "Temperature", "critical", "Frost risk",
            "Temperatures close to or below freezing were recorded. Frost damages leaves, flowers and young fruit.",
            f"{int(frost.sum())} reading(s) below 2 °C; minimum {cold_source.min():.1f} °C",
            "Use frost protection (covers, irrigation before frost nights, wind machines) and watch "
            "the forecast.", "data"))
    elif cold.any():
        result.findings.append(Finding(
            "Temperature", "warning", "Cold stress risk",
            f"Temperatures fall below {profile.temp_stress_low} °C, which slows the growth of {profile.name}.",
            f"{int(cold.sum())} reading(s); minimum {cold_source.min():.1f} °C",
            "Consider covers or tunnels, and delay planting of sensitive crops.", "reference"))
    if not hot.any() and not cold.any():
        result.findings.append(Finding(
            "Temperature", "good", "Temperature suits the crop",
            f"No reading exceeded the stress limits for {profile.name} "
            f"({profile.temp_stress_low}-{profile.temp_stress_high} °C).",
            f"mean {base.mean():.1f} °C, range {base.min():.1f}-{base.max():.1f} °C", "", "reference"))


def _humidity(data: pd.DataFrame, profile: CropProfile, result: FarmAnalysis) -> None:
    hum = _series(data, "air_humidity")
    if hum.empty:
        return
    low, high = profile.humidity_optimal
    result.condition_scores["Humidity"] = round(_share(hum, low, high), 1)
    very_humid = hum > 85
    if very_humid.mean() >= 0.2 or _longest_run(very_humid) >= 3:
        temp = _series(data, "air_temperature")
        warm = not temp.empty and temp.mean() > 15
        result.findings.append(Finding(
            "Humidity", "warning", "Excessive humidity - disease risk",
            "Air humidity stays above 85 % for long periods. Leaves stay wet, which favours fungal "
            "diseases such as mildew and blight" + (", especially at the warm temperatures recorded." if warm else "."),
            f"{very_humid.mean() * 100:.0f} % of readings above 85 %; mean {hum.mean():.1f} %",
            "Improve ventilation (greenhouse vents, plant spacing, pruning), avoid overhead irrigation "
            "in the evening, and inspect leaves for early disease signs.", "data"))
    elif (hum < 30).mean() >= 0.3:
        result.findings.append(Finding(
            "Humidity", "warning", "Very dry air",
            "Air humidity is often below 30 %. Plants lose water quickly and may wilt even when the soil is moist.",
            f"{(hum < 30).mean() * 100:.0f} % of readings below 30 %; mean {hum.mean():.1f} %",
            "Irrigate more often in smaller amounts, use windbreaks or misting where practical.", "data"))


def _weather(data: pd.DataFrame, result: FarmAnalysis) -> None:
    rain = _series(data, "rainfall")
    if not rain.empty:
        heavy = rain > 50
        if heavy.any():
            result.findings.append(Finding(
                "Weather", "warning", "Heavy rainfall events",
                "Days with more than 50 mm of rain can cause waterlogging, erosion and nutrient leaching.",
                f"{int(heavy.sum())} event(s); maximum {rain.max():.1f} mm",
                "Check drainage channels and pause irrigation after heavy rain.", "data"))
        dry_days = _longest_run(rain < 0.5)
        if "timestamp" in data.columns and dry_days >= 14:
            result.findings.append(Finding(
                "Weather", "info", "Long dry spell",
                f"There were {dry_days} consecutive readings without meaningful rain; the crop depends fully on irrigation.",
                f"total rainfall {rain.sum():.1f} mm over {len(rain)} readings", "Make sure the irrigation supply is sufficient.", "data"))
    wind = _series(data, "wind_speed")
    if not wind.empty and (wind > 14).any():
        result.findings.append(Finding(
            "Weather", "warning", "Strong wind",
            "Wind above 14 m/s (about 50 km/h) can break plants, damage greenhouses and increase water loss.",
            f"{int((wind > 14).sum())} reading(s); maximum {wind.max():.1f} m/s",
            "Check windbreaks and greenhouse structures.", "data"))
    if "weather" in data.columns:
        text = data["weather"].dropna().astype(str).str.lower()
        storms = text.str.contains("storm|hail|frost|snow|عاصفة|برد|صقيع").sum()
        if storms:
            result.findings.append(Finding(
                "Weather", "warning", "Severe weather reported",
                "The weather column mentions storms, hail, frost or snow.",
                f"{int(storms)} reading(s)", "Inspect the crop for physical damage.", "data"))


def _irrigation(data: pd.DataFrame, profile: CropProfile, result: FarmAnalysis) -> None:
    soil = data["soil_moisture"] if "soil_moisture" in data.columns else None
    irrigating = None
    if "irrigation_on" in data.columns and data["irrigation_on"].notna().any():
        irrigating = data["irrigation_on"].astype("boolean")
    elif "irrigation_amount" in data.columns and data["irrigation_amount"].notna().any():
        irrigating = (pd.to_numeric(data["irrigation_amount"], errors="coerce") > 0).astype("boolean")
    if irrigating is None:
        return
    low, high = profile.soil_moisture_optimal
    if soil is not None and soil.notna().any():
        valid = soil.notna() & irrigating.notna()
        over = valid & irrigating.fillna(False) & (soil > high)
        under = valid & ~irrigating.fillna(True) & (soil < low * 0.85)
        result.condition_scores["Irrigation match"] = round(float(
            100.0 - (over.sum() + under.sum()) / max(int(valid.sum()), 1) * 100.0), 1)
        if over.sum() >= max(2, 0.1 * valid.sum()):
            result.findings.append(Finding(
                "Irrigation", "warning", "Irrigation while the soil is already wet",
                f"Irrigation was running while soil moisture was above {high} %. This wastes water and "
                "can cause waterlogging.",
                f"{int(over.sum())} of {int(valid.sum())} readings",
                "Use a soil-moisture threshold to stop irrigation, like the Smart Farm hysteresis "
                "controller (ON below the dry limit, OFF above the wet limit).", "reference"))
        if under.sum() >= max(2, 0.1 * valid.sum()):
            result.findings.append(Finding(
                "Irrigation", "warning", "Dry soil without irrigation",
                f"Soil moisture was clearly below {low} % while no irrigation was applied.",
                f"{int(under.sum())} of {int(valid.sum())} readings",
                "Check the irrigation schedule, valves and pump; consider automatic threshold control.", "reference"))
    rain = _series(data, "rainfall")
    if not rain.empty and "rainfall" in data.columns:
        rainy = pd.to_numeric(data["rainfall"], errors="coerce") > 10
        both = int((rainy & irrigating.fillna(False)).sum())
        if both:
            result.findings.append(Finding(
                "Irrigation", "info", "Irrigation on rainy days",
                "Irrigation was applied on days with more than 10 mm of rain.",
                f"{both} reading(s)", "Skip or reduce irrigation after significant rain.", "data"))
    amount = _series(data, "irrigation_amount")
    if not amount.empty:
        result.statistics.setdefault("Irrigation applied", {})["total"] = round(float(amount.sum()), 1)


def _soil_chemistry(data: pd.DataFrame, profile: CropProfile, result: FarmAnalysis) -> None:
    ph = _series(data, "soil_ph")
    if not ph.empty:
        low, high = profile.ph_optimal
        result.condition_scores["Soil pH"] = round(_share(ph, low, high), 1)
        mean = ph.mean()
        if mean < low - 0.3 or mean > high + 0.3:
            result.findings.append(Finding(
                "Soil", "warning", "Soil pH outside the preferred range",
                f"Average pH is {mean:.1f}, while {profile.name} prefers {low}-{high}. "
                + ("Acidic soil limits phosphorus and calcium uptake." if mean < low else
                   "Alkaline soil limits iron, zinc and phosphorus uptake."),
                f"mean pH {mean:.2f}",
                "Apply lime to raise pH" if mean < low else "Use sulphur or acidifying fertilisers and organic matter to lower pH",
                "reference"))
    ec = _series(data, "soil_ec")
    if not ec.empty and ec.mean() > 4:
        result.findings.append(Finding(
            "Soil", "warning", "Salinity risk",
            "Soil electrical conductivity above 4 dS/m indicates saline soil, which reduces water uptake for most crops.",
            f"mean EC {ec.mean():.2f} dS/m", "Leach salts with good-quality water and improve drainage.", "reference"))


def _crop_growth(result: FarmAnalysis, profile: CropProfile) -> None:
    scores = {k: v for k, v in result.condition_scores.items()
              if k in ("Soil moisture", "Temperature", "Humidity") and v == v}
    if not scores:
        return
    overall = float(np.mean(list(scores.values())))
    weakest = min(scores, key=scores.get)
    if overall >= 75:
        severity, title = "good", "Good growing conditions"
        text = "Most readings are inside the preferred ranges for the crop."
    elif overall >= 50:
        severity, title = "info", "Moderate growing conditions"
        text = f"Conditions are acceptable but not optimal; {weakest.lower()} is the main limiting factor."
    else:
        severity, title = "warning", "Potential crop stress"
        text = (f"Fewer than half of the readings are in the preferred ranges. The crop is likely under "
                f"stress, mainly from {weakest.lower()}.")
    result.findings.append(Finding(
        "Crop growth", severity, title, text,
        ", ".join(f"{k}: {v:.0f} % of readings in range" for k, v in scores.items()),
        f"Focus first on {weakest.lower()}." if severity != "good" else "", "reference"))


def _harvest(data: pd.DataFrame, mapped: MappedDataset, profile: CropProfile, result: FarmAnalysis) -> None:
    days = None
    source = ""
    if "days_after_planting" in data.columns and data["days_after_planting"].notna().any():
        days = float(pd.to_numeric(data["days_after_planting"], errors="coerce").dropna().iloc[-1])
        source = "crop age column"
    else:
        planting = mapped.farm_info.get("planting_date")
        if planting is None and "planting_date" in data.columns and data["planting_date"].notna().any():
            planting = data["planting_date"].dropna().iloc[0]
        if planting is not None:
            planted = pd.to_datetime(planting, errors="coerce")
            if pd.notna(planted):
                reference = (data["timestamp"].dropna().max() if "timestamp" in data.columns
                             and data["timestamp"].notna().any() else pd.Timestamp.today().normalize())
                days = float((reference - planted).days)
                source = f"planting date {planted:%Y-%m-%d} to {reference:%Y-%m-%d}"
    stage = None
    if "growth_stage" in data.columns and data["growth_stage"].notna().any():
        stage = str(data["growth_stage"].dropna().iloc[-1])
    if days is None and stage is None:
        result.harvest = {"status": "unknown",
                          "explanation": "Harvest readiness cannot be estimated: no planting date, crop age or growth stage was provided."}
        return
    first, last = profile.maturity_days
    status, explanation = "unknown", ""
    if stage and any(word in stage.lower() for word in ("harvest", "mature", "ripe", "نضج", "حصاد")):
        status, explanation = "ready", f"The latest growth stage is '{stage}'."
    elif days is not None and profile.name != "generic":
        if days >= last:
            status = "ready / overdue"
            explanation = f"The crop is about {days:.0f} days old; {profile.name} usually matures in {first}-{last} days."
        elif days >= first:
            status = "approaching"
            explanation = (f"The crop is about {days:.0f} days old, inside the usual maturity window of "
                           f"{first}-{last} days for {profile.name}. Check fruit/grain maturity in the field.")
        else:
            status = "not ready"
            explanation = (f"The crop is about {days:.0f} days old; about {first - days:.0f} more days are "
                           f"expected before {profile.name} reaches maturity ({first}-{last} days).")
    elif days is not None:
        explanation = f"The crop is about {days:.0f} days old, but without a known crop type the maturity window is unknown."
    elif stage:
        status, explanation = "not ready", f"The latest growth stage is '{stage}', which is not a maturity stage."
    result.harvest = {"status": status, "explanation": explanation, "basis": source or "growth stage",
                      "note": "Estimate from typical maturity periods; confirm by field inspection."}
    if status in ("ready", "ready / overdue", "approaching"):
        result.findings.append(Finding(
            "Harvest", "info", f"Harvest readiness: {status}", explanation, source or (stage or ""),
            "Plan labour and storage; confirm maturity by sampling in the field.", "reference"))


def _patterns(data: pd.DataFrame, result: FarmAnalysis) -> None:
    for name in ("soil_moisture", "air_temperature", "air_humidity"):
        series = _series(data, name)
        if series.empty:
            continue
        label = CANONICAL_FIELDS[name].label
        outliers = _anomalies(series)
        if outliers:
            result.findings.append(Finding(
                "Patterns", "info", f"Unusual {label.lower()} readings",
                f"{outliers} reading(s) are far from the usual values. They may be real events or sensor faults.",
                f"median {series.median():.1f} {CANONICAL_FIELDS[name].unit}",
                "Check the sensor and the dates of these readings.", "data"))
        trend = _trend(data, name)
        if trend:
            spread = float(series.std()) or 1.0
            if abs(trend["change"]) > max(spread, 0.15 * abs(series.mean())):
                direction = "rising" if trend["slope"] > 0 else "falling"
                result.findings.append(Finding(
                    "Patterns", "info", f"{label} is {direction}",
                    f"{label} changed by about {trend['change']:+.1f} {CANONICAL_FIELDS[name].unit} over the "
                    f"period ({trend['slope']:+.2f} per {trend['per']}).",
                    f"from about {series.iloc[:3].mean():.1f} to {series.iloc[-3:].mean():.1f}",
                    "Watch whether this trend continues.", "data"))


def report_markdown(report: Dict[str, object]) -> str:
    """Render a saved analysis (``FarmAnalysis.to_dict()`` + metadata) as Markdown."""
    icons = {"critical": "🔴", "warning": "🟠", "info": "🔵", "good": "🟢"}
    lines = [
        f"# Farm analysis report - {report.get('farm_name', '')}",
        "",
        f"- Saved: {report.get('saved', '-')}",
        f"- Data origin: {report.get('data_origin', '-')}",
        f"- Crop: {report.get('crop', '-')} (reference profile: {report.get('crop_profile', '-')})",
        f"- Readings: {report.get('readings', '-')}, period: {report.get('period', '-')}",
        f"- Overall condition score: {report.get('overall_score', '-')} % of readings in reference ranges",
        "",
        "> External farm data. Not connected to the Smart Farm hardware models "
        "(LoRa link, VHDL/SystemC controller, pump).",
        "",
        "## Findings",
    ]
    for finding in report.get("findings", []):
        lines.append(f"### {icons.get(finding['severity'], '')} {finding['title']} ({finding['severity']})")
        lines.append(finding["explanation"])
        if finding.get("evidence"):
            lines.append(f"\n*Evidence:* {finding['evidence']}")
        if finding.get("recommendation"):
            lines.append(f"\n*Recommendation:* {finding['recommendation']}")
        lines.append(f"\n*Basis:* {'measured data' if finding.get('basis') == 'data' else 'data compared with general crop reference ranges'}\n")
    harvest = report.get("harvest") or {}
    if harvest:
        lines += ["## Harvest readiness", f"**{harvest.get('status', 'unknown')}** - {harvest.get('explanation', '')}", ""]
    if report.get("condition_scores"):
        lines += ["## Condition scores", "| Dimension | Readings in range (%) |", "|---|---|"]
        lines += [f"| {k} | {v} |" for k, v in report["condition_scores"].items()]
        lines.append("")
    for title, key in (("Assumptions", "assumptions"), ("Missing information", "missing")):
        if report.get(key):
            lines += [f"## {title}"] + [f"- {item}" for item in report[key]] + [""]
    return "\n".join(lines)
