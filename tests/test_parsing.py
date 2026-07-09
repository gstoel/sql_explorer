from sql_analysis import parsing


def test_parse_single_select():
    stmts = parsing.parse_sql("SELECT a FROM t", None)
    assert len(stmts) == 1
    stmt, error, raw = stmts[0]
    assert error is None
    assert parsing.extract_query(stmt) is not None


def test_parse_multi_statement_script():
    sql = "CREATE VIEW v1 AS SELECT a FROM t1; SELECT b FROM t2;"
    stmts = parsing.parse_sql(sql, None)
    assert len(stmts) == 2
    query0 = parsing.extract_query(stmts[0][0])
    assert query0 is not None and query0.sql() == "SELECT a FROM t1"


def test_parse_skips_empty_statements():
    stmts = parsing.parse_sql("SELECT 1;;SELECT 2;", None)
    assert len(stmts) == 2


def test_parse_ddl_placeholder():
    stmts = parsing.parse_sql("CREATE TABLE t3 (id INT)", None)
    stmt, error, raw = stmts[0]
    assert error is None
    assert parsing.extract_query(stmt) is None


def test_parse_error_reported_per_statement():
    stmts = parsing.parse_sql("SELECT 1; SELEC 2;", None)
    assert len(stmts) == 2
    stmt0, error0, raw0 = stmts[0]
    stmt1, error1, raw1 = stmts[1]
    assert error0 is None and stmt0 is not None
    assert stmt1 is None and error1 is not None
