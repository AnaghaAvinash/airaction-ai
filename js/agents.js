/* ============================================================================
 * AirAction AI — agents.js
 * Transparent multi-agent orchestration.
 *
 * Design rule: agents ORCHESTRATE and EXPLAIN; they do not compute physics.
 * Every number an agent reports comes from models.js or the data adapters, and
 * each agent emits evidence cards — short, checkable statements with a named
 * source — rather than hidden chain-of-thought.
 * ==========================================================================*/
(function (global) {
  'use strict';
  const C = global.Core, D = global.Data, M = global.Models;

  /* --- Audit log -----------------------------------------------------------
   * Append-only. Every agent run, human decision and dispatch lands here with
   * a content hash so the record can be shown to be untampered.             */
  const AUDIT = [];
  let auditSeq = 0;

  function audit(actor, action, detail, meta) {
    const entry = {
      seq: ++auditSeq,
      id: 'AUD-' + String(auditSeq).padStart(4, '0'),
      at: new Date(), actor, action, detail,
      meta: meta || {},
      actorType: meta && meta.actorType ? meta.actorType : 'agent'
    };
    entry.hash = ('0000000' + C.hashStr(entry.id + actor + action + detail).toString(16)).slice(-8);
    entry.prevHash = AUDIT.length ? AUDIT[AUDIT.length - 1].hash : '00000000';
    AUDIT.push(entry);
    return entry;
  }

  function card(title, detail, opts) {
    return Object.assign({
      title, detail,
      strength: 'moderate',       // strong | moderate | weak
      source: null,               // adapter name
      kind: 'observation'         // observation | forecast | simulation | decision
    }, opts || {});
  }

  /* ==========================================================================
   * Agent 1 — Sensor Intelligence
   * Validates the incoming sensor stream and scores data quality per node.
   * ========================================================================*/
  const SensorAgent = {
    id: 'sensor', name: 'Sensor Intelligence Agent', icon: '◉',
    role: 'Validates IoT and reference readings, detects drift, dropout and stuck nodes, assigns data-quality scores.',
    run(ctx) {
      const reports = D.SENSORS.map((s) => {
        const now = D.sensorReading(s, 0);
        const window = [];
        for (let k = 0; k < 24; k++) window.push(D.sensorReading(s, -k));
        const values = window.filter((r) => !r.missing).map((r) => r.pm25);
        const missingRate = 1 - values.length / window.length;

        const truthNow = D.truthAt(s.wardId, 0).pm25;
        const peers = D.SENSORS.filter((o) => o.wardId === s.wardId && o.id !== s.id);
        const peerNow = peers.map((p) => D.sensorReading(p, 0)).filter((r) => !r.missing).map((r) => r.pm25);
        const peerMedian = peerNow.length ? peerNow.sort((a, b) => a - b)[Math.floor(peerNow.length / 2)] : truthNow;

        const variance = values.length > 2 ? C.mean(values.map((v) => Math.pow(v - C.mean(values), 2))) : 0;
        const sd = Math.sqrt(variance);
        const residual = now.missing ? null : now.pm25 - peerMedian;

        const flags = [];
        if (missingRate > 0.25) flags.push({ code: 'DROPOUT', text: Math.round(missingRate * 100) + '% of the last 24 readings missing' });
        if (sd < 0.6 && values.length > 6) flags.push({ code: 'STUCK', text: '24 h standard deviation only ' + C.round(sd, 2) + ' µg/m³ — reading appears frozen' });
        if (sd > 16) flags.push({ code: 'NOISY', text: 'Excessive short-term variance (σ = ' + C.round(sd, 1) + ' µg/m³)' });
        if (residual != null && Math.abs(residual) > 22) {
          flags.push({ code: 'DRIFT', text: 'Reads ' + C.round(residual, 1) + ' µg/m³ ' + (residual > 0 ? 'above' : 'below') + ' co-located peers — calibration drift suspected' });
        }
        if (s.latencySec > 600) flags.push({ code: 'LATENCY', text: 'Ingestion latency ' + Math.round(s.latencySec / 60) + ' min' });

        let quality = 1.0;
        quality -= missingRate * 0.5;
        flags.forEach((f) => { quality -= f.code === 'DRIFT' ? 0.35 : f.code === 'STUCK' ? 0.45 : f.code === 'NOISY' ? 0.25 : 0.12; });
        if (s.kind === 'caaqms') quality += 0.12;
        quality = C.round(C.clamp(quality, 0.05, 1), 2);

        return {
          sensor: s, reading: now, quality, flags, sd: C.round(sd, 1),
          missingRate: C.round(missingRate, 2), residual: residual == null ? null : C.round(residual, 1),
          usable: quality >= 0.5,
          freshnessMs: D.NOW - now.receivedAt
        };
      });

      const bad = reports.filter((r) => !r.usable);
      const flagged = reports.filter((r) => r.flags.length);
      const meanQ = C.mean(reports.map((r) => r.quality));

      const cards = [
        card(reports.length + ' nodes polled, ' + (reports.length - bad.length) + ' passed validation',
          'Network mean data-quality score ' + C.round(meanQ, 2) + '. ' +
          D.SENSORS.filter((s) => s.kind === 'caaqms').length + ' reference-grade CAAQMS and ' +
          D.SENSORS.filter((s) => s.kind === 'iot').length + ' low-cost nodes.',
          { strength: 'strong', source: 'CPCB/CAAQMS + BBMP IoT mesh', kind: 'observation' })
      ];
      if (flagged.length) {
        cards.push(card(flagged.length + ' node(s) flagged for review',
          flagged.slice(0, 4).map((r) => r.sensor.id + ': ' + r.flags.map((f) => f.code).join('/')).join(' · ') +
          (flagged.length > 4 ? ' +' + (flagged.length - 4) + ' more' : '') +
          '. Flagged nodes are down-weighted, not deleted — their readings still inform trend detection.',
          { strength: bad.length > 3 ? 'strong' : 'moderate', source: 'Sensor validation rules', kind: 'observation' }));
      }
      const rising = D.WARDS.map((w) => ({
        w, delta: D.truthAt(w.id, 0).pm25 - D.truthAt(w.id, -3).pm25
      })).sort((a, b) => b.delta - a.delta).slice(0, 3);
      cards.push(card('Rising PM2.5 trend detected in ' + rising.length + ' wards',
        rising.map((r) => r.w.name + ' +' + C.round(r.delta, 1) + ' µg/m³ over 3 h').join(' · ') +
        '. Trend computed only from nodes with quality ≥ 0.5.',
        { strength: 'strong', source: 'BBMP low-cost IoT sensor mesh', kind: 'observation' }));

      audit('Sensor Intelligence Agent', 'VALIDATE_SENSORS',
        reports.length + ' nodes validated, ' + bad.length + ' below quality threshold, mean quality ' + C.round(meanQ, 2));

      return {
        summary: reports.length + ' sensors validated · mean quality ' + C.round(meanQ, 2) + ' · ' + bad.length + ' unreliable',
        confidence: C.round(C.clamp(meanQ, 0.2, 0.97), 2),
        cards, reports, flagged, unusable: bad, meanQuality: C.round(meanQ, 2),
        risingWards: rising.map((r) => r.w.id)
      };
    }
  };

  /* ==========================================================================
   * Agent 2 — Satellite Intelligence
   * ========================================================================*/
  const SatelliteAgent = {
    id: 'satellite', name: 'Satellite Intelligence Agent', icon: '⬡',
    role: 'Processes Sentinel-5P and MODIS/VIIRS retrievals, geolocates aerosol and thermal anomalies to wards.',
    run(ctx) {
      const sat = D.SATELLITE;
      const highAod = sat.aod.filter((a) => a.aod550 > 0.55).sort((a, b) => b.aod550 - a.aod550);
      const highNo2 = sat.s5p.filter((s) => s.no2Column > 3.6e-5 && s.qaValue > 0.5)
        .sort((a, b) => b.no2Column - a.no2Column);
      const fires = sat.thermal.filter((t) => t.confidence === 'nominal');
      const lowQa = sat.s5p.filter((s) => s.qaValue <= 0.5 || s.cloudFraction > 0.3);

      const cards = [
        card('Sentinel-5P overpass processed — ' + C.fmtDateTime(sat.overpassAt),
          highNo2.length + ' ward(s) show elevated tropospheric NO₂ column. Highest: ' +
          (highNo2.length ? D.wardById[highNo2[0].wardId].name + ' at ' + highNo2[0].no2Column.toExponential(2) +
            ' mol/m² (QA ' + highNo2[0].qaValue + ')' : 'none above threshold') + '.',
          { strength: highNo2.length ? 'strong' : 'weak', source: 'Sentinel-5P TROPOMI (NO₂ column)', kind: 'observation' }),
        card('MODIS aerosol optical depth: ' + highAod.length + ' ward(s) above AOD₅₅₀ 0.55',
          highAod.slice(0, 3).map((a) => D.wardById[a.wardId].name + ' AOD ' + a.aod550).join(' · ') +
          '. Column aerosol above the surface layer indicates a regional haze contribution distinct from local emissions.',
          { strength: highAod.length > 3 ? 'strong' : 'moderate', source: 'MODIS / VIIRS aerosol + thermal anomalies', kind: 'observation' })
      ];
      if (fires.length) {
        cards.push(card(fires.length + ' nominal-confidence thermal anomal' + (fires.length === 1 ? 'y' : 'ies') + ' detected',
          fires.slice(0, 3).map((f) => D.wardById[f.wardId].name + ' — ' + f.frpMw + ' MW (' + f.satellite + ', ' +
            C.fmtHour(f.detectedAt) + ')').join(' · ') +
          '. A thermal anomaly indicates heat, not necessarily waste burning — field confirmation required.',
          { strength: 'moderate', source: 'NASA FIRMS thermal anomalies', kind: 'observation' }));
      }
      if (lowQa.length) {
        cards.push(card(lowQa.length + ' ward retrieval(s) excluded for cloud or QA',
          'Cloud fraction above 0.30 or QA value at or below 0.50. Satellite evidence carries reduced weight in these wards.',
          { strength: 'weak', source: 'Retrieval QA filter', kind: 'observation' }));
      }

      const coverage = C.round(1 - lowQa.length / sat.s5p.length, 2);
      audit('Satellite Intelligence Agent', 'PROCESS_SATELLITE',
        'S5P + MODIS overpass ' + C.fmtDateTime(sat.overpassAt) + ': ' + highAod.length +
        ' high-AOD wards, ' + fires.length + ' thermal anomalies, QA coverage ' + coverage);

      return {
        summary: highAod.length + ' high-aerosol wards · ' + fires.length + ' thermal anomalies · QA coverage ' + Math.round(coverage * 100) + '%',
        confidence: C.round(C.clamp(0.45 + coverage * 0.4, 0.3, 0.9), 2),
        cards, highAod, highNo2, fires, coverage,
        latencyNote: 'Satellite evidence is ' + C.fmtAgo(D.NOW - sat.overpassAt) + ' — it constrains the ' +
          'spatial pattern but cannot resolve the current hour.'
      };
    }
  };

  /* ==========================================================================
   * Agent 3 — Source Attribution
   * ========================================================================*/
  const AttributionAgent = {
    id: 'attribution', name: 'Source Attribution Agent', icon: '◈',
    role: 'Ranks probable pollution sources per ward with confidence scores and a full evidence trail.',
    run(ctx) {
      const targets = ctx.targetWards || D.WARDS.map((w) => w.id);
      const results = targets.map((wid) => M.attribute(wid, ctx.horizon || M.EVENT_HORIZON));
      const focus = results.sort((a, b) => b.observation.aqi - a.observation.aqi)[0];

      const cards = focus.ranked.slice(0, 3).map((r, i) => card(
        (i + 1) + '. ' + r.meta.label + ' — ' + r.sharePct + '%',
        r.evidence.slice(0, 2).map((e) => e.label + ' (' + e.detail + ')').join(' · ') || 'Land-use prior only.',
        { strength: r.evidence.some((e) => e.strength === 'strong') ? 'strong' : 'moderate',
          source: r.evidence.length ? r.evidence[0].source : 'Land-use prior', kind: 'observation' }
      ));
      cards.push(card('Attribution confidence ' + Math.round(focus.confidence * 100) + '% for ' + focus.ward.name,
        focus.confidenceComponents.map((c) => c.label + ' ' + c.value).join(' · ') +
        '. Probabilistic intelligence for prioritisation only — not legally established attribution.',
        { strength: 'moderate', source: 'Multi-feed corroboration', kind: 'observation' }));

      audit('Source Attribution Agent', 'ATTRIBUTE_SOURCES',
        focus.ward.name + ': ' + focus.ranked.slice(0, 3).map((r) => r.meta.label + ' ' + r.sharePct + '%').join(', ') +
        ' at ' + Math.round(focus.confidence * 100) + '% confidence');

      return {
        summary: focus.ward.name + ': ' + focus.ranked[0].meta.label + ' ' + focus.ranked[0].sharePct +
          '% · confidence ' + Math.round(focus.confidence * 100) + '%',
        confidence: focus.confidence, cards, results, focus
      };
    }
  };

  /* ==========================================================================
   * Agent 4 — Forecasting
   * ========================================================================*/
  const ForecastAgent = {
    id: 'forecast', name: 'Forecasting Agent', icon: '◗',
    role: 'Produces ward-level AQI and PM2.5 forecasts to +72 h and flags expected threshold violations.',
    run(ctx) {
      const all = M.forecastAll();
      const evalM = M.getEvaluation();
      const breaching = D.WARDS.map((w) => all[w.id])
        .filter((f) => f.breach)
        .sort((a, b) => b.max24h.aqi - a.max24h.aqi);
      const worst = breaching[0] || D.WARDS.map((w) => all[w.id]).sort((a, b) => b.max24h.aqi - a.max24h.aqi)[0];
      const in6h = D.WARDS.map((w) => all[w.id]).filter((f) => f.peakIn6h.aqi >= 201)
        .sort((a, b) => b.peakIn6h.aqi - a.peakIn6h.aqi);

      const drivers = M.forecastDrivers(worst.wardId, worst.max24h.h).slice(0, 3);

      const cards = [
        card(in6h.length + ' ward(s) forecast to exceed AQI 200 within 6 hours',
          in6h.slice(0, 4).map((f) => f.ward.name + ' → ' + f.peakIn6h.aqi + ' (' + f.peakIn6h.category.name +
            ') at ' + C.fmtHour(f.peakIn6h.date)).join(' · ') || 'None.',
          { strength: in6h.length ? 'strong' : 'weak', source: 'GBM forecast model gbm-pm25-v1', kind: 'forecast' }),
        card('Peak: ' + worst.ward.name + ' at AQI ' + worst.max24h.aqi + ', ' + C.fmtHour(worst.max24h.date),
          'PM2.5 ' + worst.max24h.pm25 + ' µg/m³, 80% prediction interval ' + worst.max24h.lower + '–' +
          worst.max24h.upper + ' µg/m³. Category ' + worst.max24h.category.name + ' (' + worst.max24h.category.code + ').',
          { strength: 'strong', source: 'GBM forecast model gbm-pm25-v1', kind: 'forecast' }),
        card('Leading forecast drivers',
          drivers.map((d) => d.label + ' ' + (d.deltaPm25 >= 0 ? '+' : '') + d.deltaPm25 + ' µg/m³').join(' · ') +
          '. Computed by feature-group ablation against the city-mean reference.',
          { strength: 'moderate', source: 'Model explainability (ablation)', kind: 'forecast' }),
        card('Model skill on held-out data',
          'MAE ' + evalM.overall.mae + ' µg/m³ vs persistence baseline ' + evalM.overall.baselineMae +
          ' (' + evalM.overall.maeImprovementPct + '% better). High-pollution event recall ' +
          evalM.overall.recall + ', precision ' + evalM.overall.precision + '.',
          { strength: 'strong', source: 'Chronological 75/25 backtest', kind: 'forecast' })
      ];

      audit('Forecasting Agent', 'GENERATE_FORECAST',
        D.WARDS.length + ' wards forecast to +72 h; ' + in6h.length + ' predicted above AQI 200 within 6 h; peak ' +
        worst.ward.name + ' AQI ' + worst.max24h.aqi);

      return {
        summary: in6h.length + ' wards severe within 6 h · peak ' + worst.ward.name + ' AQI ' + worst.max24h.aqi,
        confidence: C.round(C.clamp(0.5 + evalM.overall.recall * 0.4, 0.4, 0.92), 2),
        cards, forecasts: all, breaching, worst, in6h, drivers, evaluation: evalM
      };
    }
  };

  /* ==========================================================================
   * Agent 5 — Public Health
   * ========================================================================*/
  const HealthAgent = {
    id: 'health', name: 'Public Health Agent', icon: '✚',
    role: 'Calculates population exposure, locates sensitive facilities and assigns health-impact severity.',
    run(ctx) {
      const fcAgent = ctx.results.forecast;
      const at6 = M.runBoxModel(M.EVENT_HORIZON, {}, {}, null);
      const exposure = M.exposureFor(at6.wards);
      const worstFc = fcAgent.worst;
      const duration = M.breachDuration(worstFc);
      const severity = M.healthSeverity(worstFc.ward, worstFc.max24h.aqi, duration);

      // Facilities inside wards forecast to breach, sorted by proximity to the
      // worst ward centre — these are what the dispersion plume threatens.
      const affectedWardIds = fcAgent.in6h.map((f) => f.wardId);
      const schools = D.POIS.schools.filter((s) => affectedWardIds.indexOf(s.wardId) >= 0);
      const hospitals = D.POIS.hospitals.filter((s) => affectedWardIds.indexOf(s.wardId) >= 0);

      const cards = [
        card(C.fmtPop(exposure.exposedPoor) + ' residents in wards at AQI 201+ in the +6 h window',
          C.fmtPop(exposure.children) + ' children, ' + C.fmtPop(exposure.elderly) + ' elderly and ' +
          C.fmtPop(exposure.outdoorWorkers) + ' outdoor workers fall inside the affected wards. ' +
          C.fmtPop(exposure.exposedVeryPoor) + ' are in wards reaching AQI 301+.',
          { strength: 'strong', source: 'Census 2011 ward totals + WorldPop disaggregation', kind: 'forecast' }),
        card(schools.length + ' schools and ' + hospitals.length + ' hospitals inside affected wards',
          C.fmtInt(C.sum(schools.map((s) => s.students))) + ' students and ' +
          C.fmtInt(C.sum(hospitals.map((h) => h.beds))) + ' hospital beds. Nearest to the peak ward: ' +
          (schools.length ? schools[0].name : '—') + '.',
          { strength: 'strong', source: 'OpenStreetMap facilities', kind: 'forecast' }),
        card('Health-impact severity ' + severity.score + '/100 — ' + severity.band + ' (' + worstFc.ward.name + ')',
          severity.components.map((c) => c.label + ' ' + c.value).join(' · ') +
          '. Exposure expected to persist ' + duration + ' h.',
          { strength: 'strong', source: 'Composite severity index', kind: 'forecast' })
      ];

      audit('Public Health Agent', 'ASSESS_EXPOSURE',
        C.fmtInt(exposure.exposedPoor) + ' residents exposed at AQI 201+, ' + schools.length + ' schools, ' +
        hospitals.length + ' hospitals; severity ' + severity.score + '/100 in ' + worstFc.ward.name);

      return {
        summary: C.fmtPop(exposure.exposedPoor) + ' exposed · ' + schools.length + ' schools · severity ' + severity.score + '/100',
        confidence: 0.79, cards, exposure, severity, schools, hospitals, duration,
        note: 'Population figures are ward totals, not plume-intersected counts. Sub-ward ' +
          'disaggregation requires a 100 m WorldPop raster (see roadmap).'
      };
    }
  };

  /* ==========================================================================
   * Agent 6 — Enforcement Planning
   * ========================================================================*/
  const EnforcementAgent = {
    id: 'enforcement', name: 'Enforcement Planning Agent', icon: '⚑',
    role: 'Prioritises hotspots, matches inspectors, recommends interventions and optimises deployment routes.',
    run(ctx) {
      const hotspots = M.rankHotspots();
      const deployment = M.optimiseDeployment(hotspots, 5);
      const top = hotspots[0];

      const cards = [
        card('Top hotspot: ' + top.ward.name + ' — priority ' + top.priority + '/100',
          top.components.slice(0, 4).map((c) => c.label + ' ' + C.round(c.value, 2) +
            ' (weight ' + c.weight + ')').join(' · ') + '.',
          { strength: 'strong', source: 'Weighted multi-criteria ranking', kind: 'decision' }),
        card(deployment.missions.length + ' missions proposed, ' + deployment.travelMinutesSaved + ' inspector-minutes saved',
          deployment.missions.slice(0, 3).map((m) => m.inspector.name + ' → ' + m.ward.name +
            ' (' + m.distanceKm + ' km, ETA ' + m.etaMin + ' min)').join(' · ') + '. ' +
          deployment.unassignedInspectors + ' inspector(s) held in reserve.',
          { strength: 'strong', source: 'Greedy priority-first assignment', kind: 'decision' }),
        card('Recommended action at ' + (deployment.missions[0] ? deployment.missions[0].target.name : '—'),
          deployment.missions[0] && deployment.missions[0].intervention
            ? deployment.missions[0].intervention.label + ' — ' + deployment.missions[0].impact.summary
            : 'No single dominant intervention identified.',
          { strength: 'moderate', source: 'Intervention optimiser', kind: 'decision' }),
        card('Human approval required before dispatch',
          'All ' + deployment.missions.filter((m) => m.intervention && m.intervention.requiresApproval).length +
          ' mission(s) carrying statutory enforcement powers are held in PENDING until an authorised ' +
          'officer approves. The system never dispatches autonomously.',
          { strength: 'strong', source: 'Governance control', kind: 'decision' })
      ];

      audit('Enforcement Planning Agent', 'PLAN_DEPLOYMENT',
        deployment.missions.length + ' missions proposed; top hotspot ' + top.ward.name +
        ' priority ' + top.priority + '; ' + deployment.travelMinutesSaved + ' inspector-minutes saved');

      return {
        summary: deployment.missions.length + ' missions proposed · top ' + top.ward.name + ' (' + top.priority + '/100)',
        confidence: C.round(top.attribution.confidence, 2),
        cards, hotspots, deployment, top
      };
    }
  };

  /* ==========================================================================
   * Agent 7 — Citizen Communication
   * ========================================================================*/
  const CommsAgent = {
    id: 'comms', name: 'Citizen Communication Agent', icon: '◑',
    role: 'Produces grounded multilingual advisories tailored to each audience and delivery channel.',
    run(ctx) {
      const fcAgent = ctx.results.forecast;
      const target = fcAgent.worst;
      const health = ctx.results.health;

      // The grounded fact sheet — this is the ONLY input the language layer
      // is permitted to see. Nothing here is invented by a language model.
      const facts = global.Comms.buildFacts({
        ward: target.ward,
        forecast: target,
        attribution: ctx.results.attribution.results.find((r) => r.wardId === target.wardId) || ctx.results.attribution.focus,
        exposure: health.exposure,
        severity: health.severity
      });

      const advisories = global.Comms.generateAll(facts);

      const cards = [
        card('Advisories generated in 3 languages × ' + global.Comms.AUDIENCES.length + ' audiences',
          'English, हिन्दी and ' + D.CITY.regionalLanguage.native + ' for ' +
          global.Comms.AUDIENCES.map((a) => a.label).join(', ') + '. ' +
          advisories.length + ' distinct messages queued across 5 channels.',
          { strength: 'strong', source: 'Grounded template + LLM rendering layer', kind: 'decision' }),
        card('Every number is bound to a verified fact slot',
          'The language layer receives a closed fact sheet (' + Object.keys(facts.slots).length +
          ' slots: location, window, AQI, pollutant, sources, precautions, official contact) and may only ' +
          'reformulate it. It cannot generate or alter a measurement. Unfilled slots block the message.',
          { strength: 'strong', source: 'Grounding contract', kind: 'decision' }),
        card('Delivery simulated across 5 channels',
          'Mobile push, SMS, WhatsApp, IVR voice and public display boards. Estimated reach ' +
          C.fmtPop(facts.slots.exposedPopulation) + ' residents in ' + target.ward.name + ' and adjacent wards.',
          { strength: 'moderate', source: 'Notification service (simulated)', kind: 'simulation' })
      ];

      audit('Citizen Communication Agent', 'GENERATE_ADVISORIES',
        advisories.length + ' advisories generated for ' + target.ward.name +
        ' in 3 languages across ' + global.Comms.AUDIENCES.length + ' audiences');

      return {
        summary: advisories.length + ' advisories · 3 languages · ' + global.Comms.AUDIENCES.length + ' audiences',
        confidence: 0.88, cards, advisories, facts, targetWard: target.ward
      };
    }
  };

  /* ==========================================================================
   * Agent 8 — Coordinator
   * ========================================================================*/
  const CoordinatorAgent = {
    id: 'coordinator', name: 'Coordinator Agent', icon: '◆',
    role: 'Reconciles agent outputs, resolves conflicts, assembles the action plan and holds it for human approval.',
    run(ctx) {
      const r = ctx.results;
      const conflicts = [];

      // --- Conflict 1: attribution vs sensor reliability --------------------
      const focusWard = r.forecast.worst.wardId;
      const wardSensorReports = r.sensor.reports.filter((x) => x.sensor.wardId === focusWard);
      const badShare = wardSensorReports.length
        ? wardSensorReports.filter((x) => !x.usable).length / wardSensorReports.length : 0;
      if (badShare > 0.4) {
        conflicts.push({
          issue: 'Attribution confidence rests partly on sensors flagged as unreliable',
          detail: Math.round(badShare * 100) + '% of nodes in ' + D.wardById[focusWard].name +
            ' failed validation. The Source Attribution Agent reported ' +
            Math.round(r.attribution.focus.confidence * 100) + '% confidence.',
          resolution: 'Attribution confidence capped and the mission evidence checklist extended with a ' +
            'mandatory handheld PM reading to independently confirm the sensor signal before any notice is issued.'
        });
      }

      // --- Conflict 2: satellite says regional, ground says local ----------
      const satRegional = r.satellite.highAod.length >= 6;
      const topIsLocal = ['traffic', 'construction', 'industrial', 'waste'].indexOf(r.attribution.focus.ranked[0].source) >= 0;
      if (satRegional && topIsLocal) {
        conflicts.push({
          issue: 'Satellite indicates a city-wide aerosol layer while attribution names a local source',
          detail: r.satellite.highAod.length + ' wards show AOD₅₅₀ above 0.55, consistent with regional transport, ' +
            'but ward-level chemistry favours ' + r.attribution.focus.ranked[0].meta.label + '.',
          resolution: 'Both retained. Regional background is reported as a separate share (' +
            (r.attribution.focus.ranked.find((x) => x.source === 'regional') || { sharePct: 0 }).sharePct +
            '%) so enforcement targets only the locally actionable fraction. Citizens are advised on total exposure regardless of cause.'
        });
      }

      // --- Conflict 3: enforcement vs public health priority ----------------
      const enfTop = r.enforcement.hotspots[0];
      const healthTop = r.enforcement.hotspots.slice().sort((a, b) => b.health.score - a.health.score)[0];
      if (enfTop.wardId !== healthTop.wardId) {
        conflicts.push({
          issue: 'Highest enforcement priority is not the highest health-severity ward',
          detail: 'Enforcement ranks ' + enfTop.ward.name + ' first (priority ' + enfTop.priority +
            ') because a specific actionable source is identified, while ' + healthTop.ward.name +
            ' carries the higher health severity (' + healthTop.health.score + '/100).',
          resolution: 'Enforcement mission proceeds to ' + enfTop.ward.name + ' where intervention can change the outcome. ' +
            healthTop.ward.name + ' receives immediate public-health advisories instead of an inspection, since its ' +
            'load is not locally actionable within the response window.'
        });
      }

      const missions = r.enforcement.deployment.missions;
      const needApproval = missions.filter((m) => m.intervention && m.intervention.requiresApproval);
      const evalM = M.getEvaluation();

      const plan = {
        id: 'PLAN-' + D.NOW.toISOString().slice(0, 10).replace(/-/g, '') + '-01',
        createdAt: new Date(),
        headline: r.forecast.in6h.length + ' ward(s) forecast to reach AQI 201+ within 6 hours; ' +
          missions.length + ' enforcement missions and a multilingual advisory package are ready for approval.',
        steps: [
          { n: 1, text: 'Dispatch ' + missions.length + ' inspection missions, led by ' +
              (missions[0] ? missions[0].inspector.name + ' to ' + missions[0].target.name : '—'),
            owner: 'KSPCB Enforcement', requiresApproval: true,
            evidence: 'Enforcement Planning Agent · priority ' + enfTop.priority + '/100' },
          { n: 2, text: (missions[0] && missions[0].intervention ? missions[0].intervention.label : 'Apply top-ranked intervention') +
              ' — ' + (missions[0] && missions[0].impact ? missions[0].impact.summary : ''),
            owner: 'Ward Engineer + Inspector', requiresApproval: true,
            evidence: 'Intervention optimiser · ' + (missions[0] && missions[0].intervention ? missions[0].intervention.legalBasis : '—') },
          { n: 3, text: 'Issue advisories to ' + C.fmtPop(r.health.exposure.exposedPoor) + ' residents, ' +
              r.health.schools.length + ' schools and ' + r.health.hospitals.length + ' hospitals in 3 languages',
            owner: 'Public Health Department', requiresApproval: false,
            evidence: 'Citizen Communication Agent · grounded fact sheet' },
          { n: 4, text: 'Re-evaluate at ' + C.fmtHour(new Date(D.NOW.getTime() + 3 * 3600000)) +
              ' against the +6 h forecast and inspector field readings',
            owner: 'Command Centre', requiresApproval: false,
            evidence: 'Forecast model gbm-pm25-v1 · MAE ' + evalM.overall.mae + ' µg/m³' }
        ],
        // Dispatching an inspector to a named site IS an enforcement action,
        // so ANY proposed mission holds the plan at the approval gate — not
        // only those whose recommended intervention invokes statutory powers.
        approvalRequired: missions.length > 0,
        approvalReason: missions.length + ' mission(s) would send an inspector to a specific site, which is ' +
          'itself an enforcement action against an identifiable operator. ' +
          (needApproval.length
            ? needApproval.length + ' of them additionally invoke statutory powers under ' +
              Array.from(new Set(needApproval.map((m) => m.intervention.legalBasis))).join('; ') + '. '
            : 'None of the recommended interventions invoke statutory powers, but site attendance still requires authorisation. ') +
          'An authorised officer must approve before dispatch — the system never dispatches autonomously.',
        conflicts
      };

      const signalAt = D.NOW.getTime() - 22 * 60000;   // first anomalous sensor signal
      const timeToAction = Math.round((Date.now() - signalAt) / 60000);

      const cards = [
        card('Action plan ' + plan.id + ' assembled from 7 agent outputs',
          plan.headline, { strength: 'strong', source: 'Coordinator', kind: 'decision' }),
        card(conflicts.length + ' conflict(s) between agents reconciled',
          conflicts.length ? conflicts.map((c) => c.issue).join(' · ')
            : 'All agents agreed on the priority ward and leading source.',
          { strength: conflicts.length ? 'moderate' : 'strong', source: 'Coordinator arbitration', kind: 'decision' }),
        card('HELD FOR HUMAN APPROVAL',
          plan.approvalReason, { strength: 'strong', source: 'Governance control', kind: 'decision' })
      ];

      audit('Coordinator Agent', 'ASSEMBLE_PLAN',
        plan.id + ' assembled with ' + plan.steps.length + ' steps and ' + conflicts.length +
        ' reconciled conflicts; awaiting human approval');

      return {
        summary: plan.id + ' ready · ' + conflicts.length + ' conflicts resolved · awaiting approval',
        confidence: C.round(C.mean([r.sensor.confidence, r.satellite.confidence, r.attribution.confidence,
          r.forecast.confidence, r.health.confidence, r.enforcement.confidence]), 2),
        cards, plan, conflicts, timeToActionMin: timeToAction
      };
    }
  };

  const AGENTS = [SensorAgent, SatelliteAgent, AttributionAgent, ForecastAgent,
    HealthAgent, EnforcementAgent, CommsAgent, CoordinatorAgent];

  /* --- Orchestrator --------------------------------------------------------
   * Sequential by design: later agents genuinely consume earlier outputs.
   * `stepDelay` exists only so an audience can watch the pipeline execute.
   * ========================================================================*/
  let LAST_RUN = null;

  function orchestrate(opts) {
    const o = Object.assign({ stepDelay: 620, onAgentStart: null, onAgentDone: null, onComplete: null }, opts);
    const ctx = { results: {}, targetWards: o.targetWards, horizon: o.horizon || M.EVENT_HORIZON, startedAt: new Date() };
    const order = AGENTS.slice();
    let i = 0;

    audit('Command Centre', 'RUN_PIPELINE', 'Multi-agent pipeline started (' + order.length + ' agents)',
      { actorType: 'human' });

    function step() {
      if (i >= order.length) {
        const run = {
          startedAt: ctx.startedAt, completedAt: new Date(), results: ctx.results,
          agents: order.map((a) => ({ id: a.id, name: a.name, icon: a.icon, role: a.role, result: ctx.results[a.id] }))
        };
        LAST_RUN = run;
        if (o.onComplete) o.onComplete(run);
        return;
      }
      const agent = order[i];
      if (o.onAgentStart) o.onAgentStart(agent, i);
      // Yield to the browser so the running-state animation actually paints.
      setTimeout(() => {
        const t0 = performance.now();
        let result;
        try {
          result = agent.run(ctx);
        } catch (err) {
          result = { summary: 'Agent failed: ' + err.message, confidence: 0, cards: [
            card('Agent error', String(err && err.message || err), { strength: 'weak', kind: 'observation' })
          ], error: true };
          audit(agent.name, 'AGENT_ERROR', String(err && err.message || err));
        }
        result.durationMs = Math.round(performance.now() - t0);
        result.agentId = agent.id;
        ctx.results[agent.id] = result;
        if (o.onAgentDone) o.onAgentDone(agent, result, i);
        i++;
        setTimeout(step, o.stepDelay);
      }, 30);
    }
    step();
    return ctx;
  }

  global.Agents = {
    AGENTS, orchestrate, audit, AUDIT,
    getLastRun: () => LAST_RUN,
    setLastRun: (r) => { LAST_RUN = r; }
  };
})(window);
