import sqlglot
from sqlglot.optimizer.qualify import qualify

from sql_analysis import scope_graph
from tests.conftest import CTE_SQL, JOIN4_SQL, STAR_SQL, WHERE_GROUP_SQL


def _build(sql, schema):
    stmt = sqlglot.parse_one(sql)
    qualified = qualify(stmt, schema=schema, validate_qualify_columns=False, identify=False)
    return scope_graph.build_graph(qualified, schema, None)


def _by_type(nodes, node_type):
    return [n for n in nodes if n["type"] == node_type]


def test_where_group_by(schema):
    nodes, edges, links = _build(WHERE_GROUP_SQL, schema)

    filters = _by_type(nodes, "filter")
    assert len(filters) == 1
    assert filters[0]["row_reducing"] is True
    assert "raceid = 1053" in filters[0]["meta"]["predicate_sql"]

    aggregates = _by_type(nodes, "aggregate")
    assert len(aggregates) == 1
    assert aggregates[0]["row_reducing"] is True
    assert aggregates[0]["meta"]["group_by"] == ["results.constructorid"]

    projects = _by_type(nodes, "project")
    assert projects[0]["meta"]["kept_columns"] == ["constructorid", "num_results", "total_points"]

    assert _by_type(nodes, "join") == []


def test_join_with_explicit_keys(schema):
    nodes, edges, links = _build(JOIN4_SQL, schema)

    joins = _by_type(nodes, "join")
    assert len(joins) == 3
    assert all(j["meta"]["join_type"] == "INNER" for j in joins)
    on_sqls = [j["meta"]["on_sql"] for j in joins]
    assert "ra.raceid = r.raceid" in on_sqls
    assert "d.driverid = r.driverid" in on_sqls
    assert "c.constructorid = r.constructorid" in on_sqls

    scans = _by_type(nodes, "scan_table")
    assert {s["meta"]["table"] for s in scans} == {"results", "races", "drivers", "constructors"}

    assert len(_by_type(nodes, "filter")) == 1
    sort_nodes = _by_type(nodes, "sort")
    assert len(sort_nodes) == 1
    assert len(sort_nodes[0]["meta"]["keys"]) == 2
    assert _by_type(nodes, "aggregate") == []
    assert _by_type(nodes, "limit") == []


def test_select_star_with_schema(schema):
    nodes, edges, links = _build(STAR_SQL, schema)

    projects = _by_type(nodes, "project")
    assert projects[0]["meta"]["kept_columns"] == ["driverid", "driverref", "forename", "surname", "dob", "nationality"]
    assert projects[0]["column_reducing"] is False

    scans = _by_type(nodes, "scan_table")
    assert scans[0]["meta"]["schema_known"] is True


def test_cte_creates_nested_scope(schema):
    nodes, edges, links = _build(CTE_SQL, schema)

    containers = _by_type(nodes, "scope_container")
    kinds = {c["meta"]["scope_kind"] for c in containers}
    assert kinds == {"cte", "root"}

    cte_container = next(c for c in containers if c["meta"]["scope_kind"] == "cte")
    assert cte_container["meta"]["scope_name"] == "constructor_points"

    scan_cte_nodes = _by_type(nodes, "scan_cte")
    assert len(scan_cte_nodes) == 1
    assert scan_cte_nodes[0]["meta"]["cte_name"] == "constructor_points"
    assert scan_cte_nodes[0]["meta"]["alias"] == "cp"

    scope_link_edges = [e for e in edges if e["type"] == "scope_link"]
    assert len(scope_link_edges) == 1
    assert scope_link_edges[0]["meta"]["role"] == "cte_feed"
    assert scope_link_edges[0]["target"] == scan_cte_nodes[0]["id"]

    cte_scope_id = cte_container["scope_id"]
    cte_aggregates = [n for n in nodes if n["scope_id"] == cte_scope_id and n["type"] == "aggregate"]
    assert len(cte_aggregates) == 1
    assert cte_aggregates[0]["meta"]["group_by"] == ["ra.year", "r.constructorid"]
