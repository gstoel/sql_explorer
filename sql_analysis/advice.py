"""Lightweight, rule-based feedback on common SQL patterns worth a second look.
Not a full query optimizer -- just clear, high-confidence heuristics surfaced
from the already-built scope graph. Each tip carries the graph node ids it's
about, so the UI can highlight the relevant part of the diagram/SQL on click."""

from __future__ import annotations

from sqlglot import exp


def generate_advice(original_query: exp.Expression, nodes: list[dict]) -> list[dict]:
    tips: list[dict] = []
    by_scope: dict[str, list[dict]] = {}
    for n in nodes:
        by_scope.setdefault(n["scope_id"], []).append(n)

    if original_query.find(exp.Star) is not None:
        root_project = next(
            (n["id"] for n in nodes if n["type"] == "project" and n["scope_id"] == _root_scope_id(nodes)),
            None,
        )
        tips.append(
            {
                "severity": "warning",
                "message": "SELECT * pulls every column, including ones the query doesn't use -- list only the columns you need.",
                "node_ids": [root_project] if root_project else [],
            }
        )

    for scope_id, scope_nodes in by_scope.items():
        types_present = {n["type"] for n in scope_nodes}

        for n in scope_nodes:
            if n["type"] == "join" and n["meta"]["join_type"] != "CROSS" and not n["meta"]["on_sql"] and not n["meta"]["using"]:
                tips.append(
                    {
                        "severity": "warning",
                        "message": f"{n['label']} has no ON/USING condition -- this produces a cross join (every row paired with every row) unless that's intended.",
                        "node_ids": [n["id"]],
                    }
                )

        if "sort" in types_present and "limit" not in types_present:
            sort_node = next(n["id"] for n in scope_nodes if n["type"] == "sort")
            tips.append(
                {
                    "severity": "info",
                    "message": "ORDER BY without LIMIT sorts the entire result set -- add a LIMIT if you only need the top rows.",
                    "node_ids": [sort_node],
                }
            )

        scan_tables = [n for n in scope_nodes if n["type"] == "scan_table"]
        if scan_tables and "filter" not in types_present and "having" not in types_present:
            table_names = ", ".join(n["meta"]["table"] for n in scan_tables)
            tips.append(
                {
                    "severity": "info",
                    "message": f"No WHERE clause -- this reads the full table(s): {table_names}.",
                    "node_ids": [n["id"] for n in scan_tables],
                }
            )

        if "distinct" in types_present and "aggregate" in types_present:
            distinct_agg_nodes = [n["id"] for n in scope_nodes if n["type"] in ("distinct", "aggregate")]
            tips.append(
                {
                    "severity": "info",
                    "message": "DISTINCT combined with GROUP BY is usually redundant, since GROUP BY already collapses rows to one per group.",
                    "node_ids": distinct_agg_nodes,
                }
            )

        for n in scope_nodes:
            if n["type"] == "setop" and n["meta"]["op"] == "UNION" and not n["meta"]["all"]:
                tips.append(
                    {
                        "severity": "info",
                        "message": "UNION deduplicates rows (an extra sort/hash step) -- use UNION ALL if the branches can't produce duplicates.",
                        "node_ids": [n["id"]],
                    }
                )

    return tips


def _root_scope_id(nodes: list[dict]) -> str | None:
    return next(
        (n["scope_id"] for n in nodes if n["type"] == "scope_container" and n["meta"]["scope_kind"] == "root"),
        None,
    )
