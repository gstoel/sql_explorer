(function () {
  "use strict";

  var DATA = JSON.parse(document.getElementById("analysis-data").textContent);

  if (typeof cytoscapeDagre !== "undefined") {
    cytoscape.use(cytoscapeDagre);
  }

  var ROW_H = 20;
  var HEADER_H = 26;
  var CARD_WIDTH = 240;
  var CARD_PAD_BOTTOM = 6;
  var CARD_TYPES = { scan_table: 1, scan_cte: 1, scan_subquery: 1, project: 1 };
  var COLLAPSIBLE_PRE = ["filter", "aggregate", "having"];
  var COLLAPSIBLE_POST = ["distinct", "sort", "limit"];
  var TYPE_ICON = { join: "⋈", filter: "▽", having: "Σ▽", aggregate: "Σ", distinct: "✦", sort: "⇅", limit: "✂", output: "✓" };
  var SETOP_ICON = { UNION: "∪", INTERSECT: "∩", EXCEPT: "−" };
  // origin = the clicked column/node itself. upstream = feeds into / is a source for it.
  // downstream = uses / depends on it. related = joined-on peer (no inherent direction).
  var HL_COLORS = {
    origin: { bg: "#e2b33d", fg: "#1a1a1a", typeFg: "#3a3a3a" },
    upstream: { bg: "#5ec8ff", fg: "#0a2233", typeFg: "#25404d" },
    downstream: { bg: "#ff9a6b", fg: "#331a08", typeFg: "#4d2d18" },
    related: { bg: "#b09cf0", fg: "#1f1533", typeFg: "#3a2d52" },
  };

  function shadeHex(hex, factor) {
    var r = parseInt(hex.slice(1, 3), 16),
      g = parseInt(hex.slice(3, 5), 16),
      b = parseInt(hex.slice(5, 7), 16);
    var toHex = function (v) {
      v = Math.max(0, Math.min(255, Math.round(v * factor)));
      var s = v.toString(16);
      return s.length < 2 ? "0" + s : s;
    };
    return "#" + toHex(r) + toHex(g) + toHex(b);
  }

  // level 1 = direct neighbor (full color), each level further gets a darker shade,
  // floored so it never goes fully black/illegible.
  function levelFactor(level) {
    return Math.max(0.32, 1 - (Math.max(level, 1) - 1) * 0.22);
  }

  function colorsForHit(category, level) {
    var base = HL_COLORS[category];
    if (category === "origin" || level <= 1) return base;
    var factor = levelFactor(level);
    var bg = shadeHex(base.bg, factor);
    var lightText = factor < 0.55;
    return {
      bg: bg,
      fg: lightText ? "#f2f0f5" : base.fg,
      typeFg: lightText ? "#c9c7d1" : base.typeFg,
    };
  }

  function iconFor(n) {
    if (n.type === "setop") return SETOP_ICON[n.meta.op] || "∘";
    return TYPE_ICON[n.type] || "";
  }

  function displayLabel(n) {
    var icon = iconFor(n);
    return icon ? icon + "  " + n.label : n.label;
  }

  // ---------- table-card rendering ----------

  function xmlEscape(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function cardHeader(n) {
    if (n.type === "join_output") return "Join Output";
    if (n.type === "project") return "SELECT";
    if (n.type === "scan_cte" || n.type === "scan_subquery") {
      var cn = n.meta.cte_name;
      return cn && cn !== n.meta.alias ? cn + " (" + n.meta.alias + ")" : n.meta.alias;
    }
    if (n.type === "scan_table") {
      return n.meta.table === n.meta.alias ? n.meta.table : n.meta.table + " (" + n.meta.alias + ")";
    }
    return n.label;
  }

  function cardColumns(n) {
    if (n.type === "join_output") return n.meta.columns || [];
    return (n.type === "project" ? n.meta.kept_columns : n.meta.columns) || [];
  }

  function cardHeaderColor(n) {
    if (n.type === "join_output") return "#7c4fd4";
    if (n.type === "project") return n.column_reducing ? "#d1495b" : "#7c4fd4";
    return "#2f8fd1";
  }

  function computeCardLayout(n) {
    var columns = cardColumns(n);
    var rows = columns.map(function (col, i) {
      return { col: col, y: HEADER_H + i * ROW_H, h: ROW_H };
    });
    var height = HEADER_H + Math.max(columns.length, 1) * ROW_H + CARD_PAD_BOTTOM;
    return { width: CARD_WIDTH, height: height, header: cardHeader(n), rows: rows };
  }

  function buildCardSvg(n, layout, highlightedCols) {
    var headerColor = cardHeaderColor(n);
    var w = layout.width,
      h = layout.height;
    var joinKeys = (n.meta && n.meta.join_key_columns) || [];
    var types = (n.meta && n.meta.column_types) || null;
    var hitByCol = {};
    (highlightedCols || []).forEach(function (h) {
      hitByCol[h.col] = h;
    });

    var body = layout.rows
      .map(function (row, i) {
        var hit = hitByCol[row.col];
        var colors = hit ? colorsForHit(hit.category, hit.level || 1) : null;
        var bg = colors ? colors.bg : i % 2 === 0 ? "#232229" : "#28272f";
        var fg = colors ? colors.fg : "#e7e5ee";
        var typeFg = colors ? colors.typeFg : "#9b98a8";
        var isKey = joinKeys.indexOf(row.col) !== -1;
        var typeStr = types && types[row.col] ? types[row.col] : "";
        var nameX = isKey ? 24 : 12;
        var keyGlyph = isKey
          ? '<text x="10" y="' + (row.y + row.h - 6) + '" font-size="10" fill="' + (colors ? colors.fg : "#f2c744") + '">⚯</text>'
          : "";
        return (
          '<rect x="0" y="' + row.y + '" width="' + w + '" height="' + row.h + '" fill="' + bg + '"/>' +
          keyGlyph +
          '<text x="' + nameX + '" y="' + (row.y + row.h - 6) + '" font-size="11" fill="' + fg + '" font-family="Menlo, monospace">' +
          xmlEscape(row.col) +
          "</text>" +
          (typeStr
            ? '<text x="' + (w - 10) + '" y="' + (row.y + row.h - 6) + '" font-size="9" fill="' + typeFg +
              '" font-family="Menlo, monospace" text-anchor="end" font-style="italic">' + xmlEscape(typeStr) + "</text>"
            : "")
        );
      })
      .join("");

    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' +
      '<defs><clipPath id="clip"><rect width="' + w + '" height="' + h + '" rx="10" ry="10"/></clipPath></defs>' +
      '<g clip-path="url(#clip)">' +
      '<rect width="' + w + '" height="' + h + '" fill="#1a1a20"/>' +
      body +
      '<rect width="' + w + '" height="' + HEADER_H + '" fill="' + headerColor + '"/>' +
      '<text x="12" y="' + (HEADER_H - 9) + '" font-size="12" font-weight="700" fill="#ffffff" font-family="-apple-system, sans-serif">' +
      xmlEscape(layout.header) +
      "</text>" +
      "</g>" +
      '<rect x="0.75" y="0.75" width="' + (w - 1.5) + '" height="' + (h - 1.5) + '" rx="10" ry="10" fill="none" stroke="#3d3c46" stroke-width="1.5"/>' +
      "</svg>";
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  // ---------- simplified view (collapse WHERE/GROUP BY/HAVING/DISTINCT/ORDER BY/LIMIT into edge labels) ----------

  function simplifyGraph(graph) {
    var byId = {};
    graph.nodes.forEach(function (n) {
      byId[n.id] = n;
    });
    var scopeIds = [];
    graph.nodes.forEach(function (n) {
      if (scopeIds.indexOf(n.scope_id) === -1) scopeIds.push(n.scope_id);
    });
    var removeIds = {};
    var bridgeEdges = [];
    var maxNum = 0;
    graph.edges.forEach(function (e) {
      var m = /^e(\d+)$/.exec(e.id);
      if (m) maxNum = Math.max(maxNum, +m[1]);
    });
    function nextEdgeId() {
      maxNum += 1;
      return "e" + maxNum;
    }

    scopeIds.forEach(function (sid) {
      var projectId = sid + ":project";
      var outputId = sid + ":output";
      if (!byId[projectId]) return;

      function collapseGroup(typeList, fallbackSource, chainEnd) {
        var present = typeList.map(function (t) {
          return sid + ":" + t;
        }).filter(function (id) {
          return byId[id];
        });
        if (!present.length) return;
        present.forEach(function (id) {
          removeIds[id] = true;
        });
        var incoming = graph.edges.filter(function (e) {
          return e.type === "pipeline" && e.target === present[0];
        })[0];
        var src = incoming ? incoming.source : fallbackSource;
        var labelParts = present.map(function (id) {
          var n = byId[id];
          return n.label.split("\n")[0] + (n.detail ? ": " + n.detail : "");
        });
        if (src) {
          bridgeEdges.push({ id: nextEdgeId(), source: src, target: chainEnd, type: "pipeline", label: labelParts.join(" → "), meta: { simplified: true } });
        }
      }

      collapseGroup(COLLAPSIBLE_PRE, null, projectId);
      collapseGroup(COLLAPSIBLE_POST, projectId, outputId);
    });

    var nodes = graph.nodes.filter(function (n) {
      return !removeIds[n.id];
    });
    var edges = graph.edges
      .filter(function (e) {
        return !removeIds[e.source] && !removeIds[e.target];
      })
      .concat(bridgeEdges);
    return { nodes: nodes, edges: edges, column_links: graph.column_links };
  }

  // ---------- Cytoscape stylesheet ----------

  var STYLE = [
    {
      selector: "node",
      style: {
        label: "data(displayLabel)",
        "font-size": 11,
        "text-wrap": "wrap",
        "text-max-width": "200px",
        width: "label",
        height: "label",
        padding: "12px",
        shape: "round-rectangle",
        "background-color": "#42414a",
        "border-width": 2,
        "border-color": "#57565e",
        color: "#f2f0f5",
        "text-valign": "center",
        "text-halign": "center",
        "line-height": 1.35,
      },
    },
    {
      selector: "node[type = 'scope_container']",
      style: {
        shape: "round-rectangle",
        "background-color": "#2e2d37",
        "background-opacity": 0.45,
        "border-width": 1.5,
        "border-style": "dashed",
        "border-color": "#9681ea",
        "text-valign": "top",
        "text-halign": "left",
        "text-margin-y": -8,
        "text-margin-x": 8,
        "font-weight": 600,
        color: "#bbb1f5",
        padding: "28px",
      },
    },
    {
      selector:
        "node[type = 'scan_table'], node[type = 'scan_cte'], node[type = 'scan_subquery'], node[type = 'project'], node[type = 'join_output']",
      style: {
        shape: "rectangle",
        "background-image": "data(cardImage)",
        "background-fit": "cover",
        "background-clip": "none",
        "background-color": "#1a1a20",
        width: "data(cardWidth)",
        height: "data(cardHeight)",
        label: "",
        "border-width": 0,
        padding: 0,
      },
    },
    {
      selector: "node[type = 'join']",
      style: {
        shape: "round-diamond",
        "background-fill": "radial-gradient",
        "background-gradient-stop-colors": "#9d81ec #7549d9",
        "background-gradient-stop-positions": "0% 100%",
        "border-width": 2,
        "border-color": "#b0a0f2",
        "border-opacity": 0.9,
        color: "#ffffff",
        "text-outline-width": 2,
        "text-outline-color": "#6a44c9",
        "font-weight": 700,
        padding: "20px",
      },
    },
    {
      selector:
        "node[type = 'filter'], node[type = 'aggregate'], node[type = 'having'], node[type = 'distinct'], node[type = 'limit']",
      style: {
        shape: "round-hexagon",
        "background-fill": "radial-gradient",
        "background-gradient-stop-colors": "#ffd18c #ffab3d",
        "background-gradient-stop-positions": "0% 100%",
        "border-width": 2,
        "border-color": "#ffe0ab",
        "border-opacity": 0.9,
        color: "#402c00",
        "font-weight": 600,
      },
    },
    {
      selector: "node[type = 'setop']",
      style: {
        shape: "round-hexagon",
        "background-fill": "radial-gradient",
        "background-gradient-stop-colors": "#75747d #57565e",
        "background-gradient-stop-positions": "0% 100%",
        "border-width": 2,
        "border-color": "#8b8a92",
        color: "#f2f0f5",
        "font-weight": 600,
      },
    },
    {
      selector: "node[type = 'setop'][?row_reducing]",
      style: {
        "background-gradient-stop-colors": "#ffd18c #ffab3d",
        "border-color": "#ffe0ab",
        color: "#402c00",
      },
    },
    {
      selector: "node[type = 'sort']",
      style: {
        shape: "round-rectangle",
        "corner-radius": "12",
        "background-fill": "radial-gradient",
        "background-gradient-stop-colors": "#3c3b46 #26252e",
        "background-gradient-stop-positions": "0% 100%",
        "border-width": 1.5,
        "border-color": "#54535f",
        color: "#e5e3ec",
        "font-weight": 600,
      },
    },
    {
      selector: "node[type = 'output']",
      style: {
        shape: "ellipse",
        "background-fill": "radial-gradient",
        "background-gradient-stop-colors": "#a3ffb4 #6de885",
        "background-gradient-stop-positions": "0% 100%",
        "border-width": 2,
        "border-color": "#bdffca",
        color: "#0c3315",
        "font-weight": 700,
      },
    },
    {
      selector: "edge",
      style: {
        width: 2,
        "line-color": "#6c6c73",
        "target-arrow-color": "#6c6c73",
        "target-arrow-shape": "triangle",
        "curve-style": "taxi",
        "taxi-direction": "horizontal",
        "taxi-turn": "50%",
        "taxi-turn-min-distance": 16,
        "taxi-radius": 10,
        "radius-type": "arc-radius",
        "arrow-scale": 0.9,
        label: "data(label)",
        "font-size": 9,
        color: "#c9c7d1",
        "text-background-color": "#121212",
        "text-background-opacity": 0.75,
        "text-background-padding": 2,
      },
    },
    {
      selector: "edge[type = 'scope_link']",
      style: { "line-style": "dashed", "line-color": "#9681ea", "target-arrow-color": "#9681ea" },
    },
    {
      selector: "edge[type = 'join_source']",
      style: { "line-color": "#57565e", "target-arrow-color": "#57565e" },
    },
    {
      selector: "edge[type = 'join_output_link']",
      style: { "line-style": "dashed", "line-color": "#8b70e6", "target-arrow-color": "#8b70e6", opacity: 0.7 },
    },
    {
      selector: "edge[type = 'lineage']",
      style: {
        width: 1.25,
        "line-color": "#ec8198",
        "target-arrow-color": "#ec8198",
        opacity: 0.75,
        "arrow-scale": 0.7,
        "curve-style": "taxi",
        "taxi-direction": "vertical",
        "taxi-turn": "20%",
        "taxi-turn-min-distance": 10,
        "taxi-radius": 8,
        "radius-type": "arc-radius",
        "line-style": "dotted",
      },
    },
    { selector: "edge.lineage-hidden", style: { display: "none" } },
    { selector: ".dimmed", style: { opacity: 0.12 } },
    { selector: "node.col-hl", style: { "border-width": 3, "border-color": "data(hlColor)" } },
    {
      selector: "edge.highlight-edge",
      style: {
        width: 2.5,
        opacity: 1,
        "curve-style": "taxi",
        "taxi-direction": "auto",
        "taxi-turn": "50%",
        "taxi-radius": 10,
        "radius-type": "arc-radius",
        "z-index": 999,
        "line-color": "data(hlColor)",
        "target-arrow-color": "data(hlColor)",
        "source-arrow-color": "data(hlColor)",
      },
    },
  ];

  // ---------- rendering ----------

  var currentCy = null;
  var currentColumnLinks = [];
  var currentNodesByType = {};
  var currentStructuralEdges = [];
  var activeHighlight = null;
  var viewMode = "detailed";
  var currentSqlEl = null;
  var currentSqlText = "";
  var highlightDepth = null; // null = unlimited
  var showAllJoinOutputs = false;
  // tracks which join's virtual output card is open, independent of activeHighlight
  // (which changes as the user clicks columns inside the card) -- so re-clicking the
  // same join always closes it, even after exploring a few columns in between.
  var activeJoinNodeId = null;

  function detailPanelFor(container) {
    var panel = container.parentElement.querySelector(".node-detail-panel");
    if (!panel) {
      panel = document.createElement("div");
      panel.className = "node-detail-panel hidden";
      container.parentElement.appendChild(panel);
    }
    return panel;
  }

  function escapeHtml(str) {
    var div = document.createElement("div");
    div.textContent = str;
    return div.innerHTML;
  }

  function renderStatement(index) {
    var result = DATA[index];
    if (!result || result.statement_type !== "select" || !result.graph) return;

    var container = document.querySelector('.cy-container[data-index="' + index + '"]');
    if (!container) return;

    var graph = viewMode === "simplified" ? simplifyGraph(result.graph) : result.graph;
    currentColumnLinks = result.graph.column_links || [];
    currentStructuralEdges = result.graph.edges.filter(function (e) {
      return e.type === "pipeline" || e.type === "join_source" || e.type === "scope_link";
    });
    currentSqlEl = document.querySelector('.sql-display[data-index="' + index + '"]');
    currentSqlText = result.sql_display || "";
    if (currentSqlEl) currentSqlEl.textContent = currentSqlText;

    var nodesById = {};
    result.graph.nodes.forEach(function (n) {
      nodesById[n.id] = n;
    });
    currentNodesByType = nodesById;

    var nodeElements = graph.nodes.map(function (n) {
      var data = {
        id: n.id,
        label: n.label,
        displayLabel: displayLabel(n),
        type: n.type,
        row_reducing: n.row_reducing,
        column_reducing: n.column_reducing,
        detail: n.detail,
        meta: n.meta,
        parent: n.parent || undefined,
      };
      if (CARD_TYPES[n.type]) {
        var layout = computeCardLayout(n);
        data.cardWidth = layout.width;
        data.cardHeight = layout.height;
        data.cardImage = buildCardSvg(n, layout, null);
        data.rowLayout = layout.rows;
      }
      return { data: data };
    });

    var structuralEdges = [];
    var lineageEdges = [];
    graph.edges.forEach(function (e) {
      var el = { data: { id: e.id, source: e.source, target: e.target, type: e.type, label: e.label || "", meta: e.meta } };
      (e.type === "lineage" ? lineageEdges : structuralEdges).push(el);
    });

    if (currentCy) {
      currentCy.destroy();
      currentCy = null;
    }
    activeHighlight = null;

    var layoutName = typeof cytoscapeDagre !== "undefined" ? "dagre" : "breadthfirst";

    currentCy = cytoscape({
      container: container,
      elements: nodeElements.concat(structuralEdges),
      style: STYLE,
      layout:
        layoutName === "dagre"
          ? { name: "dagre", rankDir: "LR", nodeSep: 70, rankSep: 160, edgeSep: 35, ranker: "network-simplex", fit: true, padding: 30 }
          : { name: "breadthfirst", directed: true, spacingFactor: 1.4, padding: 30 },
      wheelSensitivity: 0.2,
    });

    currentCy.add(lineageEdges);

    var panel = detailPanelFor(container);

    currentCy.on("tap", "node", function (evt) {
      var node = evt.target;
      var d = node.data();
      if (d.type === "scope_container") return;

      if (d.rowLayout) {
        var pos = node.position();
        var topY = pos.y - d.cardHeight / 2;
        var relY = evt.position.y - topY;
        var clickedCol = null;
        for (var i = 0; i < d.rowLayout.length; i++) {
          var row = d.rowLayout[i];
          if (relY >= row.y && relY < row.y + row.h) {
            clickedCol = row.col;
            break;
          }
        }
        if (clickedCol) {
          if (d.type === "join_output") {
            var mapped = (d.sourceMap || {})[clickedCol];
            if (mapped) toggleColumnHighlight(mapped.nodeId, mapped.column, panel);
            return;
          }
          toggleColumnHighlight(d.id, clickedCol, panel);
          return;
        }
        clearHighlight(panel);
        renderSqlHighlight(sqlSnippetsFor(d.id, null));
        showNodePanel(panel, d.label.split("\n")[0], d.detail, d.meta);
        return;
      }

      if (d.type === "join" && !showAllJoinOutputs) {
        toggleJoinOutputView(d.id, panel);
        return;
      }

      toggleColumnHighlight(d.id, null, panel);
    });
    currentCy.on("tap", function (evt) {
      if (evt.target === currentCy) {
        clearHighlight(panel);
        removeJoinView();
        panel.classList.add("hidden");
      }
    });

    var lineageToggle = document.querySelector('.tab-pane[data-index="' + index + '"] .lineage-toggle');
    if (lineageToggle) {
      applyLineageVisibility(lineageToggle.checked);
      lineageToggle.onchange = function () {
        applyLineageVisibility(lineageToggle.checked);
      };
    }

    var joinOutputsToggle = document.querySelector('.tab-pane[data-index="' + index + '"] .join-outputs-toggle');
    if (joinOutputsToggle) {
      joinOutputsToggle.checked = showAllJoinOutputs;
      if (showAllJoinOutputs) addAllJoinOutputCards();
      joinOutputsToggle.onchange = function () {
        showAllJoinOutputs = joinOutputsToggle.checked;
        clearHighlight(panel);
        removeJoinView();
        panel.classList.add("hidden");
        if (showAllJoinOutputs) {
          addAllJoinOutputCards();
        } else {
          removeAllJoinOutputCards();
        }
      };
    }

    var pane = document.querySelector('.tab-pane[data-index="' + index + '"]');

    pane.querySelectorAll(".depth-select").forEach(function (sel) {
      sel.value = highlightDepth == null ? "all" : String(highlightDepth);
      sel.onchange = function () {
        highlightDepth = sel.value === "all" ? null : parseInt(sel.value, 10);
        pane.querySelectorAll(".depth-select").forEach(function (other) {
          other.value = sel.value;
        });
        if (activeHighlight && activeHighlight.type === "column") {
          highlightColumn(activeHighlight.nodeId, activeHighlight.col, panel);
        }
      };
    });

    pane.querySelectorAll(".output-panel .side-panel-row").forEach(function (row) {
      row.addEventListener("click", function () {
        if (result.root_project_node_id) {
          toggleColumnHighlight(result.root_project_node_id, row.dataset.column, panel);
        }
      });
    });

    pane.querySelectorAll(".input-tables-panel .side-panel-row").forEach(function (row) {
      row.addEventListener("click", function () {
        var table = row.dataset.table;
        var nodeIds = result.graph.nodes
          .filter(function (n) {
            return n.type === "scan_table" && n.meta.table === table;
          })
          .map(function (n) {
            return n.id;
          });
        toggleNodeSetHighlight(nodeIds, panel, "table:" + table, row);
      });
    });

    pane.querySelectorAll(".advice-tip.advice-clickable").forEach(function (tip) {
      tip.addEventListener("click", function () {
        var nodeIds = JSON.parse(tip.dataset.nodeIds || "[]");
        if (nodeIds.length) toggleNodeSetHighlight(nodeIds, panel, "advice:" + tip.dataset.nodeIds, tip);
      });
    });
  }

  function showNodePanel(panel, title, detail, meta) {
    panel.innerHTML =
      "<strong>" + escapeHtml(title) + "</strong>" +
      (detail ? "<div class='detail-text'>" + escapeHtml(detail) + "</div>" : "") +
      "<pre>" + escapeHtml(JSON.stringify(meta, null, 2)) + "</pre>";
    panel.classList.remove("hidden");
  }

  function applyLineageVisibility(show) {
    if (!currentCy) return;
    var lineageEdges = currentCy.edges('[type = "lineage"]');
    if (show) {
      lineageEdges.removeClass("lineage-hidden");
    } else {
      lineageEdges.addClass("lineage-hidden");
    }
  }

  // ---------- column-relationship highlighting ----------

  // lineage/expr_ref/scope_identity connect two specific columns where node_a is
  // always the upstream/source side and node_b the downstream/consumer side (node_a's
  // value feeds node_b's value) -- traversal follows this direction to classify
  // everything reached as either a "source" (upstream) or a "user" (downstream) of
  // the clicked column. join_key is symmetric (an equality pairing, not a data-flow
  // direction) and is tagged "related" instead. filter_ref/group_ref/having_ref/
  // sort_ref/distinct_ref/join_ref connect a column to the *operation node* that
  // reads it (column=a, operation=b) -- surfaced as a downstream "user" hit, but
  // terminal: traversal never continues past the operation node to whatever else
  // it references (two columns in the same ORDER BY aren't impacting each other).
  var PROPAGATING_KINDS = { lineage: 1, expr_ref: 1, scope_identity: 1, join_key: 1 };
  var DIRECTIONAL_KINDS = { lineage: 1, expr_ref: 1, scope_identity: 1 };

  function linkKey(node, col) {
    return node + "::" + (col || "");
  }

  function linkId(l) {
    return l.kind + "|" + l.node_a + "." + (l.column_a || "") + "|" + l.node_b + "." + (l.column_b || "");
  }

  // adj[key] holds, for each link touching that vertex, which side `key` is on --
  // "a" (the upstream/source side) or "b" (the downstream/consumer side).
  function buildDirectedAdjacency(links) {
    var adj = {};
    links.forEach(function (l) {
      var a = linkKey(l.node_a, l.column_a);
      var b = linkKey(l.node_b, l.column_b);
      (adj[a] = adj[a] || []).push({ to: b, link: l, side: "a" });
      (adj[b] = adj[b] || []).push({ to: a, link: l, side: "b" });
    });
    return adj;
  }

  // wantSide "b" = walk upstream (only cross edges where the current vertex is the
  // consumer, moving toward its sources). wantSide "a" = walk downstream (only cross
  // edges where the current vertex is the source, moving toward its consumers).
  // join_key is symmetric and crosses regardless of side. maxLevel (null = unlimited)
  // caps how many hops out from the origin get visited/expanded.
  function directionalBfs(startKey, adj, wantSide, maxLevel) {
    var levelOf = {};
    levelOf[startKey] = 0;
    var queue = [startKey];
    var head = 0;
    var links = []; // { link, level }
    var seenLinks = {};
    while (head < queue.length) {
      var cur = queue[head++];
      var curLevel = levelOf[cur];
      if (maxLevel != null && curLevel >= maxLevel) continue;
      (adj[cur] || []).forEach(function (edge) {
        var kind = edge.link.kind;
        var symmetric = kind === "join_key";
        if (!symmetric && edge.side !== wantSide) return;
        var nextLevel = curLevel + 1;
        var lid = linkId(edge.link);
        if (!seenLinks[lid]) {
          seenLinks[lid] = true;
          links.push({ link: edge.link, level: nextLevel });
        }
        if (!(edge.to in levelOf)) {
          levelOf[edge.to] = nextLevel;
          if (PROPAGATING_KINDS[kind]) queue.push(edge.to);
        }
      });
    }
    return { levelOf: levelOf, links: links };
  }

  var KIND_LABEL = {
    lineage: "computed from",
    expr_ref: "used in expression with",
    join_key: "join key with",
    join_ref: "used in join condition",
    filter_ref: "used in WHERE",
    group_ref: "used in GROUP BY",
    having_ref: "used in HAVING",
    sort_ref: "used in ORDER BY",
    distinct_ref: "used in DISTINCT ON",
    scope_identity: "is the same column as",
  };

  function toggleColumnHighlight(nodeId, col, panel) {
    if (activeHighlight && activeHighlight.type === "column" && activeHighlight.nodeId === nodeId && activeHighlight.col === col) {
      clearHighlight(panel);
      panel.classList.add("hidden");
      return;
    }
    highlightColumn(nodeId, col, panel);
  }

  function toggleNodeSetHighlight(nodeIds, panel, key, el) {
    if (activeHighlight && activeHighlight.type === "set" && activeHighlight.key === key) {
      clearHighlight(panel);
      panel.classList.add("hidden");
      return;
    }
    highlightNodeSet(nodeIds, panel, key, el);
  }

  function highlightNodeSet(nodeIds, panel, key, el) {
    clearHighlight(panel);
    if (!currentCy) return;
    currentCy.elements().addClass("dimmed");
    var sqlSnippets = [];
    nodeIds.forEach(function (nid) {
      var n = currentCy.getElementById(nid);
      if (n.empty()) return;
      n.removeClass("dimmed");
      n.data("hlColor", HL_COLORS.origin.bg);
      n.addClass("col-hl");
      var p = n.parent();
      while (p && p.length) {
        p.removeClass("dimmed");
        p = p.parent();
      }
      sqlSnippetsFor(nid, null).forEach(function (s) {
        sqlSnippets.push({ text: s.text, boundary: s.boundary, category: "origin", level: 1 });
      });
    });
    renderSqlHighlight(sqlSnippets);
    document.querySelectorAll(".advice-tip.active, .side-panel-row.active").forEach(function (x) {
      x.classList.remove("active");
    });
    if (el) el.classList.add("active");
    activeHighlight = { type: "set", key: key };
  }

  // walk backward through pipeline/join_source edges from a join node to find
  // every scan_table/scan_cte/scan_subquery feeding it -- for a multi-join chain
  // this includes every table joined up to and including the clicked join, not
  // just its two immediate inputs.
  function joinAncestorScans(joinNodeId) {
    var visited = {};
    var queue = [joinNodeId];
    var scans = [];
    while (queue.length) {
      var cur = queue.shift();
      currentStructuralEdges.forEach(function (e) {
        if (e.target !== cur || visited[e.source]) return;
        visited[e.source] = true;
        var n = currentNodesByType[e.source];
        if (!n) return;
        if (n.type === "scan_table" || n.type === "scan_cte" || n.type === "scan_subquery") {
          scans.push(n);
        } else {
          queue.push(e.source);
        }
      });
    }
    return scans;
  }

  // Builds the (node, edge) Cytoscape element definitions for a join's virtual
  // "output" card -- the union of every ancestor scan table's columns, alias-
  // prefixed. Pure: does not touch currentCy. Returns null if the join has no
  // traceable scan ancestors.
  function buildJoinOutputElements(joinNodeId) {
    var scans = joinAncestorScans(joinNodeId);
    if (!scans.length) return null;

    var sourceMap = {};
    var virtualColumns = [];
    var virtualTypes = {};
    var virtualJoinKeys = [];
    scans.forEach(function (n) {
      (n.meta.columns || []).forEach(function (c) {
        var label = n.meta.alias + "." + c;
        virtualColumns.push(label);
        sourceMap[label] = { nodeId: n.id, column: c };
        if (n.meta.column_types && n.meta.column_types[c]) virtualTypes[label] = n.meta.column_types[c];
        if ((n.meta.join_key_columns || []).indexOf(c) !== -1) virtualJoinKeys.push(label);
      });
    });

    var virtualNode = {
      type: "join_output",
      meta: { columns: virtualColumns, column_types: virtualTypes, join_key_columns: virtualJoinKeys },
    };
    var layout = computeCardLayout(virtualNode);
    var cardId = "join_output:" + joinNodeId;
    var aliasList = scans.map(function (n) { return n.meta.alias; }).join(", ");

    return {
      cardId: cardId,
      scans: scans,
      nodeDef: {
        data: {
          id: cardId,
          label: "Join output (" + aliasList + ")",
          displayLabel: "",
          type: "join_output",
          meta: virtualNode.meta,
          cardWidth: layout.width,
          cardHeight: layout.height,
          cardImage: buildCardSvg(virtualNode, layout, null),
          rowLayout: layout.rows,
          sourceMap: sourceMap,
          joinSourceId: joinNodeId,
        },
      },
      edgeDef: {
        data: { id: "e-" + cardId, source: joinNodeId, target: cardId, type: "join_output_link" },
      },
    };
  }

  function toggleJoinOutputView(joinNodeId, panel) {
    if (activeJoinNodeId === joinNodeId) {
      clearHighlight(panel);
      removeJoinView();
      panel.classList.add("hidden");
      return;
    }
    highlightJoinOutputView(joinNodeId, panel);
  }

  function highlightJoinOutputView(joinNodeId, panel) {
    clearHighlight(panel);
    removeJoinView();
    if (!currentCy) return;
    var joinNode = currentCy.getElementById(joinNodeId);
    if (joinNode.empty()) return;
    var built = buildJoinOutputElements(joinNodeId);
    if (!built) return;

    currentCy.elements().addClass("dimmed");
    joinNode.removeClass("dimmed");
    joinNode.data("hlColor", HL_COLORS.origin.bg);
    joinNode.addClass("col-hl");

    var sqlSnippets = [];
    built.scans.forEach(function (n) {
      var cyNode = currentCy.getElementById(n.id);
      if (!cyNode.empty()) {
        cyNode.removeClass("dimmed");
        cyNode.data("hlColor", HL_COLORS.upstream.bg);
        cyNode.addClass("col-hl");
        var srcLayout = computeCardLayout(n);
        var hits = (n.meta.columns || []).map(function (c) {
          return { col: c, category: "upstream", level: 1 };
        });
        cyNode.data("cardImage", buildCardSvg(n, srcLayout, hits));
        var p = cyNode.parent();
        while (p && p.length) {
          p.removeClass("dimmed");
          p = p.parent();
        }
      }
      sqlSnippetsFor(n.id, null).forEach(function (s) {
        sqlSnippets.push({ text: s.text, boundary: s.boundary, category: "upstream", level: 1 });
      });
    });

    var joinPos = joinNode.position();
    currentCy.add(built.nodeDef);
    currentCy.getElementById(built.cardId).position({ x: joinPos.x + built.nodeDef.data.cardWidth / 2 + 220, y: joinPos.y });
    currentCy.getElementById(built.cardId).addClass("col-hl").data("hlColor", HL_COLORS.origin.bg);
    currentCy.add({
      data: { id: "hl-join-out", source: joinNodeId, target: built.cardId, type: "highlight", hlColor: HL_COLORS.origin.bg },
      classes: "highlight-edge",
    });
    // newly-added elements don't get their data()-mapped style (background-image,
    // border-color) applied until a style recalculation is forced.
    currentCy.style().update();

    renderSqlHighlight(sqlSnippets);
    activeHighlight = { type: "join", joinId: joinNodeId };
    activeJoinNodeId = joinNodeId;
    var joinInfo = currentNodesByType[joinNodeId];
    showNodePanel(panel, joinInfo.label, joinInfo.detail, joinInfo.meta);
  }

  function addAllJoinOutputCards() {
    if (!currentCy) return;
    currentCy.nodes('[type = "join"]').forEach(function (joinNode) {
      var built = buildJoinOutputElements(joinNode.id());
      if (!built) return;
      currentCy.getElementById(built.cardId).remove();
      currentCy.add(built.nodeDef);
      currentCy.add(built.edgeDef);
    });
    currentCy.style().update();
    var layoutName = typeof cytoscapeDagre !== "undefined" ? "dagre" : "breadthfirst";
    currentCy
      .layout(
        layoutName === "dagre"
          ? { name: "dagre", rankDir: "LR", nodeSep: 70, rankSep: 160, edgeSep: 35, ranker: "network-simplex", fit: true, padding: 30 }
          : { name: "breadthfirst", directed: true, spacingFactor: 1.4, padding: 30 }
      )
      .run();
  }

  function removeAllJoinOutputCards() {
    if (!currentCy) return;
    currentCy.nodes('[type = "join_output"]').remove();
    var layoutName = typeof cytoscapeDagre !== "undefined" ? "dagre" : "breadthfirst";
    currentCy
      .layout(
        layoutName === "dagre"
          ? { name: "dagre", rankDir: "LR", nodeSep: 70, rankSep: 160, edgeSep: 35, ranker: "network-simplex", fit: true, padding: 30 }
          : { name: "breadthfirst", directed: true, spacingFactor: 1.4, padding: 30 }
      )
      .run();
  }

  function highlightColumn(nodeId, col, panel) {
    clearHighlight(panel);
    var adj = buildDirectedAdjacency(currentColumnLinks);
    var startKey = linkKey(nodeId, col);
    var upstream = directionalBfs(startKey, adj, "b", highlightDepth);
    var downstream = directionalBfs(startKey, adj, "a", highlightDepth);

    // hitOf[key] = {category, level}. category is 'upstream' | 'downstream' | 'related'
    // (join_key partners), level is hop-distance from the origin (1 = direct neighbor,
    // each level further out is a darker shade of the same color).
    var hitOf = {};
    Object.keys(upstream.levelOf).forEach(function (k) {
      if (k !== startKey) hitOf[k] = { category: "upstream", level: upstream.levelOf[k] };
    });
    Object.keys(downstream.levelOf).forEach(function (k) {
      if (k !== startKey) hitOf[k] = { category: "downstream", level: downstream.levelOf[k] };
    });
    upstream.links.concat(downstream.links).forEach(function (entry) {
      if (entry.link.kind !== "join_key") return;
      var a = linkKey(entry.link.node_a, entry.link.column_a);
      var b = linkKey(entry.link.node_b, entry.link.column_b);
      if (a === startKey) hitOf[b] = { category: "related", level: 1 };
      if (b === startKey) hitOf[a] = { category: "related", level: 1 };
    });

    // a directional (non-join_key) link can only ever be found by one of the two
    // passes (its side strictly matches one wantSide), so no ambiguity here --
    // join_key links are the only ones that can appear in both and are always 'related'.
    var allLinks = {};
    var linkHit = {};
    upstream.links.forEach(function (entry) {
      var lid = linkId(entry.link);
      allLinks[lid] = entry.link;
      linkHit[lid] = { category: entry.link.kind === "join_key" ? "related" : "upstream", level: entry.level };
    });
    downstream.links.forEach(function (entry) {
      var lid = linkId(entry.link);
      allLinks[lid] = entry.link;
      linkHit[lid] = { category: entry.link.kind === "join_key" ? "related" : "downstream", level: entry.level };
    });

    var touchedNodes = {};
    Object.keys(hitOf).forEach(function (k) {
      var idx = k.indexOf("::");
      var nid = k.slice(0, idx);
      var c = k.slice(idx + 2);
      (touchedNodes[nid] = touchedNodes[nid] || []).push({ col: c || null, category: hitOf[k].category, level: hitOf[k].level });
    });
    (touchedNodes[nodeId] = touchedNodes[nodeId] || []).push({ col: col, category: "origin", level: 0 });

    currentCy.elements().addClass("dimmed");
    Object.keys(touchedNodes).forEach(function (nid) {
      var n = currentCy.getElementById(nid);
      if (n.empty()) return;
      n.removeClass("dimmed");
      var hit = touchedNodes[nid][0];
      n.data("hlColor", colorsForHit(hit.category, hit.level).bg);
      n.addClass("col-hl");
      var cols = touchedNodes[nid].filter(function (t) {
        return t.col;
      });
      if (n.data("rowLayout")) {
        var srcNode = currentNodesByType[nid];
        var layout = computeCardLayout(srcNode);
        n.data("cardImage", buildCardSvg(srcNode, layout, cols));
      }
      var p = n.parent();
      while (p && p.length) {
        p.removeClass("dimmed");
        p = p.parent();
      }
    });

    var i = 0;
    Object.keys(allLinks).forEach(function (lid) {
      var l = allLinks[lid];
      var hit = linkHit[lid];
      currentCy.add({
        data: {
          id: "hl-" + i++,
          source: l.node_a,
          target: l.node_b,
          type: "highlight",
          hlColor: colorsForHit(hit.category, hit.level).bg,
        },
        classes: "highlight-edge",
      });
    });

    var sqlSnippets = [];
    Object.keys(touchedNodes).forEach(function (nid) {
      var seen = {};
      touchedNodes[nid].forEach(function (t) {
        var key = t.col || "";
        if (seen[key]) return;
        seen[key] = true;
        sqlSnippetsFor(nid, t.col).forEach(function (s) {
          sqlSnippets.push({ text: s.text, boundary: s.boundary, category: t.category, level: t.level });
        });
      });
    });
    renderSqlHighlight(sqlSnippets);

    activeHighlight = { type: "column", nodeId: nodeId, col: col };

    var title = col ? nodeLabel(nodeId) + "." + col : nodeLabel(nodeId);
    var lines = Object.keys(allLinks).map(function (lid) {
      var l = allLinks[lid];
      var otherIsA = l.node_a === nodeId && (l.column_a || null) === col;
      var otherNode = otherIsA ? l.node_b : l.node_a;
      var otherCol = otherIsA ? l.column_b : l.column_a;
      return (KIND_LABEL[l.kind] || l.kind) + ": " + nodeLabel(otherNode) + (otherCol ? "." + otherCol : "");
    });
    panel.innerHTML =
      "<strong>" + escapeHtml(title) + "</strong>" +
      (lines.length
        ? "<ul class='rel-list'>" + lines.map(function (l) { return "<li>" + escapeHtml(l) + "</li>"; }).join("") + "</ul>"
        : "<div class='detail-text'>No tracked relationships for this column.</div>");
    panel.classList.remove("hidden");
  }

  function nodeLabel(nodeId) {
    var n = currentNodesByType[nodeId];
    if (!n) return nodeId;
    return n.label.split("\n")[0];
  }

  // clearHighlight resets the highlight overlay (dimming, colors, SQL marks) but
  // deliberately leaves the virtual join-output card in place if one is open --
  // it's called at the start of every highlight action, including clicking a
  // column inside that same card, and removing it there would make the card
  // vanish the instant you tried to explore it. Only removeJoinView() (called on
  // background click / re-clicking the join / opening a different join) removes it.
  function clearHighlight(panel) {
    if (!currentCy) return;
    currentCy.elements().removeClass("dimmed col-hl");
    currentCy.edges(".highlight-edge").remove();
    currentCy.nodes().forEach(function (n) {
      if (n.data("rowLayout")) {
        var srcNode = n.data("type") === "join_output" ? { type: "join_output", meta: n.data("meta") } : currentNodesByType[n.id()];
        if (!srcNode) return;
        var layout = computeCardLayout(srcNode);
        n.data("cardImage", buildCardSvg(srcNode, layout, null));
      }
    });
    activeHighlight = null;
    clearSqlHighlight();
    document.querySelectorAll(".advice-tip.active, .side-panel-row.active").forEach(function (x) {
      x.classList.remove("active");
    });
  }

  function removeJoinView() {
    if (!currentCy || activeJoinNodeId == null) return;
    currentCy.getElementById("join_output:" + activeJoinNodeId).remove();
    activeJoinNodeId = null;
  }

  // ---------- SQL text highlighting ----------

  function sqlSnippetsFor(nodeId, col) {
    var n = currentNodesByType[nodeId];
    if (!n) return [];
    if (col) {
      if (n.type === "project") return [{ text: col, boundary: true }];
      var alias = n.meta && n.meta.alias;
      return [{ text: (alias ? alias + "." : "") + col, boundary: true }];
    }
    if (n.type === "scan_table" || n.type === "scan_cte" || n.type === "scan_subquery") {
      return n.meta.alias ? [{ text: n.meta.alias, boundary: true }] : [];
    }
    if (n.detail) return [{ text: n.detail, boundary: false }];
    return [];
  }

  function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // pretty-printed SQL can insert newlines/indentation between tokens that a
  // compact snippet (e.g. "ra.year = 2023") renders on one line -- collapse
  // any whitespace in the snippet into a flexible \s+ so it still matches
  // across line breaks.
  function toFlexiblePattern(text) {
    return text
      .split(/\s+/)
      .filter(Boolean)
      .map(escapeRegex)
      .join("\\s+");
  }

  function renderSqlHighlight(snippets) {
    if (!currentSqlEl) return;
    var terms = snippets.filter(function (s) {
      return s.text;
    });
    if (!terms.length) {
      currentSqlEl.textContent = currentSqlText;
      return;
    }
    // each term becomes its own capture group so a match can be traced back to the
    // category/level (origin/upstream/downstream/related, darker per hop) it came from.
    var groupHits = [];
    var pattern = terms
      .map(function (s) {
        var flex = toFlexiblePattern(s.text);
        groupHits.push({ category: s.category || "origin", level: s.level || 1 });
        return s.boundary ? "\\b(" + flex + ")\\b" : "(" + flex + ")";
      })
      .join("|");
    var re = new RegExp(pattern, "gi");
    var html = "";
    var lastIndex = 0;
    var match;
    while ((match = re.exec(currentSqlText)) !== null) {
      html += escapeHtml(currentSqlText.slice(lastIndex, match.index));
      var hit = { category: "origin", level: 0 };
      for (var gi = 1; gi < match.length; gi++) {
        if (match[gi] !== undefined) {
          hit = groupHits[gi - 1];
          break;
        }
      }
      var colors = colorsForHit(hit.category, hit.level);
      html += '<mark style="background:' + colors.bg + ";color:" + colors.fg + '">' + escapeHtml(match[0]) + "</mark>";
      lastIndex = match.index + match[0].length;
      if (match.index === re.lastIndex) re.lastIndex++;
    }
    html += escapeHtml(currentSqlText.slice(lastIndex));
    currentSqlEl.innerHTML = html;
  }

  function clearSqlHighlight() {
    if (currentSqlEl) currentSqlEl.textContent = currentSqlText;
  }

  // ---------- tabs / view-mode wiring ----------

  function activateTab(index) {
    document.querySelectorAll(".tab-btn").forEach(function (btn) {
      btn.classList.toggle("active", btn.dataset.index === String(index));
    });
    document.querySelectorAll(".tab-pane").forEach(function (pane) {
      pane.classList.toggle("hidden", pane.dataset.index !== String(index));
    });
    renderStatement(index);
  }

  function currentTabIndex() {
    var active = document.querySelector(".tab-btn.active");
    return active ? parseInt(active.dataset.index, 10) : 0;
  }

  document.querySelectorAll(".tab-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      activateTab(parseInt(btn.dataset.index, 10));
    });
  });

  document.querySelectorAll(".view-mode-select").forEach(function (sel) {
    sel.addEventListener("change", function () {
      viewMode = sel.value;
      document.querySelectorAll(".view-mode-select").forEach(function (other) {
        other.value = sel.value;
      });
      renderStatement(currentTabIndex());
    });
  });

  var firstSelectIndex = DATA.findIndex(function (r) {
    return r.statement_type === "select";
  });
  activateTab(firstSelectIndex >= 0 ? firstSelectIndex : 0);
})();
