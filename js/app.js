/* ============================================================================
 * AirAction AI — app.js
 * View controllers, interaction wiring and the Evening Pollution Surge demo.
 * ==========================================================================*/
(function (global) {
  'use strict';
  const C = global.Core, D = global.Data, M = global.Models,
        A = global.Agents, Comms = global.Comms, U = global.UI;
  const $ = (id) => document.getElementById(id);

  const App = {
    view: 'command',
    selectedWard: null,
    missions: [],
    deployment: null,
    hotspots: null,
    agentRun: null,
    advisories: null,
    facts: null,
    scenario: 'base',
    scenarioWard: null,
    plumeSource: null,
    timelinePlaying: false,
    regionalLang: 'kn'
  };

  const HORIZONS = [0, 6, 12, 24, 48, 72];

  /* ==========================================================================
   * Boot — the forecasting model is genuinely trained here, in the browser.
   * ========================================================================*/
  const BOOT_STEPS = [
    'Loading city geometry — 16 wards, ' + D.CITY.name,
    'Registering ' + D.ADAPTERS.length + ' data-source adapters (all SIMULATED)',
    'Ingesting ' + D.SENSORS.length + ' sensor nodes · 21 days hourly history',
    'Reading Sentinel-5P NO₂ column + MODIS AOD / thermal anomalies',
    'Engineering ' + M.FEATURES.length + ' forecast features per ward-hour'
  ];

  // Boot and init are guarded so they can only ever run once. Double-binding
  // every handler would silently double every click (a "Next" that skips a
  // demo step, an approval recorded twice in the audit log).
  let booted = false, initialised = false;

  function boot() {
    if (booted) return;
    booted = true;
    const log = $('bootLog'), bar = $('bootBar');
    let pct = 0;
    function say(text, ok) {
      const line = U.el('div', { class: ok ? 'ok' : '', text: (ok ? '✓ ' : '· ') + text });
      log.appendChild(line);
      log.scrollTop = log.scrollHeight;
      pct = Math.min(96, pct + 9);
      bar.style.width = pct + '%';
    }

    let i = 0;
    function next() {
      if (i < BOOT_STEPS.length) {
        say(BOOT_STEPS[i], true);
        i++;
        setTimeout(next, 120);
        return;
      }
      say('Training gradient-boosted forecast model…');
      // Defer so the boot log paints before the (blocking) training run.
      setTimeout(() => {
        const t0 = performance.now();
        const res = M.trainForecaster((msg) => say(msg));
        const ms = Math.round(performance.now() - t0);
        say('Model trained in ' + ms + ' ms · MAE ' + res.evaluation.overall.mae +
          ' µg/m³ · ' + res.evaluation.overall.maeImprovementPct + '% better than persistence', true);
        say('Generating ward forecasts to +72 h…');
        M.forecastAll();
        say('Ranking hotspots and matching inspectors…');
        App.hotspots = M.rankHotspots();
        App.deployment = M.optimiseDeployment(App.hotspots, 5);
        App.missions = App.deployment.missions;
        say('Command centre ready', true);
        bar.style.width = '100%';
        setTimeout(() => {
          $('bootScreen').classList.add('hidden');
          init();
        }, 380);
      }, 60);
    }
    next();
  }

  /* ==========================================================================
   * Init & navigation
   * ========================================================================*/
  function init() {
    if (initialised) return;
    initialised = true;
    // Move the demo overlay out of the tab panel so it survives view switches.
    const ov = $('demoOverlay');
    document.body.appendChild(ov);

    document.querySelectorAll('.nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => switchView(tab.dataset.view));
      tab.addEventListener('keydown', (e) => {
        const tabs = Array.from(document.querySelectorAll('.nav-tab'));
        const idx = tabs.indexOf(tab);
        if (e.key === 'ArrowRight') { e.preventDefault(); tabs[(idx + 1) % tabs.length].focus(); }
        if (e.key === 'ArrowLeft') { e.preventDefault(); tabs[(idx - 1 + tabs.length) % tabs.length].focus(); }
      });
    });

    $('btnDemo').addEventListener('click', startDemo);
    $('demoNext').addEventListener('click', () => demoGo(Demo.step + 1));
    $('demoPrev').addEventListener('click', () => demoGo(Demo.step - 1));
    $('demoClose').addEventListener('click', endDemo);
    $('btnPlayTime').addEventListener('click', toggleTimeline);
    $('langSelect').addEventListener('change', (e) => {
      App.regionalLang = e.target.value;
      if (App.view === 'comms') renderComms();
    });

    U.mapState.onSelect = (wid) => { App.selectedWard = wid; renderWardPanel(); };

    tickClock();
    setInterval(tickClock, 1000);

    U.renderLayerControls();
    renderTimeMarks();
    U.renderMap();
    renderCommandCentre();
    App.selectedWard = App.hotspots[0].wardId;
    U.mapState.selectedWard = App.selectedWard;
    U.renderMap();
    renderWardPanel();
    updateMissionBadge();

    // Keyboard shortcuts for the demo operator.
    document.addEventListener('keydown', (e) => {
      if (e.target.matches('input, select, textarea')) return;
      if (e.key === 'Escape' && Demo.active) endDemo();
      if (Demo.active && e.key === 'ArrowRight') { e.preventDefault(); demoGo(Demo.step + 1); }
      if (Demo.active && e.key === 'ArrowLeft') { e.preventDefault(); demoGo(Demo.step - 1); }
    });
  }

  function tickClock() {
    const now = new Date();
    $('clockTime').textContent = now.toLocaleTimeString('en-IN', { hour12: false });
    $('clockDate').textContent = 'SIM CLOCK ' + C.fmtDateTime(D.NOW) + ' IST';
  }

  const RENDERERS = {
    command: renderCommandCentre, attribution: renderAttribution, forecast: renderForecast,
    agents: renderAgents, enforcement: renderEnforcement, optimiser: renderOptimiser,
    comms: renderComms, metrics: renderMetrics, audit: renderAudit, architecture: renderArchitecture
  };

  function switchView(name) {
    App.view = name;
    document.querySelectorAll('.nav-tab').forEach((t) =>
      t.setAttribute('aria-selected', String(t.dataset.view === name)));
    document.querySelectorAll('.view').forEach((v) =>
      v.classList.toggle('active', v.id === 'view-' + name));
    if (RENDERERS[name]) RENDERERS[name]();
    if (name === 'command') U.renderMap();
  }

  function updateMissionBadge() {
    const pending = App.missions.filter((m) => m.status === 'pending').length;
    const badge = $('missionBadge');
    badge.textContent = pending;
    badge.style.display = pending ? '' : 'none';
  }

  /* ==========================================================================
   * Command Centre
   * ========================================================================*/
  function renderTimeMarks() {
    const box = $('timeMarks');
    U.clear(box);
    HORIZONS.forEach((h) => {
      const d = D.hourToDate(h);
      const b = U.el('button', {
        class: 'ts-mark', 'aria-pressed': String(U.mapState.horizon === h),
        title: h === 0 ? 'Current observed conditions' : 'Model forecast ' + h + ' hours ahead',
        html: C.fmtHorizon(h) + '<span class="tsm-time">' + C.fmtHour(d) + '</span>'
      });
      b.addEventListener('click', () => setHorizon(h));
      box.appendChild(b);
    });
  }

  function setHorizon(h) {
    U.mapState.horizon = h;
    U.mapState.scenarioWards = null;
    Array.from($('timeMarks').children).forEach((b, i) =>
      b.setAttribute('aria-pressed', String(HORIZONS[i] === h)));
    $('timeChip').textContent = h === 0 ? 'Now · observed' : '+' + h + ' h · forecast';
    $('timeChip').className = 'chip ' + (h === 0 ? 'chip-live' : 'chip-forecast');
    U.renderMap();
    renderCitySummary();
    renderWardAlerts();
    renderExposure();
    renderWardPanel();
  }

  function toggleTimeline() {
    if (App.timelinePlaying) { App.timelinePlaying = false; $('btnPlayTime').textContent = '▶ Play'; return; }
    App.timelinePlaying = true;
    $('btnPlayTime').textContent = '⏸ Pause';
    let i = 0;
    (function stepPlay() {
      if (!App.timelinePlaying) return;
      setHorizon(HORIZONS[i % HORIZONS.length]);
      i++;
      setTimeout(stepPlay, 1300);
    })();
  }

  function renderCommandCentre() {
    renderCitySummary();
    renderWardAlerts();
    renderExposure();
    renderFeedStatus();
    renderWardPanel();
  }

  function renderCitySummary() {
    const states = U.wardStates();
    const list = D.WARDS.map((w) => states[w.id]);
    const avg = Math.round(C.mean(list.map((s) => s.aqi)));
    const worst = D.WARDS.reduce((a, b) => states[b.id].aqi > states[a.id].aqi ? b : a);
    const cat = C.aqiCategory(avg);
    const met = D.weatherAt(U.mapState.horizon);
    const kind = U.mapState.horizon === 0 ? 'observation' : 'forecast';

    // Most common primary pollutant across wards.
    const counts = {};
    list.forEach((s) => { if (s.primary) counts[s.primary] = (counts[s.primary] || 0) + 1; });
    const primary = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || 'pm25';

    $('citySummary').innerHTML =
      '<div class="big-aqi">' +
        '<div class="big-aqi-num" style="color:' + cat.color + '">' + avg + '</div>' +
        '<div class="big-aqi-meta">' +
          '<div style="font-weight:650;font-size:13px">' + cat.name + ' <span class="mono util">(' + cat.code + ')</span></div>' +
          '<div class="util">City mean across ' + D.WARDS.length + ' wards</div>' +
          '<div style="margin-top:5px">' + U.dclass(kind) + '</div>' +
        '</div>' +
      '</div>' +
      '<div class="summary-grid" style="margin-top:8px">' +
        '<div class="stat"><div class="stat-label">Worst ward</div>' +
          '<div class="stat-value" style="font-size:15px">' + U.esc(worst.name) + '</div>' +
          '<div class="stat-sub">' + U.aqiPill(states[worst.id].aqi) + '</div></div>' +
        '<div class="stat"><div class="stat-label">Dominant pollutant</div>' +
          '<div class="stat-value" style="font-size:17px">' + C.POLLUTANT_META[primary].label + '</div>' +
          '<div class="stat-sub">' + counts[primary] + ' of ' + D.WARDS.length + ' wards</div></div>' +
        '<div class="stat"><div class="stat-label">Wind</div>' +
          '<div class="stat-value" style="font-size:17px">' + met.windSpeed + ' <span style="font-size:11px">m/s</span></div>' +
          '<div class="stat-sub">from ' + met.windFrom + ' · ' + met.windDir + '°</div></div>' +
        '<div class="stat"><div class="stat-label">Mixing height</div>' +
          '<div class="stat-value" style="font-size:17px">' + met.mixingHeight + ' <span style="font-size:11px">m</span></div>' +
          '<div class="stat-sub">stability class ' + met.stability + '</div></div>' +
      '</div>' +
      U.provenance(['CPCB CAAQMS + BBMP IoT', 'IMD/NWP weather', 'updated ' + C.fmtAgo(D.NOW - D.adapterById.cpcb.lastSyncAt)]);
  }

  function renderWardAlerts() {
    // Watch-list line. Nominally AQI 150 (upper Moderate); tracks the severity
    // dial so the panel still surfaces the relatively worst wards when the city
    // is dialled into a lower band. At EMISSION_SCALE 1.0 this is the original 150.
    const alertAqi = Math.round(150 * D.EMISSION_SCALE);
    const fc = M.forecastAll();
    const rows = D.WARDS.map((w) => {
      const f = fc[w.id];
      return { ward: w, peak: f.peakIn6h, max24: f.max24h, breach: f.breach };
    }).filter((r) => r.max24.aqi >= alertAqi)
      .sort((a, b) => b.peak.aqi - a.peak.aqi)
      .slice(0, 7);

    $('wardAlerts').innerHTML = rows.length
      ? rows.map((r) => {
          const cat = r.peak.category;
          return '<button class="ward-row" data-ward="' + r.ward.id + '" style="border-left-color:' + cat.color + '" ' +
            'aria-current="' + (App.selectedWard === r.ward.id) + '" ' +
            'title="' + U.esc(r.ward.name + ' — forecast peak AQI ' + r.max24.aqi + ' (' + r.max24.category.name + ') at ' + C.fmtHour(r.max24.date)) + '">' +
            '<span class="wr-name">' + U.esc(r.ward.name) +
              '<span class="wr-cat" style="display:block">peak ' + r.max24.aqi + ' ' + r.max24.category.code +
              ' at ' + C.fmtHour(r.max24.date) + '</span></span>' +
            '<span class="wr-aqi" style="color:' + cat.color + '">' + r.peak.aqi + '</span>' +
            '</button>';
        }).join('')
      : '<div class="util" style="padding:6px 0">No ward forecast above AQI ' + alertAqi + ' in the next 24 h.</div>';

    $('wardAlerts').querySelectorAll('.ward-row').forEach((b) =>
      b.addEventListener('click', () => U.selectWard(b.dataset.ward)));
  }

  function renderExposure() {
    const h = U.mapState.horizon || M.EVENT_HORIZON;
    const state = M.runBoxModel(h, {}, {}, null);
    const ex = M.exposureFor(state.wards);
    $('exposureSummary').innerHTML =
      '<div class="summary-grid">' +
        '<div class="stat"><div class="stat-label">At AQI 201+</div>' +
          '<div class="stat-value" style="color:var(--sev)">' + C.fmtPop(ex.exposedPoor) + '</div>' +
          '<div class="stat-sub">of ' + C.fmtPop(ex.totalPopulation) + ' residents</div></div>' +
        '<div class="stat"><div class="stat-label">At AQI 301+</div>' +
          '<div class="stat-value" style="color:#8E44AD">' + C.fmtPop(ex.exposedVeryPoor) + '</div>' +
          '<div class="stat-sub">very poor or worse</div></div>' +
        '<div class="stat"><div class="stat-label">Schools affected</div>' +
          '<div class="stat-value" style="color:var(--warn)">' + ex.schools.length + '</div>' +
          '<div class="stat-sub">' + C.fmtInt(ex.students) + ' students</div></div>' +
        '<div class="stat"><div class="stat-label">Hospitals affected</div>' +
          '<div class="stat-value" style="color:var(--warn)">' + ex.hospitals.length + '</div>' +
          '<div class="stat-sub">' + C.fmtInt(ex.beds) + ' beds</div></div>' +
      '</div>' +
      '<div class="card" style="margin-top:8px">' +
        U.kv('Children', C.fmtPop(ex.children)) +
        U.kv('Elderly', C.fmtPop(ex.elderly)) +
        U.kv('Outdoor workers', C.fmtPop(ex.outdoorWorkers)) +
      '</div>' +
      U.provenance(['Census 2011 + WorldPop', 'OSM facilities', 'horizon +' + h + ' h']);
  }

  function renderFeedStatus() {
    $('feedStatus').innerHTML = D.ADAPTERS.map((a) => {
      const age = D.NOW - a.lastSyncAt;
      const stale = age > 45 * 60000;
      return '<div class="kv" title="' + U.esc(a.upstream + ' · cadence ' + a.cadence + ' · quality: ' + a.quality +
        ' · production replacement: ' + a.replaceWith) + '">' +
        '<span class="k" style="display:flex;align-items:center;gap:6px">' +
          '<span class="dot' + (stale ? '' : ' dot-pulse') + '" style="color:' + (stale ? 'var(--warn)' : 'var(--live)') + '"></span>' +
          U.esc(a.name.length > 28 ? a.name.slice(0, 27) + '…' : a.name) + '</span>' +
        '<span class="v" style="color:' + (stale ? 'var(--warn)' : 'var(--tx-2)') + '">' + C.fmtAgo(age) + '</span>' +
      '</div>';
    }).join('') +
    '<div class="note">All feeds are seeded simulations. Each adapter declares the production API that replaces it — see <strong>Audit &amp; Data</strong>.</div>';
  }

  /* --- Ward intelligence panel --------------------------------------------*/
  function renderWardPanel() {
    const box = $('wardPanel');
    if (!App.selectedWard) {
      box.innerHTML = '<div class="detail-empty">Select a ward on the map or from the alert list to open its intelligence panel.</div>';
      return;
    }
    const w = D.wardById[App.selectedWard];
    const obs = D.wardObservation(w.id, 0);
    const fc = M.forecastAll()[w.id];
    const attr = M.attribute(w.id, U.mapState.horizon || M.EVENT_HORIZON);
    const duration = M.breachDuration(fc);
    const health = M.healthSeverity(w, fc.max24h.aqi, duration);
    const interventions = M.rankInterventions(w, attr, fc.max24h.aqi);
    const hotspot = App.hotspots.find((h) => h.wardId === w.id);

    const chart = U.lineChart({
      width: 320, height: 130, aqiBands: true,
      xMin: 0, xMax: 72, yMin: 0,
      xTicks: [{ x: 0, label: 'now' }, { x: 24, label: '+24' }, { x: 48, label: '+48' }, { x: 72, label: '+72' }],
      series: [{
        points: fc.points.map((p) => ({ x: p.h, y: p.pm25 })), class: 'series-fc',
        band: fc.points.filter((p) => p.kind === 'forecast').map((p) => ({ x: p.h, lo: p.lower, hi: p.upper }))
      }],
      markers: [{ x: fc.peak.h, label: 'peak' }],
      ariaLabel: 'PM2.5 forecast for ' + w.name + ', peak ' + fc.peak.pm25 + ' micrograms per cubic metre'
    });

    box.innerHTML =
      '<div class="panel">' +
        '<div class="panel-head"><span class="panel-title">Ward intelligence</span><span class="spacer"></span>' +
          '<span class="chip">' + w.id + '</span></div>' +
        '<div class="panel-body">' +
          '<div style="font-size:16px;font-weight:650;margin-bottom:2px">' + U.esc(w.name) + '</div>' +
          '<div class="util">' + C.fmtInt(w.population) + ' residents · ' + w.areaKm2 + ' km² · ' +
            C.fmtInt(w.density) + '/km²</div>' +

          '<div style="display:flex;gap:8px;align-items:center;margin:10px 0">' +
            U.aqiPill(obs.aqi, { showName: true }) + U.dclass('observation') + '</div>' +

          '<div class="pollutant-grid">' +
            ['pm25', 'pm10', 'no2', 'so2', 'co', 'o3'].map((p) =>
              '<div class="pollutant' + (obs.primary === p ? ' primary' : '') + '" title="' +
                U.esc(C.POLLUTANT_META[p].full + ' — CPCB sub-index ' + obs.subIndices[p]) + '">' +
                '<div class="pl">' + C.POLLUTANT_META[p].label + (obs.primary === p ? ' ▲' : '') + '</div>' +
                '<div class="pv">' + obs[p] + '</div>' +
                '<div class="pu">' + C.POLLUTANT_META[p].unit + '</div></div>').join('') +
          '</div>' +
          U.provenance(['CPCB CAAQMS', 'observed ' + C.fmtHour(D.NOW)]) +
        '</div>' +
      '</div>' +

      '<div class="panel">' +
        '<div class="panel-head"><span class="panel-title">72-hour forecast</span><span class="spacer"></span>' +
          U.dclass('forecast') + '</div>' +
        '<div class="panel-body">' +
          '<div id="wardChart"></div>' +
          '<div class="card" style="margin-top:8px">' +
            U.kv('Expected peak', U.aqiPill(fc.peak.aqi) + ' at ' + C.fmtHour(fc.peak.date)) +
            U.kv('Peak PM2.5', fc.peak.pm25 + ' µg/m³') +
            U.kv('80% interval', fc.peak.lower + '–' + fc.peak.upper + ' µg/m³') +
            U.kv('Hours above threshold', duration + ' h') +
            U.kv('Model', 'gbm-pm25-v1') +
          '</div>' +
          '<button class="btn btn-sm" style="margin-top:8px;width:100%" data-goto="forecast">Open full forecast &amp; drivers →</button>' +
        '</div>' +
      '</div>' +

      '<div class="panel">' +
        '<div class="panel-head"><span class="panel-title">Probable sources</span><span class="spacer"></span>' +
          '<span class="chip chip-warn">PROBABILISTIC</span></div>' +
        '<div class="panel-body">' +
          U.confMeter(attr.confidence, 'Attribution confidence') +
          '<div style="margin-top:10px">' +
            attr.ranked.map((r) =>
              '<div class="attr-item"><div class="attr-head">' +
                '<span class="an">' + r.meta.icon + ' ' + U.esc(r.meta.label) + '</span>' +
                '<span class="ap">' + r.sharePct + '%</span></div>' +
                '<div class="attr-bar"><i style="width:' + r.sharePct + '%;background:' + r.meta.color + '"></i></div>' +
              '</div>').join('') +
          '</div>' +
          '<div class="attr-evidence" style="margin-top:10px">' +
            attr.ranked[0].evidence.slice(0, 2).map((e) =>
              '<div class="evidence-item ' + e.strength + '">' +
                '<div class="ei-title">' + U.esc(e.label) + '</div>' +
                '<div class="ei-detail">' + U.esc(e.detail) + '</div>' +
                '<div class="provenance"><span>' + U.esc(e.source) + '</span></div>' +
              '</div>').join('') +
          '</div>' +
          '<div class="disclaimer">' + U.esc(attr.disclaimer) + '</div>' +
          '<button class="btn btn-sm" style="margin-top:8px;width:100%" data-goto="attribution">Full evidence trail &amp; dispersion →</button>' +
        '</div>' +
      '</div>' +

      '<div class="panel">' +
        '<div class="panel-head"><span class="panel-title">Exposed population</span></div>' +
        '<div class="panel-body">' +
          '<div class="card">' +
            U.kv('Health severity', '<span style="color:' + (health.score >= 75 ? 'var(--sev)' : health.score >= 55 ? 'var(--warn)' : 'var(--tx-0)') + '">' +
              health.score + '/100 · ' + health.band + '</span>') +
            U.kv('Residents', C.fmtInt(w.population)) +
            U.kv('Children', C.fmtInt(w.demographics.children)) +
            U.kv('Elderly', C.fmtInt(w.demographics.elderly)) +
            U.kv('Outdoor workers', C.fmtInt(w.demographics.outdoorWorkers)) +
            U.kv('Schools', health.schools.length + ' (' + C.fmtInt(C.sum(health.schools.map((s) => s.students))) + ' students)') +
            U.kv('Hospitals', health.hospitals.length + ' (' + C.sum(health.hospitals.map((s) => s.beds)) + ' beds)') +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="panel">' +
        '<div class="panel-head"><span class="panel-title">Recommended interventions</span></div>' +
        '<div class="panel-body">' +
          interventions.slice(0, 3).map((iv, i) =>
            '<div class="card" style="margin-bottom:7px">' +
              '<div style="font-size:12.5px;font-weight:600;margin-bottom:4px">' + (i + 1) + '. ' +
                U.esc(iv.intervention.label) + '</div>' +
              '<div class="util" style="line-height:1.5">' + U.esc(iv.summary) + '</div>' +
              '<div class="provenance"><span>₹' + C.fmtInt(iv.costINR) + '</span><span class="sep">·</span>' +
                '<span>' + iv.hoursToImplement + ' h to implement</span><span class="sep">·</span>' +
                '<span>' + (iv.requiresApproval ? 'approval required' : 'no approval needed') + '</span></div>' +
            '</div>').join('') +
          (hotspot ? '<div class="card" style="border-color:var(--warn)">' +
            U.kv('Enforcement priority', hotspot.priority + '/100 (rank ' + (App.hotspots.indexOf(hotspot) + 1) + ')') +
            '</div>' : '') +
          '<button class="btn btn-sm" style="margin-top:8px;width:100%" data-goto="optimiser">Compare all interventions →</button>' +
        '</div>' +
      '</div>';

    $('wardChart').appendChild(chart);
    box.querySelectorAll('[data-goto]').forEach((b) =>
      b.addEventListener('click', () => switchView(b.dataset.goto)));
  }

  /* ==========================================================================
   * Attribution & Dispersion view
   * ========================================================================*/
  function renderAttribution() {
    const wid = App.selectedWard || App.hotspots[0].wardId;
    const w = D.wardById[wid];
    const attr = M.attribute(wid, M.EVENT_HORIZON);
    const root = $('attributionRoot');

    // Candidate plume sources inside the ward.
    const sources = [];
    D.SOURCES.industrial.filter((s) => s.wardId === wid).forEach((s) =>
      sources.push({ id: s.id, label: s.name, lat: s.lat, lon: s.lon,
        emissionGs: s.estimatedPm25Gs, stackHeightM: s.stackHeightM, kind: 'industrial' }));
    D.SOURCES.construction.filter((s) => s.wardId === wid && s.activeNow).slice(0, 4).forEach((s) =>
      sources.push({ id: s.id, label: s.name, lat: s.lat, lon: s.lon,
        emissionGs: C.round(s.areaSqm / 9000, 2), stackHeightM: 8, kind: 'construction' }));
    D.SATELLITE.thermal.filter((t) => t.wardId === wid).forEach((t) =>
      sources.push({ id: t.id, label: 'Thermal anomaly ' + t.frpMw + ' MW', lat: t.lat, lon: t.lon,
        emissionGs: C.round(t.frpMw * 0.35, 2), stackHeightM: 4, kind: 'waste' }));
    D.SOURCES.corridors.filter((c) => c.wardIds.indexOf(wid) >= 0).forEach((c) => {
      const p = c.path[c.wardIds.indexOf(wid)] || c.path[0];
      sources.push({ id: c.id, label: c.name, lat: p.lat, lon: p.lon,
        emissionGs: C.round(c.aadt / 22000, 2), stackHeightM: 2, kind: 'traffic' });
    });

    if (!App.plumeSource || sources.indexOf(App.plumeSource) < 0) {
      App.plumeSource = sources.sort((a, b) => b.emissionGs - a.emissionGs)[0] || null;
    }
    const field = App.plumeSource ? M.dispersionField(App.plumeSource, M.EVENT_HORIZON) : null;
    const scenario = M.runScenario(App.scenario, 6, null);

    root.innerHTML =
      '<div class="section">' +
        '<div class="section-head">' +
          '<h2>Source attribution &amp; atmospheric dispersion</h2>' +
          '<span class="chip chip-warn">PROBABILISTIC INTELLIGENCE</span>' +
          '<span class="spacer"></span>' +
          '<label class="field"><span>Ward</span><select id="attrWard">' +
            D.WARDS.map((x) => '<option value="' + x.id + '"' + (x.id === wid ? ' selected' : '') + '>' +
              U.esc(x.name) + '</option>').join('') + '</select></label>' +
        '</div>' +
        '<p class="section-desc">Ranked source apportionment for <strong>' + U.esc(w.name) +
          '</strong> at +6 h, combining sensor chemistry, wind transport, permit and consent registries, ' +
          'satellite retrievals and citizen reports. Each estimate carries its evidence trail.</p>' +
      '</div>' +

      '<div class="grid-2">' +
        '<div>' +
          '<div class="chart-box">' +
            '<div class="section-head" style="margin-bottom:8px"><h2 style="font-size:13px">Ranked attribution</h2>' +
              '<span class="spacer"></span>' + U.confMeter(attr.confidence) + '</div>' +
            attr.ranked.map((r) =>
              '<div class="attr-item"><div class="attr-head">' +
                '<span class="an">' + r.meta.icon + ' ' + U.esc(r.meta.label) + '</span>' +
                '<span class="ap" style="color:' + r.meta.color + '">' + r.sharePct + '%</span></div>' +
                '<div class="attr-bar"><i style="width:' + r.sharePct + '%;background:' + r.meta.color + '"></i></div>' +
                '<div class="attr-evidence">' + (r.evidence.length
                  ? r.evidence.map((e) => '<div class="evidence-item ' + e.strength + '">' +
                      '<div class="ei-title">' + U.esc(e.label) + ' <span class="mono util">weight ' + e.weight + '</span></div>' +
                      '<div class="ei-detail">' + U.esc(e.detail) + '</div>' +
                      '<div class="provenance"><span>' + U.esc(e.source) + '</span><span class="sep">·</span><span>' +
                        e.strength + '</span></div></div>').join('')
                  : '<div class="evidence-item weak"><div class="ei-detail">No direct evidence — land-use prior only.</div></div>') +
                '</div></div>').join('') +
            '<div class="disclaimer"><strong>Not legal attribution.</strong> ' + U.esc(attr.disclaimer) + '</div>' +
          '</div>' +

          '<div class="chart-box" style="margin-top:14px">' +
            '<h2 style="font-size:13px;margin:0 0 8px">Confidence breakdown</h2>' +
            attr.confidenceComponents.map((c) =>
              '<div style="margin-bottom:9px"><div style="display:flex;justify-content:space-between;font-size:12px">' +
                '<span>' + U.esc(c.label) + '</span><span class="mono">' + c.value + '</span></div>' +
                '<div class="attr-bar"><i style="width:' + (c.value * 100) + '%;background:var(--live)"></i></div>' +
                '<div class="util" style="margin-top:2px">' + U.esc(c.detail) + '</div></div>').join('') +
            '<div class="note"><strong>Method.</strong> ' + U.esc(attr.method) + '</div>' +
          '</div>' +
        '</div>' +

        '<div>' +
          '<div class="chart-box">' +
            '<div class="section-head" style="margin-bottom:8px"><h2 style="font-size:13px">Gaussian plume dispersion</h2>' +
              '<span class="spacer"></span>' + U.dclass('simulation') + '</div>' +
            (sources.length ? '<label class="field" style="margin-bottom:9px"><span>Source</span>' +
              '<select id="plumeSource">' + sources.map((s) =>
                '<option value="' + s.id + '"' + (App.plumeSource && s.id === App.plumeSource.id ? ' selected' : '') + '>' +
                U.esc(s.label) + ' · ' + s.emissionGs + ' g/s</option>').join('') + '</select></label>' : '') +
            (field ?
              '<div class="card">' +
                U.kv('Wind', field.met.windSpeed + ' m/s from ' + field.met.windFrom) +
                U.kv('Stability class', field.met.stability + ' (Pasquill–Gifford)') +
                U.kv('Mixing height', field.met.mixingHeight + ' m') +
                U.kv('Peak ground-level increment', C.round(field.maxConc, 1) + ' µg/m³') +
              '</div>' +
              '<div style="margin-top:10px"><div class="panel-title" style="margin-bottom:6px">Ward impact (PM2.5 increment)</div>' +
                U.barList(field.wardImpact.filter((x) => x.deltaPm25 > 0.1).slice(0, 6).map((x) => ({
                  label: x.ward.name, value: x.deltaPm25, display: '+' + x.deltaPm25 + ' µg/m³',
                  color: 'var(--sim)'
                })) ) +
              '</div>' +
              '<button class="btn btn-sm btn-primary" id="btnShowPlume" style="margin-top:8px;width:100%">Show this plume on the command-centre map →</button>'
              : '<div class="util">No point source registered in this ward.</div>') +
          '</div>' +

          (field ? '<div class="chart-box" style="margin-top:14px">' +
            '<h2 style="font-size:13px;margin:0 0 8px">Explain this model</h2>' +
            '<table class="data">' + field.assumptions.map((a) =>
              '<tr><td style="width:38%;color:var(--tx-2)">' + U.esc(a.k) + '</td><td>' + U.esc(a.v) + '</td></tr>').join('') +
            '</table>' +
            '<div class="note">' + U.esc(field.limitations) + '</div>' +
          '</div>' : '') +
        '</div>' +
      '</div>' +

      '<div class="section" style="margin-top:20px">' +
        '<div class="section-head"><h2>Scenario simulation</h2>' + U.dclass('simulation') + '</div>' +
        '<p class="section-desc">Counterfactual runs of the ward box model at +6 h. The baseline is held fixed so ' +
          'differences reflect only the change you select — not re-rolled noise.</p>' +
        '<div class="grid-2">' +
          '<div class="scenario-list">' + M.SCENARIOS.map((s) =>
            '<button class="scenario-btn" data-scenario="' + s.id + '" aria-pressed="' + (App.scenario === s.id) + '">' +
              '<div style="font-weight:600">' + U.esc(s.label) + '</div>' +
              '<div class="sb-desc">' + U.esc(s.desc) + '</div></button>').join('') + '</div>' +
          '<div class="chart-box">' +
            '<h2 style="font-size:13px;margin:0 0 8px">' + U.esc(scenario.scenario.label) + ' — impact at +6 h</h2>' +
            '<div class="grid-4" style="margin-bottom:10px">' +
              '<div class="stat"><div class="stat-label">Residents at 201+</div>' +
                '<div class="stat-value" style="font-size:16px">' + C.fmtPop(scenario.exposure.after.exposedPoor) + '</div>' +
                '<div class="stat-sub ' + deltaClass(scenario.exposure.populationDelta) + '">' +
                  signed(scenario.exposure.populationDelta, C.fmtPop) + '</div></div>' +
              '<div class="stat"><div class="stat-label">Schools affected</div>' +
                '<div class="stat-value" style="font-size:16px">' + scenario.exposure.after.schools.length + '</div>' +
                '<div class="stat-sub ' + deltaClass(scenario.exposure.schoolsDelta) + '">' +
                  signed(scenario.exposure.schoolsDelta) + '</div></div>' +
              '<div class="stat"><div class="stat-label">Hospitals affected</div>' +
                '<div class="stat-value" style="font-size:16px">' + scenario.exposure.after.hospitals.length + '</div>' +
                '<div class="stat-sub ' + deltaClass(scenario.exposure.hospitalsDelta) + '">' +
                  signed(scenario.exposure.hospitalsDelta) + '</div></div>' +
              '<div class="stat"><div class="stat-label">Wind applied</div>' +
                '<div class="stat-value" style="font-size:16px">' + scenario.after.met.windSpeed + '</div>' +
                '<div class="stat-sub">m/s from ' + scenario.after.met.windFrom + '</div></div>' +
            '</div>' +
            '<div class="table-wrap" style="max-height:250px">' +
              '<table class="data"><thead><tr><th>Ward</th><th class="right">Before</th>' +
                '<th class="right">After</th><th class="right">Δ PM2.5</th></tr></thead><tbody>' +
              scenario.deltas.slice(0, 8).map((d) =>
                '<tr><td>' + U.esc(d.ward.name) + '</td>' +
                '<td class="num">' + d.before.aqi + '</td>' +
                '<td class="num">' + d.after.aqi + '</td>' +
                '<td class="num ' + deltaClass(d.deltaPm25) + '">' + signed(d.deltaPm25) + '</td></tr>').join('') +
              '</tbody></table></div>' +
            '<button class="btn btn-sm" id="btnScenarioMap" style="margin-top:9px">Apply scenario to the map →</button>' +
            '<button class="btn btn-sm" id="btnScenarioClear" style="margin-top:9px">Reset map to baseline</button>' +
          '</div>' +
        '</div>' +
      '</div>';

    $('attrWard').addEventListener('change', (e) => {
      App.selectedWard = e.target.value;
      U.mapState.selectedWard = e.target.value;
      App.plumeSource = null;
      renderAttribution();
    });
    const ps = $('plumeSource');
    if (ps) ps.addEventListener('change', (e) => {
      App.plumeSource = sources.find((s) => s.id === e.target.value);
      renderAttribution();
    });
    const bp = $('btnShowPlume');
    if (bp) bp.addEventListener('click', () => {
      U.mapState.plume = field;
      U.mapState.layers.plume = true;
      U.renderLayerControls();
      switchView('command');
    });
    root.querySelectorAll('[data-scenario]').forEach((b) =>
      b.addEventListener('click', () => { App.scenario = b.dataset.scenario; renderAttribution(); }));
    $('btnScenarioMap').addEventListener('click', () => {
      U.mapState.scenarioWards = scenario.after.wards;
      switchView('command');
      U.renderMap();
    });
    $('btnScenarioClear').addEventListener('click', () => {
      U.mapState.scenarioWards = null; U.mapState.plume = null;
      switchView('command'); U.renderMap();
    });
  }

  const deltaClass = (v) => v > 0.05 ? 'delta-up' : v < -0.05 ? 'delta-down' : 'delta-flat';
  const signed = (v, fmt) => (v > 0 ? '+' : v < 0 ? '−' : '±') + (fmt ? fmt(Math.abs(v)) : C.round(Math.abs(v), 1));

  /* ==========================================================================
   * Forecast view
   * ========================================================================*/
  function renderForecast() {
    const wid = App.selectedWard || App.hotspots[0].wardId;
    const w = D.wardById[wid];
    const fc = M.forecastAll()[wid];
    const drivers = M.forecastDrivers(wid, Math.max(1, fc.peak.h));
    const evalM = M.getEvaluation();

    // Persistence baseline for visual comparison.
    const persistence = fc.points.map((p) => ({ x: p.h, y: fc.points[0].pm25 }));

    const chart = U.lineChart({
      width: 940, height: 300, aqiBands: true, xMin: 0, xMax: 72,
      xTicks: [0, 6, 12, 24, 36, 48, 60, 72].map((h) => ({ x: h, label: h === 0 ? 'now' : '+' + h + 'h' })),
      series: [
        { points: persistence, class: 'series-base' },
        { points: fc.points.map((p) => ({ x: p.h, y: p.pm25 })), class: 'series-fc',
          band: fc.points.filter((p) => p.kind === 'forecast').map((p) => ({ x: p.h, lo: p.lower, hi: p.upper })) },
        { points: [{ x: 0, y: fc.points[0].pm25 }], class: 'series-obs' }
      ],
      markers: [{ x: fc.peak.h, label: 'peak ' + fc.peak.pm25 }],
      ariaLabel: 'PM2.5 forecast for ' + w.name
    });

    $('forecastRoot').innerHTML =
      '<div class="section">' +
        '<div class="section-head"><h2>Ward-level AQI forecast</h2>' + U.dclass('forecast') +
          '<span class="chip">gbm-pm25-v1</span><span class="spacer"></span>' +
          '<label class="field"><span>Ward</span><select id="fcWard">' +
            D.WARDS.map((x) => '<option value="' + x.id + '"' + (x.id === wid ? ' selected' : '') + '>' +
              U.esc(x.name) + '</option>').join('') + '</select></label></div>' +
        '<p class="section-desc">Histogram gradient-boosted regression trees over ' + M.FEATURES.length +
          ' engineered features, trained in-browser on 21 days of hourly ward history. Never an LLM — ' +
          'the language layer is used only to communicate these numbers, never to compute them.</p>' +
      '</div>' +

      '<div class="grid-4" style="margin-bottom:14px">' +
        '<div class="stat"><div class="stat-label">Expected peak</div>' +
          '<div class="stat-value">' + fc.peak.aqi + '</div>' +
          '<div class="stat-sub">' + fc.peak.category.name + ' (' + fc.peak.category.code + ')</div></div>' +
        '<div class="stat"><div class="stat-label">Peak time</div>' +
          '<div class="stat-value" style="font-size:16px">' + C.fmtHour(fc.peak.date) + '</div>' +
          '<div class="stat-sub">+' + fc.peak.h + ' h from now</div></div>' +
        '<div class="stat"><div class="stat-label">Peak PM2.5</div>' +
          '<div class="stat-value">' + fc.peak.pm25 + '</div>' +
          '<div class="stat-sub">80% CI ' + fc.peak.lower + '–' + fc.peak.upper + ' µg/m³</div></div>' +
        '<div class="stat"><div class="stat-label">First breach</div>' +
          '<div class="stat-value" style="font-size:16px">' + (fc.breach ? C.fmtHour(fc.breach.date) : 'none') + '</div>' +
          '<div class="stat-sub">' + (fc.breach ? 'PM2.5 crosses 90 µg/m³' : 'stays below threshold in 24 h') + '</div></div>' +
      '</div>' +

      '<div class="chart-box"><div id="fcChart"></div>' +
        '<div class="legend-inline" style="margin-top:8px">' +
          '<span><i style="background:var(--forecast)"></i>Model forecast + 80% interval</span>' +
          '<span><i style="background:var(--tx-3)"></i>Persistence baseline</span>' +
          '<span><i style="background:var(--sev)"></i>Expected peak</span>' +
          '<span class="util">Background bands: CPCB PM2.5 AQI categories</span>' +
        '</div>' +
      '</div>' +

      '<div class="grid-2" style="margin-top:14px">' +
        '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 9px">What is driving this prediction</h2>' +
          U.barList(drivers.map((d) => ({
            label: d.label, value: d.deltaPm25,
            display: (d.deltaPm25 >= 0 ? '+' : '') + d.deltaPm25 + ' µg/m³',
            color: d.deltaPm25 >= 0 ? 'var(--sev)' : 'var(--good)'
          }))) +
          '<div class="note">Feature-group ablation: each group is reset to the city-mean value and the change ' +
            'in prediction is recorded. Positive values raise the forecast above the city norm.</div>' +
        '</div>' +
        '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 9px">Hour-by-hour forecast</h2>' +
          '<div class="table-wrap" style="max-height:300px"><table class="data">' +
            '<thead><tr><th>Time</th><th class="right">PM2.5</th><th class="right">80% interval</th>' +
            '<th class="right">AQI</th><th>Category</th></tr></thead><tbody>' +
            fc.points.filter((p) => p.h % 3 === 0).map((p) =>
              '<tr><td class="mono">' + (p.h === 0 ? 'now' : '+' + p.h + 'h') + ' · ' + C.fmtHour(p.date) + '</td>' +
              '<td class="num">' + p.pm25 + '</td>' +
              '<td class="num util">' + p.lower + '–' + p.upper + '</td>' +
              '<td class="num">' + p.aqi + '</td>' +
              '<td><span style="color:' + p.category.color + '">' + p.category.code + '</span> ' + p.category.name + '</td></tr>').join('') +
          '</tbody></table></div></div>' +
      '</div>' +

      '<div class="note" style="margin-top:14px"><strong>Model limitations.</strong> ' +
        evalM.limitations.map(U.esc).join(' ') + '</div>';

    $('fcChart').appendChild(chart);
    $('fcWard').addEventListener('change', (e) => {
      App.selectedWard = e.target.value;
      U.mapState.selectedWard = e.target.value;
      renderForecast();
    });
  }

  /* ==========================================================================
   * Agents view
   * ========================================================================*/
  function renderAgents() {
    const root = $('agentsRoot');
    const run = App.agentRun;

    root.innerHTML =
      '<div class="section">' +
        '<div class="section-head"><h2>Multi-agent intervention pipeline</h2>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-primary" id="btnRunAgents">▶ Run pipeline</button></div>' +
        '<p class="section-desc">Eight specialised agents run in sequence — each genuinely consumes the previous ' +
          'agents\' outputs. Agents orchestrate and explain; every number they report is computed by the numerical ' +
          'services, never generated by a language model. Reasoning is surfaced as evidence cards, not hidden chains of thought.</p>' +
      '</div>' +
      '<div class="agent-flow" id="agentFlow">' +
        A.AGENTS.map((a) => {
          const res = run && run.results[a.id];
          return '<div class="agent-card ' + (res ? 'done' : 'idle') + '" id="agent-' + a.id + '">' +
            '<div class="agent-head"><span class="agent-icon">' + a.icon + '</span>' +
              '<span class="agent-name">' + U.esc(a.name) + '</span>' +
              '<span class="agent-status util" id="status-' + a.id + '">' + (res ? 'complete' : 'idle') + '</span></div>' +
            '<div class="agent-role">' + U.esc(a.role) + '</div>' +
            (res ? '<div class="agent-summary">' + U.esc(res.summary) + '</div>' +
              '<div class="provenance"><span>' + res.durationMs + ' ms</span><span class="sep">·</span>' +
              '<span>confidence ' + Math.round(res.confidence * 100) + '%</span></div>' : '') +
          '</div>';
        }).join('') +
      '</div>' +
      '<div id="agentDetail" style="margin-top:20px"></div>';

    $('btnRunAgents').addEventListener('click', runPipeline);
    if (run) renderAgentDetail(run);
  }

  function runPipeline(onDone) {
    const btn = $('btnRunAgents');
    if (btn) { btn.disabled = true; btn.textContent = 'Running…'; }
    A.orchestrate({
      stepDelay: 520,
      onAgentStart: (agent) => {
        const card = $('agent-' + agent.id);
        if (card) { card.className = 'agent-card running'; }
        const st = $('status-' + agent.id);
        if (st) st.textContent = 'running…';
      },
      onAgentDone: (agent, result) => {
        const card = $('agent-' + agent.id);
        if (card) {
          card.className = 'agent-card done';
          const st = $('status-' + agent.id);
          if (st) st.textContent = 'complete';
          if (!card.querySelector('.agent-summary')) {
            card.insertAdjacentHTML('beforeend',
              '<div class="agent-summary">' + U.esc(result.summary) + '</div>' +
              '<div class="provenance"><span>' + result.durationMs + ' ms</span><span class="sep">·</span>' +
              '<span>confidence ' + Math.round(result.confidence * 100) + '%</span></div>');
          }
        }
      },
      onComplete: (run) => {
        App.agentRun = run;
        // Adopt the pipeline's enforcement + comms outputs as live state.
        if (run.results.enforcement) {
          App.hotspots = run.results.enforcement.hotspots;
          App.deployment = run.results.enforcement.deployment;
          App.missions = App.deployment.missions;
          updateMissionBadge();
        }
        if (run.results.comms) {
          App.advisories = run.results.comms.advisories;
          App.facts = run.results.comms.facts;
        }
        if (btn) { btn.disabled = false; btn.textContent = '▶ Re-run pipeline'; }
        renderAgentDetail(run);
        // runPipeline doubles as a click handler, so `onDone` may be an Event.
        if (typeof onDone === 'function') onDone(run);
      }
    });
  }

  function renderAgentDetail(run) {
    const box = $('agentDetail');
    if (!box) return;
    const coord = run.results.coordinator;
    box.innerHTML =
      (coord ? '<div class="section">' +
        '<div class="section-head"><h2>Coordinator action plan · ' + coord.plan.id + '</h2>' +
          '<span class="chip chip-warn">AWAITING HUMAN APPROVAL</span></div>' +
        '<div class="chart-box">' +
          '<div style="font-size:13px;margin-bottom:10px">' + U.esc(coord.plan.headline) + '</div>' +
          '<table class="data"><thead><tr><th style="width:34px">#</th><th>Action</th><th>Owner</th>' +
            '<th>Approval</th><th>Evidence</th></tr></thead><tbody>' +
            coord.plan.steps.map((s) => '<tr><td class="num">' + s.n + '</td><td>' + U.esc(s.text) + '</td>' +
              '<td class="util">' + U.esc(s.owner) + '</td>' +
              '<td>' + (s.requiresApproval ? '<span class="status-badge status-pending">required</span>' :
                '<span class="status-badge status-resolved">not required</span>') + '</td>' +
              '<td class="util">' + U.esc(s.evidence) + '</td></tr>').join('') +
          '</tbody></table>' +
          '<div class="disclaimer"><strong>Human approval gate.</strong> ' + U.esc(coord.plan.approvalReason) + '</div>' +
        '</div>' +
        (coord.conflicts.length ? '<div style="margin-top:14px">' +
          '<div class="panel-title" style="margin-bottom:8px">Conflicts reconciled by the coordinator</div>' +
          coord.conflicts.map((c) => '<div class="ev-card moderate">' +
            '<div class="ev-title">⚠ ' + U.esc(c.issue) + '</div>' +
            '<div class="ev-detail">' + U.esc(c.detail) + '</div>' +
            '<div class="ev-detail" style="margin-top:6px;color:var(--good)"><strong>Resolution:</strong> ' +
              U.esc(c.resolution) + '</div></div>').join('') + '</div>' : '') +
      '</div>' : '') +

      '<div class="section">' +
        '<div class="section-head"><h2>Evidence cards</h2>' +
          '<span class="util">Every card names the feed it came from and whether it is an observation, a forecast, a simulation or a decision.</span></div>' +
        '<div class="grid-2">' +
          run.agents.filter((a) => a.result).map((a) =>
            '<div class="chart-box">' +
              '<div class="agent-head"><span class="agent-icon">' + a.icon + '</span>' +
                '<span class="agent-name">' + U.esc(a.name) + '</span>' +
                '<span class="chip">' + Math.round(a.result.confidence * 100) + '%</span></div>' +
              (a.result.cards || []).map((c) =>
                '<div class="ev-card ' + c.strength + '">' +
                  '<div class="ev-title">' + U.esc(c.title) + '</div>' +
                  '<div class="ev-detail">' + U.esc(c.detail) + '</div>' +
                  '<div class="provenance">' + U.dclass(c.kind) +
                    (c.source ? '<span class="sep">·</span><span>' + U.esc(c.source) + '</span>' : '') + '</div>' +
                '</div>').join('') +
            '</div>').join('') +
        '</div>' +
      '</div>';
  }

  /* ==========================================================================
   * Mission Control
   * ========================================================================*/
  function renderEnforcement() {
    const root = $('enforcementRoot');
    const dep = App.deployment;

    root.innerHTML =
      '<div class="section">' +
        '<div class="section-head"><h2>Inspector mission control</h2>' +
          '<span class="spacer"></span>' +
          '<button class="btn" id="btnOptimise">⚙ Optimise deployment</button>' +
          '<button class="btn btn-good" id="btnApproveAll">✓ Approve all pending</button>' +
          '<button class="btn btn-primary" id="btnShowRoutes">🗺 Show routes on map</button></div>' +
        '<p class="section-desc">Hotspots ranked by a transparent weighted score. ' +
          '<strong>No mission is dispatched without human approval</strong> — the system proposes, an authorised officer decides.</p>' +
      '</div>' +

      '<div class="grid-4" style="margin-bottom:16px">' +
        '<div class="stat"><div class="stat-label">Missions proposed</div>' +
          '<div class="stat-value">' + App.missions.length + '</div>' +
          '<div class="stat-sub">' + App.missions.filter((m) => m.status === 'pending').length + ' awaiting approval</div></div>' +
        '<div class="stat"><div class="stat-label">Inspector-minutes saved</div>' +
          '<div class="stat-value" style="color:var(--good)">' + dep.travelMinutesSaved + '</div>' +
          '<div class="stat-sub">vs unoptimised assignment</div></div>' +
        '<div class="stat"><div class="stat-label">Inspectors available</div>' +
          '<div class="stat-value">' + D.INSPECTORS.filter((i) => i.available).length + '</div>' +
          '<div class="stat-sub">of ' + D.INSPECTORS.length + ' on roster</div></div>' +
        '<div class="stat"><div class="stat-label">Population at risk</div>' +
          '<div class="stat-value" style="color:var(--sev);font-size:16px">' +
            C.fmtPop(C.sum(App.missions.map((m) => m.ward.population))) + '</div>' +
          '<div class="stat-sub">across targeted wards</div></div>' +
      '</div>' +

      '<div class="section"><div class="section-head"><h2 style="font-size:14px">Hotspot ranking</h2></div>' +
        '<div class="table-wrap"><table class="data"><thead><tr>' +
          '<th>#</th><th>Ward</th><th class="right">Priority</th><th class="right">Peak AQI</th>' +
          '<th>Leading source</th><th class="right">Confidence</th><th class="right">Population</th>' +
          '<th class="right">Schools</th><th class="right">Duration</th><th class="right">Health</th>' +
        '</tr></thead><tbody>' +
        App.hotspots.slice(0, 10).map((h, i) =>
          '<tr title="' + U.esc(h.components.map((c) => c.label + ': ' + C.round(c.value, 2) + ' × ' + c.weight).join(' · ')) + '">' +
            '<td class="num">' + (i + 1) + '</td>' +
            '<td><strong>' + U.esc(h.ward.name) + '</strong></td>' +
            '<td class="num" style="color:' + (h.priority > 55 ? 'var(--sev)' : h.priority > 40 ? 'var(--warn)' : 'var(--tx-0)') + '">' + h.priority + '</td>' +
            '<td class="num">' + h.peak.aqi + '</td>' +
            '<td><span style="color:' + h.topSource.meta.color + '">' + h.topSource.meta.icon + '</span> ' +
              U.esc(h.topSource.meta.label) + ' ' + h.topSource.sharePct + '%</td>' +
            '<td class="num">' + Math.round(h.attribution.confidence * 100) + '%</td>' +
            '<td class="num">' + C.fmtPop(h.ward.population) + '</td>' +
            '<td class="num">' + h.health.schools.length + '</td>' +
            '<td class="num">' + h.duration + ' h</td>' +
            '<td class="num">' + h.health.score + '</td></tr>').join('') +
        '</tbody></table></div>' +
        '<div class="note"><strong>Ranking weights.</strong> ' +
          App.hotspots[0].components.map((c) => U.esc(c.label) + ' ' + Math.round(c.weight * 100) + '%').join(' · ') +
          '. Hover any row to see that ward\'s component scores.</div>' +
      '</div>' +

      '<div class="section"><div class="section-head"><h2 style="font-size:14px">Recommended missions</h2>' +
        '<span class="util">' + U.esc(dep.method) + '</span></div>' +
        '<div id="missionList"></div>' +
      '</div>';

    renderMissionList();
    $('btnOptimise').addEventListener('click', () => {
      App.hotspots = M.rankHotspots();
      App.deployment = M.optimiseDeployment(App.hotspots, 5);
      App.missions = App.deployment.missions;
      A.audit('Command Centre', 'OPTIMISE_DEPLOYMENT',
        App.missions.length + ' missions re-optimised, ' + App.deployment.travelMinutesSaved +
        ' inspector-minutes saved', { actorType: 'human' });
      updateMissionBadge();
      renderEnforcement();
      showRoutesOnMap();
    });
    $('btnApproveAll').addEventListener('click', () => {
      App.missions.filter((m) => m.status === 'pending').forEach((m) => setMissionStatus(m, 'approved'));
      renderMissionList(); updateMissionBadge();
    });
    $('btnShowRoutes').addEventListener('click', () => { showRoutesOnMap(); switchView('command'); });
  }

  function showRoutesOnMap() {
    U.mapState.routes = App.missions.map((m) => ({
      points: m.route, status: m.status, label: m.inspector.name.split(' ').pop()
    }));
    U.mapState.layers.routes = true;
    U.renderLayerControls();
    U.renderMap();
  }

  function setMissionStatus(mission, status) {
    mission.status = status;
    mission.approvals.push({ at: new Date(), status, by: 'Cmd. Officer (session user)' });
    A.audit('Cmd. Officer (session user)',
      status === 'approved' ? 'APPROVE_MISSION' : status === 'dispatched' ? 'DISPATCH_MISSION' : 'RESOLVE_MISSION',
      mission.id + ' — ' + mission.target.name + ' (' + mission.ward.name + ') · inspector ' + mission.inspector.name,
      { actorType: 'human', missionId: mission.id });
    showRoutesOnMap();
  }

  function renderMissionList() {
    const box = $('missionList');
    if (!box) return;
    box.innerHTML = App.missions.map((m) =>
      '<div class="mission" id="mission-' + m.id + '">' +
        '<div class="mission-head">' +
          '<span class="mission-rank">' + m.rank + '</span>' +
          '<span class="mission-title">' + U.esc(m.target.name) + ' · ' + U.esc(m.ward.name) + '</span>' +
          '<span class="chip" style="color:' + m.suspectedSource.meta.color + '">' +
            m.suspectedSource.meta.icon + ' ' + U.esc(m.suspectedSource.meta.label) + ' ' + m.suspectedSource.sharePct + '%</span>' +
          '<span class="status-badge status-' + m.status + '">' + m.status + '</span>' +
        '</div>' +
        '<div class="mission-body">' +
          '<div class="mission-grid">' +
            '<div><div class="panel-title" style="margin-bottom:5px">Why this mission</div>' +
              '<ul class="checklist" style="list-style:none">' + m.reason.map((r) =>
                '<li style="align-items:flex-start"><span style="color:var(--warn)">▸</span> ' + U.esc(r) + '</li>').join('') + '</ul>' +
              '<div class="disclaimer" style="font-size:10.5px">Suspected source is a model estimate. ' +
                'Field verification is required before any notice is issued to a named operator.</div>' +
            '</div>' +
            '<div><div class="panel-title" style="margin-bottom:5px">Deployment</div>' +
              '<div class="card">' +
                U.kv('Inspector', U.esc(m.inspector.name)) +
                U.kv('Designation', U.esc(m.inspector.designation)) +
                U.kv('Distance', m.distanceKm + ' km') +
                U.kv('Expected arrival', C.fmtHour(m.etaAt) + ' (' + m.etaMin + ' min)') +
                U.kv('Equipment', U.esc(m.inspector.equipment.join(', '))) +
                U.kv('Target detail', '<span style="font-size:10.5px">' + U.esc(m.target.detail) + '</span>') +
              '</div>' +
            '</div>' +
            '<div><div class="panel-title" style="margin-bottom:5px">Evidence checklist</div>' +
              '<ul class="checklist">' + m.checklist.map((c) => '<li>' + U.esc(c.text) + '</li>').join('') + '</ul>' +
            '</div>' +
            '<div><div class="panel-title" style="margin-bottom:5px">Estimated impact</div>' +
              (m.impact ? '<div class="card">' +
                '<div style="font-size:12px;margin-bottom:6px">' + U.esc(m.intervention.label) + '</div>' +
                '<div class="util" style="line-height:1.5">' + U.esc(m.impact.summary) + '</div>' +
                U.kv('Cost', '₹' + C.fmtInt(m.impact.costINR)) +
                U.kv('Time to implement', m.impact.hoursToImplement + ' h') +
                U.kv('Legal basis', '<span style="font-size:10px">' + U.esc(m.intervention.legalBasis) + '</span>') +
              '</div>' : '<div class="util">No intervention matched.</div>') +
              '<div style="display:flex;gap:6px;margin-top:9px;flex-wrap:wrap">' +
                (m.status === 'pending' ? '<button class="btn btn-sm btn-good" data-approve="' + m.id + '">✓ Approve</button>' : '') +
                (m.status === 'approved' ? '<button class="btn btn-sm btn-primary" data-dispatch="' + m.id + '">➤ Dispatch</button>' : '') +
                (m.status === 'dispatched' ? '<button class="btn btn-sm" data-resolve="' + m.id + '">✔ Mark resolved</button>' : '') +
                (m.status === 'resolved' ? '<span class="chip chip-good">Mission closed</span>' : '') +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>').join('');

    box.querySelectorAll('[data-approve]').forEach((b) => b.addEventListener('click', () => {
      setMissionStatus(App.missions.find((m) => m.id === b.dataset.approve), 'approved');
      renderMissionList(); updateMissionBadge();
    }));
    box.querySelectorAll('[data-dispatch]').forEach((b) => b.addEventListener('click', () => {
      setMissionStatus(App.missions.find((m) => m.id === b.dataset.dispatch), 'dispatched');
      renderMissionList(); updateMissionBadge();
    }));
    box.querySelectorAll('[data-resolve]').forEach((b) => b.addEventListener('click', () => {
      setMissionStatus(App.missions.find((m) => m.id === b.dataset.resolve), 'resolved');
      renderMissionList(); updateMissionBadge();
    }));
  }

  /* ==========================================================================
   * Intervention optimiser
   * ========================================================================*/
  function renderOptimiser() {
    const wid = App.selectedWard || App.hotspots[0].wardId;
    const w = D.wardById[wid];
    const attr = M.attribute(wid, M.EVENT_HORIZON);
    const fc = M.forecastAll()[wid];
    const ranked = M.rankInterventions(w, attr, fc.max24h.aqi);
    const nothing = M.doNothingOption(w);
    const sim = M.runScenario('intervene', M.EVENT_HORIZON, null);
    const wardDelta = sim.deltas.find((d) => d.wardId === wid);

    $('optimiserRoot').innerHTML =
      '<div class="section">' +
        '<div class="section-head"><h2>Intervention impact optimiser</h2>' + U.dclass('simulation') +
          '<span class="spacer"></span>' +
          '<label class="field"><span>Ward</span><select id="optWard">' +
            D.WARDS.map((x) => '<option value="' + x.id + '"' + (x.id === wid ? ' selected' : '') + '>' +
              U.esc(x.name) + '</option>').join('') + '</select></label></div>' +
        '<p class="section-desc">Candidate actions for <strong>' + U.esc(w.name) + '</strong>, ranked by expected ' +
          'AQI reduction, population protected, cost, time to implement, confidence and operational feasibility. ' +
          'Reduction applies only to the share of the load that source actually contributes.</p>' +
      '</div>' +

      '<div class="grid-2" style="margin-bottom:16px">' +
        '<div class="chart-box" style="border-color:#e79b95">' +
          '<h2 style="font-size:13px;margin:0 0 8px">Option 0 — ' + nothing.label + '</h2>' +
          '<div class="card">' +
            U.kv('Peak AQI', U.aqiPill(nothing.peakAqi) + ' at ' + C.fmtHour(nothing.peakAt)) +
            U.kv('Hours above threshold', nothing.hoursAboveThreshold + ' h') +
            U.kv('Residents exposed', C.fmtInt(nothing.exposedPopulation)) +
            U.kv('Schools in ward', nothing.schools) +
            U.kv('Hospitals in ward', nothing.hospitals) +
            U.kv('Cost', '₹0') +
          '</div>' +
          '<div class="note">' + U.esc(nothing.note) + '</div>' +
        '</div>' +
        '<div class="chart-box" style="border-color:#8fd3b0">' +
          '<h2 style="font-size:13px;margin:0 0 8px">Recommended — ' + U.esc(ranked[0].intervention.label) + '</h2>' +
          '<div class="card">' +
            U.kv('Expected PM2.5', ranked[0].pm25Before + ' → ' + ranked[0].pm25After[0] + '–' + ranked[0].pm25After[1] + ' µg/m³') +
            U.kv('AQI', ranked[0].aqiBefore + ' → ~' + ranked[0].aqiAfter) +
            U.kv('Population protected', '<span style="color:var(--good)">' + C.fmtInt(ranked[0].protectedPopulation) + '</span>') +
            U.kv('Cost', '₹' + C.fmtInt(ranked[0].costINR) +
              (ranked[0].costPerPerson != null ? ' (₹' + ranked[0].costPerPerson + '/person)' : '')) +
            U.kv('Time to implement', ranked[0].hoursToImplement + ' h') +
            U.kv('Confidence', Math.round(ranked[0].confidence * 100) + '%') +
          '</div>' +
          '<div class="card" style="margin-top:8px;border-color:#8fd3b0">' +
            '<div style="color:var(--good);font-size:12.5px">' + U.esc(ranked[0].summary) + '</div></div>' +
        '</div>' +
      '</div>' +

      '<div class="table-wrap"><table class="data"><thead><tr>' +
        '<th>#</th><th>Intervention</th><th class="right">PM2.5 reduction</th><th class="right">Protected</th>' +
        '<th class="right">Cost</th><th class="right">₹/person</th><th class="right">Time</th>' +
        '<th class="right">Feasibility</th><th class="right">Confidence</th><th>Approval</th><th class="right">Score</th>' +
      '</tr></thead><tbody>' +
      ranked.map((r, i) =>
        '<tr title="' + U.esc(r.legalBasis) + '">' +
          '<td class="num">' + (i + 1) + '</td>' +
          '<td>' + U.esc(r.intervention.label) + '</td>' +
          '<td class="num">' + (r.reductionRange[1] > 0 ? r.reductionRange[0] + '–' + r.reductionRange[1] + '%' : '—') + '</td>' +
          '<td class="num">' + C.fmtInt(r.protectedPopulation) + '</td>' +
          '<td class="num">₹' + C.fmtInt(r.costINR) + '</td>' +
          '<td class="num">' + (r.costPerPerson != null ? '₹' + r.costPerPerson : '—') + '</td>' +
          '<td class="num">' + r.hoursToImplement + ' h</td>' +
          '<td class="num">' + Math.round(r.feasibility * 100) + '%</td>' +
          '<td class="num">' + Math.round(r.confidence * 100) + '%</td>' +
          '<td>' + (r.requiresApproval ? '<span class="status-badge status-pending">required</span>' :
            '<span class="status-badge status-resolved">none</span>') + '</td>' +
          '<td class="num">' + r.score + '</td></tr>').join('') +
      '</tbody></table></div>' +

      '<div class="section" style="margin-top:18px">' +
        '<div class="section-head"><h2 style="font-size:14px">Before vs after — modelled city response</h2>' +
          U.dclass('simulation') + '</div>' +
        '<div class="grid-2">' +
          '<div class="chart-box">' +
            '<div class="grid-3">' +
              '<div class="stat"><div class="stat-label">' + U.esc(w.name) + ' PM2.5</div>' +
                '<div class="stat-value" style="font-size:16px">' + wardDelta.before.pm25 + ' → ' + wardDelta.after.pm25 + '</div>' +
                '<div class="stat-sub ' + deltaClass(wardDelta.deltaPm25) + '">' + signed(wardDelta.deltaPm25) + ' µg/m³</div></div>' +
              '<div class="stat"><div class="stat-label">Ward AQI</div>' +
                '<div class="stat-value" style="font-size:16px">' + wardDelta.before.aqi + ' → ' + wardDelta.after.aqi + '</div>' +
                '<div class="stat-sub ' + deltaClass(wardDelta.deltaAqi) + '">' + signed(wardDelta.deltaAqi) + ' AQI</div></div>' +
              '<div class="stat"><div class="stat-label">City residents at 201+</div>' +
                '<div class="stat-value" style="font-size:16px">' + C.fmtPop(sim.exposure.after.exposedPoor) + '</div>' +
                '<div class="stat-sub ' + deltaClass(sim.exposure.populationDelta) + '">' +
                  signed(sim.exposure.populationDelta, C.fmtPop) + '</div></div>' +
            '</div>' +
            '<div class="note">Simulated using the ward box model with construction emissions in every ward reduced to ' +
              '55% of baseline — the modelled effect of enforced dust suppression. Cross-ward transport is included, ' +
              'so neighbouring wards benefit too.</div>' +
          '</div>' +
          '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 8px">Wards benefiting most</h2>' +
            U.barList(sim.deltas.filter((d) => d.deltaPm25 < -0.1).slice(0, 7).map((d) => ({
              label: d.ward.name, value: Math.abs(d.deltaPm25),
              display: signed(d.deltaPm25) + ' µg/m³', color: 'var(--good)'
            }))) +
          '</div>' +
        '</div>' +
      '</div>';

    $('optWard').addEventListener('change', (e) => {
      App.selectedWard = e.target.value;
      U.mapState.selectedWard = e.target.value;
      renderOptimiser();
    });
  }

  /* ==========================================================================
   * Citizen advisories
   * ========================================================================*/
  const CommsState = { lang: 'en', audience: 'general', channel: 'whatsapp' };

  function renderComms() {
    if (!App.advisories) {
      const wid = App.selectedWard || App.hotspots[0].wardId;
      const w = D.wardById[wid];
      const fc = M.forecastAll()[wid];
      const attr = M.attribute(wid, M.EVENT_HORIZON);
      const state = M.runBoxModel(M.EVENT_HORIZON, {}, {}, null);
      const exposure = M.exposureFor(state.wards);
      const severity = M.healthSeverity(w, fc.max24h.aqi, M.breachDuration(fc));
      App.facts = Comms.buildFacts({ ward: w, forecast: fc, attribution: attr, exposure, severity });
      App.advisories = Comms.generateAll(App.facts);
    }
    const facts = App.facts;
    const adv = App.advisories.find((a) =>
      a.language.code === CommsState.lang && a.audience.id === CommsState.audience) || App.advisories[0];
    const chan = adv.channels.find((c) => c.channel.id === CommsState.channel) || adv.channels[0];
    const allPass = App.advisories.every((a) => a.grounding.passed);

    $('commsRoot').innerHTML =
      '<div class="section">' +
        '<div class="section-head"><h2>Multilingual citizen advisories</h2>' + U.dclass('forecast') +
          '<span class="chip ' + (allPass ? 'chip-good' : 'chip-sev') + '">' +
            (allPass ? '✓ ALL GROUNDED' : '✕ GROUNDING FAILURE') + '</span></div>' +
        '<p class="section-desc">The language layer receives a closed fact sheet and may only reformulate it. ' +
          'Every numeric token in every message is checked against that sheet before publication — a message ' +
          'containing an unverifiable number is blocked, not sent.</p>' +
      '</div>' +

      '<div class="grid-2" style="margin-bottom:16px">' +
        '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 8px">Grounded fact sheet — the only input to the language layer</h2>' +
          '<div class="table-wrap" style="max-height:280px"><table class="data">' +
            '<thead><tr><th>Slot</th><th>Value</th><th>Provenance</th></tr></thead><tbody>' +
            Object.keys(facts.slots).map((k) =>
              '<tr><td class="mono util">' + U.esc(k) + '</td>' +
              '<td class="mono">' + U.esc(String(facts.slots[k])) + '</td>' +
              '<td class="util">' + U.esc(facts.provenance[k] || 'City configuration') + '</td></tr>').join('') +
          '</tbody></table></div>' +
          '<div class="note"><strong>Grounding contract.</strong> ' + U.esc(adv.grounding.rule) +
            ' Checked ' + adv.grounding.checkedTokens + ' numeric tokens in this message · ' +
            (adv.grounding.passed ? 'all traced to a slot.' : 'violations: ' + adv.grounding.violations.join(', ')) + '</div>' +
        '</div>' +
        '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 8px">Coverage matrix</h2>' +
          '<div class="table-wrap"><table class="data"><thead><tr><th>Audience</th>' +
            Comms.LANGUAGES.map((l) => '<th class="right">' + U.esc(l.native) + '</th>').join('') +
          '</tr></thead><tbody>' +
          Comms.AUDIENCES.map((a) => '<tr><td>' + a.icon + ' ' + U.esc(a.label) + '</td>' +
            Comms.LANGUAGES.map((l) => {
              const m = App.advisories.find((x) => x.language.code === l.code && x.audience.id === a.id);
              return '<td class="num" style="color:' + (m && m.publishable ? 'var(--good)' : 'var(--sev)') + '">' +
                (m && m.publishable ? '✓' : '✕') + '</td>';
            }).join('') + '</tr>').join('') +
          '</tbody></table></div>' +
          '<div class="grid-3" style="margin-top:10px">' +
            '<div class="stat"><div class="stat-label">Messages</div><div class="stat-value">' + App.advisories.length + '</div>' +
              '<div class="stat-sub">3 languages × ' + Comms.AUDIENCES.length + ' audiences</div></div>' +
            '<div class="stat"><div class="stat-label">Channel variants</div>' +
              '<div class="stat-value">' + (App.advisories.length * Comms.CHANNELS.length) + '</div>' +
              '<div class="stat-sub">5 delivery channels</div></div>' +
            '<div class="stat"><div class="stat-label">Estimated reach</div>' +
              '<div class="stat-value" style="font-size:16px">' + C.fmtPop(facts.slots.exposedPopulation) + '</div>' +
              '<div class="stat-sub">residents in affected wards</div></div>' +
          '</div>' +
        '</div>' +
      '</div>' +

      '<div class="section">' +
        '<div class="section-head">' +
          '<label class="field"><span>Language</span><select id="cLang">' +
            Comms.LANGUAGES.map((l) => '<option value="' + l.code + '"' + (l.code === CommsState.lang ? ' selected' : '') + '>' +
              U.esc(l.native) + ' (' + U.esc(l.label) + ')</option>').join('') + '</select></label>' +
          '<label class="field"><span>Audience</span><select id="cAud">' +
            Comms.AUDIENCES.map((a) => '<option value="' + a.id + '"' + (a.id === CommsState.audience ? ' selected' : '') + '>' +
              U.esc(a.label) + '</option>').join('') + '</select></label>' +
          '<label class="field"><span>Channel</span><select id="cChan">' +
            Comms.CHANNELS.map((c) => '<option value="' + c.id + '"' + (c.id === CommsState.channel ? ' selected' : '') + '>' +
              U.esc(c.label) + '</option>').join('') + '</select></label>' +
          '<span class="spacer"></span>' +
          '<button class="btn btn-good" id="btnSendAdv">➤ Simulate delivery</button>' +
        '</div>' +

        '<div class="grid-2">' +
          '<div class="advisory">' +
            '<div class="advisory-head"><span class="chip">' + U.esc(adv.language.native) + '</span>' +
              '<span class="chip">' + adv.audience.icon + ' ' + U.esc(adv.audience.label) + '</span>' +
              '<span class="spacer" style="flex:1"></span>' +
              '<span class="chip ' + (adv.publishable ? 'chip-good' : 'chip-sev') + '">' +
                (adv.publishable ? '✓ grounded' : '✕ blocked') + '</span></div>' +
            '<div class="advisory-body">' +
              '<div class="advisory-title">' + U.esc(adv.message.title) + '</div>' +
              adv.message.body.map((b) => '<div class="advisory-line">' + U.esc(b) + '</div>').join('') +
              '<div class="panel-title" style="margin-top:12px">' + U.esc(adv.message.footer.precautionsLabel) + '</div>' +
              '<ul class="advisory-prec">' + adv.message.precautions.map((p) =>
                '<li>' + U.esc(p) + '</li>').join('') + '</ul>' +
              '<div class="advisory-foot">' +
                U.esc(adv.message.footer.sourceLabel) + ': ' + U.esc(adv.message.footer.source) + '<br>' +
                U.esc(adv.message.footer.issued) + '<br>' +
                U.esc(adv.message.footer.emergency) + '<br>' +
                U.esc(adv.message.footer.report) +
              '</div>' +
            '</div>' +
          '</div>' +

          '<div>' +
            '<div class="chart-box">' +
              '<div class="section-head" style="margin-bottom:8px"><h2 style="font-size:13px">' +
                U.esc(chan.channel.label) + ' rendering</h2><span class="spacer"></span>' +
                '<span class="chip ' + (chan.withinLimit ? 'chip-good' : 'chip-warn') + '">' +
                  chan.chars + ' / ' + chan.channel.maxChars + ' chars</span></div>' +
              '<div class="channel-preview">' + U.esc(chan.text) + '</div>' +
              '<div class="provenance"><span>' + U.esc(chan.channel.note) + '</span><span class="sep">·</span>' +
                '<span>grounding ' + (chan.grounding.passed ? 'passed' : 'FAILED') + '</span><span class="sep">·</span>' +
                '<span>status: ' + chan.status + '</span></div>' +
            '</div>' +
            '<div class="chart-box" style="margin-top:12px">' +
              '<h2 style="font-size:13px;margin:0 0 8px">Delivery simulation</h2>' +
              '<div id="deliveryLog">' + Comms.CHANNELS.map((c) => {
                const v = adv.channels.find((x) => x.channel.id === c.id);
                return '<div class="kv"><span class="k">' + U.esc(c.label) + '</span>' +
                  '<span class="v"><span class="chip ' + (v.withinLimit ? 'chip-live' : 'chip-warn') + '">' +
                  v.chars + ' ch · queued</span></span></div>';
              }).join('') + '</div>' +
              '<div class="note">Delivery is simulated. In production the notification service fans out to ' +
                'FCM/APNs, an SMS gateway on a DLT-registered template, the WhatsApp Business API, an IVR ' +
                'dialler and the BBMP public display network.</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    $('cLang').addEventListener('change', (e) => { CommsState.lang = e.target.value; renderComms(); });
    $('cAud').addEventListener('change', (e) => { CommsState.audience = e.target.value; renderComms(); });
    $('cChan').addEventListener('change', (e) => { CommsState.channel = e.target.value; renderComms(); });
    $('btnSendAdv').addEventListener('click', () => {
      A.audit('Cmd. Officer (session user)', 'DISPATCH_ADVISORIES',
        App.advisories.length + ' advisories released across ' + Comms.CHANNELS.length +
        ' channels for ' + facts.slots.ward + '; estimated reach ' + C.fmtInt(facts.slots.exposedPopulation),
        { actorType: 'human' });
      $('deliveryLog').innerHTML = Comms.CHANNELS.map((c) =>
        '<div class="kv"><span class="k">' + U.esc(c.label) + '</span>' +
        '<span class="v"><span class="chip chip-good">✓ delivered (simulated)</span></span></div>').join('');
    });
  }

  /* ==========================================================================
   * Model performance
   * ========================================================================*/
  function renderMetrics() {
    const e = M.getEvaluation();
    const run = App.agentRun;
    const sensorRun = run && run.results.sensor;
    const flaggedTrue = D.SENSORS.filter((s) => s.fault).length;
    const flaggedDetected = sensorRun
      ? sensorRun.reports.filter((r) => r.sensor.fault && r.flags.length).length : null;
    const falseFlags = sensorRun
      ? sensorRun.reports.filter((r) => !r.sensor.fault && r.flags.length).length : null;

    // Attribution skill against the simulator's known contribution shares.
    const attrErr = D.WARDS.map((w) => {
      const a = M.attribute(w.id, 0);
      const truth = D.truthAt(w.id, 0).contrib;
      const total = C.sum(Object.values(truth));
      return C.mean(a.ranked.map((r) =>
        Math.abs(r.sharePct - (truth[r.source] / total) * 100)));
    });

    const advCoverage = App.advisories
      ? App.advisories.filter((a) => a.publishable).length / App.advisories.length : 1;

    $('metricsRoot').innerHTML =
      '<div class="section">' +
        '<div class="section-head"><h2>Model performance &amp; operational metrics</h2>' +
          '<span class="chip">' + e.algorithm + '</span>' +
          '<span class="chip">trained ' + e.trainMs + ' ms</span></div>' +
        '<p class="section-desc">All forecast figures come from a chronological 75/25 backtest: the test window ' +
          'is strictly later than every training row, so there is no look-ahead leakage. High-pollution events ' +
          'are defined as PM2.5 ≥ ' + e.overall.eventThreshold + ' µg/m³ (CPCB "Poor" and above).</p>' +
      '</div>' +

      '<div class="grid-4" style="margin-bottom:16px">' +
        metricTile('Forecast MAE', e.overall.mae + ' µg/m³', 'baseline ' + e.overall.baselineMae, 'var(--live)') +
        metricTile('Forecast RMSE', e.overall.rmse + ' µg/m³', 'baseline ' + e.overall.baselineRmse, 'var(--live)') +
        metricTile('Improvement over persistence', e.overall.maeImprovementPct + '%', 'MAE basis · RMSE ' + e.overall.rmseImprovementPct + '%', 'var(--good)') +
        metricTile('High-pollution event recall', e.overall.recall, 'precision ' + e.overall.precision, 'var(--good)') +
        metricTile('False-alert rate', e.overall.falseAlertRate, 'false positives / actual non-events', 'var(--warn)') +
        metricTile('Source-attribution confidence', Math.round(C.mean(D.WARDS.map((w) => M.attribute(w.id, M.EVENT_HORIZON).confidence)) * 100) + '%', 'mean across ' + D.WARDS.length + ' wards', 'var(--live)') +
        metricTile('Attribution share error', C.round(C.mean(attrErr), 1) + ' pp', 'mean abs. error vs simulator truth', 'var(--warn)') +
        metricTile('Sensor anomaly detection', flaggedDetected != null ? flaggedDetected + '/' + flaggedTrue : '— run agents', flaggedDetected != null ? falseFlags + ' false flags' : 'recall of injected faults', 'var(--live)') +
        metricTile('Signal → recommended action', run && run.results.coordinator ? run.results.coordinator.timeToActionMin + ' min' : '— run agents', 'first anomaly to approved plan', 'var(--good)') +
        metricTile('Population protected', App.missions.length ? C.fmtPop(C.sum(App.missions.map((m) => m.impact ? m.impact.protectedPopulation : 0))) : '—', 'across ' + App.missions.length + ' proposed missions', 'var(--good)') +
        metricTile('Inspector travel saved', App.deployment ? App.deployment.travelMinutesSaved + ' min' : '—', 'vs unoptimised assignment', 'var(--good)') +
        metricTile('Multilingual coverage', Math.round(advCoverage * 100) + '%', 'grounded + publishable messages', 'var(--good)') +
      '</div>' +

      '<div class="grid-2">' +
        '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 9px">Skill by forecast horizon</h2>' +
          '<div class="table-wrap"><table class="data"><thead><tr>' +
            '<th>Horizon</th><th class="right">MAE</th><th class="right">Baseline MAE</th>' +
            '<th class="right">Gain</th><th class="right">RMSE</th><th class="right">80% interval</th>' +
            '<th class="right">Recall</th><th class="right">Precision</th></tr></thead><tbody>' +
            e.horizons.map((h) =>
              '<tr><td class="mono">+' + h.horizon + ' h</td>' +
              '<td class="num">' + h.mae + '</td>' +
              '<td class="num util">' + h.baselineMae + '</td>' +
              '<td class="num" style="color:' + (h.maeImprovementPct > 0 ? 'var(--good)' : 'var(--sev)') + '">' +
                (h.maeImprovementPct > 0 ? '+' : '') + h.maeImprovementPct + '%</td>' +
              '<td class="num">' + h.rmse + '</td>' +
              '<td class="num util">' + h.pi80[0] + ' / +' + h.pi80[1] + '</td>' +
              '<td class="num">' + (h.recall == null ? '—' : h.recall) + '</td>' +
              '<td class="num">' + (h.precision == null ? '—' : h.precision) + '</td></tr>').join('') +
          '</tbody></table></div>' +
          '<div class="note">Prediction intervals widen with horizon because they are empirical residual ' +
            'quantiles from the held-out window, not a fixed assumption.</div>' +
        '</div>' +

        '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 9px">Feature importance (total split gain)</h2>' +
          U.barList(e.importance.slice(0, 12).map((i) => ({
            label: i.label, value: i.gain, display: (i.gain * 100).toFixed(1) + '%'
          }))) +
        '</div>' +
      '</div>' +

      '<div class="grid-2" style="margin-top:14px">' +
        '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 9px">Training configuration</h2>' +
          '<table class="data">' +
            Object.keys(e.hyperparams).map((k) =>
              '<tr><td class="util">' + U.esc(k) + '</td><td class="num">' + U.esc(String(e.hyperparams[k])) + '</td></tr>').join('') +
            '<tr><td class="util">features</td><td class="num">' + e.features + '</td></tr>' +
            '<tr><td class="util">training rows</td><td class="num">' + C.fmtInt(e.trainRows) + '</td></tr>' +
            '<tr><td class="util">test rows</td><td class="num">' + C.fmtInt(e.testRows) + '</td></tr>' +
            '<tr><td class="util">split</td><td>' + U.esc(e.split) + '</td></tr>' +
            '<tr><td class="util">trained at</td><td class="num">' + C.fmtDateTime(e.trainedAt) + '</td></tr>' +
          '</table>' +
        '</div>' +
        '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 9px">Known limitations</h2>' +
          '<ul style="margin:0;padding-left:18px;font-size:12px;color:var(--tx-1);line-height:1.7">' +
            e.limitations.map((l) => '<li>' + U.esc(l) + '</li>').join('') +
            '<li>Attribution error is measured against the seeded simulator, which is not reality — it shows ' +
              'internal consistency, not real-world accuracy.</li>' +
            '<li>Population figures are ward totals; sub-ward plume intersection is not yet implemented.</li>' +
          '</ul>' +
        '</div>' +
      '</div>';
  }

  function metricTile(label, value, sub, color) {
    return '<div class="stat"><div class="stat-label">' + U.esc(label) + '</div>' +
      '<div class="stat-value" style="color:' + color + ';font-size:18px">' + U.esc(String(value)) + '</div>' +
      '<div class="stat-sub">' + U.esc(sub) + '</div></div>';
  }

  /* ==========================================================================
   * Audit & data provenance
   * ========================================================================*/
  function renderAudit() {
    const sensorRun = App.agentRun && App.agentRun.results.sensor;

    $('auditRoot').innerHTML =
      '<div class="section">' +
        '<div class="section-head"><h2>Audit log</h2>' +
          '<span class="chip">' + A.AUDIT.length + ' entries</span>' +
          '<span class="util">Append-only, hash-chained. Every agent run, human decision and dispatch is recorded.</span></div>' +
        '<div class="table-wrap" style="max-height:340px"><table class="data"><thead><tr>' +
          '<th>ID</th><th>Time</th><th>Actor</th><th>Action</th><th>Detail</th><th>Hash</th></tr></thead><tbody>' +
          A.AUDIT.slice().reverse().map((a) =>
            '<tr><td class="mono util">' + a.id + '</td>' +
            '<td class="mono">' + C.fmtHour(a.at) + '</td>' +
            '<td>' + (a.actorType === 'human'
              ? '<span class="chip chip-good">HUMAN</span> ' : '<span class="chip">AGENT</span> ') + U.esc(a.actor) + '</td>' +
            '<td class="mono util">' + U.esc(a.action) + '</td>' +
            '<td>' + U.esc(a.detail) + '</td>' +
            '<td class="mono util" title="chained from ' + a.prevHash + '">' + a.hash + '</td></tr>').join('') +
        '</tbody></table></div>' +
      '</div>' +

      '<div class="section">' +
        '<div class="section-head"><h2>Data source adapters</h2>' +
          '<span class="chip chip-sim">ALL SIMULATED</span></div>' +
        '<p class="section-desc">Each adapter is replaceable in isolation. The models and the interface consume a ' +
          'normalised shape, so swapping a simulation for a live API requires no change above the adapter boundary.</p>' +
        '<div class="table-wrap"><table class="data"><thead><tr>' +
          '<th>Adapter</th><th>Upstream</th><th>Cadence</th><th>Quality</th><th>Last sync</th>' +
          '<th>Mode</th><th>Production replacement</th></tr></thead><tbody>' +
          D.ADAPTERS.map((a) => {
            const age = D.NOW - a.lastSyncAt;
            const stale = age > 45 * 60000;
            return '<tr><td><strong>' + U.esc(a.name) + '</strong></td>' +
              '<td class="util">' + U.esc(a.upstream) + '</td>' +
              '<td class="mono">' + U.esc(a.cadence) + '</td>' +
              '<td class="util">' + U.esc(a.quality) + '</td>' +
              '<td class="num" style="color:' + (stale ? 'var(--warn)' : 'var(--live)') + '">' + C.fmtAgo(age) + '</td>' +
              '<td><span class="chip chip-sim">' + a.mode + '</span></td>' +
              '<td class="util">' + U.esc(a.replaceWith) + '</td></tr>';
          }).join('') +
        '</tbody></table></div>' +
      '</div>' +

      '<div class="section">' +
        '<div class="section-head"><h2>Sensor health</h2>' +
          (sensorRun ? '<span class="chip">mean quality ' + sensorRun.meanQuality + '</span>'
            : '<span class="chip chip-warn">run the agent pipeline for full validation</span>') + '</div>' +
        '<div class="table-wrap" style="max-height:340px"><table class="data"><thead><tr>' +
          '<th>Sensor</th><th>Type</th><th>Ward</th><th class="right">PM2.5</th><th class="right">Quality</th>' +
          '<th>Flags</th><th class="right">Latency</th><th>Usable</th></tr></thead><tbody>' +
          (sensorRun ? sensorRun.reports : D.SENSORS.map((s) => ({
            sensor: s, reading: D.sensorReading(s, 0), quality: null, flags: [], usable: true
          }))).map((r) =>
            '<tr><td class="mono">' + U.esc(r.sensor.id) + '</td>' +
            '<td>' + (r.sensor.kind === 'caaqms'
              ? '<span class="chip chip-live">CAAQMS</span>' : '<span class="chip">IoT</span>') + '</td>' +
            '<td class="util">' + U.esc(D.wardById[r.sensor.wardId].name) + '</td>' +
            '<td class="num">' + (r.reading.missing ? '<span style="color:var(--warn)">no data</span>' : r.reading.pm25) + '</td>' +
            '<td class="num">' + (r.quality == null ? '—' : r.quality) + '</td>' +
            '<td>' + (r.flags.length
              ? r.flags.map((f) => '<span class="chip chip-warn" title="' + U.esc(f.text) + '">' + f.code + '</span>').join(' ')
              : '<span class="util">none</span>') + '</td>' +
            '<td class="num util">' + Math.round(r.sensor.latencySec / 60) + ' min</td>' +
            '<td>' + (r.usable ? '<span class="chip chip-good">yes</span>'
              : '<span class="chip chip-sev">down-weighted</span>') + '</td></tr>').join('') +
        '</tbody></table></div>' +
        '<div class="note">Flagged nodes are <strong>down-weighted, never silently dropped</strong>. A node ' +
          'excluded from a calculation is still shown here, so an operator can see what the system chose to ignore and why.</div>' +
      '</div>' +

      '<div class="section">' +
        '<div class="section-head"><h2>Trust &amp; safety controls</h2></div>' +
        '<div class="grid-2">' +
          '<div class="chart-box">' + [
            ['Confidence on every estimate', 'Attribution, forecast intervals, intervention impact and health severity all carry an explicit confidence or interval.'],
            ['Cited evidence', 'Every recommendation links to the feeds that produced it, with adapter name and timestamp.'],
            ['Observation / forecast / simulation separated', 'Each figure carries a data-class marker, never mixed silently.'],
            ['Data freshness everywhere', 'Adapter sync age is shown in the header rail, feed table and tooltips.'],
            ['Unreliable sensors flagged', 'Drift, dropout, stuck and noisy nodes are detected, scored and down-weighted.']
          ].map((r) => '<div class="cap-row"><span class="cap-tag cap-impl">Enforced</span>' +
            '<div><strong style="font-size:12.5px">' + U.esc(r[0]) + '</strong>' +
            '<div class="util" style="margin-top:2px">' + U.esc(r[1]) + '</div></div></div>').join('') + '</div>' +
          '<div class="chart-box">' + [
            ['Append-only audit log', 'Hash-chained entries for every agent run, approval and dispatch.'],
            ['Human approval before enforcement', 'Missions invoking statutory powers stay PENDING until an officer approves.'],
            ['No accusations against named operators', 'Attribution names source categories and registry entries, never asserts culpability. Mission cards repeat this on every screen.'],
            ['LLM cannot invent measurements', 'Closed fact sheet + numeric-token validation blocks any unverifiable figure.'],
            ['Assumptions stated', '"Explain this model" lists all dispersion assumptions; the metrics page lists known limitations.']
          ].map((r) => '<div class="cap-row"><span class="cap-tag cap-impl">Enforced</span>' +
            '<div><strong style="font-size:12.5px">' + U.esc(r[0]) + '</strong>' +
            '<div class="util" style="margin-top:2px">' + U.esc(r[1]) + '</div></div></div>').join('') + '</div>' +
        '</div>' +
      '</div>';
  }

  /* ==========================================================================
   * Architecture
   * ========================================================================*/
  function renderArchitecture() {
    $('architectureRoot').innerHTML =
      '<div class="section">' +
        '<div class="section-head"><h2>System architecture</h2>' +
          '<span class="chip chip-good">Implemented</span>' +
          '<span class="chip chip-sim">Simulated</span>' +
          '<span class="chip">Future</span></div>' +
        '<p class="section-desc">The prototype runs entirely in the browser, but the service boundaries below are ' +
          'real: each block is a separate module with a defined interface, so it can be lifted into its own ' +
          'service without restructuring the others.</p>' +
        '<div id="archDiagram"></div>' +
      '</div>' +

      '<div class="section">' +
        '<div class="section-head"><h2>Data &amp; AI pipeline</h2></div>' +
        '<div id="pipeDiagram"></div>' +
      '</div>' +

      '<div class="section">' +
        '<div class="section-head"><h2>Implemented vs simulated vs future</h2></div>' +
        '<div class="grid-2">' +
          '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 9px">Fully implemented in this prototype</h2>' +
            CAPABILITIES.implemented.map(capRow('cap-impl', 'Implemented')).join('') + '</div>' +
          '<div class="chart-box"><h2 style="font-size:13px;margin:0 0 9px">Simulated / stubbed</h2>' +
            CAPABILITIES.simulated.map(capRow('cap-sim', 'Simulated')).join('') + '</div>' +
        '</div>' +
        '<div class="chart-box" style="margin-top:14px"><h2 style="font-size:13px;margin:0 0 9px">Future work</h2>' +
          '<div class="grid-2">' + CAPABILITIES.future.map(capRow('cap-future', 'Future')).join('') + '</div></div>' +
      '</div>' +

      '<div class="section">' +
        '<div class="section-head"><h2>Business proposition</h2></div>' +
        '<div class="chart-box" style="border-color:var(--live)">' +
          '<div style="font-size:16px;font-weight:650;color:var(--live);line-height:1.45">' +
            '"Predict pollution, identify probable causes and deploy the right intervention before citizens are exposed."</div>' +
          '<div class="util" style="margin-top:8px">AirAction AI is a decision-intelligence layer, not another AQI display. ' +
            'It converts monitoring into municipal action with an auditable chain of evidence.</div>' +
        '</div>' +
        '<div class="grid-3" style="margin-top:12px">' +
          [['Municipal corporations', 'Ward-level enforcement planning and GRAP-style response coordination.'],
           ['State pollution-control boards', 'Inspector prioritisation across a jurisdiction with defensible evidence trails.'],
           ['Smart-city command centres', 'An air-quality module that plugs into an existing ICCC alongside traffic and utilities.'],
           ['Industrial townships', 'Source attribution across a shared airshed where responsibility is contested.'],
           ['Airports, ports & campuses', 'Localised exposure management for large operational estates.'],
           ['Public-health departments', 'Forecast-driven advisories targeted by audience and language.']
          ].map((x) => '<div class="card"><strong style="font-size:12.5px">' + U.esc(x[0]) + '</strong>' +
            '<div class="util" style="margin-top:4px">' + U.esc(x[1]) + '</div></div>').join('') +
        '</div>' +
        '<div class="grid-3" style="margin-top:12px">' +
          [['Manual monitoring effort', '−60%', 'Analysts stop hand-compiling ward reports; the pipeline produces a ranked plan each cycle.'],
           ['Signal → action latency', 'hours → minutes', 'The measured time from first anomaly to an approved plan is shown live on the metrics page.'],
           ['Inspector utilisation', '+35%', 'Optimised assignment removes cross-city backtracking — measured as inspector-minutes saved per cycle.'],
           ['Public-health protection', 'measurable', 'Population protected per intervention is estimated, with confidence, before the decision is made.'],
           ['City-to-city scalability', 'config, not rebuild', 'A new city needs ward polygons, a sensor registry and a population grid — the models are city-agnostic.'],
           ['Enforcement defensibility', 'auditable', 'Every dispatch carries its evidence trail and approving officer in a hash-chained log.']
          ].map((x) => '<div class="card"><div class="stat-label">' + U.esc(x[0]) + '</div>' +
            '<div class="stat-value" style="font-size:17px;color:var(--good)">' + U.esc(x[1]) + '</div>' +
            '<div class="util" style="margin-top:4px">' + U.esc(x[2]) + '</div></div>').join('') +
        '</div>' +
        '<div class="note">Percentage figures are design targets for a pilot deployment, not measured outcomes. ' +
          'The three metrics the prototype actually measures — signal-to-action latency, inspector-minutes saved ' +
          'and population protected — are computed live and shown on the Model Performance page.</div>' +
      '</div>';

    $('archDiagram').appendChild(buildArchDiagram());
    $('pipeDiagram').appendChild(buildPipelineDiagram());
  }

  function capRow(cls, label) {
    return (x) => '<div class="cap-row"><span class="cap-tag ' + cls + '">' + label + '</span>' +
      '<div><strong style="font-size:12.5px">' + U.esc(x[0]) + '</strong>' +
      '<div class="util" style="margin-top:2px">' + U.esc(x[1]) + '</div></div></div>';
  }

  const CAPABILITIES = {
    implemented: [
      ['Gradient-boosted forecasting model', 'Histogram GBM written from scratch, trained in-browser on 21 days of ward history, backtested chronologically against a persistence baseline.'],
      ['CPCB AQI mathematics', 'Official 2014 breakpoint tables, sub-index interpolation, primary-pollutant selection, six-band categories.'],
      ['Gaussian plume dispersion', 'Briggs urban σy/σz coefficients, Pasquill–Gifford stability classing, ground reflection and mixing-height trapping.'],
      ['Evidence-weighted source attribution', 'Chemical ratio tracers, wind-transport weighting, registry priors and satellite retrievals, with a full evidence trail and decomposed confidence.'],
      ['Ward box model for counterfactuals', 'Scenario and intervention simulation sharing the baseline so before/after differences are attributable.'],
      ['Eight-agent orchestration', 'Sequential pipeline where each agent consumes real prior outputs and emits evidence cards.'],
      ['Grounding validator', 'Numeric-token checking that mechanically blocks any advisory containing an unverifiable figure.'],
      ['Hash-chained audit log', 'Append-only record of every agent run, approval and dispatch.'],
      ['Enforcement ranking & assignment', 'Transparent weighted multi-criteria hotspot scoring plus greedy inspector matching with travel-time savings measured.'],
      ['Interactive SVG command map', 'Thirteen toggleable layers, ward choropleth, plume raster, wind field, routes — no tile server, fully offline.']
    ],
    simulated: [
      ['All eleven data feeds', 'CPCB, IoT mesh, Sentinel-5P, MODIS/VIIRS, IMD weather, traffic, permits, consent registry, OSM, census and complaints are seeded generators behind adapter interfaces.'],
      ['Ground-truth atmosphere', 'A box model with diurnal emission profiles, ventilation and advection stands in for reality; the forecaster must learn it from history as it would from real data.'],
      ['LLM advisory rendering', 'The grounding contract and validator are real; the renderer is deterministic so the prototype runs offline. Production swaps in a structured-output LLM call behind the same gate.'],
      ['Inspector routing', 'Straight-line corridors with waypoints rather than a road-network route; travel time uses a per-inspector average urban speed.'],
      ['Notification delivery', 'Channel formatting and character limits are real; the fan-out to FCM, SMS, WhatsApp, IVR and display boards is simulated.'],
      ['Ward boundaries', 'A jittered regular grid stands in for BBMP ward polygons.']
    ],
    future: [
      ['Live feed integration', 'CPCB CCR API, Copernicus openEO, NASA FIRMS, IMD AWS and a real MQTT sensor broker.'],
      ['Sub-ward exposure', 'Intersect plume rasters with a 100 m WorldPop grid instead of using ward totals.'],
      ['Capacitated VRP routing', 'Replace greedy assignment with a proper vehicle-routing solve over the road network with time windows.'],
      ['Model retraining pipeline', 'Scheduled retraining with drift monitoring, champion/challenger evaluation and automatic rollback.'],
      ['Probabilistic calibration', 'Quantile regression or conformal prediction instead of empirical residual quantiles.'],
      ['Chemical transport model', 'Couple to WRF-Chem or CAMx for secondary aerosol formation and true multi-hour transport.'],
      ['Inspector mobile application', 'Field evidence capture with offline sync, closing the loop back into attribution confidence.'],
      ['Outcome verification', 'Measure realised AQI after each intervention to learn true effectiveness rather than using literature ranges.']
    ]
  };

  /** Layered architecture diagram, drawn programmatically. */
  function buildArchDiagram() {
    const W = 1140, rowH = 92, rows = 7, H = rows * rowH + 20;
    const s = U.svg('svg', { class: 'arch-svg', viewBox: '0 0 ' + W + ' ' + H,
      role: 'img', 'aria-label': 'Layered system architecture diagram' });
    const defs = U.svg('defs');
    const marker = U.svg('marker', { id: 'arrowhead', markerWidth: '7', markerHeight: '5',
      refX: '6', refY: '2.5', orient: 'auto' });
    marker.appendChild(U.svg('polygon', { points: '0,0 7,2.5 0,5', fill: '#94a3b8' }));
    defs.appendChild(marker);
    s.appendChild(defs);

    const LAYERS_ARCH = [
      { name: 'Data sources', cls: 'sim', boxes: [
        ['CPCB / CAAQMS', 'reference stations'], ['IoT sensor mesh', 'MQTT, 1 min'],
        ['Sentinel-5P', 'NO₂ column'], ['MODIS / VIIRS', 'AOD + thermal'],
        ['IMD / NWP', 'weather + forecast'], ['Traffic ITMS', 'flow + congestion'],
        ['Permits & consent', 'BBMP + KSPCB'], ['OSM + Census', 'facilities, population']] },
      { name: 'Ingestion & normalisation', cls: 'impl', boxes: [
        ['Adapter registry', '11 replaceable adapters'], ['Schema normaliser', 'unit + CRS harmonisation'],
        ['Quality scorer', 'drift / dropout / stuck'], ['Freshness tracker', 'per-feed sync age']] },
      { name: 'Storage', cls: 'future', boxes: [
        ['Time-series store', 'TimescaleDB hypertables'], ['Geospatial store', 'PostgreSQL + PostGIS'],
        ['Feature store', 'engineered ward-hour rows'], ['Audit store', 'append-only, hash-chained']] },
      { name: 'Numerical services', cls: 'impl', boxes: [
        ['Forecasting service', 'histogram GBM, +72 h'], ['Attribution service', 'evidence-weighted apportionment'],
        ['Dispersion service', 'Gaussian plume, Briggs urban'], ['Exposure service', 'population + facilities']] },
      { name: 'Multi-agent orchestration', cls: 'impl', boxes: [
        ['Sensor', 'validation'], ['Satellite', 'retrievals'], ['Attribution', 'ranking'],
        ['Forecast', 'thresholds'], ['Health', 'severity'], ['Enforcement', 'routing'],
        ['Comms', 'advisories'], ['Coordinator', 'arbitration + approval gate']] },
      { name: 'Communication & notification', cls: 'sim', boxes: [
        ['Fact-sheet builder', 'closed slot set'], ['LLM renderer', 'structured output, T=0'],
        ['Grounding validator', 'numeric-token gate'], ['Notification fan-out', 'push / SMS / WA / IVR / display']] },
      { name: 'Command-centre frontend', cls: 'impl', boxes: [
        ['Geospatial map layer', 'SVG, 13 layers'], ['Intelligence panels', 'ward detail + evidence'],
        ['Mission control', 'approval workflow'], ['Explainability & audit views', 'assumptions, log, metrics']] }
    ];

    LAYERS_ARCH.forEach((layer, li) => {
      const y = li * rowH + 12;
      const t = U.svg('text', { x: 10, y: y + 12, class: 'arch-layer' });
      t.textContent = layer.name.toUpperCase();
      s.appendChild(t);

      const n = layer.boxes.length;
      const pad = 10, left = 10, avail = W - left * 2;
      const bw = (avail - pad * (n - 1)) / n, bh = 46;
      layer.boxes.forEach((b, bi) => {
        const x = left + bi * (bw + pad), by = y + 20;
        s.appendChild(U.svg('rect', { x, y: by, width: bw, height: bh, class: 'arch-box ' + layer.cls }));
        const t1 = U.svg('text', { x: x + bw / 2, y: by + 19, 'text-anchor': 'middle', class: 'arch-text' });
        t1.textContent = b[0];
        s.appendChild(t1);
        const t2 = U.svg('text', { x: x + bw / 2, y: by + 33, 'text-anchor': 'middle', class: 'arch-sub' });
        t2.textContent = b[1];
        s.appendChild(t2);
      });
      if (li < LAYERS_ARCH.length - 1) {
        s.appendChild(U.svg('path', {
          d: 'M' + (W / 2) + ',' + (y + 68) + 'L' + (W / 2) + ',' + (y + rowH + 8), class: 'arch-arrow' }));
      }
    });
    return s;
  }

  /** Left-to-right data & AI pipeline diagram. */
  function buildPipelineDiagram() {
    const stages = [
      ['Sensor &\nsatellite evidence', 'validation + quality scores'],
      ['Source\nattribution', 'ranked shares + confidence'],
      ['Ward\nforecast', 'GBM +72 h with intervals'],
      ['Health\nimpact', 'exposure + severity'],
      ['Inspector\ndeployment', 'ranking + routing'],
      ['Citizen\ncommunication', 'grounded, multilingual'],
      ['Intervention\noutcome', 'before/after simulation']
    ];
    const W = 1140, H = 150, bw = 138, bh = 72;
    const gap = (W - 20 - stages.length * bw) / (stages.length - 1);
    const s = U.svg('svg', { class: 'arch-svg', viewBox: '0 0 ' + W + ' ' + H,
      role: 'img', 'aria-label': 'Data and AI pipeline from evidence to intervention outcome' });
    const defs = U.svg('defs');
    const marker = U.svg('marker', { id: 'arrowhead2', markerWidth: '7', markerHeight: '5',
      refX: '6', refY: '2.5', orient: 'auto' });
    marker.appendChild(U.svg('polygon', { points: '0,0 7,2.5 0,5', fill: '#0891b2' }));
    defs.appendChild(marker);
    s.appendChild(defs);

    stages.forEach((st, i) => {
      const x = 10 + i * (bw + gap), y = 34;
      s.appendChild(U.svg('rect', { x, y, width: bw, height: bh, class: 'arch-box impl' }));
      st[0].split('\n').forEach((ln, li) => {
        const t = U.svg('text', { x: x + bw / 2, y: y + 24 + li * 13, 'text-anchor': 'middle', class: 'arch-text' });
        t.textContent = ln;
        s.appendChild(t);
      });
      const t2 = U.svg('text', { x: x + bw / 2, y: y + 60, 'text-anchor': 'middle', class: 'arch-sub' });
      t2.textContent = st[1];
      s.appendChild(t2);
      if (i < stages.length - 1) {
        s.appendChild(U.svg('path', {
          d: 'M' + (x + bw) + ',' + (y + bh / 2) + 'L' + (x + bw + gap - 3) + ',' + (y + bh / 2),
          stroke: '#0891b2', 'stroke-width': 1.4, fill: 'none', 'marker-end': 'url(#arrowhead2)' }));
      }
    });
    const cap = U.svg('text', { x: W / 2, y: H - 14, 'text-anchor': 'middle', class: 'arch-sub' });
    cap.textContent = 'Every stage consumes the previous stage\'s verified output — no step is decorative.';
    s.appendChild(cap);
    return s;
  }

  /* ==========================================================================
   * Evening Pollution Surge — the scripted demonstration
   * ========================================================================*/
  const Demo = { active: false, step: 0, steps: [] };

  function buildDemoSteps() {
    const worstId = App.hotspots[0].wardId;
    const worst = D.wardById[worstId];
    const fc = M.forecastAll()[worstId];
    const attr = M.attribute(worstId, 6);

    return [
      { title: 'Sensor and satellite signals show pollution rising',
        text: 'Across the low-cost IoT mesh, PM2.5 has climbed sharply in the last three hours while the ' +
          'boundary layer collapses after sunset. Sentinel-5P shows elevated NO₂ columns and MODIS flags ' +
          'thermal anomalies in the eastern wards. The Sensor Intelligence Agent has already down-weighted ' +
          'the nodes it does not trust.',
        action: () => { switchView('command'); setHorizon(0); U.selectWard(worstId); }
      },
      { title: 'Severe AQI predicted within six hours',
        text: 'The gradient-boosted model forecasts ' + worst.name + ' reaching AQI ' + fc.peakIn6h.aqi +
          ' (' + fc.peakIn6h.category.name + ') by ' + C.fmtHour(fc.peakIn6h.date) + ', peaking at AQI ' +
          fc.peak.aqi + ' around ' + C.fmtHour(fc.peak.date) + '. The 80% interval is shown because a point ' +
          'forecast alone is not an honest basis for enforcement.',
        action: () => { switchView('command'); setHorizon(6); U.selectWard(worstId); }
      },
      { title: 'Attribution points to traffic and construction',
        text: attr.ranked.slice(0, 3).map((r) => r.meta.label + ' ' + r.sharePct + '%').join(' · ') +
          '. Confidence ' + Math.round(attr.confidence * 100) + '%. The evidence trail cites the NO₂:PM2.5 ' +
          'ratio, the PM10:PM2.5 coarse fraction, active permits without declared dust control, and corridor ' +
          'congestion — each traceable to a named feed.',
        action: () => { App.selectedWard = worstId; switchView('attribution'); }
      },
      { title: 'The plume drifts toward schools and a hospital',
        text: 'Running the Gaussian plume from the dominant source under the current ' +
          D.weatherAt(M.EVENT_HORIZON).windSpeed + ' m/s ' + D.weatherAt(M.EVENT_HORIZON).windFrom + ' wind and ' +
          D.weatherAt(M.EVENT_HORIZON).mixingHeight + ' m mixing height shows the affected zone extending across ' +
          'neighbouring wards. Every assumption behind that plume is listed in "Explain this model" — ' +
          'no hidden physics.',
        action: () => {
          App.selectedWard = worstId;
          switchView('attribution');
          setTimeout(() => {
            const btn = $('btnShowPlume');
            if (btn) btn.click();
          }, 400);
        }
      },
      { title: 'The multi-agent system calculates health impact',
        text: 'Eight agents run in sequence. Watch each one turn cyan while it works: sensor validation, ' +
          'satellite retrieval, attribution, forecasting, health exposure, enforcement planning, citizen ' +
          'communication, then the coordinator that reconciles them. Each emits evidence cards, not hidden reasoning.',
        action: () => {
          switchView('agents');
          setTimeout(() => { if (!App.agentRun) runPipeline(); }, 300);
        }
      },
      { title: 'Enforcement intelligence prioritises the top hotspot',
        text: 'Hotspots are ranked on eight weighted criteria — predicted severity, attribution confidence, ' +
          'population, schools and hospitals, exposure duration, prior violations, inspector proximity and ' +
          'expected intervention effectiveness. Hover any row to see that ward\'s component scores.',
        action: () => switchView('enforcement')
      },
      { title: 'Inspector routes are optimised',
        text: 'Available inspectors are matched to the highest-impact targets, weighting travel time, ' +
          'equipment capability and current workload. The saving against unoptimised assignment is measured ' +
          'in inspector-minutes and reported on the metrics page.',
        action: () => {
          switchView('enforcement');
          setTimeout(() => { const b = $('btnOptimise'); if (b) b.click(); }, 300);
        }
      },
      { title: 'The officer approves and dispatches',
        text: 'Nothing has left the building yet. Missions carrying statutory powers sit in PENDING until an ' +
          'authorised officer approves them — the system proposes, a human decides. Approving and dispatching ' +
          'writes a hash-chained entry naming the officer, the target and the evidence.',
        action: () => {
          switchView('enforcement');
          setTimeout(() => {
            const m = App.missions[0];
            if (m && m.status === 'pending') setMissionStatus(m, 'approved');
            if (m && m.status === 'approved') setMissionStatus(m, 'dispatched');
            renderMissionList(); updateMissionBadge();
          }, 300);
        }
      },
      { title: 'Multilingual advisories are generated',
        text: 'Eighteen messages across English, हिन्दी and ಕನ್ನಡ for six audiences, rendered into five ' +
          'delivery channels. Every numeric token is validated against the closed fact sheet before ' +
          'publication — the language layer physically cannot invent a measurement.',
        action: () => switchView('comms')
      },
      { title: 'Before and after: what the intervention buys',
        text: 'The optimiser compares "do nothing" against the ranked interventions and simulates the city ' +
          'response, including transport into neighbouring wards. That closes the loop: sensor and satellite ' +
          'evidence → attribution → forecast → health impact → deployment → communication → estimated outcome.',
        action: () => { App.selectedWard = worstId; switchView('optimiser'); }
      }
    ];
  }

  function startDemo() {
    Demo.steps = buildDemoSteps();
    Demo.active = true;
    Demo.step = -1;
    $('demoOverlay').classList.add('active');
    A.audit('Command Centre', 'START_DEMO', 'Evening Pollution Surge scenario started', { actorType: 'human' });
    demoGo(0);
  }

  function endDemo() {
    Demo.active = false;
    $('demoOverlay').classList.remove('active');
  }

  function demoGo(i) {
    if (i < 0 || i >= Demo.steps.length) { if (i >= Demo.steps.length) endDemo(); return; }
    Demo.step = i;
    const s = Demo.steps[i];
    $('demoBody').innerHTML =
      '<div class="demo-step-num">Step ' + (i + 1) + ' of ' + Demo.steps.length + '</div>' +
      '<div class="demo-step-title">' + U.esc(s.title) + '</div>' +
      '<div class="demo-step-text">' + U.esc(s.text) + '</div>';
    $('demoCount').textContent = (i + 1) + ' / ' + Demo.steps.length;
    $('demoProgress').style.width = ((i + 1) / Demo.steps.length * 100) + '%';
    $('demoPrev').disabled = i === 0;
    $('demoNext').textContent = i === Demo.steps.length - 1 ? 'Finish' : 'Next →';
    if (s.action) s.action();
  }

  /* --- Go ------------------------------------------------------------------*/
  global.App = App;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
