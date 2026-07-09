"""Column-level lineage via sqlglot.lineage.lineage(), simplified into one
edge per (project node, source scan node) pair -- not per column -- to keep
the graph readable.
"""

from __future__ import annotations

from sqlglot import exp
from sqlglot.errors import SqlglotError
from sqlglot.lineage import lineage


def _leaves(node, via_cte: str | None = None) -> list[tuple[object, str | None]]:
    """Recurse to leaf (table-backed) nodes, remembering the nearest CTE name crossed."""
    via_cte = via_cte or (node.reference_node_name or None)
    if not node.downstream:
        if isinstance(node.expression, exp.Table):
            return [(node, via_cte)]
        return []
    results = []
    for child in node.downstream:
        results.extend(_leaves(child, via_cte))
    return results


def build_lineage_edges(
    query: exp.Expression,
    schema: dict | None,
    dialect: str | None,
    alias_to_scan_node: dict[str, str],
    project_node_id: str,
) -> tuple[list[dict], list[dict]]:
    """Returns (rendered node-to-node lineage edges grouped per source table,
    column-level link pairs for click-highlight traversal)."""
    try:
        nodes = lineage(None, query, schema=schema, dialect=dialect)
    except SqlglotError:
        return [], []

    grouped: dict[str, list[dict]] = {}
    column_links: list[dict] = []
    for output_column, root_node in nodes.items():
        for leaf, via_cte in _leaves(root_node):
            alias = leaf.expression.alias_or_name
            source_column = leaf.name.rsplit(".", 1)[-1]
            entry = {"output_column": output_column, "source_column": source_column}
            if via_cte:
                entry["via_cte"] = via_cte
            grouped.setdefault(alias, []).append(entry)
            target_scan = alias_to_scan_node.get(alias)
            if target_scan is not None:
                # node_a is always the upstream/source side, node_b the downstream/consumer
                # side (the source column's value feeds the output column's value).
                column_links.append(
                    {
                        "node_a": target_scan,
                        "column_a": source_column,
                        "node_b": project_node_id,
                        "column_b": output_column,
                        "kind": "lineage",
                    }
                )

    edges = []
    for i, (alias, columns) in enumerate(grouped.items(), start=1):
        target_scan = alias_to_scan_node.get(alias)
        if target_scan is None:
            continue
        edges.append(
            {
                "id": f"lineage{i}",
                "source": project_node_id,
                "target": target_scan,
                "type": "lineage",
                "label": "",
                "meta": {"columns": columns},
            }
        )
    return edges, column_links
