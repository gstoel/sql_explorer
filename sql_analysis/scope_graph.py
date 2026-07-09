"""Walk a qualified query's scope tree and build operation-pipeline nodes/edges
per scope: Scan(s) -> Join(s) -> Filter -> Aggregate -> Having -> Project ->
Distinct -> Sort -> Limit -> Output, plus scope_link edges connecting nested
CTE/subquery scopes into the outer scope's scan node for that alias.
"""

from __future__ import annotations

from sqlglot import exp
from sqlglot.optimizer.scope import Scope, traverse_scope

SETOP_NAMES = {exp.Union: "UNION", exp.Except: "EXCEPT", exp.Intersect: "INTERSECT"}


class _Builder:
    def __init__(self, schema: dict | None, dialect: str | None):
        self.schema = schema or {}
        self.schema_lower = {k.lower(): v for k, v in self.schema.items() if isinstance(v, dict)}
        self.dialect = dialect
        self.nodes: list[dict] = []
        self.edges: list[dict] = []
        self.column_links: list[dict] = []
        self._edge_count = 0
        self._link_count = 0

    def add_node(self, node: dict) -> None:
        self.nodes.append(node)

    def add_edge(self, source: str, target: str, edge_type: str, label: str = "", meta: dict | None = None) -> None:
        self._edge_count += 1
        self.edges.append(
            {
                "id": f"e{self._edge_count}",
                "source": source,
                "target": target,
                "type": edge_type,
                "label": label,
                "meta": meta or {},
            }
        )

    def add_column_link(self, node_a: str, column_a: str | None, node_b: str, column_b: str | None, kind: str) -> None:
        self._link_count += 1
        self.column_links.append(
            {
                "id": f"cl{self._link_count}",
                "node_a": node_a,
                "column_a": column_a,
                "node_b": node_b,
                "column_b": column_b,
                "kind": kind,
            }
        )

    def build(self, top_query: exp.Expression) -> tuple[list[dict], list[dict], list[dict]]:
        scopes = traverse_scope(top_query)
        scope_id_of = {id(s): f"s{i}" for i, s in enumerate(scopes)}
        output_node_of: dict[int, str] = {}  # id(scope) -> output node id

        self.cte_name_by_scope_id: dict[int, str] = {}
        for scope in scopes:
            for cte, cte_scope in zip(scope.ctes, scope.cte_scopes):
                self.cte_name_by_scope_id[id(cte_scope)] = cte.alias

        for scope in scopes:
            sid = scope_id_of[id(scope)]
            kind = _scope_kind(scope)
            name = self.cte_name_by_scope_id.get(id(scope))
            container_id = f"{sid}:container"
            self.add_node(
                {
                    "id": container_id,
                    "scope_id": sid,
                    "parent": None,
                    "type": "scope_container",
                    "label": _container_label(kind, name),
                    "detail": "",
                    "row_reducing": False,
                    "column_reducing": False,
                    "meta": {"scope_kind": kind, "scope_name": name},
                }
            )
            if isinstance(scope.expression, exp.SetOperation):
                out_id = self._build_setop_scope(scope, sid, container_id, scope_id_of, output_node_of)
            else:
                out_id = self._build_select_scope(scope, sid, container_id, scope_id_of)
            output_node_of[id(scope)] = out_id

        self._link_nested_scopes(scopes, scope_id_of, output_node_of)
        return self.nodes, self.edges, self.column_links

    def _link_nested_scopes(self, scopes: list[Scope], scope_id_of: dict, output_node_of: dict) -> None:
        for scope in scopes:
            if isinstance(scope.expression, exp.SetOperation):
                continue
            sid = scope_id_of[id(scope)]
            for alias, (_selectable, source) in scope.selected_sources.items():
                if not isinstance(source, Scope):
                    continue
                inner_sid = scope_id_of.get(id(source))
                if inner_sid is None:
                    continue
                scan_node_id = f"{sid}:scan:{alias}"
                inner_output_id = output_node_of.get(id(source))
                role = "cte_feed" if source.is_cte else "subquery_feed"
                if inner_output_id is not None:
                    self.add_edge(inner_output_id, scan_node_id, "scope_link", meta={"role": role})
                # column-identity: the scan's columns are literally the inner scope's output
                # columns -- the inner project computed them first (upstream/source), the
                # outer scan just re-exposes them (downstream/consumer).
                inner_project_id = f"{inner_sid}:project" if not isinstance(source.expression, exp.SetOperation) else inner_output_id
                for col in source.expression.named_selects:
                    self.add_column_link(inner_project_id, col, scan_node_id, col, "scope_identity")

    def _build_select_scope(self, scope: Scope, sid: str, container_id: str, scope_id_of: dict) -> str:
        sel = scope.expression
        accum: str | None = None

        def stage(node_id: str, node_type: str, label: str, detail: str, row_reducing: bool, column_reducing: bool, meta: dict) -> None:
            nonlocal accum
            self.add_node(
                {
                    "id": node_id,
                    "scope_id": sid,
                    "parent": container_id,
                    "type": node_type,
                    "label": label,
                    "detail": detail,
                    "row_reducing": row_reducing,
                    "column_reducing": column_reducing,
                    "meta": meta,
                }
            )
            if accum is not None:
                self.add_edge(accum, node_id, "pipeline")
            accum = node_id

        # --- Scans ---
        from_expr = sel.args.get("from_") or sel.args.get("from")
        base_alias = from_expr.this.alias_or_name if from_expr is not None else None
        joins = sel.args.get("joins") or []
        scan_order = ([base_alias] if base_alias else []) + [j.alias_or_name for j in joins]

        scan_node_id: dict[str, str] = {}
        scan_node_obj: dict[str, dict] = {}
        alias_columns: dict[str, set[str]] = {}
        for alias in scan_order:
            entry = scope.selected_sources.get(alias)
            if entry is None:
                continue
            _selectable, source = entry
            node_id = f"{sid}:scan:{alias}"
            scan_node_id[alias] = node_id
            if isinstance(source, Scope):
                node_type = "scan_cte" if source.is_cte else "scan_subquery"
                cte_name = self.cte_name_by_scope_id.get(id(source)) if source.is_cte else None
                header = alias if not cte_name or cte_name == alias else f"{cte_name} ({alias})"
                columns = list(source.expression.named_selects)
                node = {
                    "id": node_id,
                    "scope_id": sid,
                    "parent": container_id,
                    "type": node_type,
                    "label": _with_columns(header, columns),
                    "detail": "",
                    "row_reducing": False,
                    "column_reducing": False,
                    "meta": {
                        "alias": alias,
                        "cte_name": cte_name,
                        "inner_scope_id": scope_id_of.get(id(source)),
                        "columns": columns,
                        "join_key_columns": [],
                    },
                }
                self.add_node(node)
                scan_node_obj[node_id] = node
                alias_columns[alias] = set(columns)
            else:
                table_name = source.name
                schema_known = table_name.lower() in self.schema_lower
                column_types = (
                    {c.lower(): t for c, t in self.schema_lower[table_name.lower()].items()} if schema_known else None
                )
                columns = sorted(column_types.keys()) if schema_known else None
                header = table_name if table_name == alias else f"{table_name} ({alias})"
                node = {
                    "id": node_id,
                    "scope_id": sid,
                    "parent": container_id,
                    "type": "scan_table",
                    "label": _with_columns(header, columns),
                    "detail": "",
                    "row_reducing": False,
                    "column_reducing": False,
                    "meta": {
                        "table": table_name,
                        "alias": alias,
                        "schema_known": schema_known,
                        "columns": columns,
                        "column_types": column_types,
                        "join_key_columns": [],
                    },
                }
                self.add_node(node)
                scan_node_obj[node_id] = node
                alias_columns[alias] = set(columns or [])

        # --- Joins ---
        # current_source tracks, per alias, which node now represents its columns
        # for anything downstream: initially each alias's own scan node (bare column
        # names), then -- once a join merges it in -- that join's join_output card
        # (alias-prefixed labels, since a join_output can hold same-named columns
        # from multiple sources). Everything downstream (the next join's ON clause,
        # WHERE, GROUP BY, HAVING, SELECT, ORDER BY, DISTINCT ON) links from whatever
        # current_source says right now, so the join_output becomes a real hop in
        # the lineage graph rather than a dead-end overlay.
        current_source: dict[str, str] = dict(scan_node_id)

        def link_source(alias: str, col: str) -> tuple[str, str | None]:
            scan_id = scan_node_id.get(alias)
            if scan_id is not None:
                used = scan_node_obj[scan_id]["meta"].setdefault("used_columns", [])
                if col not in used:
                    used.append(col)
            node_id = current_source.get(alias, scan_id)
            if node_id == scan_id:
                return node_id, col
            return node_id, f"{alias}.{col}"

        if base_alias and base_alias in scan_node_id:
            accum = scan_node_id[base_alias]
        joined_aliases = [base_alias] if base_alias and base_alias in scan_node_id else []
        for k, j in enumerate(joins):
            join_id = f"{sid}:join:{k}"
            rhs_alias = j.alias_or_name
            join_type = _normalize_join_type(j)
            on_expr = j.args.get("on")
            using = j.args.get("using")
            on_sql = on_expr.sql(dialect=self.dialect) if on_expr is not None else None
            using_names = [u.name for u in using] if using else None
            detail = on_sql or (f"USING ({', '.join(using_names)})" if using_names else "")
            prior = accum
            self.add_node(
                {
                    "id": join_id,
                    "scope_id": sid,
                    "parent": container_id,
                    "type": "join",
                    "label": f"{join_type} JOIN",
                    "detail": detail,
                    "row_reducing": False,
                    "column_reducing": False,
                    "meta": {"join_type": join_type, "on_sql": on_sql, "using": using_names},
                }
            )
            if prior is not None:
                self.add_edge(prior, join_id, "pipeline")
            rhs_node = scan_node_id.get(rhs_alias)
            if rhs_node is not None:
                self.add_edge(rhs_node, join_id, "join_source")

            for eq in (on_expr.find_all(exp.EQ) if on_expr is not None else []):
                left, right = eq.this, eq.expression
                if isinstance(left, exp.Column) and isinstance(right, exp.Column):
                    la, lc = left.table, left.name
                    ra, rc = right.table, right.name
                    if la in alias_columns and lc in alias_columns[la] and ra in alias_columns and rc in alias_columns[ra]:
                        a_id, a_col = link_source(la, lc)
                        b_id, b_col = link_source(ra, rc)
                        self.add_column_link(a_id, a_col, b_id, b_col, "join_key")
                        scan_node_obj[scan_node_id[la]]["meta"]["join_key_columns"].append(lc)
                        scan_node_obj[scan_node_id[ra]]["meta"]["join_key_columns"].append(rc)
            for name in using_names or []:
                if base_alias in alias_columns and name in alias_columns.get(base_alias, ()) and rhs_alias in alias_columns and name in alias_columns.get(rhs_alias, ()):
                    a_id, a_col = link_source(base_alias, name)
                    b_id, b_col = link_source(rhs_alias, name)
                    self.add_column_link(a_id, a_col, b_id, b_col, "join_key")
                    scan_node_obj[scan_node_id[base_alias]]["meta"]["join_key_columns"].append(name)
                    scan_node_obj[scan_node_id[rhs_alias]]["meta"]["join_key_columns"].append(name)
            for alias, col in self._col_refs(on_expr, alias_columns):
                src_id, src_col = link_source(alias, col)
                self.add_column_link(src_id, src_col, join_id, None, "join_ref")

            # --- Join output (the merged-columns card feeding whatever reads this
            # join next: the following join, or the first downstream operator) ---
            joined_aliases.append(rhs_alias)
            join_output_id = f"{sid}:join_output:{k}"
            virtual_columns: list[str] = []
            virtual_types: dict[str, str] = {}
            virtual_join_keys: list[str] = []
            source_map: dict[str, dict] = {}
            for a in joined_aliases:
                src_node = scan_node_obj.get(scan_node_id.get(a))
                if src_node is None:
                    continue
                for c in src_node["meta"].get("columns") or []:
                    label = f"{a}.{c}"
                    virtual_columns.append(label)
                    source_map[label] = {"node_id": src_node["id"], "column": c}
                    col_types = src_node["meta"].get("column_types")
                    if col_types and c in col_types:
                        virtual_types[label] = col_types[c]
                    if c in src_node["meta"].get("join_key_columns", []):
                        virtual_join_keys.append(label)
            self.add_node(
                {
                    "id": join_output_id,
                    "scope_id": sid,
                    "parent": container_id,
                    "type": "join_output",
                    "label": "Join Output",
                    "detail": "",
                    "row_reducing": False,
                    "column_reducing": False,
                    "meta": {
                        "columns": virtual_columns,
                        "column_types": virtual_types,
                        "join_key_columns": virtual_join_keys,
                        "source_map": source_map,
                        "aliases": list(joined_aliases),
                    },
                }
            )
            self.add_edge(join_id, join_output_id, "pipeline")
            for label in virtual_columns:
                src = source_map[label]
                self.add_column_link(src["node_id"], src["column"], join_output_id, label, "scope_identity")
            for a in joined_aliases:
                current_source[a] = join_output_id
            accum = join_output_id

        # --- Filter (WHERE) ---
        where = sel.args.get("where")
        if where is not None:
            predicate_sql = where.this.sql(dialect=self.dialect)
            stage(f"{sid}:filter", "filter", "WHERE", predicate_sql, True, False, {"predicate_sql": predicate_sql})
            for alias, col in self._col_refs(where.this, alias_columns):
                src_id, src_col = link_source(alias, col)
                self.add_column_link(src_id, src_col, f"{sid}:filter", None, "filter_ref")

        # --- Aggregate (GROUP BY) ---
        group = sel.args.get("group")
        if group is not None:
            group_keys = [e.sql(dialect=self.dialect) for e in group.expressions]
            stage(f"{sid}:aggregate", "aggregate", "GROUP BY", ", ".join(group_keys), True, False, {"group_by": group_keys})
            for e in group.expressions:
                for alias, col in self._col_refs(e, alias_columns):
                    src_id, src_col = link_source(alias, col)
                    self.add_column_link(src_id, src_col, f"{sid}:aggregate", None, "group_ref")

        # --- Having ---
        having = sel.args.get("having")
        if having is not None:
            predicate_sql = having.this.sql(dialect=self.dialect)
            stage(f"{sid}:having", "having", "HAVING", predicate_sql, True, False, {"predicate_sql": predicate_sql})
            for alias, col in self._col_refs(having.this, alias_columns):
                src_id, src_col = link_source(alias, col)
                self.add_column_link(src_id, src_col, f"{sid}:having", None, "having_ref")

        # --- Project (SELECT list) ---
        kept_columns = list(sel.named_selects)
        available, schema_complete = self._available_columns(scope)
        dropped = sorted(set(available) - set(kept_columns)) if schema_complete else None
        column_reducing = bool(dropped)
        stage(
            f"{sid}:project",
            "project",
            _with_columns("SELECT", kept_columns),
            ", ".join(kept_columns),
            False,
            column_reducing,
            {
                "kept_columns": kept_columns,
                "available_columns": sorted(available) if schema_complete else None,
                "dropped_columns": dropped,
                "schema_complete": schema_complete,
            },
        )
        for out_name, expr in zip(kept_columns, sel.expressions):
            for alias, col in self._col_refs(expr, alias_columns):
                src_id, src_col = link_source(alias, col)
                self.add_column_link(src_id, src_col, f"{sid}:project", out_name, "expr_ref")

        # --- Distinct ---
        distinct = sel.args.get("distinct")
        if distinct is not None:
            distinct_on = distinct.args.get("on")
            distinct_on_sql = [e.sql(dialect=self.dialect) for e in distinct_on.expressions] if distinct_on else None
            stage(f"{sid}:distinct", "distinct", "DISTINCT", "", True, False, {"distinct_on": distinct_on_sql})
            if distinct_on:
                for e in distinct_on.expressions:
                    for alias, col in self._col_refs(e, alias_columns):
                        src_id, src_col = link_source(alias, col)
                        self.add_column_link(src_id, src_col, f"{sid}:distinct", None, "distinct_ref")

        # --- Sort (ORDER BY) ---
        order = sel.args.get("order")
        if order is not None:
            keys = [{"expr": o.this.sql(dialect=self.dialect), "desc": bool(o.args.get("desc"))} for o in order.expressions]
            stage(f"{sid}:sort", "sort", "ORDER BY", ", ".join(k["expr"] for k in keys), False, False, {"keys": keys})
            for o in order.expressions:
                for alias, col in self._col_refs(o.this, alias_columns):
                    src_id, src_col = link_source(alias, col)
                    self.add_column_link(src_id, src_col, f"{sid}:sort", None, "sort_ref")

        # --- Limit/Offset ---
        limit = sel.args.get("limit")
        if limit is not None:
            offset = sel.args.get("offset")
            limit_val = limit.expression.sql(dialect=self.dialect) if limit.expression is not None else None
            offset_val = offset.expression.sql(dialect=self.dialect) if offset is not None and offset.expression is not None else None
            stage(f"{sid}:limit", "limit", "LIMIT", str(limit_val), True, False, {"limit": limit_val, "offset": offset_val})

        # --- Output ---
        output_id = f"{sid}:output"
        stage(output_id, "output", "Output", "", False, False, {"columns": kept_columns})
        return output_id

    def _col_refs(self, expr: exp.Expression | None, alias_columns: dict[str, set[str]]) -> list[tuple[str, str]]:
        if expr is None:
            return []
        refs = []
        for col in expr.find_all(exp.Column):
            alias, name = col.table, col.name
            if alias in alias_columns and name in alias_columns[alias]:
                refs.append((alias, name))
        return refs

    def _available_columns(self, scope: Scope) -> tuple[set[str], bool]:
        available: set[str] = set()
        schema_complete = True
        for _alias, (_selectable, source) in scope.selected_sources.items():
            if isinstance(source, Scope):
                available |= set(source.expression.named_selects)
            else:
                table_name = source.name.lower()
                if table_name in self.schema_lower:
                    available |= {c.lower() for c in self.schema_lower[table_name].keys()}
                else:
                    schema_complete = False
        return available, schema_complete

    def _build_setop_scope(self, scope: Scope, sid: str, container_id: str, scope_id_of: dict, output_node_of: dict) -> str:
        expr = scope.expression
        op = next((name for cls, name in SETOP_NAMES.items() if isinstance(expr, cls)), type(expr).__name__.upper())
        distinct = bool(expr.args.get("distinct"))
        all_ = not distinct
        row_reducing = not (op == "UNION" and all_)
        setop_id = f"{sid}:setop"
        self.add_node(
            {
                "id": setop_id,
                "scope_id": sid,
                "parent": container_id,
                "type": "setop",
                "label": f"{op}{' ALL' if all_ else ''}",
                "detail": "",
                "row_reducing": row_reducing,
                "column_reducing": False,
                "meta": {"op": op, "all": all_},
            }
        )
        for branch in scope.union_scopes:
            branch_sid = scope_id_of[id(branch)]
            branch_output = output_node_of.get(id(branch))
            if branch_output is not None:
                self.add_edge(branch_output, setop_id, "scope_link", meta={"role": "union_input"})
            else:
                self.add_edge(f"{branch_sid}:output", setop_id, "scope_link", meta={"role": "union_input"})
        output_id = f"{sid}:output"
        output_columns = list(expr.named_selects)
        self.add_node(
            {
                "id": output_id,
                "scope_id": sid,
                "parent": container_id,
                "type": "output",
                "label": "Output",
                "detail": "",
                "row_reducing": False,
                "column_reducing": False,
                "meta": {"columns": output_columns},
            }
        )
        self.add_edge(setop_id, output_id, "pipeline")
        return output_id


def _with_columns(header: str, columns: list[str] | None) -> str:
    if not columns:
        return f"{header}\n(schema unknown)" if columns is None else header
    return f"{header}\n{', '.join(columns)}"


def _scope_kind(scope: Scope) -> str:
    if scope.is_cte:
        return "cte"
    if scope.is_derived_table:
        return "derived_table"
    if scope.is_subquery:
        return "subquery"
    if scope.is_union:
        return "union"
    return "root"


def _container_label(kind: str, name: str | None) -> str:
    if kind == "cte":
        return f"CTE: {name}" if name else "CTE"
    if kind == "derived_table":
        return "Subquery"
    if kind == "subquery":
        return "Subquery"
    if kind == "union":
        return "Set-op branch"
    return "Query"


def _normalize_join_type(j: exp.Join) -> str:
    side = (j.side or "").strip()
    kind = (j.kind or "").strip()
    combined = f"{side} {kind}".strip()
    return combined or "INNER"


def build_graph(top_query: exp.Expression, schema: dict | None, dialect: str | None) -> tuple[list[dict], list[dict], list[dict]]:
    return _Builder(schema, dialect).build(top_query)
