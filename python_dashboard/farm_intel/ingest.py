"""Safe reading of uploaded farm files (CSV, XLSX, JSON, PDF).

Readers only *parse* data: no macro, formula or embedded script is executed.
Each reader returns one or more raw tables plus free-text metadata
(``key: value`` lines found in the file) so the mapping step can find the farm
name, location or crop even when they are not table columns.
"""

from __future__ import annotations

import csv
import io
import json
import re
from dataclasses import dataclass, field
from typing import Dict, List, Optional

import pandas as pd

MAX_FILE_BYTES = 20 * 1024 * 1024  # 20 MB
MAX_ROWS = 200_000
MAX_JSON_DEPTH = 20
SUPPORTED_EXTENSIONS = {".csv": "CSV", ".xlsx": "Excel", ".json": "JSON", ".pdf": "PDF"}


class IngestError(Exception):
    """Raised when an uploaded file is rejected or cannot be read."""


@dataclass
class RawDataset:
    """What a reader extracted from a file, before mapping."""

    file_name: str
    file_format: str
    tables: List[pd.DataFrame] = field(default_factory=list)
    metadata: Dict[str, str] = field(default_factory=dict)
    notes: List[str] = field(default_factory=list)

    @property
    def main_table(self) -> pd.DataFrame:
        """The largest table found (empty frame when none)."""
        if not self.tables:
            return pd.DataFrame()
        return max(self.tables, key=lambda table: table.shape[0] * max(table.shape[1], 1))


def _extension(name: str) -> str:
    match = re.search(r"(\.[A-Za-z0-9]+)$", name or "")
    return match.group(1).lower() if match else ""


def validate_upload(file_name: str, content: bytes) -> str:
    """Check size, extension and file signature. Returns the format label."""
    ext = _extension(file_name)
    if ext not in SUPPORTED_EXTENSIONS:
        raise IngestError(
            f"'{file_name}': unsupported file type '{ext or 'none'}'. "
            f"Supported: {', '.join(sorted(SUPPORTED_EXTENSIONS))}."
        )
    if not content:
        raise IngestError(f"'{file_name}' is empty.")
    if len(content) > MAX_FILE_BYTES:
        raise IngestError(
            f"'{file_name}' is {len(content) / 1e6:.1f} MB; the limit is {MAX_FILE_BYTES / 1e6:.0f} MB."
        )
    if ext == ".xlsx" and not content.startswith(b"PK"):
        raise IngestError(f"'{file_name}' is not a valid .xlsx workbook (wrong file signature).")
    if ext == ".pdf" and not content.lstrip()[:5] == b"%PDF-":
        raise IngestError(f"'{file_name}' is not a valid PDF (wrong file signature).")
    if ext in (".csv", ".json") and b"\x00" in content[:4096]:
        raise IngestError(f"'{file_name}' looks like a binary file, not text.")
    return SUPPORTED_EXTENSIONS[ext]


def _decode(content: bytes) -> str:
    for encoding in ("utf-8-sig", "cp1256", "latin-1"):
        try:
            return content.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise IngestError("The text encoding of the file could not be recognised.")


_META_LINE = re.compile(r"^\s*([A-Za-z؀-ۿ][\w ؀-ۿ/().-]{1,40}?)\s*[:=]\s*(.+?)\s*$")


def _metadata_from_lines(lines: List[str]) -> Dict[str, str]:
    meta: Dict[str, str] = {}
    for line in lines:
        match = _META_LINE.match(line)
        if match and "," not in match.group(1):
            key, value = match.group(1).strip(), match.group(2).strip()
            if key and value and key not in meta:
                meta[key] = value[:200]
    return meta


def _read_delimited(text: str, name: str) -> RawDataset:
    lines = text.splitlines()
    content_lines = [line for line in lines if line.strip()]
    if not content_lines:
        raise IngestError(f"'{name}' contains no data table.")
    # The separator is the one that gives the most stable (and > 1) column
    # count over the end of the file, where the table certainly is.
    tail = content_lines[-50:]
    best_sep, best_cols, best_share = ",", 0, 0.0
    for candidate in (",", ";", "\t", "|"):
        counts = pd.Series([next(csv.reader([line], delimiter=candidate)).__len__() for line in tail])
        mode = int(counts.mode().iloc[0])
        share = float((counts == mode).mean())
        if mode > 1 and (share > best_share or (share == best_share and mode > best_cols)):
            best_sep, best_cols, best_share = candidate, mode, share
    sep = best_sep
    # Lines before the header (same column count as the table) are metadata,
    # e.g. "Farm: Green Valley" or "Location: Jenin, Palestine".
    meta_lines: List[str] = []
    start = 0
    for index, line in enumerate(lines[:40]):
        if not line.strip() or line.lstrip().startswith("#"):
            start = index + 1
            continue
        if best_cols > 1 and len(next(csv.reader([line], delimiter=sep))) == best_cols:
            break
        meta_lines.append(line)
        start = index + 1
    body = "\n".join(lines[start:])
    if not body.strip():
        raise IngestError(f"'{name}' contains no data table.")
    try:
        table = pd.read_csv(io.StringIO(body), sep=sep, nrows=MAX_ROWS + 1, dtype=str,
                            skipinitialspace=True, on_bad_lines="skip")
    except Exception as exc:  # noqa: BLE001 - reported to the user
        raise IngestError(f"'{name}' could not be parsed as a table: {exc}") from exc
    raw = RawDataset(name, "CSV", [table], _metadata_from_lines(meta_lines))
    expected_rows = sum(1 for line in body.splitlines()[1:] if line.strip())
    if len(table) < min(expected_rows, MAX_ROWS):
        raw.notes.append(f"{expected_rows - len(table)} malformed line(s) with a wrong number of fields were skipped.")
    if meta_lines:
        raw.notes.append(f"{len(meta_lines)} information line(s) above the table were read as farm information.")
    if sep != ",":
        raw.notes.append(f"Detected '{sep}' as the column separator.")
    if len(table) > MAX_ROWS:
        raw.tables = [table.head(MAX_ROWS)]
        raw.notes.append(f"Only the first {MAX_ROWS} rows were imported.")
    return raw


def _read_excel(content: bytes, name: str) -> RawDataset:
    try:
        sheets = pd.read_excel(io.BytesIO(content), sheet_name=None, dtype=str,
                               engine="openpyxl", nrows=MAX_ROWS)
    except ImportError as exc:
        raise IngestError("Reading Excel files needs the 'openpyxl' package.") from exc
    except Exception as exc:  # noqa: BLE001
        raise IngestError(f"'{name}' could not be read as an Excel workbook: {exc}") from exc
    raw = RawDataset(name, "Excel")
    for sheet_name, table in sheets.items():
        table = table.dropna(how="all").dropna(axis=1, how="all")
        if table.empty:
            continue
        if table.shape[1] == 2 and table.shape[0] <= 40:
            # A two-column sheet is usually a "property / value" information sheet.
            first = table.columns[0]
            pairs = {str(k).strip(): str(v).strip() for k, v in zip(table[first], table.iloc[:, 1])
                     if pd.notna(k) and pd.notna(v)}
            pairs.setdefault(str(first).strip(), str(table.columns[1]).strip())
            raw.metadata.update(pairs)
            raw.notes.append(f"Sheet '{sheet_name}' read as farm information (property/value).")
            continue
        table.attrs["sheet"] = sheet_name
        raw.tables.append(table)
    if len(raw.tables) > 1:
        raw.notes.append(f"{len(raw.tables)} data sheets found; the largest one is analysed.")
    return raw


def _json_depth(value, depth: int = 0) -> int:
    if depth > MAX_JSON_DEPTH:
        return depth
    if isinstance(value, dict):
        return max([_json_depth(v, depth + 1) for v in value.values()] or [depth])
    if isinstance(value, list):
        return max([_json_depth(v, depth + 1) for v in value[:50]] or [depth])
    return depth


def _read_json(text: str, name: str) -> RawDataset:
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise IngestError(f"'{name}' is not valid JSON: {exc}") from exc
    if _json_depth(data) > MAX_JSON_DEPTH:
        raise IngestError(f"'{name}' is nested too deeply to be a farm dataset.")
    raw = RawDataset(name, "JSON")
    records = None
    if isinstance(data, list):
        records = data
    elif isinstance(data, dict):
        # Scalars at the top level are farm information; the first list of
        # objects is the measurement table.
        for key, value in data.items():
            if isinstance(value, (str, int, float)) and not isinstance(value, bool):
                raw.metadata[str(key)] = str(value)
            elif isinstance(value, dict) and records is None:
                for sub_key, sub_value in value.items():
                    if isinstance(sub_value, (str, int, float)):
                        # {"farm": {"name": ...}} -> "farm name"
                        meta_key = (f"{key} {sub_key}" if str(sub_key).lower() in ("name", "id")
                                    else str(sub_key))
                        raw.metadata[meta_key] = str(sub_value)
                    elif isinstance(sub_value, list) and sub_value and isinstance(sub_value[0], dict):
                        records = sub_value
            elif isinstance(value, list) and value and isinstance(value[0], dict) and records is None:
                records = value
                raw.notes.append(f"Measurements read from the '{key}' list.")
    if records:
        table = pd.json_normalize(records[:MAX_ROWS], sep=" ")
        raw.tables.append(table.astype(str).where(table.notna(), None))
    elif not raw.metadata:
        raise IngestError(f"'{name}' does not contain farm records or farm information.")
    return raw


_TABLE_SPLIT = re.compile(r"\s{2,}|\t|\s*[;|,]\s*")


def _read_pdf(content: bytes, name: str) -> RawDataset:
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise IngestError("Reading PDF files needs the 'pypdf' package.") from exc
    try:
        reader = PdfReader(io.BytesIO(content))
        if reader.is_encrypted:
            raise IngestError(f"'{name}' is password protected.")
        pages = [page.extract_text() or "" for page in reader.pages[:50]]
    except IngestError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise IngestError(f"'{name}' could not be read as a PDF: {exc}") from exc

    lines = [line.strip() for text in pages for line in text.splitlines() if line.strip()]
    raw = RawDataset(name, "PDF")
    if not lines:
        raw.notes.append("No text layer was found (scanned PDF?). OCR is not performed.")
        return raw
    raw.metadata = _metadata_from_lines(lines)

    # Find the longest block of consecutive lines that split into the same
    # number (>= 2) of cells: that block is treated as a table with a header.
    best: List[List[str]] = []
    current: List[List[str]] = []
    for line in lines:
        cells = [cell for cell in _TABLE_SPLIT.split(line) if cell != ""]
        if len(cells) >= 2 and (not current or len(cells) == len(current[0])):
            current.append(cells)
        else:
            if len(current) > len(best):
                best = current
            current = [cells] if len(cells) >= 2 else []
    if len(current) > len(best):
        best = current
    if len(best) >= 3:
        raw.tables.append(pd.DataFrame(best[1:], columns=best[0]))
        raw.notes.append(f"A table with {len(best) - 1} rows was extracted from the PDF text.")
    else:
        raw.notes.append("No measurement table was found in the PDF text; only farm information was read.")
    raw.notes.append("PDF extraction is best-effort: check the mapped values against the original.")
    return raw


def read_upload(file_name: str, content: bytes) -> RawDataset:
    """Validate and parse an uploaded file."""
    file_format = validate_upload(file_name, content)
    if file_format == "CSV":
        raw = _read_delimited(_decode(content), file_name)
    elif file_format == "Excel":
        raw = _read_excel(content, file_name)
    elif file_format == "JSON":
        raw = _read_json(_decode(content), file_name)
    else:
        raw = _read_pdf(content, file_name)
    # Strip whitespace from headers; drop fully empty columns.
    cleaned = []
    for table in raw.tables:
        table = table.copy()
        table.columns = [str(column).strip() for column in table.columns]
        table = table.loc[:, [c for c in table.columns if c and not c.lower().startswith("unnamed")]]
        if not table.empty:
            cleaned.append(table.reset_index(drop=True))
    raw.tables = cleaned
    if not raw.tables and not raw.metadata:
        raise IngestError(f"No usable data was found in '{file_name}'.")
    return raw


def raw_from_records(records: List[Dict[str, object]], metadata: Optional[Dict[str, str]] = None,
                     name: str = "manual entry") -> RawDataset:
    """Build a RawDataset from manually entered rows (the form in the UI)."""
    table = pd.DataFrame(records) if records else pd.DataFrame()
    return RawDataset(name, "Manual form", [table] if not table.empty else [], dict(metadata or {}))
