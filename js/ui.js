/* ============================================================================
 * AirAction AI — ui.js
 * Rendering primitives: DOM helpers, the SVG city map, and chart builders.
 * No framework, no external libraries — the map is drawn directly so the whole
 * application runs offline from the file system with no tile server.
 * ==========================================================================*/
(function (global) {
  'use strict';
  const C = global.Core, D = global.Data, M = global.Models;
  const SVGNS = 'http://www.w3.org/2000/svg';

  /* --- DOM helpers ---------------------------------------------------------*/
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach((k) => {
      if (k === 'class') n.className = attrs[k];
      else if (k === 'html') n.innerHTML = attrs[k];
      else if (k === 'text') n.textContent = attrs[k];
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2).toLowerCase(), attrs[k]);
      else if (attrs[k] != null) n.setAttribute(k, attrs[k]);
    });
    (children || []).forEach((c) => { if (c) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  function svg(tag, attrs) {
    const n = document.createElementNS(SVGNS, tag);
    if (attrs) Object.keys(attrs).forEach((k) => {
      if (attrs[k] != null) n.setAttribute(k, attrs[k]);
    });
    return n;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  /* --- Reusable HTML fragments --------------------------------------------*/
  function aqiPill(aqi, opts) {
    const cat = C.aqiCategory(aqi);
    const o = opts || {};
    return '<span class="aqi-pill" style="background:' + cat.color + ';color:' + cat.text + '"' +
      ' title="' + esc(cat.name + ' — ' + cat.advice) + '">' + aqi +
      '<span class="cat">' + cat.code + (o.showName ? ' ' + cat.name.toUpperCase() : '') + '</span></span>';
  }
  /** Data-class marker — always carries a word, never colour alone. */
  function dclass(kind) {
    const map = {
      observation: ['dclass-obs', 'Observed'],
      forecast: ['dclass-fc', 'Forecast'],
      simulation: ['dclass-sim', 'Simulated'],
      decision: ['dclass-dec', 'Decision']
    };
    const m = map[kind] || map.observation;
    return '<span class="dclass ' + m[0] + '">' + m[1] + '</span>';
  }
  function confMeter(v, label) {
    return '<div class="conf-meter" title="' + esc((label || 'Confidence') + ': ' + Math.round(v * 100) + '%') + '">' +
      '<span class="util">' + esc(label || 'Confidence') + '</span>' +
      '<span class="conf-track"><span class="conf-fill" style="width:' + (v * 100) + '%"></span></span>' +
      '<span class="conf-val">' + Math.round(v * 100) + '%</span></div>';
  }
  function kv(k, v, title) {
    return '<div class="kv"' + (title ? ' title="' + esc(title) + '"' : '') +
      '><span class="k">' + esc(k) + '</span><span class="v">' + v + '</span></div>';
  }
  function provenance(items) {
    return '<div class="provenance">' + items.map((i, n) =>
      (n ? '<span class="sep">·</span>' : '') + '<span>' + esc(i) + '</span>').join('') + '</div>';
  }
  function freshnessChip(adapter) {
    const age = D.NOW - adapter.lastSyncAt;
    const stale = age > 45 * 60000;
    return '<span class="chip ' + (stale ? 'chip-warn' : 'chip-live') + '" title="' +
      esc(adapter.name + ' — ' + adapter.upstream + ' · cadence ' + adapter.cadence + ' · quality: ' + adapter.quality) + '">' +
      '<span class="dot' + (stale ? '' : ' dot-pulse') + '"></span>' + esc(adapter.id.toUpperCase()) +
      ' ' + C.fmtAgo(age) + '</span>';
  }

  /* ==========================================================================
   * City map
   * ========================================================================*/
  const MAP_W = 1000;
  const bbox = D.CITY.bbox;
  const lonSpan = bbox.maxLon - bbox.minLon;
  const latSpan = bbox.maxLat - bbox.minLat;
  const cosLat = Math.cos((bbox.minLat + bbox.maxLat) / 2 * Math.PI / 180);
  const MAP_H = Math.round(MAP_W * (latSpan / (lonSpan * cosLat)));

  const px = (lon) => ((lon - bbox.minLon) / lonSpan) * MAP_W;
  const py = (lat) => ((bbox.maxLat - lat) / latSpan) * MAP_H;

  const LAYERS = [
    { id: 'aqi',        label: 'Ward AQI',            on: true,  colour: '#f2c037' },
    { id: 'caaqms',     label: 'CAAQMS stations',     on: true,  colour: '#35d6e8' },
    { id: 'iot',        label: 'IoT sensor nodes',    on: true,  colour: '#1f9aa8' },
    { id: 'traffic',    label: 'Traffic corridors',   on: true,  colour: '#f2a93b' },
    { id: 'industrial', label: 'Industrial areas',    on: true,  colour: '#e4463c' },
    { id: 'construction', label: 'Construction sites', on: true, colour: '#e8944a' },
    { id: 'waste',      label: 'Waste-burning reports', on: false, colour: '#c065d6' },
    { id: 'thermal',    label: 'Satellite anomalies', on: true,  colour: '#ff7ae0' },
    { id: 'wind',       label: 'Wind field',          on: true,  colour: '#35d6e8' },
    { id: 'schools',    label: 'Schools',             on: true,  colour: '#8ad6ff' },
    { id: 'hospitals',  label: 'Hospitals',           on: true,  colour: '#ffffff' },
    { id: 'plume',      label: 'Dispersion plume',    on: false, colour: '#c065d6' },
    { id: 'routes',     label: 'Inspector routes',    on: false, colour: '#2fbf71' }
  ];

  const mapState = {
    horizon: 0,
    layers: LAYERS.reduce((a, l) => { a[l.id] = l.on; return a; }, {}),
    selectedWard: null,
    plume: null,          // dispersionField result
    routes: [],           // [{points, status}]
    scenarioWards: null,  // override ward states (simulation)
    onSelect: null
  };

  /** Ward AQI state for the current horizon (observation, forecast or sim). */
  function wardStates() {
    if (mapState.scenarioWards) return mapState.scenarioWards;
    const out = {};
    if (mapState.horizon === 0) {
      D.WARDS.forEach((w) => {
        const o = D.wardObservation(w.id, 0);
        out[w.id] = { aqi: o.aqi, pm25: o.pm25, primary: o.primary, category: o.category, kind: 'observation' };
      });
    } else {
      const fc = M.forecastAll();
      D.WARDS.forEach((w) => {
        const p = fc[w.id].points.find((q) => q.h === mapState.horizon) || fc[w.id].points[0];
        out[w.id] = { aqi: p.aqi, pm25: p.pm25, primary: p.primary, category: p.category,
          kind: 'forecast', lower: p.lower, upper: p.upper };
      });
    }
    return out;
  }

  function renderMap() {
    const root = document.getElementById('cityMap');
    if (!root) return;
    clear(root);
    root.setAttribute('viewBox', '0 0 ' + MAP_W + ' ' + MAP_H);
    root.setAttribute('preserveAspectRatio', 'xMidYMid meet');

    const states = wardStates();
    const met = D.weatherAt(mapState.horizon);
    const tooltip = document.getElementById('mapTooltip');

    function showTip(evt, html) {
      tooltip.innerHTML = html;
      tooltip.style.display = 'block';
      const wrap = document.getElementById('mapWrap').getBoundingClientRect();
      let x = evt.clientX - wrap.left + 14, y = evt.clientY - wrap.top + 14;
      if (x + 260 > wrap.width) x = evt.clientX - wrap.left - 264;
      if (y + 140 > wrap.height) y = Math.max(4, evt.clientY - wrap.top - 140);
      tooltip.style.left = x + 'px'; tooltip.style.top = y + 'px';
    }
    function hideTip() { tooltip.style.display = 'none'; }

    /* --- Layer: ward choropleth ------------------------------------------*/
    const gWards = svg('g', { 'aria-label': 'Wards' });
    D.WARDS.forEach((w) => {
      const st = states[w.id];
      const cat = st.category || C.aqiCategory(st.aqi);
      const pts = w.polygon.map((p) => px(p.lon) + ',' + py(p.lat)).join(' ');

      const shape = svg('polygon', {
        points: pts,
        class: 'ward-shape',
        fill: mapState.layers.aqi ? cat.color : '#dbe2ec',
        'fill-opacity': mapState.layers.aqi ? 0.74 : 0.5,
        stroke: '#ffffff', 'stroke-width': 1,
        tabindex: '0', role: 'button',
        'aria-label': w.name + ', AQI ' + st.aqi + ', ' + cat.name +
          (st.kind === 'forecast' ? ', forecast' : ', observed')
      });
      const tipHtml = '<strong>' + esc(w.name) + ' · ' + w.id + '</strong>' +
        '<div class="tt-row"><span>AQI (' + (st.kind === 'forecast' ? 'forecast' : 'observed') + ')</span><span>' + st.aqi + ' ' + cat.code + '</span></div>' +
        '<div class="tt-row"><span>Category</span><span>' + esc(cat.name) + '</span></div>' +
        '<div class="tt-row"><span>PM2.5</span><span>' + st.pm25 + ' µg/m³</span></div>' +
        (st.primary ? '<div class="tt-row"><span>Primary pollutant</span><span>' + C.POLLUTANT_META[st.primary].label + '</span></div>' : '') +
        '<div class="tt-row"><span>Population</span><span>' + C.fmtPop(w.population) + '</span></div>' +
        '<div class="tt-row"><span>Click</span><span>open intelligence</span></div>';

      shape.addEventListener('mousemove', (e) => showTip(e, tipHtml));
      shape.addEventListener('mouseleave', hideTip);
      shape.addEventListener('click', () => selectWard(w.id));
      shape.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectWard(w.id); }
      });
      gWards.appendChild(shape);
    });
    root.appendChild(gWards);

    /* --- Layer: dispersion plume -----------------------------------------*/
    if (mapState.layers.plume && mapState.plume) {
      const f = mapState.plume;
      const g = svg('g', { class: 'plume-cell', 'aria-hidden': 'true' });
      const cw = MAP_W / f.nx + 0.6, ch = MAP_H / f.ny + 0.6;
      f.cells.forEach((c) => {
        if (c.conc <= f.maxConc * 0.012) return;
        const t = Math.pow(c.conc / f.maxConc, 0.45);
        g.appendChild(svg('rect', {
          x: px(c.lon) - cw / 2, y: py(c.lat) - ch / 2, width: cw, height: ch,
          fill: '#c065d6', 'fill-opacity': (t * 0.72).toFixed(3)
        }));
      });
      // Source marker
      g.appendChild(svg('circle', {
        cx: px(f.source.lon), cy: py(f.source.lat), r: 6,
        fill: 'none', stroke: '#ff9ae8', 'stroke-width': 2
      }));
      root.appendChild(g);
    }

    /* --- Layer: ward outlines + labels ------------------------------------*/
    const gOut = svg('g', { 'aria-hidden': 'true' });
    D.WARDS.forEach((w) => {
      const st = states[w.id];
      const cat = st.category || C.aqiCategory(st.aqi);
      const pts = w.polygon.map((p) => px(p.lon) + ',' + py(p.lat)).join(' ');
      gOut.appendChild(svg('polygon', {
        points: pts,
        class: 'ward-outline' + (mapState.selectedWard === w.id ? ' selected' : '')
      }));
      const cx = px(w.centroid.lon), cy = py(w.centroid.lat);
      if (mapState.layers.aqi) {
        const t = svg('text', { x: cx, y: cy - 2, 'text-anchor': 'middle', class: 'ward-aqi-label', fill: cat.text === '#ffffff' ? '#ffffff' : '#101010' });
        t.textContent = st.aqi;
        gOut.appendChild(t);
      }
      const lbl = svg('text', { x: cx, y: cy + 12, 'text-anchor': 'middle', class: 'ward-label' });
      lbl.textContent = w.name;
      gOut.appendChild(lbl);
      // Colour-independent category code beneath the name.
      const code = svg('text', { x: cx, y: cy + 22, 'text-anchor': 'middle', class: 'ward-label' });
      code.textContent = cat.code + ' ' + cat.name;
      gOut.appendChild(code);
    });
    root.appendChild(gOut);

    /* --- Layer: traffic corridors ----------------------------------------*/
    if (mapState.layers.traffic) {
      const g = svg('g', { 'aria-label': 'Traffic corridors' });
      D.SOURCES.corridors.forEach((c) => {
        const d = c.path.map((p, i) => (i ? 'L' : 'M') + px(p.lon) + ',' + py(p.lat)).join(' ');
        const line = svg('path', {
          d, fill: 'none', stroke: '#f2a93b', 'stroke-width': 1 + c.aadt / 60000,
          'stroke-opacity': 0.62, 'stroke-linecap': 'round'
        });
        line.style.cursor = 'pointer';
        line.addEventListener('mousemove', (e) => showTip(e,
          '<strong>' + esc(c.name) + '</strong>' +
          '<div class="tt-row"><span>AADT</span><span>' + C.fmtInt(c.aadt) + '</span></div>' +
          '<div class="tt-row"><span>Congestion</span><span>' + c.congestionNow + '</span></div>' +
          '<div class="tt-row"><span>Source</span><span>ITMS (sim)</span></div>'));
        line.addEventListener('mouseleave', hideTip);
        g.appendChild(line);
      });
      root.appendChild(g);
    }

    /* --- Layer: point features --------------------------------------------*/
    function pointLayer(items, opts) {
      const g = svg('g', { 'aria-label': opts.label });
      items.forEach((it) => {
        const x = px(it.lon), y = py(it.lat);
        let node;
        if (opts.shape === 'square') {
          node = svg('rect', { x: x - opts.r, y: y - opts.r, width: opts.r * 2, height: opts.r * 2,
            fill: opts.fill, stroke: opts.stroke || '#334155', 'stroke-width': 1, rx: 1 });
        } else if (opts.shape === 'triangle') {
          node = svg('polygon', {
            points: [x + ',' + (y - opts.r), (x + opts.r) + ',' + (y + opts.r * 0.8), (x - opts.r) + ',' + (y + opts.r * 0.8)].join(' '),
            fill: opts.fill, stroke: opts.stroke || '#334155', 'stroke-width': 1 });
        } else if (opts.shape === 'cross') {
          node = svg('path', {
            d: 'M' + (x - opts.r) + ',' + y + 'H' + (x + opts.r) + 'M' + x + ',' + (y - opts.r) + 'V' + (y + opts.r),
            stroke: opts.fill, 'stroke-width': 2.2, 'stroke-linecap': 'round' });
        } else {
          node = svg('circle', { cx: x, cy: y, r: opts.r, fill: opts.fill,
            stroke: opts.stroke || '#334155', 'stroke-width': 1 });
        }
        node.style.cursor = 'pointer';
        node.addEventListener('mousemove', (e) => showTip(e, opts.tip(it)));
        node.addEventListener('mouseleave', hideTip);
        g.appendChild(node);
      });
      root.appendChild(g);
    }

    if (mapState.layers.industrial) {
      pointLayer(D.SOURCES.industrial, {
        label: 'Industrial areas', shape: 'square', r: 4.5, fill: '#e4463c',
        tip: (s) => '<strong>' + esc(s.name) + '</strong>' +
          '<div class="tt-row"><span>Units</span><span>' + s.units + '</span></div>' +
          '<div class="tt-row"><span>Category</span><span>' + esc(s.category) + '</span></div>' +
          '<div class="tt-row"><span>Est. PM2.5</span><span>' + s.estimatedPm25Gs + ' g/s</span></div>' +
          '<div class="tt-row"><span>Prior violations</span><span>' + s.priorViolations + '</span></div>' +
          '<div class="tt-row"><span>Source</span><span>KSPCB consent registry</span></div>'
      });
    }
    if (mapState.layers.construction) {
      pointLayer(D.SOURCES.construction.filter((c) => c.activeNow), {
        label: 'Construction sites', shape: 'triangle', r: 4, fill: '#e8944a',
        tip: (s) => '<strong>' + esc(s.name) + '</strong>' +
          '<div class="tt-row"><span>Permit</span><span>' + esc(s.permitId) + '</span></div>' +
          '<div class="tt-row"><span>Area</span><span>' + C.fmtInt(s.areaSqm) + ' m²</span></div>' +
          '<div class="tt-row"><span>Dust control</span><span>' + (s.dustControlDeclared ? 'declared' : 'NOT declared') + '</span></div>' +
          '<div class="tt-row"><span>Last inspected</span><span>' + s.lastInspected + ' d ago</span></div>'
      });
    }
    if (mapState.layers.waste) {
      pointLayer(D.SOURCES.complaints, {
        label: 'Waste-burning reports', shape: 'circle', r: 3, fill: '#c065d6',
        tip: (s) => '<strong>Citizen complaint</strong>' +
          '<div class="tt-row"><span>Report</span><span>' + esc(s.text) + '</span></div>' +
          '<div class="tt-row"><span>Channel</span><span>' + esc(s.channel) + '</span></div>' +
          '<div class="tt-row"><span>Age</span><span>' + C.round(s.hoursAgo, 1) + ' h</span></div>' +
          '<div class="tt-row"><span>Status</span><span>' + (s.verified ? 'field-verified' : 'unverified') + '</span></div>'
      });
    }
    if (mapState.layers.thermal) {
      pointLayer(D.SATELLITE.thermal, {
        label: 'Satellite thermal anomalies', shape: 'cross', r: 5, fill: '#ff7ae0',
        tip: (s) => '<strong>Thermal anomaly</strong>' +
          '<div class="tt-row"><span>FRP</span><span>' + s.frpMw + ' MW</span></div>' +
          '<div class="tt-row"><span>Brightness</span><span>' + s.brightnessK + ' K</span></div>' +
          '<div class="tt-row"><span>Satellite</span><span>' + esc(s.satellite) + '</span></div>' +
          '<div class="tt-row"><span>Confidence</span><span>' + esc(s.confidence) + '</span></div>' +
          '<div class="tt-row"><span>Detected</span><span>' + C.fmtHour(s.detectedAt) + '</span></div>'
      });
    }
    if (mapState.layers.schools) {
      pointLayer(D.POIS.schools, {
        label: 'Schools', shape: 'circle', r: 2.6, fill: '#8ad6ff',
        tip: (s) => '<strong>' + esc(s.name) + '</strong>' +
          '<div class="tt-row"><span>Type</span><span>School</span></div>' +
          '<div class="tt-row"><span>Students</span><span>' + C.fmtInt(s.students) + '</span></div>' +
          '<div class="tt-row"><span>Ward AQI</span><span>' + states[s.wardId].aqi + '</span></div>'
      });
    }
    if (mapState.layers.hospitals) {
      pointLayer(D.POIS.hospitals, {
        label: 'Hospitals', shape: 'cross', r: 4, fill: '#ffffff',
        tip: (s) => '<strong>' + esc(s.name) + '</strong>' +
          '<div class="tt-row"><span>Type</span><span>Hospital</span></div>' +
          '<div class="tt-row"><span>Beds</span><span>' + s.beds + '</span></div>' +
          '<div class="tt-row"><span>Ward AQI</span><span>' + states[s.wardId].aqi + '</span></div>'
      });
    }
    if (mapState.layers.caaqms) {
      pointLayer(D.SENSORS.filter((s) => s.kind === 'caaqms'), {
        label: 'CAAQMS stations', shape: 'square', r: 5, fill: '#35d6e8', stroke: '#04121a',
        tip: (s) => {
          const r = D.sensorReading(s, mapState.horizon > 0 ? 0 : mapState.horizon);
          return '<strong>' + esc(s.name) + '</strong>' +
            '<div class="tt-row"><span>Type</span><span>CAAQMS reference</span></div>' +
            '<div class="tt-row"><span>PM2.5</span><span>' + (r.missing ? 'no data' : r.pm25 + ' µg/m³') + '</span></div>' +
            '<div class="tt-row"><span>Operator</span><span>' + esc(s.operator) + '</span></div>' +
            '<div class="tt-row"><span>Latency</span><span>' + Math.round(s.latencySec / 60) + ' min</span></div>';
        }
      });
    }
    if (mapState.layers.iot) {
      pointLayer(D.SENSORS.filter((s) => s.kind === 'iot'), {
        label: 'IoT sensor nodes', shape: 'circle', r: 3.2,
        fill: '#1f9aa8', stroke: '#04121a',
        tip: (s) => {
          const r = D.sensorReading(s, mapState.horizon > 0 ? 0 : mapState.horizon);
          return '<strong>' + esc(s.id) + '</strong>' +
            '<div class="tt-row"><span>Type</span><span>Low-cost IoT</span></div>' +
            '<div class="tt-row"><span>PM2.5</span><span>' + (r.missing ? 'no data' : r.pm25 + ' µg/m³') + '</span></div>' +
            '<div class="tt-row"><span>Health</span><span>' + (s.fault ? s.fault.toUpperCase() + ' flagged' : 'nominal') + '</span></div>' +
            '<div class="tt-row"><span>Latency</span><span>' + Math.round(s.latencySec / 60) + ' min</span></div>';
        }
      });
    }

    /* --- Layer: wind field -------------------------------------------------*/
    if (mapState.layers.wind) {
      const g = svg('g', { 'aria-label': 'Wind field, ' + met.windSpeed + ' metres per second from ' + met.windFrom });
      const rad = (met.windDir + 180) * Math.PI / 180;
      const ux = Math.sin(rad), uy = -Math.cos(rad);      // screen y is inverted
      const len = 16 + met.windSpeed * 5;
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
          const x = (c + 0.5) / 5 * MAP_W, y = (r + 0.5) / 5 * MAP_H;
          const x2 = x + ux * len, y2 = y + uy * len;
          g.appendChild(svg('path', { d: 'M' + x + ',' + y + 'L' + x2 + ',' + y2, class: 'wind-arrow' }));
          const a = Math.atan2(y2 - y, x2 - x);
          g.appendChild(svg('polygon', {
            points: [x2 + ',' + y2,
              (x2 - 6 * Math.cos(a - 0.42)) + ',' + (y2 - 6 * Math.sin(a - 0.42)),
              (x2 - 6 * Math.cos(a + 0.42)) + ',' + (y2 - 6 * Math.sin(a + 0.42))].join(' '),
            class: 'wind-head' }));
        }
      }
      root.appendChild(g);
    }

    /* --- Layer: inspector routes -------------------------------------------*/
    if (mapState.layers.routes && mapState.routes.length) {
      const g = svg('g', { 'aria-label': 'Inspector deployment routes' });
      mapState.routes.forEach((r) => {
        const d = r.points.map((p, i) => (i ? 'L' : 'M') + px(p.lon) + ',' + py(p.lat)).join(' ');
        g.appendChild(svg('path', { d, class: 'route-line' + (r.status === 'pending' ? ' pending' : '') }));
        const s = r.points[0], e = r.points[r.points.length - 1];
        g.appendChild(svg('circle', { cx: px(s.lon), cy: py(s.lat), r: 4, fill: '#15a15a', stroke: '#ffffff', 'stroke-width': 1 }));
        g.appendChild(svg('circle', { cx: px(e.lon), cy: py(e.lat), r: 6, fill: 'none', stroke: '#15a15a', 'stroke-width': 2 }));
        if (r.label) {
          const t = svg('text', { x: px(e.lon) + 9, y: py(e.lat) - 6, class: 'ward-label', fill: '#15803d' });
          t.textContent = r.label;
          g.appendChild(t);
        }
      });
      root.appendChild(g);
    }

    renderLegend(met);
  }

  function renderLegend(met) {
    const box = document.getElementById('mapLegend');
    if (!box) return;
    const activeLayers = LAYERS.filter((l) => mapState.layers[l.id] &&
      ['caaqms', 'iot', 'industrial', 'construction', 'thermal', 'hospitals', 'schools'].indexOf(l.id) >= 0);
    box.innerHTML =
      '<div style="font-size:9.5px;letter-spacing:0.7px;text-transform:uppercase;color:var(--tx-3);margin-bottom:4px">' +
        'CPCB AQI category</div>' +
      '<div class="legend-scale">' + C.AQI_CATEGORIES.map((c) =>
        '<div style="background:' + c.color + ';color:' + c.text + '" title="' + esc(c.name + ' — ' + c.advice) + '">' +
        c.code + '</div>').join('') + '</div>' +
      '<div style="display:flex;justify-content:space-between;font-size:8.5px;color:var(--tx-3);margin-top:2px">' +
        '<span>0 Good</span><span>Severe 500+</span></div>' +
      (activeLayers.length ? '<div style="margin-top:7px;border-top:1px solid var(--line);padding-top:6px">' +
        activeLayers.map((l) => '<div class="legend-row"><span class="legend-swatch" style="background:' + l.colour + '"></span>' +
          esc(l.label) + '</div>').join('') + '</div>' : '') +
      '<div class="legend-row" style="margin-top:7px;border-top:1px solid var(--line);padding-top:6px">' +
        '<span style="color:var(--live)">➜</span> Wind ' + met.windSpeed + ' m/s from ' + met.windFrom +
        ' · mixing height ' + met.mixingHeight + ' m · stability ' + met.stability + '</div>';
  }

  function renderLayerControls() {
    const box = document.getElementById('layerControls');
    if (!box) return;
    clear(box);
    box.appendChild(el('span', { class: 'panel-title', text: 'Layers' }));
    LAYERS.forEach((l) => {
      const id = 'layer-' + l.id;
      const label = el('label', { class: 'layer-toggle', for: id, title: 'Toggle the ' + l.label + ' map layer' });
      const cb = el('input', { type: 'checkbox', id, checked: mapState.layers[l.id] ? 'checked' : null });
      cb.addEventListener('change', () => { mapState.layers[l.id] = cb.checked; renderMap(); });
      label.appendChild(cb);
      label.appendChild(el('span', { class: 'lk', style: 'background:' + l.colour }));
      label.appendChild(el('span', { text: l.label }));
      box.appendChild(label);
    });
  }

  function selectWard(wardId) {
    mapState.selectedWard = wardId;
    renderMap();
    if (mapState.onSelect) mapState.onSelect(wardId);
  }

  /* ==========================================================================
   * Charts
   * ========================================================================*/
  /**
   * Forecast line chart with an uncertainty band.
   * series: [{points:[{x,y}], class, label, band:[{x,lo,hi}]}]
   */
  function lineChart(opts) {
    const w = opts.width || 900, h = opts.height || 260;
    const pad = { l: 46, r: 14, t: 14, b: 30 };
    const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
    const xs = opts.series.flatMap((s) => s.points.map((p) => p.x));
    const ys = opts.series.flatMap((s) => s.points.map((p) => p.y))
      .concat(opts.series.flatMap((s) => (s.band || []).flatMap((b) => [b.lo, b.hi])));
    const xMin = opts.xMin != null ? opts.xMin : Math.min.apply(null, xs);
    const xMax = opts.xMax != null ? opts.xMax : Math.max.apply(null, xs);
    const yMin = opts.yMin != null ? opts.yMin : 0;
    const yMax = opts.yMax != null ? opts.yMax : Math.max.apply(null, ys) * 1.12;

    const X = (v) => pad.l + ((v - xMin) / (xMax - xMin || 1)) * iw;
    const Y = (v) => pad.t + ih - ((v - yMin) / (yMax - yMin || 1)) * ih;

    const s = svg('svg', { viewBox: '0 0 ' + w + ' ' + h, role: 'img',
      'aria-label': opts.ariaLabel || 'Forecast chart' });

    // AQI category bands as a background reference.
    if (opts.aqiBands) {
      const thresholds = [[0, 30, '#2FBF71'], [30, 60, '#9BCF3B'], [60, 90, '#F2C037'],
        [90, 120, '#F08A24'], [120, 250, '#E4463C'], [250, 500, '#8E44AD']];
      thresholds.forEach(([lo, hi, col]) => {
        if (hi < yMin || lo > yMax) return;
        const y1 = Y(Math.min(hi, yMax)), y2 = Y(Math.max(lo, yMin));
        s.appendChild(svg('rect', { x: pad.l, y: y1, width: iw, height: Math.max(0, y2 - y1),
          fill: col, 'fill-opacity': 0.07 }));
      });
    }

    // Grid + y axis
    const yTicks = 5;
    for (let i = 0; i <= yTicks; i++) {
      const v = yMin + (yMax - yMin) * (i / yTicks);
      const y = Y(v);
      s.appendChild(svg('line', { x1: pad.l, x2: pad.l + iw, y1: y, y2: y, class: 'grid-line' }));
      const t = svg('text', { x: pad.l - 6, y: y + 3, 'text-anchor': 'end', class: 'axis-text' });
      t.textContent = Math.round(v);
      s.appendChild(t);
    }
    // x axis
    (opts.xTicks || []).forEach((tk) => {
      const x = X(tk.x);
      s.appendChild(svg('line', { x1: x, x2: x, y1: pad.t, y2: pad.t + ih, class: 'grid-line' }));
      const t = svg('text', { x, y: h - 10, 'text-anchor': 'middle', class: 'axis-text' });
      t.textContent = tk.label;
      s.appendChild(t);
    });
    s.appendChild(svg('line', { x1: pad.l, x2: pad.l + iw, y1: pad.t + ih, y2: pad.t + ih, class: 'axis-line' }));

    // Bands then lines
    opts.series.forEach((ser) => {
      if (ser.band && ser.band.length) {
        const up = ser.band.map((b) => X(b.x) + ',' + Y(b.hi));
        const dn = ser.band.slice().reverse().map((b) => X(b.x) + ',' + Y(b.lo));
        s.appendChild(svg('polygon', { points: up.concat(dn).join(' '), class: ser.bandClass || 'band-fc' }));
      }
    });
    opts.series.forEach((ser) => {
      if (!ser.points.length) return;
      const d = ser.points.map((p, i) => (i ? 'L' : 'M') + X(p.x) + ',' + Y(p.y)).join(' ');
      s.appendChild(svg('path', { d, class: ser.class || 'series-obs' }));
    });

    // Markers
    (opts.markers || []).forEach((mk) => {
      const x = X(mk.x);
      s.appendChild(svg('line', { x1: x, x2: x, y1: pad.t, y2: pad.t + ih, class: 'marker-peak' }));
      const t = svg('text', { x: x + 4, y: pad.t + 11, class: 'axis-text', fill: '#e4463c' });
      t.textContent = mk.label;
      s.appendChild(t);
    });

    return s;
  }

  /** Simple horizontal bar list, used for feature importance and metrics. */
  function barList(items, opts) {
    const o = opts || {};
    const max = Math.max.apply(null, items.map((i) => Math.abs(i.value))) || 1;
    return '<div>' + items.map((i) =>
      '<div style="margin-bottom:7px">' +
        '<div style="display:flex;justify-content:space-between;font-size:11.5px;gap:10px">' +
          '<span>' + esc(i.label) + '</span>' +
          '<span class="mono" style="color:var(--tx-0)">' + esc(i.display != null ? i.display : i.value) + '</span>' +
        '</div>' +
        '<div class="attr-bar"><i style="width:' + (Math.abs(i.value) / max * 100) + '%;background:' +
          (i.color || o.color || 'var(--live)') + '"></i></div>' +
      '</div>').join('') + '</div>';
  }

  global.UI = {
    esc, el, svg, clear, aqiPill, dclass, confMeter, kv, provenance, freshnessChip,
    MAP_W, MAP_H, px, py, LAYERS, mapState, wardStates,
    renderMap, renderLayerControls, renderLegend, selectWard,
    lineChart, barList
  };
})(window);
