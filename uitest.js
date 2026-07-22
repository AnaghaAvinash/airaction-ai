/* ============================================================================
 * AirAction AI — headless UI smoke test
 * Boots the real page in jsdom, then drives every view, the layer toggles,
 * the time slider, the agent pipeline, the approval workflow and all ten demo
 * steps — asserting that each renders real content and throws nothing.
 *
 *   npm install jsdom --no-save
 *   node uitest.js
 * ==========================================================================*/
'use strict';
const { JSDOM } = require('jsdom');
const path = require('path');

let pass = 0, fail = 0;
const errors = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  ok   ' + name + (detail ? '  — ' + detail : '')); }
  else { fail++; console.log('  FAIL ' + name + (detail ? '  — ' + detail : '')); }
}
function section(t) { console.log('\n' + t); }

const dom = new JSDOM('', {
  url: 'file://' + path.resolve(__dirname).replace(/\\/g, '/') + '/index.html',
  runScripts: 'outside-only', pretendToBeVisual: true
});
const { window } = dom;

// Surface any error thrown inside event handlers rather than swallowing it.
window.addEventListener('error', (e) => errors.push('window.error: ' + e.message));

// jsdom has no layout engine; the map code reads getBoundingClientRect.
window.Element.prototype.getBoundingClientRect = function () {
  return { width: 1200, height: 700, top: 0, left: 0, right: 1200, bottom: 700, x: 0, y: 0 };
};
if (!window.performance) {
  Object.defineProperty(window, 'performance', { value: { now: () => Date.now() }, configurable: true });
}

const fs = require('fs');
const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
window.document.open();
window.document.write(html);
window.document.close();

['core', 'data', 'models', 'comms', 'agents', 'ui', 'app'].forEach((f) => {
  const src = fs.readFileSync(path.join(__dirname, 'js', f + '.js'), 'utf8');
  try { window.eval(src); }
  catch (e) { errors.push('load ' + f + '.js: ' + e.message); }
});

const doc = window.document;
const $ = (id) => doc.getElementById(id);

/* Boot is asynchronous (setTimeout chain around model training). Wait for it. */
function waitFor(predicate, label, timeoutMs) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    (function poll() {
      let ok = false;
      try { ok = predicate(); } catch (e) { /* not ready */ }
      if (ok) return resolve();
      if (Date.now() - t0 > (timeoutMs || 30000)) return reject(new Error('timeout waiting for ' + label));
      setTimeout(poll, 40);
    })();
  });
}

(async function run() {
  section('Boot');
  try {
    await waitFor(() => $('bootScreen').classList.contains('hidden'), 'boot to finish', 60000);
    check('Boot screen completes and hides', true);
  } catch (e) {
    check('Boot screen completes and hides', false, e.message);
    console.log('\nErrors:\n  ' + errors.join('\n  '));
    process.exit(1);
  }
  check('No errors during load and boot', errors.length === 0, errors.join(' | ') || 'clean');

  const U = window.UI, App = window.App, D = window.Data, M = window.Models, A = window.Agents;

  section('Command centre');
  check('City summary rendered', $('citySummary').textContent.length > 60);
  check('High-risk ward alerts rendered', $('wardAlerts').querySelectorAll('.ward-row').length > 0,
    $('wardAlerts').querySelectorAll('.ward-row').length + ' alert rows');
  check('Exposure summary rendered', /residents|Children/.test($('exposureSummary').textContent));
  check('All 11 feeds listed with freshness', ($('feedStatus').querySelectorAll('.kv').length) === 11);
  check('Layer controls built', $('layerControls').querySelectorAll('input[type=checkbox]').length === U.LAYERS.length,
    U.LAYERS.length + ' layers');
  check('Time slider has 6 horizons', $('timeMarks').querySelectorAll('.ts-mark').length === 6);

  const svgEl = $('cityMap');
  check('Map rendered 16 ward polygons',
    svgEl.querySelectorAll('polygon.ward-shape').length === 16);
  check('Map has ward outlines and labels',
    svgEl.querySelectorAll('.ward-outline').length === 16 && svgEl.querySelectorAll('.ward-label').length > 16);
  check('Map legend rendered with AQI scale',
    $('mapLegend').querySelectorAll('.legend-scale div').length === 6);
  check('Ward intelligence panel populated', $('wardPanel').textContent.length > 400);

  section('Interactions');
  // Select a different ward by clicking its polygon.
  const before = App.selectedWard;
  const poly = svgEl.querySelectorAll('polygon.ward-shape')[5];
  poly.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Clicking a ward changes the selection', App.selectedWard !== before,
    before + ' -> ' + App.selectedWard);
  check('Ward panel re-rendered for new ward',
    $('wardPanel').textContent.indexOf(D.wardById[App.selectedWard].name) >= 0);

  // Time slider.
  $('timeMarks').querySelectorAll('.ts-mark')[3].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Time slider switches to a forecast horizon', U.mapState.horizon === 24,
    '+' + U.mapState.horizon + ' h');
  check('Time chip reflects forecast mode', /forecast/.test($('timeChip').textContent));
  $('timeMarks').querySelectorAll('.ts-mark')[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Time slider returns to observed now', U.mapState.horizon === 0);

  // Layer toggle.
  const plumeToggle = $('layer-plume');
  plumeToggle.checked = true;
  plumeToggle.dispatchEvent(new window.Event('change', { bubbles: true }));
  check('Toggling a layer does not throw', U.mapState.layers.plume === true);

  section('All views render');
  const VIEWS = ['command', 'attribution', 'forecast', 'agents', 'enforcement',
    'optimiser', 'comms', 'metrics', 'audit', 'architecture'];
  VIEWS.forEach((v) => {
    const errBefore = errors.length;
    const tab = doc.querySelector('.nav-tab[data-view="' + v + '"]');
    tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const panel = $('view-' + v);
    const visible = panel.classList.contains('active');
    const content = panel.textContent.replace(/\s+/g, ' ').trim();
    check('View "' + v + '" activates with content', visible && content.length > 300 && errors.length === errBefore,
      content.length + ' chars' + (errors.length > errBefore ? ' ERR: ' + errors.slice(errBefore).join('|') : ''));
  });

  section('View specifics');
  doc.querySelector('.nav-tab[data-view="attribution"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Attribution shows ranked source bars', $('attributionRoot').querySelectorAll('.attr-item').length >= 5);
  check('Attribution shows evidence items', $('attributionRoot').querySelectorAll('.evidence-item').length >= 4);
  check('Attribution carries the legal disclaimer',
    /not a legally established attribution/i.test($('attributionRoot').textContent));
  check('"Explain this model" assumptions table present',
    /Briggs urban|Pasquill/.test($('attributionRoot').textContent));
  check('All 8 scenarios offered', $('attributionRoot').querySelectorAll('[data-scenario]').length === 8);

  // Run a scenario.
  const scenBtn = $('attributionRoot').querySelector('[data-scenario="inversion"]');
  scenBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Selecting a scenario re-renders without error',
    /Low-wind winter inversion/.test($('attributionRoot').textContent));

  doc.querySelector('.nav-tab[data-view="forecast"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Forecast chart rendered as SVG', $('fcChart').querySelector('svg') != null);
  check('Forecast driver bars rendered', $('forecastRoot').querySelectorAll('.attr-bar').length >= 5);
  check('Hour-by-hour table populated',
    $('forecastRoot').querySelectorAll('table.data tbody tr').length >= 20);

  doc.querySelector('.nav-tab[data-view="metrics"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Metrics page shows 12 tiles', $('metricsRoot').querySelectorAll('.stat').length === 12);
  check('Per-horizon skill table present',
    $('metricsRoot').querySelectorAll('table.data tbody tr').length >= 7);
  check('Limitations disclosed', /Weather at the target hour is treated as PERFECTLY KNOWN/.test($('metricsRoot').textContent));

  doc.querySelector('.nav-tab[data-view="architecture"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Architecture diagram drawn', $('archDiagram').querySelectorAll('rect.arch-box').length >= 25,
    $('archDiagram').querySelectorAll('rect.arch-box').length + ' boxes');
  check('Pipeline diagram drawn', $('pipeDiagram').querySelectorAll('rect.arch-box').length === 7);
  check('Capability matrix distinguishes implemented/simulated/future',
    $('architectureRoot').querySelectorAll('.cap-impl').length > 0 &&
    $('architectureRoot').querySelectorAll('.cap-sim').length > 0 &&
    $('architectureRoot').querySelectorAll('.cap-future').length > 0);

  section('Agent pipeline');
  doc.querySelector('.nav-tab[data-view="agents"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('8 agent cards rendered', $('agentFlow').querySelectorAll('.agent-card').length === 8);
  $('btnRunAgents').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(() => window.App.agentRun != null, 'agent pipeline to finish', 60000);
  check('Pipeline completes and stores a run', App.agentRun != null);
  check('All 8 agents marked done',
    $('agentFlow').querySelectorAll('.agent-card.done').length === 8);
  check('Coordinator plan rendered', /PLAN-/.test($('agentDetail').textContent));
  check('Evidence cards rendered', $('agentDetail').querySelectorAll('.ev-card').length >= 20,
    $('agentDetail').querySelectorAll('.ev-card').length + ' cards');
  check('Approval gate shown in the UI',
    /AWAITING HUMAN APPROVAL/.test($('agentDetail').textContent) ||
    /Human approval gate/.test($('agentDetail').textContent));

  section('Mission control & approval workflow');
  doc.querySelector('.nav-tab[data-view="enforcement"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Missions rendered', $('missionList').querySelectorAll('.mission').length > 0,
    App.missions.length + ' missions');
  check('Hotspot ranking table shows 10 rows',
    $('enforcementRoot').querySelectorAll('table.data tbody tr').length === 10);
  check('All missions start pending', App.missions.every((m) => m.status === 'pending'));

  const auditBefore = A.AUDIT.length;
  const approveBtn = $('missionList').querySelector('[data-approve]');
  approveBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Approve transitions a mission to approved',
    App.missions.some((m) => m.status === 'approved'));
  const dispatchBtn = $('missionList').querySelector('[data-dispatch]');
  check('Dispatch button appears only after approval', dispatchBtn != null);
  dispatchBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Dispatch transitions to dispatched',
    App.missions.some((m) => m.status === 'dispatched'));
  check('Approval and dispatch are audited as HUMAN actions',
    A.AUDIT.length >= auditBefore + 2 &&
    A.AUDIT.slice(auditBefore).every((a) => a.actorType === 'human'),
    (A.AUDIT.length - auditBefore) + ' new entries');

  $('btnOptimise').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Optimise deployment re-plans and draws routes',
    U.mapState.routes.length > 0 && U.mapState.layers.routes === true);

  section('Citizen advisories');
  doc.querySelector('.nav-tab[data-view="comms"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Advisory rendered', $('commsRoot').querySelector('.advisory') != null);
  check('Grounding badge reports all clean', /ALL GROUNDED/.test($('commsRoot').textContent));
  check('Coverage matrix shows 6 audiences × 3 languages',
    $('commsRoot').querySelectorAll('table.data tbody tr').length >= 6);
  // Switch to Kannada / schools / SMS.
  const langSel = $('cLang'); langSel.value = 'kn';
  langSel.dispatchEvent(new window.Event('change', { bubbles: true }));
  check('Language switch to Kannada renders Kannada script',
    /[ಀ-೿]/.test($('commsRoot').querySelector('.advisory-title').textContent));
  const audSel = $('cAud'); audSel.value = 'schools';
  audSel.dispatchEvent(new window.Event('change', { bubbles: true }));
  check('Audience switch to schools re-renders',
    $('commsRoot').querySelector('.advisory-head').textContent.indexOf('Children') >= 0);
  const chanSel = $('cChan'); chanSel.value = 'sms';
  chanSel.dispatchEvent(new window.Event('change', { bubbles: true }));
  check('Channel switch to SMS shows a length-bounded preview',
    $('commsRoot').querySelector('.channel-preview').textContent.length <= 320);
  $('btnSendAdv').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Simulated delivery marks all channels delivered',
    ($('deliveryLog').textContent.match(/delivered/g) || []).length === 5);

  section('Audit view');
  doc.querySelector('.nav-tab[data-view="audit"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Audit log table populated',
    $('auditRoot').querySelectorAll('table.data tbody tr').length >= A.AUDIT.length);
  check('Adapter table lists all 11 feeds as simulated',
    ($('auditRoot').textContent.match(/simulated/g) || []).length >= 11);
  check('Sensor health table shows flagged nodes',
    $('auditRoot').querySelectorAll('.chip-warn').length > 0);

  section('Evening Pollution Surge demo');
  const errBeforeDemo = errors.length;
  $('btnDemo').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Demo overlay opens at step 1',
    $('demoOverlay').classList.contains('active') && /Step 1 of 10/.test($('demoBody').textContent));
  for (let i = 2; i <= 10; i++) {
    // Some steps schedule a deferred action (open the plume, optimise, dispatch).
    // Let those settle BEFORE advancing, so we never click into a mid-flight step.
    await new Promise((r) => setTimeout(r, 520));
    $('demoNext').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 520));
    const okStep = new RegExp('Step ' + i + ' of 10').test($('demoBody').textContent);
    if (!okStep) { check('Demo step ' + i + ' advances', false, $('demoBody').textContent.slice(0, 70)); break; }
  }
  await new Promise((r) => setTimeout(r, 600));
  check('Demo reaches step 10', /Step 10 of 10/.test($('demoBody').textContent));
  check('Demo ran without errors', errors.length === errBeforeDemo,
    errors.slice(errBeforeDemo).join(' | ') || 'clean');
  check('Demo dispatched a mission', App.missions.some((m) => m.status === 'dispatched'));
  $('demoNext').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Finishing the demo closes the overlay', !$('demoOverlay').classList.contains('active'));

  section('Accessibility basics');
  doc.querySelector('.nav-tab[data-view="command"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  check('Nav tabs expose aria-selected',
    doc.querySelectorAll('.nav-tab[aria-selected]').length === 10);
  check('Ward polygons are keyboard focusable with labels',
    Array.from(svgEl.querySelectorAll('polygon.ward-shape'))
      .every((p) => p.getAttribute('tabindex') === '0' && p.getAttribute('aria-label')));
  // No leading \b — the code is concatenated directly after the ward name in
  // SVG textContent ("...IndustrialM3 Moderate"), so there is no boundary.
  check('AQI category codes present for colour-independent reading',
    /(G1|S2|M3|P4|V5|X6) (Good|Satisfactory|Moderate|Poor|Very Poor|Severe)/.test($('cityMap').textContent));
  check('Skip link present', doc.querySelector('.skip-link') != null);
  check('Map exposes a role and label',
    svgEl.getAttribute('role') === 'img' && !!svgEl.getAttribute('aria-label'));

  console.log('\n' + '─'.repeat(64));
  console.log(fail === 0
    ? '  ALL UI CHECKS PASSED — ' + pass + ' assertions'
    : '  ' + fail + ' FAILED, ' + pass + ' passed');
  if (errors.length) console.log('  Runtime errors captured:\n    ' + errors.join('\n    '));
  console.log('─'.repeat(64) + '\n');
  process.exit(fail === 0 && errors.length === 0 ? 0 : 1);
})();
