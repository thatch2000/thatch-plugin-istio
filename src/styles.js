// SPDX-FileCopyrightText: Malte Janduda
// SPDX-License-Identifier: Apache-2.0

// The look of the plugin's views, on Thatch's theme variables, which the
// frame gets from the window (light or dark). A style element, put into
// the frame's page by ui.js: no request, no flash.

export const CSS = `
:root { --i-gap: 14px; --i-r: var(--radius, 10px); --i-rs: var(--radius-sm, 6px);
  --i-line: var(--border-soft, #e6e8ec); --i-line2: var(--border, #d8dbe1);
  --i-sub: color-mix(in srgb, var(--panel2, #eff1f4) 60%, transparent);
  --i-font: "IBM Plex Sans", "Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  --i-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
:root[data-theme="light"] { --i-line: var(--border, #d8dbe1); --i-card-shadow: 0 1px 2px rgb(16 24 40 / .04); }
body { font-family: var(--i-font); font-size: 13px; -webkit-font-smoothing: antialiased; }
.i { display: grid; gap: var(--i-gap); color: var(--text); min-width: 0; }
.i * { box-sizing: border-box; }
.i h3 { font-size: 12px; font-weight: 600; margin: 0; letter-spacing: .01em; }
.i-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0; }
.i-spread { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; }
.i-grow { flex: 1; min-width: 0; }
.i-muted { color: var(--muted); }
.i-faint { color: var(--faint); }
.i-small { font-size: 12px; }
.i-tiny { font-size: 11px; }
.i-mono { font-family: var(--i-mono); font-size: 12px; font-variant-ligatures: none; }
.i-num { font-variant-numeric: tabular-nums; }
.i-label { font-size: 10.5px; font-weight: 600; letter-spacing: .07em; text-transform: uppercase; color: var(--faint); }
.i-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.i-ico { flex: none; vertical-align: -2px; }

.i-dot { width: 7px; height: 7px; border-radius: 50%; flex: none; background: var(--faint); display: inline-block; }
.i-dot.good { background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 16%, transparent); }
.i-dot.bad { background: var(--danger); box-shadow: 0 0 0 3px color-mix(in srgb, var(--danger) 16%, transparent); }
.i-dot.warn { background: var(--warn); box-shadow: 0 0 0 3px color-mix(in srgb, var(--warn) 18%, transparent); }
.i-dot.wait { background: var(--accent); animation: i-pulse 1.6s ease-in-out infinite; }
.i-dot.info { background: var(--sky, var(--accent)); }
.i-dot.off { background: var(--i-line2); }
@keyframes i-pulse { 50% { opacity: .4; } }

.i-chip { display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 7px; border-radius: 5px; font-size: 11.5px; line-height: 1;
  border: 1px solid var(--i-line); color: var(--muted); background: var(--panel); white-space: nowrap; font-weight: 500; }
.i-chip.good { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 30%, transparent); background: color-mix(in srgb, var(--ok) 7%, var(--panel)); }
.i-chip.bad { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 30%, transparent); background: color-mix(in srgb, var(--danger) 7%, var(--panel)); }
.i-chip.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 35%, transparent); background: color-mix(in srgb, var(--warn) 8%, var(--panel)); }
.i-chip.wait, .i-chip.accent { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 30%, transparent); background: color-mix(in srgb, var(--accent) 7%, var(--panel)); }
.i-chip.info { color: var(--sky, var(--accent)); border-color: color-mix(in srgb, var(--sky, var(--accent)) 30%, transparent); background: color-mix(in srgb, var(--sky, var(--accent)) 7%, var(--panel)); }
.i-chip.mono { font-family: var(--i-mono); font-size: 11px; font-weight: 400; }
.i-chip.code { font-family: var(--i-mono); font-size: 10.5px; letter-spacing: .02em; }

.i-card { border: 1px solid var(--i-line); border-radius: var(--i-r); background: var(--panel); padding: 14px 16px; min-width: 0; box-shadow: var(--i-card-shadow, none); }
.i-card.flat { padding: 0; overflow: hidden; }
.i-section { display: grid; gap: 10px; min-width: 0; }
.i-section-head { display: flex; align-items: center; gap: 10px; min-height: 22px; }
.i-section-head h3 { flex: 1; }
.i-section-right { display: flex; align-items: center; gap: 8px; }
.i-grid { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: var(--i-gap); }
.i-c3 { grid-column: span 3; } .i-c4 { grid-column: span 4; } .i-c5 { grid-column: span 5; } .i-c6 { grid-column: span 6; } .i-c7 { grid-column: span 7; } .i-c8 { grid-column: span 8; } .i-c12 { grid-column: span 12; }
@media (max-width: 900px) { .i-c3, .i-c4, .i-c5, .i-c6, .i-c7, .i-c8 { grid-column: span 12; } }

.i-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); border: 1px solid var(--i-line); border-radius: var(--i-r); background: var(--panel); overflow: hidden; box-shadow: var(--i-card-shadow, none); }
.i-stat { padding: 13px 16px; display: grid; gap: 3px; min-width: 0; border-left: 1px solid var(--i-line); }
.i-stat:first-child { border-left: 0; }
.i-stat-label { font-size: 11.5px; color: var(--muted); }
.i-stat-value { font-size: 22px; font-weight: 600; letter-spacing: -.02em; font-variant-numeric: tabular-nums; line-height: 1.2; }
.i-stat-sub { font-size: 11.5px; color: var(--faint); }
.i-stat.good .i-stat-value { color: var(--ok); } .i-stat.warn .i-stat-value { color: var(--warn); } .i-stat.bad .i-stat-value { color: var(--danger); }

.i-kv { display: grid; grid-template-columns: max-content 1fr; gap: 7px 18px; margin: 0; font-size: 12.5px; }
.i-kv dt { color: var(--muted); }
.i-kv dd { margin: 0; min-width: 0; }

.i-list { display: grid; }
.i-li { display: flex; align-items: center; gap: 10px; padding: 9px 2px; min-width: 0; }
.i-li + .i-li { border-top: 1px solid var(--i-line); }
.i-li.click { cursor: pointer; border-radius: 6px; }
.i-li.click:hover { background: var(--i-sub); }

.i-bar { height: 6px; border-radius: 3px; background: var(--panel2); overflow: hidden; position: relative; }
.i-bar > i { position: absolute; inset: 0 auto 0 0; border-radius: 3px; background: var(--accent); transition: width .4s ease; }
.i-bar.good > i { background: var(--ok); } .i-bar.bad > i { background: var(--danger); } .i-bar.warn > i { background: var(--warn); }
.i-stack { display: flex; height: 8px; border-radius: 4px; overflow: hidden; background: var(--panel2); gap: 2px; }
.i-stack > i { display: block; height: 100%; }
.i-stack > i.good { background: var(--ok); } .i-stack > i.warn { background: var(--warn); } .i-stack > i.bad { background: var(--danger); } .i-stack > i.off { background: var(--i-line2); } .i-stack > i.accent { background: var(--accent); }

.i-btn { font: inherit; font-size: 12px; font-weight: 500; color: var(--text); background: var(--panel); border: 1px solid var(--i-line2); border-radius: var(--i-rs);
  height: 28px; padding: 0 10px; display: inline-flex; align-items: center; gap: 6px; cursor: pointer; white-space: nowrap; }
.i-btn:hover { background: var(--i-sub); border-color: color-mix(in srgb, var(--accent) 45%, var(--i-line2)); }
.i-btn.primary { background: var(--accent); color: var(--accent-ink, #fff); border-color: transparent; }
.i-btn.primary:hover { filter: brightness(1.06); }
.i-btn.ghost { background: transparent; border-color: transparent; color: var(--muted); }
.i-btn.ghost:hover { color: var(--text); background: var(--i-sub); }
.i-btn.small { height: 24px; padding: 0 8px; font-size: 11.5px; }
.i-btn[disabled] { opacity: .5; cursor: default; }

.i-link { color: var(--text); text-decoration: none; border-bottom: 1px solid color-mix(in srgb, var(--accent) 35%, transparent); cursor: pointer; }
.i-link:hover { color: var(--accent); border-bottom-color: var(--accent); }
.i-link.plain { border-bottom: 0; }
.i-link.accent { color: var(--accent); border-bottom: 0; font-weight: 500; }

.i-seg { display: inline-flex; padding: 2px; gap: 2px; border-radius: 7px; background: var(--panel2); border: 1px solid var(--i-line); }
.i-seg button { font: inherit; font-size: 12px; border: 0; background: transparent; color: var(--muted); height: 24px; padding: 0 10px; border-radius: 5px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.i-seg button.on { background: var(--panel); color: var(--text); box-shadow: 0 1px 2px rgb(0 0 0 / .12); font-weight: 500; }
:root:not([data-theme="light"]) .i-seg button.on { background: var(--panel3); }
.i-seg-n { font-size: 11px; color: var(--faint); font-variant-numeric: tabular-nums; }

.i-search { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px; border: 1px solid var(--i-line2); border-radius: var(--i-rs); background: var(--panel); color: var(--faint); min-width: 200px; }
.i-search:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 15%, transparent); }
.i-search input { border: 0; outline: 0; background: transparent; color: var(--text); font: inherit; font-size: 12.5px; width: 100%; padding: 0; }

.i-table-wrap { overflow: auto; }
.i-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.i-table th { text-align: left; font-weight: 500; color: var(--faint); font-size: 11.5px; padding: 8px 12px; border-bottom: 1px solid var(--i-line); white-space: nowrap; background: var(--panel); position: sticky; top: 0; }
.i-table td { padding: 8px 12px; border-bottom: 1px solid var(--i-line); vertical-align: middle; min-width: 0; }
.i-table.dense td { padding: 6px 12px; }
.i-table tr:last-child td { border-bottom: 0; }
.i-table tr.click { cursor: pointer; }
.i-table tr.click:hover td { background: var(--i-sub); }
.i-table tr.on td { background: color-mix(in srgb, var(--accent) 8%, var(--panel)); }
.i-table td.mono, .i-table td .mono { font-family: var(--i-mono); font-size: 11.5px; }
.i-table td.num, .i-table th.num { text-align: right; font-variant-numeric: tabular-nums; }
.i-table td.wrap { word-break: break-all; }
.i-table-empty { padding: 18px; color: var(--muted); font-size: 12.5px; text-align: center; }

.i-empty { padding: 28px 18px; text-align: center; display: grid; gap: 6px; justify-items: center; }
.i-empty-title { font-weight: 600; font-size: 13px; }
.i-empty-text { color: var(--muted); font-size: 12.5px; max-width: 520px; line-height: 1.5; }

.i-note { border-radius: var(--i-rs); padding: 10px 12px; background: var(--i-sub); border: 1px solid var(--i-line); font-size: 12px; color: var(--muted); display: flex; gap: 10px; align-items: flex-start; line-height: 1.5; }
.i-note b { color: var(--text); font-weight: 600; }
.i-note.warn { border-color: color-mix(in srgb, var(--warn) 35%, transparent); background: color-mix(in srgb, var(--warn) 6%, var(--panel)); }
.i-note.warn > .i-ico { color: var(--warn); margin-top: 2px; }
.i-note.info > .i-ico { color: var(--sky, var(--accent)); margin-top: 2px; }

/* findings */
.i-finding { display: grid; grid-template-columns: 18px 1fr auto; gap: 4px 12px; padding: 12px 14px; align-items: start; }
.i-finding + .i-finding { border-top: 1px solid var(--i-line); }
.i-finding .sev { margin-top: 1px; }
.i-finding .sev.error { color: var(--danger); } .i-finding .sev.warning { color: var(--warn); } .i-finding .sev.info { color: var(--sky, var(--accent)); }
.i-finding-title { font-weight: 500; font-size: 13px; line-height: 1.4; }
.i-finding-text { grid-column: 2 / 4; color: var(--muted); font-size: 12.5px; line-height: 1.55; }
.i-finding-objs { grid-column: 2 / 4; display: flex; gap: 6px 12px; flex-wrap: wrap; font-size: 12px; align-items: center; }
.i-finding-objs .kind { color: var(--faint); margin-right: 4px; }
.i-finding.click { cursor: pointer; }
.i-finding.click:hover { background: var(--i-sub); }

/* chain */
.i-chain { display: grid; gap: 0; position: relative; }
.i-stage { display: grid; grid-template-columns: 28px 1fr; gap: 0 12px; position: relative; padding-bottom: 14px; }
.i-stage:last-child { padding-bottom: 0; }
.i-stage::before { content: ""; position: absolute; left: 13.5px; top: 26px; bottom: -2px; width: 1px; background: var(--i-line2); }
.i-stage:last-child::before { display: none; }
.i-stage-mark { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; border: 1px solid var(--i-line2); background: var(--panel); color: var(--muted); position: relative; z-index: 1; }
.i-stage-mark.good { color: var(--ok); border-color: color-mix(in srgb, var(--ok) 40%, transparent); background: color-mix(in srgb, var(--ok) 7%, var(--panel)); }
.i-stage-mark.warn { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 45%, transparent); background: color-mix(in srgb, var(--warn) 8%, var(--panel)); }
.i-stage-mark.bad { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 45%, transparent); background: color-mix(in srgb, var(--danger) 7%, var(--panel)); }
.i-stage-body { display: grid; gap: 5px; padding-top: 4px; min-width: 0; }
.i-stage-title { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 12.5px; }
.i-stage-line { font-size: 12.5px; line-height: 1.5; }
.i-stage-line.bad { color: var(--danger); } .i-stage-line.warn { color: var(--warn); }
.i-stage-sub { font-size: 11.5px; color: var(--muted); font-family: var(--i-mono); line-height: 1.5; word-break: break-word; }

/* chain strip, one line */
.i-strip { display: flex; align-items: stretch; gap: 0; overflow-x: auto; border: 1px solid var(--i-line); border-radius: var(--i-r); background: var(--panel); }
.i-strip-step { flex: 1 1 0; min-width: 150px; padding: 10px 14px; display: grid; gap: 3px; position: relative; }
.i-strip-step + .i-strip-step { border-left: 1px solid var(--i-line); }
.i-strip-step .t { font-size: 10.5px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--faint); display: flex; align-items: center; gap: 6px; }
.i-strip-step .v { font-size: 12.5px; font-weight: 500; }
.i-strip-step .s { font-size: 11.5px; color: var(--muted); }

/* master/detail */
.i-md { display: grid; grid-template-columns: minmax(260px, 340px) minmax(0, 1fr); gap: var(--i-gap); align-items: start; }
@media (max-width: 980px) { .i-md { grid-template-columns: 1fr; } }
.i-master { position: sticky; top: 0; }
.i-master .i-search { width: 100%; min-width: 0; }
.i-pick { display: grid; }
.i-pick-item { display: grid; grid-template-columns: 1fr auto; gap: 2px 8px; padding: 9px 12px; cursor: pointer; border-left: 2px solid transparent; }
.i-pick-item + .i-pick-item { border-top: 1px solid var(--i-line); }
.i-pick-item:hover { background: var(--i-sub); }
.i-pick-item.on { background: color-mix(in srgb, var(--accent) 8%, var(--panel)); border-left-color: var(--accent); }
.i-pick-name { font-weight: 500; font-size: 12.5px; }
.i-pick-sub { grid-column: 1 / 3; font-size: 11.5px; color: var(--muted); display: flex; gap: 8px; align-items: center; }
.i-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.i-head h2 { margin: 0; font-size: 16px; font-weight: 600; letter-spacing: -.01em; }

/* graph */
.i-graph-wrap { border: 1px solid var(--i-line); border-radius: var(--i-r); background: var(--panel); overflow: auto; position: relative; box-shadow: var(--i-card-shadow, none);
  background-image: radial-gradient(circle, color-mix(in srgb, var(--faint) 22%, transparent) 1px, transparent 1px); background-size: 18px 18px; }
.i-graph { display: block; }
.i-graph .node rect.box { fill: var(--panel); stroke: var(--i-line2); stroke-width: 1; }
.i-graph .node.service rect.box { fill: color-mix(in srgb, var(--accent) 6%, var(--panel)); stroke: color-mix(in srgb, var(--accent) 35%, var(--i-line2)); }
.i-graph .node.external rect.box { stroke-dasharray: 3 3; fill: var(--panel2); }
.i-graph .node.sel rect.box { stroke: var(--accent); stroke-width: 1.6; }
.i-graph .node:hover rect.box { stroke: var(--accent); }
.i-graph .node { cursor: pointer; }
.i-graph .node text.n { font: 600 12px var(--i-font); fill: var(--text); }
.i-graph .node text.s { font: 400 10.5px var(--i-font); fill: var(--muted); }
.i-graph .node .badge { font: 600 9.5px var(--i-font); letter-spacing: .05em; }
.i-graph .tone-good { fill: var(--ok); } .i-graph .tone-warn { fill: var(--warn); } .i-graph .tone-bad { fill: var(--danger); } .i-graph .tone-off { fill: var(--i-line2); }
.i-graph .edge path { fill: none; stroke: var(--i-line2); stroke-width: 1.4; }
.i-graph .edge.backs path { stroke: color-mix(in srgb, var(--accent) 45%, var(--i-line2)); }
.i-graph .edge.allowed path { stroke: var(--faint); stroke-dasharray: 4 4; stroke-width: 1.1; opacity: .8; }
.i-graph .edge.live path { stroke: var(--ok); }
.i-graph .edge.live.warn path { stroke: var(--warn); }
.i-graph .edge.live.bad path { stroke: var(--danger); }
.i-graph .edge.live path.flow { stroke-dasharray: 2 10; stroke-linecap: round; stroke-width: 2.4; animation: i-flow 1s linear infinite; opacity: .9; }
@keyframes i-flow { to { stroke-dashoffset: -12; } }
.i-graph .elabel rect { fill: var(--panel); stroke: var(--i-line); }
.i-graph .elabel text { font: 500 10.5px var(--i-mono); fill: var(--text); }
.i-graph .elabel.bad text { fill: var(--danger); } .i-graph .elabel.warn text { fill: var(--warn); }
.i-graph .elabel.muted text { fill: var(--muted); }
.i-legend { display: flex; gap: 16px; flex-wrap: wrap; font-size: 11.5px; color: var(--muted); align-items: center; }
.i-legend i { display: inline-block; width: 22px; height: 0; border-top: 2px solid var(--accent); vertical-align: middle; margin-right: 6px; }
.i-legend i.allowed { border-top: 1.5px dashed var(--faint); } .i-legend i.live { border-top-color: var(--ok); } .i-legend i.backs { border-top-color: color-mix(in srgb, var(--accent) 45%, var(--i-line2)); }
.i-side { position: absolute; top: 12px; right: 12px; width: 280px; max-height: calc(100% - 24px); overflow: auto; background: var(--panel); border: 1px solid var(--i-line2); border-radius: var(--i-r); box-shadow: var(--shadow); padding: 12px 14px; display: grid; gap: 10px; }

/* proxy */
.i-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--i-line); }
.i-tabs button { font: inherit; font-size: 12.5px; color: var(--muted); background: transparent; border: 0; border-bottom: 2px solid transparent; padding: 8px 10px; margin-bottom: -1px; cursor: pointer; display: inline-flex; gap: 6px; align-items: center; }
.i-tabs button.on { color: var(--text); border-bottom-color: var(--accent); font-weight: 500; }
.i-tabs button .n { font-size: 11px; color: var(--faint); font-variant-numeric: tabular-nums; }
.i-xds { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0; border: 1px solid var(--i-line); border-radius: var(--i-r); overflow: hidden; background: var(--panel); }
.i-xds > div { padding: 12px 14px; display: grid; gap: 4px; border-left: 1px solid var(--i-line); }
.i-xds > div:first-child { border-left: 0; }
.i-xds .k { font-size: 11px; color: var(--faint); }
.i-xds .v { font-size: 13px; font-weight: 600; display: flex; gap: 6px; align-items: center; }
.i-pre { font-family: var(--i-mono); font-size: 11.5px; background: var(--panel2); border: 1px solid var(--i-line); border-radius: var(--i-rs); padding: 10px 12px; overflow: auto; white-space: pre-wrap; margin: 0; }
mark { background: color-mix(in srgb, var(--warn) 30%, transparent); color: inherit; border-radius: 2px; }
`;
