/* ============================================================================
 * AirAction AI — headless self-test
 * Loads the numerical layers outside the browser and asserts that the models
 * actually work: AQI maths, forecast skill, attribution, dispersion, agents
 * and the advisory grounding gate.
 *
 *   node selftest.js
 * ==========================================================================*/
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = { console, performance, Math, Date, JSON, setTimeout, clearTimeout };
sandbox.window = sandbox;
sandbox.global = sandbox;
vm.createContext(sandbox);

['core', 'data', 'models', 'comms', 'agents'].forEach((f) => {
  const src = fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8');
  vm.runInContext(src, sandbox, { filename: f + '.js' });
});

const { Core: C, Data: D, Models: M, Comms, Agents: A } = sandbox;

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ok   ' + name + (detail ? '  — ' + detail : '')); }
  else { fail++; console.log('  FAIL ' + name + (detail ? '  — ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }

/* --- 1. CPCB AQI mathematics --------------------------------------------- */
section('CPCB AQI');
check('PM2.5 30 µg/m³ -> AQI 50 (Good ceiling)', C.computeAQI({ pm25: 30 }).aqi === 50);
check('PM2.5 60 µg/m³ -> AQI 100 (Satisfactory ceiling)', C.computeAQI({ pm25: 60 }).aqi === 100);
check('PM2.5 90 µg/m³ -> AQI 200 (Moderate ceiling)', C.computeAQI({ pm25: 90 }).aqi === 200);
check('PM2.5 120 µg/m³ -> AQI 300 (Poor ceiling)', C.computeAQI({ pm25: 120 }).aqi === 300);
const mixed = C.computeAQI({ pm25: 40, pm10: 300, no2: 20 });
check('Primary pollutant is the max sub-index', mixed.primary === 'pm10', 'got ' + mixed.primary + ' at AQI ' + mixed.aqi);
check('Category bands are monotonic', C.aqiCategory(45).name === 'Good' &&
  C.aqiCategory(250).name === 'Poor' && C.aqiCategory(450).name === 'Severe');

/* --- 2. Data integrity ---------------------------------------------------- */
section('Seeded data');
check('16 wards built', D.WARDS.length === 16);
check('Every ward has 2+ neighbours', D.WARDS.every((w) => w.neighbours.length >= 2));
check('Sensors span both tiers', D.SENSORS.some((s) => s.kind === 'caaqms') && D.SENSORS.some((s) => s.kind === 'iot'),
  D.SENSORS.length + ' sensors');
check('Faults injected for the sensor agent to find', D.SENSORS.filter((s) => s.fault).length >= 3,
  D.SENSORS.filter((s) => s.fault).length + ' faulty nodes');
check('Weather covers history + 72 h future', D.WEATHER.length === D.HOURS_HISTORY + D.HOURS_FUTURE + 1);
check('Ground truth is finite and in range', D.WARDS.every((w) => {
  const t = D.truthAt(w.id, 0);
  return isFinite(t.pm25) && t.pm25 > 0 && t.pm25 < 500;
}));
check('Evening surge peaks within the next 6 hours', (() => {
  const now = C.mean(D.WARDS.map((w) => D.truthAt(w.id, 0).pm25));
  let peak = -1, peakH = 0;
  for (let h = 1; h <= 6; h++) {
    const v = C.mean(D.WARDS.map((w) => D.truthAt(w.id, h).pm25));
    if (v > peak) { peak = v; peakH = h; }
  }
  return peak > now * 1.15;
})(), (() => {
  let peak = -1, peakH = 0;
  for (let h = 1; h <= 6; h++) {
    const v = C.mean(D.WARDS.map((w) => D.truthAt(w.id, h).pm25));
    if (v > peak) { peak = v; peakH = h; }
  }
  return 'city mean ' + C.round(C.mean(D.WARDS.map((w) => D.truthAt(w.id, 0).pm25)), 1) +
    ' -> ' + C.round(peak, 1) + ' µg/m³ at +' + peakH + ' h';
})());
check('EVENT_HORIZON locks onto the surge peak',
  M.EVENT_HORIZON >= 1 && M.EVENT_HORIZON <= 6, '+' + M.EVENT_HORIZON + ' h');
check('All 11 adapters registered', D.ADAPTERS.length === 11);
check('Every adapter declares a production replacement',
  D.ADAPTERS.every((a) => a.replaceWith && a.mode === 'simulated'));

/* --- 3. Forecasting ------------------------------------------------------- */
section('Forecast model');
const t0 = performance.now();
const trained = M.trainForecaster(() => {});
const trainMs = Math.round(performance.now() - t0);
const e = trained.evaluation;
console.log('  (trained in ' + trainMs + ' ms on ' + e.trainRows + ' rows)');
check('MAE beats persistence baseline', e.overall.mae < e.overall.baselineMae,
  'MAE ' + e.overall.mae + ' vs ' + e.overall.baselineMae + ' (' + e.overall.maeImprovementPct + '%)');
check('RMSE beats persistence baseline', e.overall.rmse < e.overall.baselineRmse,
  'RMSE ' + e.overall.rmse + ' vs ' + e.overall.baselineRmse + ' (' + e.overall.rmseImprovementPct + '%)');
check('Event recall is usable', e.overall.recall > 0.5, 'recall ' + e.overall.recall + ', precision ' + e.overall.precision);
check('False-alert rate is bounded', e.overall.falseAlertRate < 0.25, 'FAR ' + e.overall.falseAlertRate);
check('Every horizon reports metrics', e.horizons.length === M.HORIZONS.length);
// NOTE: intervals are deliberately NOT asserted to widen with horizon. Because
// the prototype feeds the model a perfect weather forecast, long-horizon skill
// stays high and the residual spread is roughly flat. That is an honest
// artefact of the simulation (documented in evaluation.limitations), not a bug
// — in a real deployment NWP error would grow and these bands would fan out.
check('Prediction intervals are non-degenerate at every horizon',
  e.horizons.every((h) => (h.pi80[1] - h.pi80[0]) > 1),
  'widths ' + e.horizons.map((h) => '+' + h.horizon + 'h:' + C.round(h.pi80[1] - h.pi80[0], 1)).join(' '));
check('Empirical intervals bracket zero error',
  e.horizons.every((h) => h.pi80[0] <= 0 && h.pi80[1] >= 0));
check('Feature importance sums to 1', Math.abs(C.sum(e.importance.map((i) => i.gain)) - 1) < 0.02);

const fc = M.forecastWard(D.WARDS[0].id);
check('Forecast returns 73 points (now + 72 h)', fc.points.length === 73);
check('All forecast values finite and positive', fc.points.every((p) => isFinite(p.pm25) && p.pm25 > 0));
check('Interval always brackets the point forecast',
  fc.points.every((p) => p.lower <= p.pm25 + 0.01 && p.upper >= p.pm25 - 0.01));
check('Forecast drivers returned', M.forecastDrivers(D.WARDS[0].id, 6).length >= 5);

/* --- 4. Attribution ------------------------------------------------------- */
section('Source attribution');
const attr = M.attribute(D.WARDS[10].id, 6);
check('Shares sum to 100%', Math.abs(C.sum(attr.ranked.map((r) => r.sharePct)) - 100) < 0.5,
  C.round(C.sum(attr.ranked.map((r) => r.sharePct)), 2) + '%');
check('Ranked descending', attr.ranked.every((r, i) => i === 0 || attr.ranked[i - 1].sharePct >= r.sharePct));
check('Confidence in a sane band', attr.confidence > 0.25 && attr.confidence < 0.95, 'confidence ' + attr.confidence);
check('Evidence trail is populated', C.sum(attr.ranked.map((r) => r.evidence.length)) >= 6,
  C.sum(attr.ranked.map((r) => r.evidence.length)) + ' evidence items');
check('Every evidence item names its source', attr.ranked.every((r) => r.evidence.every((x) => x.source)));
check('Disclaimer refuses legal attribution', /not.*legally|not a legally/i.test(attr.disclaimer));
check('Confidence decomposed into components', attr.confidenceComponents.length === 5);
// Skill check against the simulator's known contributions.
const shareErr = C.mean(D.WARDS.map((w) => {
  const a = M.attribute(w.id, 0), t = D.truthAt(w.id, 0).contrib;
  const tot = C.sum(Object.values(t));
  return C.mean(a.ranked.map((r) => Math.abs(r.sharePct - (t[r.source] / tot) * 100)));
}));
check('Attribution tracks simulator truth within 20 pp', shareErr < 20,
  'mean abs share error ' + C.round(shareErr, 1) + ' pp');

/* --- 5. Dispersion -------------------------------------------------------- */
section('Gaussian plume dispersion');
const src = { lat: D.WARDS[0].centroid.lat, lon: D.WARDS[0].centroid.lon, emissionGs: 5, stackHeightM: 30 };
const met = D.weatherAt(6);
const field = M.dispersionField(src, 6, { nx: 24, ny: 24 });
check('Field produces a positive maximum', field.maxConc > 0, 'peak ' + C.round(field.maxConc, 2) + ' µg/m³');
check('All cell concentrations finite and non-negative',
  field.cells.every((c) => isFinite(c.conc) && c.conc >= 0));
check('Upwind receptor gets zero', (() => {
  const rad = (met.windDir) * Math.PI / 180;         // toward the upwind side
  const up = { lat: src.lat + Math.cos(rad) * 0.02, lon: src.lon + Math.sin(rad) * 0.02 };
  return M.plumeConcentration(src, up, met) === 0;
})());
check('Concentration decays downwind', (() => {
  const rad = (met.windDir + 180) * Math.PI / 180;
  const near = { lat: src.lat + Math.cos(rad) * 0.010, lon: src.lon + Math.sin(rad) * 0.010 };
  const far = { lat: src.lat + Math.cos(rad) * 0.060, lon: src.lon + Math.sin(rad) * 0.060 };
  return M.plumeConcentration(src, near, met) > M.plumeConcentration(src, far, met);
})());
check('Assumptions panel is fully populated', field.assumptions.length >= 9);
check('Briggs coefficients defined for all stability classes',
  ['A', 'B', 'C', 'D', 'E', 'F'].every((k) => M.BRIGGS_URBAN[k]));

/* --- 6. Scenario / box model ---------------------------------------------- */
section('Scenario simulation');
const base = M.runScenario('base', 6, null);
check('Baseline scenario is a no-op', base.deltas.every((d) => Math.abs(d.deltaPm25) < 0.01));
const traffic = M.runScenario('traffic40', 6, null);
check('+40% traffic raises PM2.5 everywhere', traffic.deltas.every((d) => d.deltaPm25 >= -0.01),
  'max increase ' + C.round(Math.max.apply(null, traffic.deltas.map((d) => d.deltaPm25)), 1) + ' µg/m³');
check('+40% traffic increases exposed population', traffic.exposure.populationDelta >= 0,
  '+' + C.fmtInt(traffic.exposure.populationDelta) + ' residents');
const interv = M.runScenario('intervene', 6, null);
check('Dust control lowers PM2.5', interv.deltas.every((d) => d.deltaPm25 <= 0.01),
  'largest reduction ' + C.round(Math.min.apply(null, interv.deltas.map((d) => d.deltaPm25)), 1) + ' µg/m³');
const inversion = M.runScenario('inversion', 6, null);
check('Winter inversion raises concentrations', C.mean(inversion.deltas.map((d) => d.deltaPm25)) > 0,
  'mean +' + C.round(C.mean(inversion.deltas.map((d) => d.deltaPm25)), 1) + ' µg/m³');

/* --- 7. Enforcement ------------------------------------------------------- */
section('Enforcement intelligence');
const hotspots = M.rankHotspots();
check('All wards ranked', hotspots.length === 16);
check('Sorted by priority', hotspots.every((h, i) => i === 0 || hotspots[i - 1].priority >= h.priority));
check('Ranking weights sum to 1',
  Math.abs(C.sum(hotspots[0].components.map((c) => c.weight)) - 1) < 0.001);
const dep = M.optimiseDeployment(hotspots, 5);
check('Missions proposed', dep.missions.length > 0, dep.missions.length + ' missions');
check('No inspector double-booked',
  new Set(dep.missions.map((m) => m.inspector.id)).size === dep.missions.length);
check('Every mission starts PENDING (human approval gate)',
  dep.missions.every((m) => m.status === 'pending'));
check('Every mission has an evidence checklist',
  dep.missions.every((m) => m.checklist.length >= 4));
check('Every mission has a route and ETA',
  dep.missions.every((m) => m.route.length >= 2 && m.etaMin > 0));
check('Travel time saved is measured', dep.travelMinutesSaved >= 0, dep.travelMinutesSaved + ' minutes');

/* --- 8. Intervention optimiser -------------------------------------------- */
section('Intervention optimiser');
const w0 = hotspots[0].ward;
const ranked = M.rankInterventions(w0, hotspots[0].attribution, hotspots[0].peak.aqi);
check('Interventions returned and ranked', ranked.length > 0 &&
  ranked.every((r, i) => i === 0 || ranked[i - 1].score >= r.score), ranked.length + ' options');
check('Every option carries cost, time and confidence',
  ranked.every((r) => r.costINR > 0 && r.hoursToImplement > 0 && r.confidence > 0));
check('Impact summaries state a range, not a point claim',
  ranked.every((r) => /\d+(\.\d+)?–\d+/.test(r.summary)));
check('Do-nothing comparator available', !!M.doNothingOption(w0).peakAqi);

/* --- 9. Agents ------------------------------------------------------------ */
section('Multi-agent pipeline');
const ctx = { results: {}, horizon: 6 };
A.AGENTS.forEach((agent) => {
  let ok = true, err = null;
  try {
    const r = agent.run(ctx);
    ctx.results[agent.id] = r;
    ok = r && r.cards && r.cards.length > 0 && typeof r.confidence === 'number';
  } catch (ex) { ok = false; err = ex.message; }
  check(agent.name + ' runs and emits evidence cards', ok, err || (ctx.results[agent.id]
    ? ctx.results[agent.id].cards.length + ' cards' : ''));
});
check('Sensor agent detects injected faults', (() => {
  const r = ctx.results.sensor;
  const truePos = r.reports.filter((x) => x.sensor.fault && x.flags.length).length;
  const total = D.SENSORS.filter((s) => s.fault).length;
  return truePos / total >= 0.6;
})(), (() => {
  const r = ctx.results.sensor;
  return r.reports.filter((x) => x.sensor.fault && x.flags.length).length + '/' +
    D.SENSORS.filter((s) => s.fault).length + ' faults caught';
})());
check('Coordinator produces an approval-gated plan',
  ctx.results.coordinator.plan.approvalRequired === true);
check('Coordinator plan has ordered steps', ctx.results.coordinator.plan.steps.length === 4);
check('Audit log is hash-chained', (() => {
  for (let i = 1; i < A.AUDIT.length; i++) {
    if (A.AUDIT[i].prevHash !== A.AUDIT[i - 1].hash) return false;
  }
  return A.AUDIT.length > 5;
})(), A.AUDIT.length + ' entries');

/* --- 10. Advisory grounding ----------------------------------------------- */
section('Multilingual advisories & grounding gate');
const advisories = ctx.results.comms.advisories;
const facts = ctx.results.comms.facts;
check('18 advisories (3 languages × 6 audiences)', advisories.length === 18, advisories.length + ' generated');
check('All three languages present',
  new Set(advisories.map((a) => a.language.code)).size === 3);
check('Every advisory passes the grounding gate', advisories.every((a) => a.grounding.passed),
  advisories.filter((a) => !a.grounding.passed).map((a) => a.id).join(', ') || 'all clean');
check('Every channel variant is grounded',
  advisories.every((a) => a.channels.every((c) => c.grounding.passed)));
check('SMS and display variants respect character limits',
  advisories.every((a) => a.channels.filter((c) => ['sms', 'display'].indexOf(c.channel.id) >= 0)
    .every((c) => c.withinLimit)));
// The gate must actually bite: an invented number has to be rejected.
const tampered = Comms.validateGrounding(
  'AQI will reach 999 and PM2.5 will be 777 micrograms.', facts);
check('Grounding validator REJECTS invented measurements', !tampered.passed,
  'violations: ' + tampered.violations.join(', '));
const clean = Comms.validateGrounding(
  'Forecast AQI ' + facts.slots.aqi + ' in ' + facts.slots.ward + '.', facts);
check('Grounding validator ACCEPTS fact-sheet values', clean.passed);
check('Fact sheet carries provenance for key numbers',
  ['aqi', 'pm25', 'topSource', 'exposedPopulation'].every((k) => facts.provenance[k]));

/* --- Result --------------------------------------------------------------- */
console.log('\n' + '─'.repeat(64));
console.log(fail === 0
  ? '  ALL CHECKS PASSED — ' + pass + ' assertions'
  : '  ' + fail + ' FAILED, ' + pass + ' passed');
console.log('─'.repeat(64) + '\n');
process.exit(fail === 0 ? 0 : 1);
