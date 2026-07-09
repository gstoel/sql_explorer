"""Orchestrate parsing -> qualify -> scope graph -> lineage into one JSON-
serializable payload per statement."""

from __future__ import annotations

from sqlglot import exp
from sqlglot.errors import SqlglotError
from sqlglot.optimizer.qualify import qualify

from . import advice, lineage_extraction, parsing, scope_graph


def analyze_statement(stmt: exp.Expression, schema: dict | None, dialect: str | None) -> dict:
    query = parsing.extract_query(stmt)
    label = parsing.statement_label(stmt, query)

    if query is None:
        return {
            "label": label,
            "statement_type": "ddl_placeholder",
            "sql": stmt.sql(pretty=True, dialect=dialect),
            "dialect": dialect or "",
            "warnings": [],
            "graph": None,
            "advice": [],
            "output_columns": [],
            "root_project_node_id": None,
            "input_tables": [],
        }

    warnings: list[str] = []
    try:
        qualified = qualify(query.copy(), dialect=dialect, schema=schema, validate_qualify_columns=False, identify=False)
    except SqlglotError as e:
        warnings.append(f"Qualification failed, showing structure without schema resolution: {e}")
        try:
            qualified = qualify(query.copy(), dialect=dialect, schema=None, identify=False)
        except SqlglotError as e2:
            return {
                "label": label,
                "statement_type": "error",
                "sql": stmt.sql(pretty=True, dialect=dialect),
                "dialect": dialect or "",
                "warnings": [str(e2)],
                "graph": None,
                "advice": [],
                "output_columns": [],
                "root_project_node_id": None,
                "input_tables": [],
            }

    try:
        nodes, edges, column_links = scope_graph.build_graph(qualified, schema, dialect)

        alias_to_scan_node = {
            n["meta"]["alias"]: n["id"] for n in nodes if n["type"] in ("scan_table", "scan_cte", "scan_subquery")
        }
        root_scope_id = next(
            (n["scope_id"] for n in nodes if n["type"] == "scope_container" and n["meta"]["scope_kind"] == "root"),
            None,
        )
        root_project = next(
            (n["id"] for n in nodes if n["scope_id"] == root_scope_id and n["type"] == "project"),
            None,
        )
        if root_project is not None:
            lineage_edges, lineage_links = lineage_extraction.build_lineage_edges(
                query, schema, dialect, alias_to_scan_node, root_project
            )
            edges += lineage_edges
            column_links += lineage_links

        tips = advice.generate_advice(query, nodes)
    except Exception as e:  # noqa: BLE001 - degrade gracefully, don't take down the whole batch
        return {
            "label": label,
            "statement_type": "error",
            "sql": stmt.sql(pretty=True, dialect=dialect),
            "dialect": dialect or "",
            "warnings": [f"Failed to build graph: {e}"],
            "graph": None,
            "advice": [],
            "output_columns": [],
            "root_project_node_id": None,
            "input_tables": [],
        }

    root_project_node = next((n for n in nodes if n["id"] == root_project), None)
    output_columns = root_project_node["meta"]["kept_columns"] if root_project_node else []

    # a table read more than once (e.g. a self-join) is listed once, with every
    # alias it's used under -- so the UI can show "drivers (d1, d2)" and highlight
    # all of them together.
    table_aliases: dict[str, list[str]] = {}
    for n in nodes:
        if n["type"] != "scan_table":
            continue
        aliases = table_aliases.setdefault(n["meta"]["table"], [])
        if n["meta"]["alias"] not in aliases:
            aliases.append(n["meta"]["alias"])
    input_tables = [{"table": t, "aliases": sorted(a)} for t, a in sorted(table_aliases.items())]

    return {
        "label": label,
        "statement_type": "select",
        "sql": stmt.sql(pretty=True, dialect=dialect),
        "sql_display": qualified.sql(dialect=dialect, pretty=True),
        "dialect": dialect or "",
        "warnings": warnings,
        "graph": {"nodes": nodes, "edges": edges, "column_links": column_links},
        "advice": tips,
        "output_columns": output_columns,
        "root_project_node_id": root_project,
        "input_tables": input_tables,
    }


def analyze_script(sql_text: str, dialect: str | None, schema: dict | None) -> list[dict]:
    results = []
    for i, (stmt, error, raw_sql) in enumerate(parsing.parse_sql(sql_text, dialect)):
        if stmt is None:
            result = {
                "label": "Parse error",
                "statement_type": "error",
                "sql": raw_sql or "",
                "dialect": dialect or "",
                "warnings": [error or "Unknown parse error"],
                "graph": None,
                "advice": [],
                "output_columns": [],
                "root_project_node_id": None,
                "input_tables": [],
            }
        else:
            result = analyze_statement(stmt, schema, dialect)
        result["index"] = i
        results.append(result)
    return results
