"""Load a sqlglot-shaped schema.json: {"table": {"col": "TYPE"}}, with optional
db-qualification via nested dicts or dotted "db.table" keys (normalized to nested)."""

from __future__ import annotations

import json
from pathlib import Path


def load_schema_json(path: Path) -> dict | None:
    if not path.exists():
        return None
    return normalize_schema(json.loads(path.read_text()))


def load_schema_from_bytes(data: bytes) -> dict:
    return normalize_schema(json.loads(data))


def normalize_schema(raw: dict) -> dict:
    normalized: dict = {}
    for key, cols in raw.items():
        if "." in key:
            db, table = key.split(".", 1)
            normalized.setdefault(db, {})[table] = cols
        else:
            normalized[key] = cols
    return normalized
