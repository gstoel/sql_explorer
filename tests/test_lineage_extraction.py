import sqlglot
from sqlglot.optimizer.qualify import qualify

from sql_analysis import lineage_extraction, scope_graph
from tests.conftest import CTE_SQL, JOIN4_SQL


def _lineage_edges(sql, schema):
    stmt = sqlglot.parse_one(sql)
    qualified = qualify(stmt, schema=schema, validate_qualify_columns=False, identify=False)
    nodes, _edges, _links = scope_graph.build_graph(qualified, schema, None)
    alias_to_scan = {n["meta"]["alias"]: n["id"] for n in nodes if n["type"] in ("scan_table", "scan_cte", "scan_subquery")}
    root_scope_id = next(n["scope_id"] for n in nodes if n["type"] == "scope_container" and n["meta"]["scope_kind"] == "root")
    root_project = next(n["id"] for n in nodes if n["type"] == "project" and n["scope_id"] == root_scope_id)
    edges, _column_links = lineage_extraction.build_lineage_edges(stmt, schema, None, alias_to_scan, root_project)
    return edges


def test_lineage_traces_join_and_aggregate(schema):
    edges = _lineage_edges(JOIN4_SQL, schema)
    by_target_alias = {e["target"]: e["meta"]["columns"] for e in edges}

    driver_cols = next(cols for target, cols in by_target_alias.items() if target.endswith(":d"))
    assert any(c["output_column"] == "forename" and c["source_column"] == "forename" for c in driver_cols)

    constructor_cols = next(cols for target, cols in by_target_alias.items() if target.endswith(":c"))
    assert any(c["output_column"] == "constructor_name" and c["source_column"] == "name" for c in constructor_cols)


def test_lineage_without_schema_still_resolves_base_tables():
    edges = _lineage_edges(JOIN4_SQL, None)
    assert len(edges) > 0
    assert any(e["meta"]["columns"] for e in edges)


def test_lineage_crosses_cte_boundary(schema):
    edges = _lineage_edges(CTE_SQL, schema)
    all_columns = [c for e in edges for c in e["meta"]["columns"]]
    total_points = next(c for c in all_columns if c["output_column"] == "total_points")
    assert total_points["via_cte"] == "constructor_points"
    assert total_points["source_column"] == "points"
