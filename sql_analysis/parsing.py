"""Parse SQL text/scripts and classify each statement's query body."""

from __future__ import annotations

import re

import sqlglot
from sqlglot import exp
from sqlglot.errors import ParseError

DIALECTS = ["", "postgres", "mysql", "snowflake", "bigquery", "spark", "duckdb", "tsql", "sqlite"]

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


def _strip_ansi(text: str) -> str:
    return _ANSI_RE.sub("", text)


def parse_sql(sql_text: str, dialect: str | None) -> list[tuple[exp.Expression | None, str | None, str | None]]:
    """Parse a script of one or more statements as (statement, error, raw_sql) triples.

    On the happy path the whole script parses in one call. If any statement in the
    script is malformed, sqlglot.parse() raises for the whole batch -- fall back to
    splitting on top-level ";" and parsing each chunk independently, so one bad
    statement surfaces its own error instead of taking down the rest of the batch.
    """
    try:
        statements = sqlglot.parse(sql_text, dialect=dialect or None)
        return [(s, None, None) for s in statements if s is not None]
    except ParseError:
        pass

    results: list[tuple[exp.Expression | None, str | None, str | None]] = []
    for chunk in sql_text.split(";"):
        chunk = chunk.strip()
        if not chunk:
            continue
        try:
            results.append((sqlglot.parse_one(chunk, dialect=dialect or None), None, None))
        except ParseError as e:
            results.append((None, _strip_ansi(str(e)), chunk))
    return results


def extract_query(stmt: exp.Expression) -> exp.Expression | None:
    """Return the SELECT/set-operation body of a statement, or None if it has none."""
    if isinstance(stmt, (exp.Select, exp.SetOperation)):
        return stmt
    if isinstance(stmt, exp.Create):
        inner = stmt.args.get("expression")
        return inner if isinstance(inner, (exp.Select, exp.SetOperation)) else None
    if isinstance(stmt, (exp.Insert, exp.Update, exp.Delete)):
        return stmt.find(exp.Select)
    return None


def statement_label(stmt: exp.Expression, query: exp.Expression | None) -> str:
    """Short human-readable label for a statement's tab."""
    if isinstance(stmt, exp.Create):
        target = stmt.this
        name = getattr(target, "name", "") or getattr(getattr(target, "this", None), "name", "") or "?"
        return f"CREATE {stmt.kind} {name}".strip()
    if query is not None:
        text = query.sql()
        return text if len(text) <= 60 else text[:57] + "..."
    text = stmt.sql()
    return text if len(text) <= 60 else text[:57] + "..."
