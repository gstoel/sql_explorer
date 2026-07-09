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
  var CARD_TYPES = { scan_table: 1, scan_cte: 1, scan_subquery: 1, project: 1, output: 1, join_output: 1 };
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
    if (n.type === "output") return "Output";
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
    if (n.type === "output") return "#1f8a4d";
    if (n.type === "project") return n.column_reducing ? "#d1495b" : "#7c4fd4";
    return "#2f8fd1";
  }

  // collapsed cards render as just their header bar, with no column rows
  // (and therefore nothing for row hit-testing to find on click).
  function computeCardLayout(n, collapsed) {
    var columns = collapsed ? [] : cardColumns(n);
    var rows = columns.map(function (col, i) {
      return { col: col, y: HEADER_H + i * ROW_H, h: ROW_H };
    });
    var height = collapsed ? HEADER_H + CARD_PAD_BOTTOM : HEADER_H + Math.max(columns.length, 1) * ROW_H + CARD_PAD_BOTTOM;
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
        "node[type = 'scan_table'], node[type = 'scan_cte'], node[type = 'scan_subquery'], node[type = 'project'], node[type = 'join_output'], node[type = 'output']",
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
  var activeHighlight = null;
  var viewMode = "detailed";
  var currentSqlEl = null;
  var currentSqlText = "";
  var highlightDepth = null; // null = unlimited

  // Column rows are collapsed by default. userExpandedState[id] = explicitly
  // toggled open via a header click (or Expand all), and persists across
  // highlight changes. lineageForcedExpand[id] = auto-opened because the active
  // highlight touches one of its columns -- transient, reset by clearHighlight.
  var userExpandedState = {};
  var lineageForcedExpand = {};

  // Input-tables / output side-panel entries share the same collapsible-card
  // representation. tableEntryExpanded[key] persists like userExpandedState.
  // tableEntryActiveAlias[key] is which alias's columns a multi-alias (self-join)
  // entry is currently filtered to.
  var tableEntryExpanded = {};
  var tableEntryActiveAlias = {};

  function isCollapsed(id) {
    return !(userExpandedState[id] || lineageForcedExpand[id]);
  }

  // Rebuilds a card node's image/size in place, respecting its current
  // collapsed/expanded state.
  function renderCardNode(cyNode, srcNode, highlightedCols) {
    var collapsed = isCollapsed(cyNode.id());
    var layout = computeCardLayout(srcNode, collapsed);
    cyNode.data("cardWidth", layout.width);
    cyNode.data("cardHeight", layout.height);
    cyNode.data("cardImage", buildCardSvg(srcNode, layout, collapsed ? null : highlightedCols || null));
    cyNode.data("rowLayout", layout.rows);
  }

  function detailPanelFor(container) {
    var pane = container.closest(".tab-pane") || container.parentElement;
    var panel = pane.querySelector(".node-detail-panel");
    if (!panel) {
      panel = document.createElement("div");
      panel.className = "node-detail-panel hidden";
      container.parentElement.appendChild(panel);
    }
    return panel;
  }

  function detailBodyFor(panel) {
    return panel.querySelector(".node-detail-body") || panel;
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

    userExpandedState = {};
    lineageForcedExpand = {};
    tableEntryExpanded = {};
    tableEntryActiveAlias = {};

    var graph = viewMode === "simplified" ? simplifyGraph(result.graph) : result.graph;
    currentColumnLinks = result.graph.column_links || [];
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
        var layout = computeCardLayout(n, isCollapsed(n.id));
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
        var clickedCol = null;
        if (d.rowLayout.length) {
          var pos = node.position();
          var topY = pos.y - d.cardHeight / 2;
          var relY = evt.position.y - topY;
          for (var i = 0; i < d.rowLayout.length; i++) {
            var row = d.rowLayout[i];
            if (relY >= row.y && relY < row.y + row.h) {
              clickedCol = row.col;
              break;
            }
          }
        }
        if (clickedCol) {
          toggleColumnHighlight(d.id, clickedCol, panel);
          return;
        }
        // header click, or a collapsed card with no rows to hit-test
        userExpandedState[d.id] = !userExpandedState[d.id];
        toggleColumnHighlight(d.id, null, panel);
        return;
      }

      toggleColumnHighlight(d.id, null, panel);
    });
    currentCy.on("tap", function (evt) {
      if (evt.target === currentCy) {
        clearHighlight(panel);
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

    var pane = document.querySelector('.tab-pane[data-index="' + index + '"]');

    function setAllCardsExpanded(expanded) {
      Object.keys(currentNodesByType).forEach(function (nid) {
        if (CARD_TYPES[currentNodesByType[nid].type]) userExpandedState[nid] = expanded;
      });
      clearHighlight(panel);
      panel.classList.add("hidden");
    }

    pane.querySelectorAll(".expand-all-btn").forEach(function (btn) {
      btn.onclick = function () {
        setAllCardsExpanded(true);
      };
    });
    pane.querySelectorAll(".collapse-all-btn").forEach(function (btn) {
      btn.onclick = function () {
        setAllCardsExpanded(false);
      };
    });

    pane.querySelectorAll(".legend-toggle-btn").forEach(function (btn) {
      var popover = btn.parentElement.querySelector(".legend-popover");
      if (!popover) return;
      btn.onclick = function (evt) {
        evt.stopPropagation();
        popover.classList.toggle("hidden");
      };
    });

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

    renderInputTablesPanel(pane, result, panel);
    renderOutputPanel(pane, result, panel);

    pane.querySelectorAll(".advice-tip.advice-clickable").forEach(function (tip) {
      tip.addEventListener("click", function () {
        var nodeIds = JSON.parse(tip.dataset.nodeIds || "[]");
        if (nodeIds.length) toggleNodeSetHighlight(nodeIds, panel, "advice:" + tip.dataset.nodeIds, tip);
      });
    });
  }

  function showNodePanel(panel, title, detail, meta) {
    detailBodyFor(panel).innerHTML =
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

  // ---------- input-tables / output side panels ----------
  // Both panels render the same collapsible "table" representation: a header
  // (name + alias chips) that expands to a column list. Input tables get the
  // full schema.json column set (used columns first, brighter); output/CTE
  // entries just get their SELECT list, in one alias-less "entry".

  function schemaColumnsForNode(node) {
    var used = {};
    (node.meta.used_columns || []).forEach(function (c) {
      used[c] = true;
    });
    var all = node.meta.columns; // null when schema.json doesn't know this table
    if (all == null) {
      return Object.keys(used)
        .sort()
        .map(function (c) {
          return { col: c, bright: true };
        });
    }
    var usedList = all.filter(function (c) { return used[c]; }).sort();
    var unusedList = all.filter(function (c) { return !used[c]; }).sort();
    return usedList
      .map(function (c) { return { col: c, bright: true }; })
      .concat(unusedList.map(function (c) { return { col: c, bright: false }; }));
  }

  function outputColumnsForNode(node) {
    return (node.meta.kept_columns || []).map(function (c) {
      return { col: c, bright: false };
    });
  }

  function buildInputTableGroups(result) {
    var byTable = {};
    var order = [];
    result.graph.nodes.forEach(function (n) {
      if (n.type !== "scan_table") return;
      if (!byTable[n.meta.table]) {
        byTable[n.meta.table] = [];
        order.push(n.meta.table);
      }
      byTable[n.meta.table].push(n);
    });
    order.sort();
    return order.map(function (table) {
      var nodes = byTable[table].slice().sort(function (a, b) {
        return a.meta.alias < b.meta.alias ? -1 : a.meta.alias > b.meta.alias ? 1 : 0;
      });
      return {
        key: "table:" + table,
        label: table,
        entries: nodes.map(function (n) {
          return { alias: n.meta.alias, node: n, columns: schemaColumnsForNode(n) };
        }),
      };
    });
  }

  function buildOutputGroups(result) {
    var containerByScope = {};
    result.graph.nodes.forEach(function (n) {
      if (n.type === "scope_container") containerByScope[n.scope_id] = n;
    });
    var rootGroups = [];
    var cteGroups = [];
    result.graph.nodes.forEach(function (n) {
      if (n.type !== "project") return;
      var c = containerByScope[n.scope_id];
      if (!c) return;
      var entry = {
        key: "output:" + n.id,
        label: c.meta.scope_kind === "root" ? "Final Output" : c.meta.scope_name || "CTE",
        entries: [{ alias: null, node: n, columns: outputColumnsForNode(n) }],
      };
      if (c.meta.scope_kind === "root") rootGroups.push(entry);
      else if (c.meta.scope_kind === "cte") cteGroups.push(entry);
    });
    return rootGroups.concat(cteGroups);
  }

  function fillColumnRows(container, node, columns, panel) {
    container.innerHTML = "";
    columns.forEach(function (c) {
      var row = document.createElement("div");
      row.className = "table-column-row" + (c.bright ? " used" : "");
      row.textContent = c.col;
      row.addEventListener("click", function (evt) {
        evt.stopPropagation();
        toggleColumnHighlight(node.id, c.col, panel);
      });
      container.appendChild(row);
    });
  }

  function buildTableEntry(group, panel) {
    var multiAlias = group.entries.length > 1;
    if (multiAlias && !tableEntryActiveAlias[group.key]) {
      tableEntryActiveAlias[group.key] = group.entries[0].alias;
    }
    var activeEntry = multiAlias
      ? group.entries.filter(function (e) { return e.alias === tableEntryActiveAlias[group.key]; })[0] || group.entries[0]
      : group.entries[0];
    var expanded = !!tableEntryExpanded[group.key];

    var wrap = document.createElement("div");
    wrap.className = "table-entry" + (expanded ? " expanded" : "");

    var header = document.createElement("div");
    header.className = "table-entry-header";
    var caret = document.createElement("span");
    caret.className = "table-entry-caret";
    caret.textContent = "▸";
    var nameEl = document.createElement("span");
    nameEl.className = "table-entry-name";
    nameEl.textContent = group.label;
    header.appendChild(caret);
    header.appendChild(nameEl);
    wrap.appendChild(header);

    if (group.entries[0].alias) {
      var aliasRow = document.createElement("div");
      aliasRow.className = "table-entry-aliases";
      group.entries.forEach(function (e) {
        var chip = document.createElement("span");
        chip.className = "alias-chip" + (e === activeEntry ? " active" : "");
        chip.textContent = e.alias;
        if (multiAlias) {
          chip.addEventListener("click", function (evt) {
            evt.stopPropagation();
            tableEntryActiveAlias[group.key] = e.alias;
            wrap.replaceWith(buildTableEntry(group, panel));
          });
        }
        aliasRow.appendChild(chip);
      });
      wrap.appendChild(aliasRow);
    }

    var columnsEl = document.createElement("div");
    columnsEl.className = "table-columns" + (expanded ? "" : " hidden");
    fillColumnRows(columnsEl, activeEntry.node, activeEntry.columns, panel);
    wrap.appendChild(columnsEl);

    header.addEventListener("click", function () {
      tableEntryExpanded[group.key] = !tableEntryExpanded[group.key];
      wrap.classList.toggle("expanded", tableEntryExpanded[group.key]);
      columnsEl.classList.toggle("hidden", !tableEntryExpanded[group.key]);
      var nodeIds = group.entries.map(function (e) { return e.node.id; });
      if (nodeIds.length > 1) {
        toggleNodeSetHighlight(nodeIds, panel, group.key, header);
      } else {
        toggleColumnHighlight(nodeIds[0], null, panel);
      }
    });

    return wrap;
  }

  function renderInputTablesPanel(pane, result, panel) {
    var container = pane.querySelector(".input-tables-panel .table-list");
    if (!container) return;
    container.innerHTML = "";
    buildInputTableGroups(result).forEach(function (group) {
      container.appendChild(buildTableEntry(group, panel));
    });
  }

  function renderOutputPanel(pane, result, panel) {
    var container = pane.querySelector(".output-panel .table-list");
    if (!container) return;
    container.innerHTML = "";
    buildOutputGroups(result).forEach(function (group) {
      container.appendChild(buildTableEntry(group, panel));
    });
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
      if (n.data("rowLayout")) {
        var srcNode = currentNodesByType[nid];
        if (srcNode) {
          lineageForcedExpand[nid] = true;
          renderCardNode(n, srcNode, null);
        }
      }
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
    document.querySelectorAll(".advice-tip.active, .side-panel-row.active, .table-entry-header.active").forEach(function (x) {
      x.classList.remove("active");
    });
    if (el) el.classList.add("active");
    activeHighlight = { type: "set", key: key };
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
        if (srcNode) {
          lineageForcedExpand[nid] = true;
          renderCardNode(n, srcNode, cols);
        }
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
    detailBodyFor(panel).innerHTML =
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

  // clearHighlight resets the highlight overlay: dimming, colors, SQL marks, and
  // (via lineageForcedExpand = {}) any card that was auto-expanded to show a
  // touched column. Called at the start of every highlight action.
  function clearHighlight(panel) {
    if (!currentCy) return;
    currentCy.elements().removeClass("dimmed col-hl");
    currentCy.edges(".highlight-edge").remove();
    lineageForcedExpand = {};
    currentCy.nodes().forEach(function (n) {
      if (!n.data("rowLayout")) return;
      var srcNode = currentNodesByType[n.id()];
      if (!srcNode) return;
      renderCardNode(n, srcNode, null);
    });
    activeHighlight = null;
    clearSqlHighlight();
    document.querySelectorAll(".advice-tip.active, .side-panel-row.active, .table-entry-header.active").forEach(function (x) {
      x.classList.remove("active");
    });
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

  document.addEventListener("click", function (evt) {
    document.querySelectorAll(".legend-popover:not(.hidden)").forEach(function (popover) {
      var btn = popover.parentElement.querySelector(".legend-toggle-btn");
      if (!popover.contains(evt.target) && evt.target !== btn) popover.classList.add("hidden");
    });
  });

  var firstSelectIndex = DATA.findIndex(function (r) {
    return r.statement_type === "select";
  });
  activateTab(firstSelectIndex >= 0 ? firstSelectIndex : 0);
})();
