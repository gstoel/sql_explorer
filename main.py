from __future__ import annotations

import json
from pathlib import Path

from flask import Flask, jsonify, render_template, request

from sql_analysis import DIALECTS, analyze_script
from sql_analysis.schema_loader import load_schema_from_bytes, load_schema_json

app = Flask(__name__)

SCHEMA_PATH = Path(__file__).parent / "schema.json"
DEFAULT_SCHEMA = load_schema_json(SCHEMA_PATH)


@app.get("/")
def index():
    return render_template("index.html", dialects=DIALECTS, error=None)


@app.post("/analyze")
def analyze():
    sql_file = request.files.get("sql_file")
    if sql_file and sql_file.filename:
        sql_text = sql_file.read().decode("utf-8", errors="replace")
    else:
        sql_text = request.form.get("sql_text", "")

    if not sql_text.strip():
        return render_template("index.html", dialects=DIALECTS, error="Please paste SQL or upload a .sql file."), 400

    dialect = request.form.get("dialect") or None

    schema_file = request.files.get("schema_file")
    if schema_file and schema_file.filename:
        schema = load_schema_from_bytes(schema_file.read())
    else:
        schema = DEFAULT_SCHEMA

    results = analyze_script(sql_text, dialect, schema)

    if not results:
        return render_template("index.html", dialects=DIALECTS, error="No SQL statements found."), 400

    wants_json = request.headers.get("Accept") == "application/json" or request.args.get("format") == "json"
    if wants_json:
        return jsonify(results)

    results_json = json.dumps(results).replace("</", "<\\/")
    return render_template(
        "analyze.html",
        results=results,
        results_json=results_json,
        dialects=DIALECTS,
        schema_loaded=schema is not None,
    )


if __name__ == "__main__":
    app.run(debug=True)
