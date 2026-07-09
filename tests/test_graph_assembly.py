import json

from sql_analysis import analyze_script
from tests.conftest import WHERE_GROUP_SQL


def test_non_select_statement_produces_placeholder(schema):
    results = analyze_script("CREATE TABLE t (id INT)", None, schema)
    assert results[0]["statement_type"] == "ddl_placeholder"
    assert results[0]["graph"] is None


def test_full_payload_is_json_serializable(schema):
    results = analyze_script(WHERE_GROUP_SQL, None, schema)
    json.dumps(results)  # must not raise


def test_setop_union_all_not_row_reducing_but_union_distinct_is(schema):
    all_results = analyze_script("SELECT driverId FROM drivers UNION ALL SELECT driverId FROM drivers", None, schema)
    distinct_results = analyze_script("SELECT driverId FROM drivers UNION SELECT driverId FROM drivers", None, schema)

    all_setop = next(n for n in all_results[0]["graph"]["nodes"] if n["type"] == "setop")
    distinct_setop = next(n for n in distinct_results[0]["graph"]["nodes"] if n["type"] == "setop")

    assert all_setop["row_reducing"] is False
    assert distinct_setop["row_reducing"] is True


def test_bad_sql_does_not_kill_the_batch(schema):
    results = analyze_script("SELECT 1; SELEC 2;", None, schema)
    assert len(results) == 2
    assert results[0]["statement_type"] == "select"
    assert results[1]["statement_type"] == "error"
    assert results[1]["warnings"]
