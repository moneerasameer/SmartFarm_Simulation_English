"""Automatic understanding of an external dataset.

Steps (each one is reported to the user):

1. detect the data type of every column (number, date, yes/no, text);
2. match column names to canonical fields (synonyms, Arabic included);
3. detect the unit of each matched column from its header or, when the header
   has no unit, from the value range - an inferred unit is an *assumption*;
4. convert to the canonical unit and record the conversion;
5. extract farm-level information (name, location, crop, soil type...) from
   metadata lines, information sheets and constant columns;
6. report missing, unparseable, out-of-range and inconsistent values, and
   explain what each missing piece of information prevents.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd

from .ingest import RawDataset
from .model import CANONICAL_FIELDS, FIELD_GROUPS, FieldSpec

# Fields that describe the farm rather than a time series.
FARM_LEVEL_FIELDS = ("farm_name", "location", "latitude", "longitude", "crop", "soil_type",
                     "planting_date", "area", "field_id")

# What each missing group prevents - used in the "missing information" report.
MISSING_EXPLANATIONS: Dict[str, str] = {
    "soil_moisture": "soil-moisture problems and irrigation needs cannot be assessed",
    "air_temperature": "heat/frost risk and crop temperature stress cannot be assessed",
    "air_humidity": "excessive-humidity (disease) risk cannot be assessed",
    "rainfall": "rain cannot be separated from irrigation, so water-balance advice is limited",
    "irrigation": "irrigation problems (over/under-watering) cannot be checked against soil moisture",
    "crop": "general reference ranges are used instead of crop-specific ones",
    "location": "the farm cannot be placed geographically and regional climate cannot be considered",
    "timestamp": "trends are computed per reading instead of per day, and data gaps cannot be found",
    "maturity": "harvest readiness cannot be estimated (needs planting date, crop age or growth stage)",
    "yield": "production performance cannot be evaluated or compared",
    "soil_chemistry": "soil fertility (pH, salinity, N-P-K) cannot be evaluated",
}


@dataclass
class ColumnReport:
    original: str
    detected_type: str
    field: Optional[str]
    confidence: float
    unit: str = ""
    conversion: str = ""
    note: str = ""


@dataclass
class MappedDataset:
    """An external dataset expressed in the common data model."""

    source_name: str
    source_format: str
    data: pd.DataFrame
    farm_info: Dict[str, str] = field(default_factory=dict)
    columns: List[ColumnReport] = field(default_factory=list)
    unmapped: List[str] = field(default_factory=list)
    issues: List[str] = field(default_factory=list)
    missing: List[Tuple[str, str]] = field(default_factory=list)
    assumptions: List[str] = field(default_factory=list)
    notes: List[str] = field(default_factory=list)

    def available_fields(self) -> List[str]:
        return [c for c in self.data.columns if self.data[c].notna().any()]

    def summary_by_group(self) -> Dict[str, List[str]]:
        groups: Dict[str, List[str]] = {}
        for name in self.available_fields():
            spec = CANONICAL_FIELDS.get(name)
            if spec:
                groups.setdefault(FIELD_GROUPS[spec.group], []).append(spec.label)
        for name in self.farm_info:
            spec = CANONICAL_FIELDS.get(name)
            if spec and spec.label not in groups.get(FIELD_GROUPS[spec.group], []):
                groups.setdefault(FIELD_GROUPS[spec.group], []).append(spec.label)
        return groups


# ---------------------------------------------------------------------------
# Header normalisation and matching
# ---------------------------------------------------------------------------
_UNIT_IN_HEADER = re.compile(r"[\(\[]([^\)\]]{1,15})[\)\]]")


def normalise(text: str) -> str:
    """Lower case, remove accents/punctuation, collapse spaces (keeps Arabic)."""
    text = unicodedata.normalize("NFKD", str(text))
    text = "".join(ch for ch in text if not unicodedata.combining(ch) or "؀" <= ch <= "ۿ")
    text = text.lower().replace("°", " ")
    text = re.sub(r"[_\-./\\:#%]+", " ", text)
    text = re.sub(r"[^\w؀-ۿ ]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def split_header(header: str) -> Tuple[str, str]:
    """Return (name without unit, unit hint) for a column header."""
    unit_match = _UNIT_IN_HEADER.search(header)
    unit = unit_match.group(1).strip() if unit_match else ""
    name = _UNIT_IN_HEADER.sub(" ", header)
    if "%" in header and not unit:
        unit = "%"
    # Trailing unit tokens such as "temp_f", "rain_mm", "temperature c".
    tail = re.search(r"[\s_\-](f|c|k|mm|cm|in|inch|inches|kmh|mph|ms|pct|percent)$", name.strip(), re.I)
    if tail and not unit:
        unit = tail.group(1)
        name = name.strip()[: tail.start()]
    return normalise(name), unit.lower()


def match_field(name: str) -> Tuple[Optional[str], float]:
    """Best canonical field for a normalised column name, with a confidence."""
    if not name:
        return None, 0.0
    words = name.split()
    best: Tuple[Optional[str], float, int] = (None, 0.0, 0)
    for spec in CANONICAL_FIELDS.values():
        for synonym in spec.synonyms:
            syn = normalise(synonym)
            if name == syn or name == spec.name.replace("_", " "):
                score = 1.0
            elif len(syn) <= 3:
                continue  # very short synonyms (n, p, k, ph, rh) only match exactly
            elif re.search(rf"(^| ){re.escape(syn)}( |$)", name):
                score = 0.75 + 0.2 * min(len(syn) / max(len(name), 1), 1.0)
            elif len(words) == 1 and len(syn.split()) == 1 and len(syn) >= 4 and name.startswith(syn):
                score = 0.6
            else:
                continue
            if score > best[1] or (score == best[1] and len(syn) > best[2]):
                best = (spec.name, score, len(syn))
    return best[0], round(best[1], 2)


# ---------------------------------------------------------------------------
# Value parsing
# ---------------------------------------------------------------------------
_NUMBER = re.compile(r"[-+]?\d+(?:[.,]\d+)?(?:[eE][-+]?\d+)?")
_TRUE = {"true", "1", "yes", "y", "on", "open", "active", "irrigating", "نعم", "تشغيل"}
_FALSE = {"false", "0", "no", "n", "off", "closed", "inactive", "idle", "لا", "إيقاف"}
_MISSING_TOKENS = {"", "na", "n/a", "nan", "none", "null", "-", "--", "?", "missing", "nd"}


def parse_numbers(series: pd.Series) -> Tuple[pd.Series, int]:
    """Parse numbers tolerant of units, spaces and decimal commas.

    Returns the numeric series and how many non-empty cells could not be parsed.
    """
    def convert(value):
        if value is None or (isinstance(value, float) and np.isnan(value)):
            return np.nan
        if isinstance(value, (int, float, np.number)) and not isinstance(value, bool):
            return float(value)
        text = str(value).strip()
        if text.lower() in _MISSING_TOKENS:
            return np.nan
        text = text.replace("−", "-").replace(" ", "")
        if re.fullmatch(r"[-+]?\d{1,3}(,\d{3})+(\.\d+)?", text):
            text = text.replace(",", "")
        match = _NUMBER.search(text)
        if not match:
            return "BAD"
        return float(match.group(0).replace(",", "."))

    converted = series.map(convert)
    bad = int((converted == "BAD").sum())
    return pd.to_numeric(converted.where(converted != "BAD", np.nan), errors="coerce"), bad


def parse_bool(series: pd.Series) -> Tuple[pd.Series, int]:
    def convert(value):
        if value is None or (isinstance(value, float) and np.isnan(value)):
            return None
        text = str(value).strip().lower()
        if text in _MISSING_TOKENS:
            return None
        if text in _TRUE:
            return True
        if text in _FALSE:
            return False
        return "BAD"

    converted = series.map(convert)
    bad = int((converted == "BAD").sum())
    return converted.where(converted != "BAD", None), bad


def parse_dates(series: pd.Series) -> Tuple[pd.Series, int]:
    text = series.astype("string").str.strip()
    present = text.notna() & ~text.str.lower().isin(_MISSING_TOKENS)
    candidates = []
    for dayfirst in (False, True):
        try:
            parsed = pd.to_datetime(text.where(present), errors="coerce", dayfirst=dayfirst,
                                    format="mixed")
        except (TypeError, ValueError):
            parsed = pd.to_datetime(text.where(present), errors="coerce", dayfirst=dayfirst)
        candidates.append(parsed)
    # Most values parsed wins; on a tie prefer the reading that keeps the rows
    # in chronological order (e.g. 01/06, 02/06 ... as day/month).
    parsed = max(candidates, key=lambda s: (int(s.notna().sum()),
                                            bool(s.dropna().is_monotonic_increasing)))
    if getattr(parsed.dt, "tz", None) is not None:
        parsed = parsed.dt.tz_localize(None)
    bad = int((present & parsed.isna()).sum())
    return parsed, bad


def detect_type(series: pd.Series) -> str:
    """Detect the data type of a raw (string) column."""
    values = series.dropna().astype(str).str.strip()
    values = values[~values.str.lower().isin(_MISSING_TOKENS)]
    if values.empty:
        return "empty"
    sample = values.head(500)
    lowered = sample.str.lower()
    if lowered.isin(_TRUE | _FALSE).mean() >= 0.9 and lowered.nunique() <= 4:
        return "yes/no"
    numeric, bad = parse_numbers(sample)
    if numeric.notna().mean() >= 0.85 and sample.str.contains(r"\d").mean() >= 0.85:
        # Dates written like 2026-05-01 would parse as numbers: check first.
        if sample.str.match(r"^\d{4}[-/]\d{1,2}[-/]\d{1,2}").mean() >= 0.8 or \
           sample.str.match(r"^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}").mean() >= 0.8:
            return "date"
        return "number"
    dates, _ = parse_dates(sample)
    if dates.notna().mean() >= 0.8 and sample.str.contains(r"\d").mean() >= 0.8:
        return "date"
    return "text"


# ---------------------------------------------------------------------------
# Units
# ---------------------------------------------------------------------------
def _unit_conversion(field_name: str, unit: str, values: pd.Series) -> Tuple[pd.Series, str, str, Optional[str]]:
    """Convert values to the canonical unit.

    Returns (values, unit label as detected, conversion text, assumption or None).
    """
    u = unit.replace(" ", "").replace("°", "").lower()
    clean = values.dropna()
    assumption = None

    if field_name in ("air_temperature", "temp_max", "temp_min", "soil_temperature"):
        if u in ("f", "degf", "fahrenheit"):
            return (values - 32.0) * 5.0 / 9.0, "°F", "°F → °C", None
        if u in ("k", "kelvin"):
            return values - 273.15, "K", "K → °C", None
        if u in ("c", "degc", "celsius", "°c"):
            return values, "°C", "", None
        if not clean.empty and clean.median() > 200:
            return values - 273.15, "K (inferred)", "K → °C", (
                f"{CANONICAL_FIELDS[field_name].label}: no unit given and values are around "
                f"{clean.median():.0f}, so Kelvin was assumed.")
        if not clean.empty and clean.median() > 45:
            assumption = (f"{CANONICAL_FIELDS[field_name].label}: no unit given and the median is "
                          f"{clean.median():.1f}, which is implausible in °C, so Fahrenheit was assumed.")
            return (values - 32.0) * 5.0 / 9.0, "°F (inferred)", "°F → °C", assumption
        return values, "°C (assumed)", "", None

    if field_name in ("soil_moisture", "air_humidity"):
        if u in ("fraction", "m3/m3", "m³/m³", "ratio") or (u not in ("%", "pct", "percent")
                                                            and not clean.empty and clean.max() <= 1.0):
            note = None if u else (f"{CANONICAL_FIELDS[field_name].label}: all values are between 0 and 1, "
                                   "so they were read as fractions and multiplied by 100.")
            return values * 100.0, "fraction" if u else "fraction (inferred)", "× 100 → %", note
        return values, "%", "", None

    if field_name in ("rainfall", "irrigation_amount"):
        if u in ("in", "inch", "inches"):
            return values * 25.4, "in", "in → mm", None
        if u == "cm":
            return values * 10.0, "cm", "cm → mm", None
        if u in ("m3/ha", "m³/ha"):
            return values / 10.0, "m³/ha", "m³/ha → mm", None
        if u in ("l/m2", "l/m²", "mm", ""):
            return values, "mm" if u != "" else "mm (assumed)", "", None
        return values, unit, "", f"{CANONICAL_FIELDS[field_name].label}: unknown unit '{unit}', kept as reported."

    if field_name == "wind_speed":
        factors = {"km/h": 1 / 3.6, "kmh": 1 / 3.6, "kph": 1 / 3.6, "mph": 0.44704, "kn": 0.514444,
                   "knots": 0.514444, "kt": 0.514444}
        if u in factors:
            return values * factors[u], unit, f"{unit} → m/s", None
        return values, "m/s" if u in ("m/s", "ms") else "m/s (assumed)", "", None

    if field_name == "yield":
        factors = {"t/ha": 1000.0, "ton/ha": 1000.0, "tonnes/ha": 1000.0, "kg/ha": 1.0,
                   "lb/ac": 1.12085, "lb/acre": 1.12085, "kg/dunum": 10.0, "kg/dunam": 10.0,
                   "kg/donum": 10.0, "t/acre": 2471.05}
        if u in factors:
            return values * factors[u], unit, "" if factors[u] == 1 else f"{unit} → kg/ha", None
        return values, unit or "unknown", "", (
            f"Yield: unit '{unit or 'not given'}' is not a per-area unit; values were kept as reported "
            "and are not compared between farms.")

    if field_name == "area":
        factors = {"ha": 1.0, "hectare": 1.0, "hectares": 1.0, "acre": 0.404686, "acres": 0.404686,
                   "ac": 0.404686, "m2": 1e-4, "m²": 1e-4, "dunum": 0.1, "dunam": 0.1, "donum": 0.1,
                   "دونم": 0.1, "feddan": 0.42}
        if u in factors:
            return values * factors[u], unit, "" if factors[u] == 1 else f"{unit} → ha", None
        return values, "ha (assumed)", "", None

    if field_name == "soil_ec":
        if u in ("us/cm", "µs/cm", "μs/cm"):
            return values / 1000.0, unit, "µS/cm → dS/m", None
        return values, unit or "dS/m (assumed)", "", None

    return values, unit or CANONICAL_FIELDS[field_name].unit, "", None


# ---------------------------------------------------------------------------
# Farm-level information
# ---------------------------------------------------------------------------
def _farm_info_from_metadata(metadata: Dict[str, str]) -> Tuple[Dict[str, str], List[str]]:
    info: Dict[str, str] = {}
    assumptions: List[str] = []
    for key, value in metadata.items():
        name, unit = split_header(key)
        field_name, score = match_field(name)
        if field_name in FARM_LEVEL_FIELDS and score >= 0.75 and field_name not in info:
            text = str(value).strip()
            if field_name == "area":
                number, _ = parse_numbers(pd.Series([text]))
                inline_unit = re.sub(r"[-+\d.,\s]+", "", text) or unit
                if number.notna().iloc[0]:
                    converted, _, conversion, note = _unit_conversion("area", inline_unit, number)
                    text = f"{converted.iloc[0]:.3f}"
                    if note:
                        assumptions.append(note)
            info[field_name] = text
    return info, assumptions


# ---------------------------------------------------------------------------
# Main entry point
# ---------------------------------------------------------------------------
def map_dataset(raw: RawDataset) -> MappedDataset:
    """Map a raw dataset onto the common agricultural data model."""
    table = raw.main_table
    result = MappedDataset(raw.file_name, raw.file_format, pd.DataFrame(index=table.index),
                           notes=list(raw.notes))
    info, meta_assumptions = _farm_info_from_metadata(raw.metadata)
    result.farm_info.update(info)
    result.assumptions.extend(meta_assumptions)

    # 1-2. detect types and candidate fields
    candidates: List[Tuple[str, str, str, Optional[str], float]] = []
    for column in table.columns:
        name, unit = split_header(column)
        detected = detect_type(table[column])
        field_name, score = match_field(name)
        spec: Optional[FieldSpec] = CANONICAL_FIELDS.get(field_name) if field_name else None
        if spec is not None:
            compatible = (
                detected == "empty"
                or (spec.kind == "number" and detected == "number")
                or (spec.kind == "date" and detected in ("date", "text", "number"))
                or (spec.kind == "text")
                or (spec.kind == "bool" and detected in ("yes/no", "number", "text"))
            )
            if not compatible:
                field_name, score = None, 0.0
        candidates.append((column, unit, detected, field_name, score))

    # Content-based fallback: an unrecognised column full of dates becomes the
    # time axis when no column is named like one.
    if not any(field_name == "timestamp" for *_, field_name, _ in candidates):
        for index, (column, unit, detected, field_name, score) in enumerate(candidates):
            if detected == "date" and field_name is None:
                candidates[index] = (column, unit, detected, "timestamp", 0.6)
                result.notes.append(f"'{column}' was recognised as the date column from its contents.")
                break

    # A field is assigned to its best-scoring column only.
    best_for_field: Dict[str, Tuple[str, float]] = {}
    for column, _, _, field_name, score in candidates:
        if field_name and score >= 0.6:
            if field_name not in best_for_field or score > best_for_field[field_name][1]:
                best_for_field[field_name] = (column, score)

    for column, unit, detected, field_name, score in candidates:
        report = ColumnReport(column, detected, None, 0.0, unit)
        if not field_name or best_for_field.get(field_name, (None,))[0] != column:
            if field_name:
                report.note = f"also looks like '{CANONICAL_FIELDS[field_name].label}', but another column matched better"
            elif detected != "empty":
                report.note = "not recognised - kept in the original file only"
            result.unmapped.append(column)
            result.columns.append(report)
            continue
        spec = CANONICAL_FIELDS[field_name]
        report.field, report.confidence = field_name, score
        series = table[column]
        if spec.kind == "number":
            values, bad = parse_numbers(series)
            values, unit_label, conversion, assumption = _unit_conversion(field_name, unit, values)
            report.unit, report.conversion = unit_label, conversion
            if assumption:
                result.assumptions.append(assumption)
            elif "(assumed)" in unit_label:
                result.assumptions.append(
                    f"'{column}': no unit in the header; values are in a plausible range for "
                    f"{unit_label.replace(' (assumed)', '')}, which was assumed.")
            if bad:
                result.issues.append(f"'{column}': {bad} value(s) are not numbers and were ignored.")
            if spec.valid_range:
                low, high = spec.valid_range
                outside = values.notna() & ((values < low) | (values > high))
                if outside.any():
                    result.issues.append(
                        f"'{column}': {int(outside.sum())} value(s) outside the plausible range "
                        f"{low:g}-{high:g} {spec.unit} were set aside (kept in the original file).")
                    values = values.where(~outside)
            result.data[field_name] = values
        elif spec.kind == "date":
            values, bad = parse_dates(series)
            if bad:
                result.issues.append(f"'{column}': {bad} value(s) could not be read as dates.")
            result.data[field_name] = values
        elif spec.kind == "bool":
            values, bad = parse_bool(series)
            if bad:
                numeric, _ = parse_numbers(series)
                if numeric.notna().mean() > 0.8:
                    values, bad = numeric.gt(0).where(numeric.notna(), None), 0
            if bad:
                result.issues.append(f"'{column}': {bad} value(s) are not recognisable on/off states.")
            result.data[field_name] = values
        else:
            values = series.astype("string").str.strip()
            values = values.where(~values.str.lower().isin(_MISSING_TOKENS))
            result.data[field_name] = values
        if score < 0.8:
            report.note = "matched by partial name - please confirm"
        result.columns.append(report)

    # 5. farm-level fields that are constant in the table become farm information
    for field_name in FARM_LEVEL_FIELDS:
        if field_name in result.data.columns:
            distinct = result.data[field_name].dropna().astype(str).unique()
            if len(distinct) == 1 and field_name not in result.farm_info:
                result.farm_info[field_name] = distinct[0]
            elif len(distinct) > 1 and field_name in ("crop", "location", "farm_name"):
                result.notes.append(
                    f"{len(distinct)} different {CANONICAL_FIELDS[field_name].label.lower()} values found: "
                    + ", ".join(map(str, distinct[:6])) + ("..." if len(distinct) > 6 else ""))
                if field_name == "crop" and "crop" not in result.farm_info:
                    result.farm_info["crop"] = ", ".join(map(str, distinct[:6]))
    if "latitude" in result.farm_info and "longitude" in result.farm_info and "location" not in result.farm_info:
        result.farm_info["location"] = f"{float(result.farm_info['latitude']):.4f}, {float(result.farm_info['longitude']):.4f}"

    _consistency_checks(result)
    _missing_information(result)
    return result


def _consistency_checks(result: MappedDataset) -> None:
    data = result.data
    if data.empty:
        result.issues.append("No measurement table was found; only farm information is available.")
        return
    if "temp_min" in data and "temp_max" in data:
        wrong = (data["temp_min"] > data["temp_max"]).sum()
        if wrong:
            result.issues.append(f"{int(wrong)} row(s) have a minimum temperature above the maximum temperature.")
    if "air_temperature" not in data and {"temp_min", "temp_max"} <= set(data.columns):
        data["air_temperature"] = (data["temp_min"] + data["temp_max"]) / 2.0
        result.assumptions.append("Air temperature was estimated as the mean of the daily minimum and maximum.")
    if "timestamp" in data:
        stamps = data["timestamp"].dropna()
        duplicates = int(stamps.duplicated().sum())
        if duplicates:
            result.issues.append(f"{duplicates} repeated date/time value(s) were found.")
        if len(stamps) > 2 and not stamps.is_monotonic_increasing:
            result.issues.append("Rows are not in chronological order; they are sorted for the analysis.")
        if len(stamps) > 3:
            steps = stamps.sort_values().diff().dropna()
            typical = steps.median()
            if typical > pd.Timedelta(0):
                gaps = int((steps > typical * 3).sum())
                if gaps:
                    result.issues.append(
                        f"{gaps} gap(s) longer than three times the usual interval ({typical}) were found in the time series.")
    for name in data.columns:
        spec = CANONICAL_FIELDS.get(name)
        if spec and spec.kind == "number" and name not in FARM_LEVEL_FIELDS:
            missing = int(data[name].isna().sum())
            if missing and len(data) > 0:
                result.issues.append(
                    f"{spec.label}: {missing} of {len(data)} reading(s) missing ({100 * missing / len(data):.0f} %).")
            series = data[name].dropna()
            if len(series) >= 5 and series.nunique() == 1:
                result.issues.append(f"{spec.label}: every reading is identical ({series.iloc[0]:g}) - possible stuck sensor.")


def _missing_information(result: MappedDataset) -> None:
    present = set(result.available_fields()) | set(result.farm_info)
    checks = [
        ("Soil moisture", {"soil_moisture"}, "soil_moisture"),
        ("Air temperature", {"air_temperature", "temp_max", "temp_min"}, "air_temperature"),
        ("Air humidity", {"air_humidity"}, "air_humidity"),
        ("Rainfall", {"rainfall", "weather"}, "rainfall"),
        ("Irrigation data", {"irrigation_amount", "irrigation_on"}, "irrigation"),
        ("Crop type", {"crop"}, "crop"),
        ("Farm location", {"location", "latitude"}, "location"),
        ("Date / time", {"timestamp"}, "timestamp"),
        ("Crop maturity data", {"planting_date", "days_after_planting", "growth_stage"}, "maturity"),
        ("Yield / production", {"yield"}, "yield"),
        ("Soil chemistry", {"soil_ph", "soil_ec", "nitrogen", "phosphorus", "potassium"}, "soil_chemistry"),
    ]
    for label, fields, key in checks:
        if not present & fields:
            result.missing.append((label, MISSING_EXPLANATIONS[key]))
