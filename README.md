# SQL Reverse Engineer

A Flask app that turns a SQL `SELECT` statement into an interactive flow graph:
scans → joins → filters → aggregation → projection → sort/limit → output, with
column-level lineage and click-to-highlight tracing through the whole pipeline
(including CTEs and subqueries).

## Running it

```bash
uv sync
uv run python main.py
```

Then open http://127.0.0.1:5000/. (On macOS, port 5000 is often taken by
AirPlay Receiver — pass a different port, e.g. `app.run(port=5050)`, if you
get a 403 from something that isn't this app.)

## Using it

Paste one or more SQL statements (or upload a `.sql` file) on the home page,
pick a dialect, and analyze. Each statement gets its own tab showing:

- **The graph** — every pipeline stage as a node, laid out left to right.
  Table/CTE/subquery/SELECT/Output nodes render as column-list cards,
  collapsed to just their header by default; click a header to expand it and
  highlight its lineage, or click an individual column to trace just that
  column upstream/downstream. Joins get a "Join Output" card showing the
  merged column set, wired into the pipeline like any other stage so
  multi-join chains and everything downstream (WHERE, GROUP BY, next join,
  SELECT, ...) trace through it correctly.
- **Input tables / Output panels** — every source table (with all its
  aliases) on the left, the final output and each CTE's own output on the
  right. Same collapsible-card interaction as the graph; a table backed by
  `schema.json` lists every column (used columns first, brighter, then
  unused), and a table used under multiple aliases (self-joins) can be
  filtered to one alias at a time.
- **SQL panel** — the qualified/pretty-printed SQL, with the current
  selection highlighted in place.
- **Recommendations** — heuristic advice (e.g. a join with no `ON`/`USING`),
  at the bottom of the tab.

The legend is tucked into a "Legend" button in the top-right corner of the
graph — click it to expand.

## Schema file

Column lineage and `SELECT *` expansion need to know each table's columns.
The project ships a `schema.json` (F1/Ergast dataset) as the default; you can
override it per-request by uploading your own on the home page. Format:

```json
{
  "table_name": [
    { "name": "column_name", "type": "INTEGER" },
    { "name": "other_column", "type": "VARCHAR" }
  ]
}
```

Tables not in the schema still show up in the graph, just without a known
column list (used columns are inferred from the SQL itself instead).

## Project layout

- `main.py` — Flask routes (`/`, `/analyze`).
- `sql_analysis/` — the analysis pipeline:
  - `parsing.py` — splits/parses the input SQL.
  - `scope_graph.py` — walks the qualified query's scopes and builds the
    pipeline nodes/edges/column-links per scope (this is where joins, their
    output cards, and lineage routing are built).
  - `lineage_extraction.py` — a coarser, sqlglot-native "traced straight back
    to the source table" lineage overlay (the dotted lines, toggleable).
  - `graph_assembly.py` — orchestrates the above into one JSON payload per
    statement.
  - `advice.py` — heuristic recommendations.
  - `schema_loader.py` — loads/normalizes `schema.json`.
- `templates/`, `static/` — the UI (server-rendered shell + a single
  `graph.js` driving Cytoscape.js for the graph and both side panels).
- `tests/` — pytest suite covering parsing, scope graph construction,
  lineage extraction, and the Flask routes.

## Testing

```bash
uv run pytest
```
