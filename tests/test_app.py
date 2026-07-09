import io

import pytest

import main
from tests.conftest import CTE_SQL, JOIN4_SQL


@pytest.fixture
def client():
    main.app.testing = True
    return main.app.test_client()


def test_index_get(client):
    resp = client.get("/")
    assert resp.status_code == 200
    assert b"<textarea" in resp.data


def test_analyze_json(client):
    resp = client.post(
        "/analyze",
        data={"sql_text": JOIN4_SQL, "dialect": ""},
        headers={"Accept": "application/json"},
    )
    assert resp.status_code == 200
    results = resp.get_json()
    assert len(results) == 1
    join_nodes = [n for n in results[0]["graph"]["nodes"] if n["type"] == "join"]
    assert len(join_nodes) == 3


def test_analyze_file_upload(client):
    data = {
        "sql_file": (io.BytesIO(JOIN4_SQL.encode()), "query.sql"),
        "dialect": "",
    }
    resp = client.post("/analyze", data=data, content_type="multipart/form-data")
    assert resp.status_code == 200
    assert b'class="cy-container"' in resp.data
    assert b"tab-btn" in resp.data


def test_analyze_multi_statement_tab_count(client):
    sql = CTE_SQL + "; CREATE TABLE scratch (id INT);"
    resp = client.post(
        "/analyze",
        data={"sql_text": sql, "dialect": ""},
        headers={"Accept": "application/json"},
    )
    results = resp.get_json()
    assert len(results) == 2
    assert results[1]["statement_type"] == "ddl_placeholder"


def test_analyze_empty_input_returns_error(client):
    resp = client.post("/analyze", data={"sql_text": "  ", "dialect": ""})
    assert resp.status_code == 400
