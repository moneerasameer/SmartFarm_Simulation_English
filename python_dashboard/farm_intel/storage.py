"""Farm profile storage.

Layout (one folder per farm, never shared between farms)::

    external_farms/                    <- outside data/, git-ignored
        <farm_id>/
            profile.json               farm description
            uploads/<n>_<file>         original uploaded bytes, never modified
            datasets/<n>.csv           mapped data in the common model
            datasets/<n>.json          mapping report (columns, units, issues)
            analyses/<timestamp>.json  saved analysis reports

The project's own simulated dataset (``data/sensor_data.csv``) is never read
or written here. The store location can be changed with the
``SMARTFARM_FARM_STORE`` environment variable (used by the tests).
"""

from __future__ import annotations

import datetime as _dt
import hashlib
import json
import os
import pathlib
import re
import secrets
from typing import Dict, List, Optional

import pandas as pd

from .mapping import ColumnReport, MappedDataset

PROJECT_ROOT = pathlib.Path(__file__).resolve().parents[2]
DEFAULT_STORE = PROJECT_ROOT / "external_farms"
_ID = re.compile(r"^[a-f0-9]{12}$")

PROFILE_FIELDS = ("name", "location", "crops", "soil", "climate", "sensors", "history", "notes",
                  "data_origin")


def store_root() -> pathlib.Path:
    root = pathlib.Path(os.environ.get("SMARTFARM_FARM_STORE", DEFAULT_STORE))
    root.mkdir(parents=True, exist_ok=True)
    return root


def _farm_dir(farm_id: str) -> pathlib.Path:
    if not _ID.match(farm_id or ""):
        raise ValueError("Invalid farm id.")
    path = store_root() / farm_id
    if not path.is_dir():
        raise KeyError(f"Farm {farm_id} does not exist.")
    return path


def _safe_name(name: str) -> str:
    name = pathlib.Path(name or "file").name
    name = re.sub(r"[^\w.\-؀-ۿ]+", "_", name)[:80]
    return name or "file"


def _now() -> str:
    return _dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _write_json(path: pathlib.Path, data) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False, default=str), encoding="utf-8")
    tmp.replace(path)


def create_farm(profile: Dict[str, str]) -> str:
    name = str(profile.get("name", "")).strip()
    if not name:
        raise ValueError("A farm name is required.")
    farm_id = secrets.token_hex(6)
    path = store_root() / farm_id
    for sub in ("uploads", "datasets", "analyses"):
        (path / sub).mkdir(parents=True)
    data = {key: str(profile.get(key, "") or "").strip()[:2000] for key in PROFILE_FIELDS}
    data["data_origin"] = data["data_origin"] or "uploaded"
    data.update({"id": farm_id, "created": _now(), "updated": _now()})
    _write_json(path / "profile.json", data)
    return farm_id


def update_farm(farm_id: str, changes: Dict[str, str]) -> None:
    path = _farm_dir(farm_id) / "profile.json"
    data = json.loads(path.read_text(encoding="utf-8"))
    for key in PROFILE_FIELDS:
        if key in changes and changes[key] is not None:
            data[key] = str(changes[key]).strip()[:2000]
    data["updated"] = _now()
    _write_json(path, data)


def delete_farm(farm_id: str) -> None:
    path = _farm_dir(farm_id)
    for item in sorted(path.rglob("*"), reverse=True):
        item.unlink() if item.is_file() else item.rmdir()
    path.rmdir()


def list_farms() -> List[Dict[str, str]]:
    farms = []
    for path in sorted(store_root().iterdir()):
        profile = path / "profile.json"
        if path.is_dir() and _ID.match(path.name) and profile.is_file():
            try:
                farms.append(json.loads(profile.read_text(encoding="utf-8")))
            except (OSError, json.JSONDecodeError):
                continue
    return sorted(farms, key=lambda farm: farm.get("name", "").lower())


def get_farm(farm_id: str) -> Dict[str, str]:
    return json.loads((_farm_dir(farm_id) / "profile.json").read_text(encoding="utf-8"))


def _next_index(folder: pathlib.Path) -> int:
    numbers = [int(m.group(1)) for p in folder.iterdir() if (m := re.match(r"^(\d+)", p.name))]
    return max(numbers, default=0) + 1


def save_dataset(farm_id: str, mapped: MappedDataset, original: Optional[bytes],
                 origin: str = "uploaded") -> str:
    """Store the original bytes (unchanged) and the mapped dataset."""
    path = _farm_dir(farm_id)
    index = _next_index(path / "datasets")
    original_name = None
    digest = None
    if original is not None:
        original_name = f"{index:03d}_{_safe_name(mapped.source_name)}"
        (path / "uploads" / original_name).write_bytes(original)
        digest = hashlib.sha256(original).hexdigest()
    dataset_id = f"{index:03d}"
    data = mapped.data.copy()
    data.to_csv(path / "datasets" / f"{dataset_id}.csv", index=False)
    report = {
        "id": dataset_id,
        "source_name": mapped.source_name,
        "source_format": mapped.source_format,
        "original_file": original_name,
        "sha256": digest,
        "origin": origin,
        "imported": _now(),
        "rows": int(len(data)),
        "farm_info": mapped.farm_info,
        "columns": [vars(c) for c in mapped.columns],
        "dtypes": {c: str(t) for c, t in data.dtypes.items()},
        "unmapped": mapped.unmapped,
        "issues": mapped.issues,
        "missing": mapped.missing,
        "assumptions": mapped.assumptions,
        "notes": mapped.notes,
    }
    _write_json(path / "datasets" / f"{dataset_id}.json", report)
    update_farm(farm_id, {})
    return dataset_id


def list_datasets(farm_id: str) -> List[Dict[str, object]]:
    folder = _farm_dir(farm_id) / "datasets"
    reports = []
    for file in sorted(folder.glob("*.json")):
        try:
            reports.append(json.loads(file.read_text(encoding="utf-8")))
        except json.JSONDecodeError:
            continue
    return reports


def load_dataset(farm_id: str, dataset_id: str) -> MappedDataset:
    if not re.match(r"^\d{3}$", dataset_id or ""):
        raise ValueError("Invalid dataset id.")
    folder = _farm_dir(farm_id) / "datasets"
    report = json.loads((folder / f"{dataset_id}.json").read_text(encoding="utf-8"))
    data = pd.read_csv(folder / f"{dataset_id}.csv")
    for column, dtype in report.get("dtypes", {}).items():
        if column in data.columns and dtype.startswith("datetime"):
            data[column] = pd.to_datetime(data[column], errors="coerce")
    return MappedDataset(
        source_name=report["source_name"], source_format=report["source_format"], data=data,
        farm_info=report.get("farm_info", {}),
        columns=[ColumnReport(**c) for c in report.get("columns", [])],
        unmapped=report.get("unmapped", []), issues=report.get("issues", []),
        missing=[tuple(m) for m in report.get("missing", [])],
        assumptions=report.get("assumptions", []), notes=report.get("notes", []),
    )


def combined_dataset(farm_id: str) -> Optional[MappedDataset]:
    """All datasets of one farm concatenated (only this farm's data)."""
    reports = list_datasets(farm_id)
    if not reports:
        return None
    parts = [load_dataset(farm_id, r["id"]) for r in reports]
    merged = parts[0]
    if len(parts) > 1:
        data = pd.concat([p.data for p in parts], ignore_index=True, sort=False)
        info: Dict[str, str] = {}
        for p in parts:
            for k, v in p.farm_info.items():
                info.setdefault(k, v)
        merged = MappedDataset(
            source_name=f"{len(parts)} datasets", source_format="combined", data=data, farm_info=info,
            issues=[i for p in parts for i in p.issues],
            assumptions=sorted({a for p in parts for a in p.assumptions}),
            missing=[m for m in parts[-1].missing
                     if all(m in p.missing for p in parts)],
        )
    return merged


def original_file(farm_id: str, file_name: str) -> bytes:
    path = _farm_dir(farm_id) / "uploads" / _safe_name(file_name)
    return path.read_bytes()


def save_analysis(farm_id: str, analysis: Dict[str, object]) -> str:
    folder = _farm_dir(farm_id) / "analyses"
    stamp = _dt.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    _write_json(folder / f"{stamp}.json", {"saved": _now(), **analysis})
    return stamp


def list_analyses(farm_id: str) -> List[Dict[str, object]]:
    folder = _farm_dir(farm_id) / "analyses"
    reports = []
    for file in sorted(folder.glob("*.json"), reverse=True):
        try:
            report = json.loads(file.read_text(encoding="utf-8"))
            report["report_id"] = file.stem
            reports.append(report)
        except json.JSONDecodeError:
            continue
    return reports
