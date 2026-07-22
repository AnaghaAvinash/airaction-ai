/* ============================================================================
 * AirAction AI — models.js
 * Numerical services. Nothing in this file uses an LLM.
 *
 *  1. GBM            — histogram gradient-boosted regression trees (LightGBM-style)
 *  2. Forecasting    — ward-level PM2.5/AQI to +72 h, backtested vs persistence
 *  3. Attribution    — evidence-weighted probabilistic source apportionment
 *  4. Dispersion     — Gaussian plume with Briggs urban coefficients
 *  5. Box model      — counterfactual scenario / intervention simulation
 *  6. Exposure       — population and vulnerable-facility impact
 *  7. Enforcement    — hotspot ranking, inspector assignment, routing
 *  8. Optimiser      — intervention ranking with cost / benefit / confidence
 * ==========================================================================*/
(function (global) {
  'use strict';
  const C = global.Core, D = global.Data;

  /* ==========================================================================
   * 1. Histogram gradient boosting machine
   * Exact-split scanning over 32 pre-binned quantile buckets per feature.
   * Squared loss, depth-limited trees, shrinkage. Trains in-browser in ~1 s.
   * ========================================================================*/
  const N_BINS = 32;

  function buildBinEdges(X, n, d) {
    const edges = [];
    for (let f = 0; f < d; f++) {
      const col = new Float64Array(n);
      for (let i = 0; i < n; i++) col[i] = X[i * d + f];
      col.sort();
      const e = [];
      for (let b = 1; b < N_BINS; b++) {
        const v = col[Math.min(n - 1, Math.floor((b / N_BINS) * n))];
        if (!e.length || v > e[e.length - 1]) e.push(v);
      }
      edges.push(e.length ? e : [col[0]]);
    }
    return edges;
  }

  function binMatrix(X, n, d, edges) {
    const bins = new Uint8Array(n * d);
    for (let f = 0; f < d; f++) {
      const e = edges[f], m = e.length;
      for (let i = 0; i < n; i++) {
        const v = X[i * d + f];
        let lo = 0, hi = m;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (v > e[mid]) lo = mid + 1; else hi = mid; }
        bins[i * d + f] = lo;
      }
    }
    return bins;
  }

  function binOf(v, e) {
    let lo = 0, hi = e.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (v > e[mid]) lo = mid + 1; else hi = mid; }
    return lo;
  }

  /** Grow one regression tree over `idx` against residuals `g`. */
  function growTree(bins, g, idx, n, d, maxDepth, minLeaf, lambda) {
    function leaf(rows) {
      let s = 0;
      for (let i = 0; i < rows.length; i++) s += g[rows[i]];
      return { value: s / (rows.length + lambda) };
    }
    function build(rows, depth) {
      if (depth >= maxDepth || rows.length < minLeaf * 2) return leaf(rows);

      let total = 0;
      for (let i = 0; i < rows.length; i++) total += g[rows[i]];
      const parentGain = (total * total) / rows.length;

      let best = null;
      const histSum = new Float64Array(N_BINS + 1);
      const histCnt = new Float64Array(N_BINS + 1);
      for (let f = 0; f < d; f++) {
        histSum.fill(0); histCnt.fill(0);
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i], b = bins[r * d + f];
          histSum[b] += g[r]; histCnt[b] += 1;
        }
        let cumS = 0, cumC = 0;
        for (let b = 0; b < N_BINS; b++) {
          cumS += histSum[b]; cumC += histCnt[b];
          const rightC = rows.length - cumC;
          if (cumC < minLeaf || rightC < minLeaf) continue;
          const rightS = total - cumS;
          const gain = (cumS * cumS) / cumC + (rightS * rightS) / rightC - parentGain;
          if (!best || gain > best.gain) best = { gain, feature: f, bin: b };
        }
      }
      if (!best || best.gain <= 1e-7) return leaf(rows);

      const L = [], R = [];
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        (bins[r * d + best.feature] <= best.bin ? L : R).push(r);
      }
      if (!L.length || !R.length) return leaf(rows);
      return {
        feature: best.feature, bin: best.bin, gain: best.gain,
        left: build(L, depth + 1), right: build(R, depth + 1)
      };
    }
    return build(idx, 0);
  }

  function treePredictBinned(node, bins, row, d) {
    while (node.left) node = bins[row * d + node.feature] <= node.bin ? node.left : node.right;
    return node.value;
  }
  function treePredictRaw(node, x, edges) {
    while (node.left) node = binOf(x[node.feature], edges[node.feature]) <= node.bin ? node.left : node.right;
    return node.value;
  }

  /**
   * Train a GBM. Returns a model object with predict(featureVector) and
   * per-feature gain importances (used by the "drivers" panel in the UI).
   */
  function trainGBM(X, y, n, d, opts) {
    const o = Object.assign({ rounds: 120, lr: 0.09, maxDepth: 3, minLeaf: 24, lambda: 1.0 }, opts);
    const edges = buildBinEdges(X, n, d);
    const bins = binMatrix(X, n, d, edges);

    let base = 0;
    for (let i = 0; i < n; i++) base += y[i];
    base /= n;

    const pred = new Float64Array(n).fill(base);
    const resid = new Float64Array(n);
    const idx = new Int32Array(n);
    for (let i = 0; i < n; i++) idx[i] = i;
    const rowsAll = Array.from(idx);

    const trees = [];
    const importance = new Float64Array(d);
    for (let r = 0; r < o.rounds; r++) {
      for (let i = 0; i < n; i++) resid[i] = y[i] - pred[i];
      const tree = growTree(bins, resid, rowsAll, n, d, o.maxDepth, o.minLeaf, o.lambda);
      (function walk(nd) {
        if (!nd.left) return;
        importance[nd.feature] += nd.gain;
        walk(nd.left); walk(nd.right);
      })(tree);
      for (let i = 0; i < n; i++) pred[i] += o.lr * treePredictBinned(tree, bins, i, d);
      trees.push(tree);
    }

    const impTotal = importance.reduce((a, b) => a + b, 0) || 1;
    return {
      base, lr: o.lr, trees, edges, d, rounds: o.rounds, maxDepth: o.maxDepth,
      importance: Array.from(importance, (v) => v / impTotal),
      predict(x) {
        let p = this.base;
        for (let t = 0; t < this.trees.length; t++) p += this.lr * treePredictRaw(this.trees[t], x, this.edges);
        return p;
      }
    };
  }

  /* ==========================================================================
   * 2. Forecasting service
   * ========================================================================*/
  const FEATURES = [
    'horizon_h', 'pm25_lag0', 'pm25_lag1', 'pm25_lag3', 'pm25_lag24',
    'pm25_roll24_mean', 'pm25_roll24_max', 'target_hour_sin', 'target_hour_cos',
    'is_weekend', 'fc_wind_speed', 'fc_wind_sin', 'fc_wind_cos', 'fc_mixing_height',
    'fc_ventilation', 'fc_temp', 'fc_humidity', 'fc_rainfall', 'traffic_index',
    'construction_index', 'industrial_index', 'waste_index', 'traffic_diurnal_target',
    'city_mean_pm25', 'upwind_load', 'satellite_aod'
  ];
  const FEATURE_LABELS = {
    horizon_h: 'Forecast horizon', pm25_lag0: 'Current PM2.5', pm25_lag1: 'PM2.5 one hour ago',
    pm25_lag3: 'PM2.5 three hours ago', pm25_lag24: 'PM2.5 same hour yesterday',
    pm25_roll24_mean: '24 h mean PM2.5', pm25_roll24_max: '24 h peak PM2.5',
    target_hour_sin: 'Time of day (cyclical)', target_hour_cos: 'Time of day (cyclical)',
    is_weekend: 'Weekend indicator', fc_wind_speed: 'Forecast wind speed',
    fc_wind_sin: 'Forecast wind direction', fc_wind_cos: 'Forecast wind direction',
    fc_mixing_height: 'Forecast mixing height', fc_ventilation: 'Ventilation coefficient',
    fc_temp: 'Forecast temperature', fc_humidity: 'Forecast humidity',
    fc_rainfall: 'Forecast rainfall', traffic_index: 'Ward traffic intensity',
    construction_index: 'Ward construction intensity', industrial_index: 'Ward industrial intensity',
    waste_index: 'Ward waste-burning propensity', traffic_diurnal_target: 'Traffic profile at target hour',
    city_mean_pm25: 'City-wide mean PM2.5', upwind_load: 'Upwind pollution load',
    satellite_aod: 'Satellite aerosol optical depth'
  };
  const HORIZONS = [1, 3, 6, 12, 24, 48, 72];
  // "Notable pollution event" line. Nominally PM2.5 90 (the point at which
  // CPCB AQI enters "Poor"), but it tracks D.EMISSION_SCALE so that when the
  // city is dialled into a lower severity band the forecaster, hotspot ranking
  // and exposure-duration logic still detect the *relatively* elevated hours
  // rather than going silent. At scale 1.0 this is the original 90.
  const EVENT_THRESHOLD_PM25 = 90 * D.EMISSION_SCALE;

  const aodByWard = {};
  D.SATELLITE.aod.forEach((a) => { aodByWard[a.wardId] = a.aod550; });

  /** City-mean PM2.5 cache, and upwind-load cache, per hour offset. */
  /**
   * EVENT_HORIZON — the hour within the next 6 h at which the city-wide load
   * peaks. Attribution, exposure and enforcement all default to this hour
   * rather than an arbitrary fixed offset, so the operator is always looking
   * at the moment that actually matters rather than a round number.
   */
  const EVENT_HORIZON = (function () {
    let best = 1, bestVal = -1;
    for (let h = 1; h <= 6; h++) {
      const v = C.mean(D.WARDS.map((w) => D.truthAt(w.id, h).pm25));
      if (v > bestVal) { bestVal = v; best = h; }
    }
    return best;
  })();

  const cityMeanCache = {}, upwindCache = {};
  function cityMeanPm25(h) {
    if (cityMeanCache[h] == null) {
      cityMeanCache[h] = C.mean(D.WARDS.map((w) => D.truthAt(w.id, h).pm25));
    }
    return cityMeanCache[h];
  }
  function upwindLoad(ward, h) {
    const key = ward.id + ':' + h;
    if (upwindCache[key] == null) {
      const met = D.weatherAt(h);
      let load = 0;
      D.WARDS.forEach((o) => {
        if (o.id === ward.id) return;
        load += D.transportWeight(o, ward, met) * D.truthAt(o.id, h).pm25;
      });
      upwindCache[key] = load;
    }
    return upwindCache[key];
  }

  /** Assemble the feature vector for (ward, origin hour t, horizon h). */
  function buildFeatures(ward, t, h) {
    const met = D.weatherAt(t + h);
    const targetDate = D.hourToDate(t + h);
    const targetHour = targetDate.getHours();
    const dow = targetDate.getDay();

    let roll = 0, rollMax = 0;
    for (let k = 0; k < 24; k++) {
      const v = D.truthAt(ward.id, t - k).pm25;
      roll += v; if (v > rollMax) rollMax = v;
    }
    const windRad = met.windDir * Math.PI / 180;

    return [
      h,
      D.truthAt(ward.id, t).pm25,
      D.truthAt(ward.id, t - 1).pm25,
      D.truthAt(ward.id, t - 3).pm25,
      D.truthAt(ward.id, t - 24).pm25,
      roll / 24, rollMax,
      Math.sin(targetHour / 24 * 2 * Math.PI), Math.cos(targetHour / 24 * 2 * Math.PI),
      dow === 0 || dow === 6 ? 1 : 0,
      met.windSpeed, Math.sin(windRad), Math.cos(windRad),
      met.mixingHeight, met.windSpeed * met.mixingHeight,
      met.temp, met.humidity, met.rainfall,
      ward.landUse.traffic, ward.landUse.construction,
      ward.landUse.industrial, ward.landUse.waste,
      D.diurnalTraffic(targetHour),
      cityMeanPm25(t),
      upwindLoad(ward, t),
      aodByWard[ward.id] || 0.3
    ];
  }

  let FORECAST_MODEL = null;
  let FORECAST_EVAL = null;
  let FORECAST_CACHE = null;

  /**
   * Train on a chronological split of the historical record and evaluate
   * honestly on held-out later hours against a persistence baseline.
   */
  function trainForecaster(onProgress) {
    const d = FEATURES.length;
    const originStart = -D.HOURS_HISTORY + 30;
    const originEnd = -Math.max.apply(null, HORIZONS) - 1;
    const origins = [];
    for (let t = originStart; t <= originEnd; t += 3) origins.push(t);

    // Chronological holdout: last 25% of origin times are never trained on.
    const splitAt = Math.floor(origins.length * 0.75);
    const trainOrigins = origins.slice(0, splitAt);
    const testOrigins = origins.slice(splitAt);

    function assemble(originList) {
      const rows = originList.length * D.WARDS.length * HORIZONS.length;
      const X = new Float64Array(rows * d);
      const y = new Float64Array(rows);
      const meta = new Array(rows);
      let i = 0;
      originList.forEach((t) => {
        D.WARDS.forEach((w) => {
          HORIZONS.forEach((h) => {
            const f = buildFeatures(w, t, h);
            for (let k = 0; k < d; k++) X[i * d + k] = f[k];
            y[i] = D.truthAt(w.id, t + h).pm25;
            meta[i] = { wardId: w.id, t, h, persistence: f[1] };
            i++;
          });
        });
      });
      return { X, y, meta, n: rows };
    }

    if (onProgress) onProgress('Assembling training matrix…');
    const tr = assemble(trainOrigins);
    const te = assemble(testOrigins);

    if (onProgress) onProgress('Fitting gradient-boosted trees (' + C.fmtInt(tr.n) + ' rows)…');
    const t0 = performance.now();
    const model = trainGBM(tr.X, tr.y, tr.n, d, { rounds: 130, lr: 0.09, maxDepth: 4, minLeaf: 30 });
    const trainMs = Math.round(performance.now() - t0);

    if (onProgress) onProgress('Backtesting against persistence baseline…');

    // --- Evaluation, overall and per horizon --------------------------------
    const byHorizon = {};
    HORIZONS.forEach((h) => {
      byHorizon[h] = { n: 0, absM: 0, sqM: 0, absP: 0, sqP: 0, resid: [], tp: 0, fp: 0, fn: 0, tn: 0, pTP: 0, pFP: 0, pFN: 0 };
    });

    const x = new Float64Array(d);
    for (let i = 0; i < te.n; i++) {
      for (let k = 0; k < d; k++) x[k] = te.X[i * d + k];
      const yhat = Math.max(2, model.predict(x));
      const yt = te.y[i];
      const m = te.meta[i];
      const b = byHorizon[m.h];
      const eM = yhat - yt, eP = m.persistence - yt;
      b.n++;
      b.absM += Math.abs(eM); b.sqM += eM * eM;
      b.absP += Math.abs(eP); b.sqP += eP * eP;
      b.resid.push(eM);

      const actualEvent = yt >= EVENT_THRESHOLD_PM25;
      const predEvent = yhat >= EVENT_THRESHOLD_PM25;
      if (actualEvent && predEvent) b.tp++;
      else if (!actualEvent && predEvent) b.fp++;
      else if (actualEvent && !predEvent) b.fn++;
      else b.tn++;
      const persEvent = m.persistence >= EVENT_THRESHOLD_PM25;
      if (actualEvent && persEvent) b.pTP++;
      else if (!actualEvent && persEvent) b.pFP++;
      else if (actualEvent && !persEvent) b.pFN++;
    }

    const horizonMetrics = HORIZONS.map((h) => {
      const b = byHorizon[h];
      b.resid.sort((p, q) => p - q);
      const q = (f) => b.resid[C.clamp(Math.floor(f * b.resid.length), 0, b.resid.length - 1)];
      const mae = b.absM / b.n, rmse = Math.sqrt(b.sqM / b.n);
      const maeP = b.absP / b.n, rmseP = Math.sqrt(b.sqP / b.n);
      return {
        horizon: h, n: b.n,
        mae: C.round(mae, 2), rmse: C.round(rmse, 2),
        baselineMae: C.round(maeP, 2), baselineRmse: C.round(rmseP, 2),
        maeImprovementPct: C.round((1 - mae / maeP) * 100, 1),
        rmseImprovementPct: C.round((1 - rmse / rmseP) * 100, 1),
        // Empirical prediction interval from held-out residual quantiles.
        pi80: [C.round(q(0.10), 1), C.round(q(0.90), 1)],
        pi50: [C.round(q(0.25), 1), C.round(q(0.75), 1)],
        precision: b.tp + b.fp ? C.round(b.tp / (b.tp + b.fp), 3) : null,
        recall: b.tp + b.fn ? C.round(b.tp / (b.tp + b.fn), 3) : null,
        f1: b.tp ? C.round(2 * b.tp / (2 * b.tp + b.fp + b.fn), 3) : 0,
        falseAlertRate: b.fp + b.tn ? C.round(b.fp / (b.fp + b.tn), 3) : 0,
        baselineRecall: b.pTP + b.pFN ? C.round(b.pTP / (b.pTP + b.pFN), 3) : null,
        baselinePrecision: b.pTP + b.pFP ? C.round(b.pTP / (b.pTP + b.pFP), 3) : null
      };
    });

    const agg = (key) => C.mean(horizonMetrics.map((m) => m[key]));
    const tot = HORIZONS.reduce((a, h) => {
      const b = byHorizon[h];
      a.tp += b.tp; a.fp += b.fp; a.fn += b.fn; a.tn += b.tn;
      a.absM += b.absM; a.sqM += b.sqM; a.absP += b.absP; a.sqP += b.sqP; a.n += b.n;
      return a;
    }, { tp: 0, fp: 0, fn: 0, tn: 0, absM: 0, sqM: 0, absP: 0, sqP: 0, n: 0 });

    const importance = model.importance
      .map((v, i) => ({ feature: FEATURES[i], label: FEATURE_LABELS[FEATURES[i]], gain: C.round(v, 4) }))
      .sort((a, b) => b.gain - a.gain);

    FORECAST_MODEL = model;
    FORECAST_EVAL = {
      algorithm: 'Histogram gradient-boosted regression trees',
      hyperparams: { rounds: model.rounds, learningRate: model.lr, maxDepth: model.maxDepth, bins: N_BINS, loss: 'squared error' },
      features: FEATURES.length, trainRows: tr.n, testRows: te.n,
      trainMs, trainedAt: new Date(),
      split: 'chronological 75 / 25 — test window never seen in training',
      overall: {
        mae: C.round(tot.absM / tot.n, 2), rmse: C.round(Math.sqrt(tot.sqM / tot.n), 2),
        baselineMae: C.round(tot.absP / tot.n, 2), baselineRmse: C.round(Math.sqrt(tot.sqP / tot.n), 2),
        maeImprovementPct: C.round((1 - (tot.absM / tot.n) / (tot.absP / tot.n)) * 100, 1),
        rmseImprovementPct: C.round((1 - Math.sqrt(tot.sqM / tot.n) / Math.sqrt(tot.sqP / tot.n)) * 100, 1),
        precision: C.round(tot.tp / Math.max(1, tot.tp + tot.fp), 3),
        recall: C.round(tot.tp / Math.max(1, tot.tp + tot.fn), 3),
        falseAlertRate: C.round(tot.fp / Math.max(1, tot.fp + tot.tn), 3),
        eventThreshold: EVENT_THRESHOLD_PM25
      },
      horizons: horizonMetrics, importance,
      limitations: [
        'Trained on 21 days of seeded simulation, not on measured CPCB history.',
        'Prediction intervals are empirical residual quantiles, not a calibrated probabilistic model.',
        'Assumes the ward sensor network stays in its current configuration.',
        'Weather at the target hour is treated as PERFECTLY KNOWN. This is the single biggest ' +
          'optimism in the evaluation: long-horizon skill stays high and prediction intervals stay ' +
          'roughly flat instead of fanning out. With real NWP error the +48 h and +72 h bands would ' +
          'be materially wider and the headline improvement over persistence would shrink.'
      ]
    };
    return { model, evaluation: FORECAST_EVAL, importance: importance.map((i) => i.feature) };
  }

  /** Per-hour forecast for one ward, origin = now. */
  function forecastWard(wardId) {
    const ward = D.wardById[wardId];
    const hMetrics = {};
    FORECAST_EVAL.horizons.forEach((m) => { hMetrics[m.horizon] = m; });

    /** Interpolate the empirical interval width between trained horizons. */
    function interval(h) {
      let lo = HORIZONS[0], hi = HORIZONS[HORIZONS.length - 1];
      for (let i = 0; i < HORIZONS.length - 1; i++) {
        if (h >= HORIZONS[i] && h <= HORIZONS[i + 1]) { lo = HORIZONS[i]; hi = HORIZONS[i + 1]; break; }
      }
      if (h <= HORIZONS[0]) { lo = hi = HORIZONS[0]; }
      if (h >= HORIZONS[HORIZONS.length - 1]) { lo = hi = HORIZONS[HORIZONS.length - 1]; }
      const a = hMetrics[lo].pi80, b = hMetrics[hi].pi80;
      const f = hi === lo ? 0 : (h - lo) / (hi - lo);
      return [C.lerp(a[0], b[0], f), C.lerp(a[1], b[1], f)];
    }

    const now = D.wardObservation(wardId, 0);
    const points = [{
      h: 0, date: D.hourToDate(0), kind: 'observation',
      pm25: now.pm25, aqi: now.aqi, category: now.category,
      lower: now.pm25, upper: now.pm25, lowerAqi: now.aqi, upperAqi: now.aqi
    }];

    const x = new Float64Array(FEATURES.length);
    for (let h = 1; h <= D.HOURS_FUTURE; h++) {
      const f = buildFeatures(ward, 0, h);
      for (let k = 0; k < f.length; k++) x[k] = f[k];
      const pm25 = Math.max(3, FORECAST_MODEL.predict(x));
      const [rLo, rHi] = interval(h);
      const lower = Math.max(2, pm25 - Math.abs(rLo));
      const upper = pm25 + Math.abs(rHi);

      // Co-pollutants scaled from the current observed mix — clearly a
      // simplification, surfaced in the model-assumptions panel.
      const ratio = pm25 / Math.max(1, now.pm25);
      const conc = {
        pm25, pm10: now.pm10 * (0.55 + 0.45 * ratio), no2: now.no2 * (0.6 + 0.4 * ratio),
        so2: now.so2, co: now.co * (0.6 + 0.4 * ratio), o3: now.o3
      };
      const a = C.computeAQI(conc);
      points.push({
        h, date: D.hourToDate(h), kind: 'forecast',
        pm25: C.round(pm25, 1), aqi: a.aqi, primary: a.primary,
        category: C.aqiCategory(a.aqi),
        lower: C.round(lower, 1), upper: C.round(upper, 1),
        lowerAqi: C.computeAQI({ pm25: lower }).aqi,
        upperAqi: C.computeAQI({ pm25: upper }).aqi
      });
    }

    const fc = points.filter((p) => p.kind === 'forecast');
    const peak = fc.reduce((a, b) => (b.aqi > a.aqi ? b : a), fc[0]);
    const first24 = fc.filter((p) => p.h <= 24);
    const breach = first24.find((p) => p.pm25 >= EVENT_THRESHOLD_PM25);

    return {
      wardId, ward, points, peak,
      breach: breach || null,
      peakIn6h: fc.filter((p) => p.h <= 6).reduce((a, b) => (b.aqi > a.aqi ? b : a), fc[0]),
      max24h: first24.reduce((a, b) => (b.aqi > a.aqi ? b : a), first24[0]),
      generatedAt: new Date(),
      modelId: 'gbm-pm25-v1'
    };
  }

  function forecastAll() {
    if (FORECAST_CACHE) return FORECAST_CACHE;
    FORECAST_CACHE = {};
    D.WARDS.forEach((w) => { FORECAST_CACHE[w.id] = forecastWard(w.id); });
    return FORECAST_CACHE;
  }

  /**
   * Local driver attribution for a single forecast point: perturb each feature
   * group to its historical median and measure the change in prediction.
   * This is an ablation-style explanation, not a SHAP decomposition.
   */
  function forecastDrivers(wardId, h) {
    const ward = D.wardById[wardId];
    const f = buildFeatures(ward, 0, h);
    const x = new Float64Array(f);
    const basePred = FORECAST_MODEL.predict(x);

    const groups = [
      { label: 'Recent PM2.5 trend', idx: [1, 2, 3, 4, 5, 6] },
      { label: 'Wind & ventilation', idx: [10, 11, 12, 13, 14] },
      { label: 'Time of day / weekday', idx: [7, 8, 9, 22] },
      { label: 'Temperature & humidity', idx: [15, 16] },
      { label: 'Ward source profile', idx: [18, 19, 20, 21] },
      { label: 'Upwind transport', idx: [24] },
      { label: 'City-wide / regional level', idx: [23] },
      { label: 'Satellite aerosol', idx: [25] }
    ];

    // Neutral reference = mean over all wards at this hour.
    const ref = new Float64Array(FEATURES.length);
    D.WARDS.forEach((w) => {
      const g = buildFeatures(w, 0, h);
      for (let k = 0; k < g.length; k++) ref[k] += g[k] / D.WARDS.length;
    });

    return groups.map((grp) => {
      const probe = new Float64Array(x);
      grp.idx.forEach((i) => { probe[i] = ref[i]; });
      const delta = basePred - FORECAST_MODEL.predict(probe);
      return { label: grp.label, deltaPm25: C.round(delta, 1), direction: delta >= 0 ? 'raises' : 'lowers' };
    }).sort((a, b) => Math.abs(b.deltaPm25) - Math.abs(a.deltaPm25));
  }

  /* ==========================================================================
   * 3. Source attribution
   * Evidence-weighted apportionment. Each source category accumulates score
   * from independent evidence lines; confidence reflects how well those lines
   * agree and how trustworthy the underlying feeds are.
   * ========================================================================*/
  const SOURCE_META = {
    traffic:      { label: 'Vehicular traffic', color: '#F2C037', icon: '▮' },
    construction: { label: 'Construction & road dust', color: '#E8944A', icon: '▲' },
    industrial:   { label: 'Industrial activity', color: '#E4463C', icon: '⬢' },
    waste:        { label: 'Open waste burning', color: '#C065D6', icon: '✶' },
    regional:     { label: 'Regional background', color: '#5C8DBF', icon: '≈' }
  };

  function attribute(wardId, h) {
    const ward = D.wardById[wardId];
    const obs = D.wardObservation(wardId, h || 0);
    const met = D.weatherAt(h || 0);
    const hour = D.hourToDate(h || 0).getHours();
    const evidence = { traffic: [], construction: [], industrial: [], waste: [], regional: [] };
    const score = { traffic: 0, construction: 0, industrial: 0, waste: 0, regional: 0 };

    function add(cat, label, detail, weight, adapterId, strength) {
      score[cat] += weight;
      evidence[cat].push({
        label, detail, weight: C.round(weight, 2),
        source: D.adapterById[adapterId] ? D.adapterById[adapterId].name : adapterId,
        adapterId, strength: strength || (weight > 12 ? 'strong' : weight > 5 ? 'moderate' : 'weak')
      });
    }

    /* --- Traffic ---------------------------------------------------------*/
    const trafficDiurnal = D.diurnalTraffic(hour);
    const localCorridors = D.SOURCES.corridors.filter((c) => c.wardIds.indexOf(wardId) >= 0);
    const trafficBase = ward.landUse.traffic * trafficDiurnal * 34;
    add('traffic', 'Land-use traffic intensity × time-of-day profile',
      'Ward traffic index ' + C.round(ward.landUse.traffic, 2) + ' at ' + String(hour).padStart(2, '0') +
      ':00 (profile factor ' + C.round(trafficDiurnal, 2) + ')', trafficBase, 'traffic');
    if (localCorridors.length) {
      const aadt = C.sum(localCorridors.map((c) => c.aadt));
      const cong = C.mean(localCorridors.map((c) => c.congestionNow));
      add('traffic', localCorridors.length + ' major corridor(s) inside ward',
        C.fmtInt(aadt) + ' AADT, current congestion index ' + C.round(cong, 2) +
        ' — ' + localCorridors.map((c) => c.name).join('; '), aadt / 9000 * cong, 'traffic');
    }
    // NO2 is a near-exclusive combustion tracer: a high NO2:PM2.5 ratio points
    // to fresh vehicle exhaust rather than dust.
    const no2Ratio = obs.no2 / Math.max(1, obs.pm25);
    if (no2Ratio > 0.42) {
      add('traffic', 'Elevated NO₂ : PM2.5 ratio (combustion tracer)',
        'Ratio ' + C.round(no2Ratio, 2) + ' exceeds the 0.42 dust-dominated threshold, indicating fresh exhaust',
        (no2Ratio - 0.42) * 52, 'cpcb', 'strong');
    }
    const s5p = D.SATELLITE.s5p.find((s) => s.wardId === wardId);
    if (s5p && s5p.no2Column > 3.6e-5 && s5p.qaValue > 0.5) {
      add('traffic', 'Sentinel-5P tropospheric NO₂ column elevated',
        'Column ' + s5p.no2Column.toExponential(2) + ' mol/m² (QA ' + s5p.qaValue +
        ', cloud fraction ' + s5p.cloudFraction + ')', 11, 's5p', 'moderate');
    }

    /* --- Construction ----------------------------------------------------*/
    const sites = D.SOURCES.construction.filter((c) => c.wardId === wardId && c.activeNow);
    const uncovered = sites.filter((c) => !c.dustControlDeclared);
    const conBase = ward.landUse.construction * D.diurnalConstruction(hour) * 26;
    add('construction', 'Active permitted construction in ward',
      sites.length + ' active site(s), ' + C.fmtInt(C.sum(sites.map((s) => s.areaSqm))) +
      ' m² total built-up area under works', conBase, 'permits');
    if (uncovered.length) {
      add('construction', uncovered.length + ' site(s) without declared dust control',
        'Permits lacking barricading/sprinkler declaration: ' +
        uncovered.slice(0, 3).map((s) => s.permitId).join(', ') +
        (uncovered.length > 3 ? ' +' + (uncovered.length - 3) + ' more' : ''),
        uncovered.length * 6.5, 'permits', 'strong');
    }
    // A wide PM10:PM2.5 spread is the classic mechanical-dust fingerprint.
    const coarseRatio = obs.pm10 / Math.max(1, obs.pm25);
    if (coarseRatio > 2.05) {
      add('construction', 'Coarse-dominated PM10 : PM2.5 ratio',
        'Ratio ' + C.round(coarseRatio, 2) + ' above the 2.05 mechanical-dust threshold', (coarseRatio - 2.05) * 40, 'cpcb', 'strong');
    }

    /* --- Industrial ------------------------------------------------------*/
    const localInd = D.SOURCES.industrial.filter((s) => s.wardId === wardId);
    const upwindInd = D.SOURCES.industrial.filter((s) => {
      if (s.wardId === wardId) return false;
      return D.transportWeight(D.wardById[s.wardId], ward, met) > 0.08;
    });
    if (localInd.length) {
      add('industrial', localInd.length + ' industrial estate(s) within ward',
        localInd.map((s) => s.name + ' (' + s.units + ' units, ' + s.category + ')').join('; '),
        C.sum(localInd.map((s) => s.estimatedPm25Gs)) * 2.4, 'industry');
    }
    upwindInd.forEach((s) => {
      const wgt = D.transportWeight(D.wardById[s.wardId], ward, met);
      add('industrial', 'Upwind estate: ' + s.name,
        'Located in ' + D.wardById[s.wardId].name + ', ' +
        C.round(C.kmBetween(D.wardById[s.wardId].centroid, ward.centroid), 1) +
        ' km upwind on ' + met.windFrom + ' wind at ' + met.windSpeed + ' m/s (transport weight ' +
        C.round(wgt, 2) + ')', wgt * s.estimatedPm25Gs * 5.5, 'industry', wgt > 0.3 ? 'strong' : 'moderate');
    });
    // SO2 is largely industrial in an Indian city with BS-VI low-sulphur fuel.
    if (obs.so2 > 14) {
      add('industrial', 'SO₂ above urban baseline',
        C.round(obs.so2, 1) + ' µg/m³ against a ~8 µg/m³ traffic-only baseline, consistent with fuel/stack combustion',
        (obs.so2 - 14) * 1.8, 'cpcb', 'moderate');
    }

    /* --- Waste burning ---------------------------------------------------*/
    const recentComplaints = D.SOURCES.complaints.filter((c) => c.wardId === wardId && c.hoursAgo <= 14);
    const fires = D.SATELLITE.thermal.filter((t) => t.wardId === wardId);
    const wasteBase = ward.landUse.waste * D.diurnalWaste(hour) * 18;
    add('waste', 'Ward waste-burning propensity × evening profile',
      'Propensity ' + C.round(ward.landUse.waste, 2) + ', evening burn factor ' +
      C.round(D.diurnalWaste(hour), 2), wasteBase, 'complaints');
    if (recentComplaints.length) {
      add('waste', recentComplaints.length + ' citizen complaint(s) in last 14 h',
        recentComplaints.slice(0, 2).map((c) => '"' + c.text + '" (' + c.channel + ', ' +
          C.round(c.hoursAgo, 1) + ' h ago' + (c.verified ? ', field-verified' : ', unverified') + ')').join(' · '),
        recentComplaints.length * 4.2 + recentComplaints.filter((c) => c.verified).length * 3, 'complaints');
    }
    fires.forEach((f) => {
      add('waste', 'Satellite thermal anomaly detected',
        f.satellite + ' FRP ' + f.frpMw + ' MW, brightness ' + f.brightnessK + ' K, ' +
        f.confidence + ' confidence, ' + C.fmtHour(f.detectedAt),
        f.frpMw * (f.confidence === 'nominal' ? 1.5 : 0.6), 'modis',
        f.confidence === 'nominal' ? 'strong' : 'weak');
    });

    /* --- Regional background --------------------------------------------*/
    // Floor of the city-wide distribution approximates the non-local load.
    // The city-wide floor is NOT purely regional: every ward has some traffic
    // and dust of its own, so a naive floor double-counts ubiquitous local
    // activity and inflates the regional share. We discount it by an assumed
    // ubiquitous-local fraction, and state that assumption in the evidence
    // text so the operator can see and challenge it.
    const UBIQUITOUS_LOCAL_FRACTION = 0.78;
    const cityPm = D.WARDS.map((w) => D.truthAt(w.id, h || 0).pm25).sort((a, b) => a - b);
    const floor = cityPm[Math.floor(cityPm.length * 0.15)];
    const regionalEstimate = floor * (1 - UBIQUITOUS_LOCAL_FRACTION);
    add('regional', 'City-wide PM2.5 floor (15th percentile across wards)',
      C.round(floor, 1) + ' µg/m³ present even in the least-affected wards. Discounted by an assumed ' +
      Math.round(UBIQUITOUS_LOCAL_FRACTION * 100) + '% ubiquitous-local contribution (traffic and dust exist ' +
      'in every ward), giving ' + C.round(regionalEstimate, 1) + ' µg/m³ of genuinely regional/transboundary load',
      regionalEstimate, 'cpcb');
    const aod = aodByWard[wardId];
    if (aod > 0.55) {
      add('regional', 'Elevated satellite aerosol optical depth',
        'MODIS AOD₅₅₀ = ' + aod + ' indicates a column-wide aerosol layer, not only surface sources',
        (aod - 0.55) * 26, 'modis', 'moderate');
    }
    if (met.mixingHeight < 300) {
      add('regional', 'Shallow mixing height concentrating all sources',
        met.mixingHeight + ' m boundary layer (stability class ' + met.stability +
        ') traps emissions near the surface', 6, 'weather', 'moderate');
    }

    /* --- Normalise to shares --------------------------------------------*/
    const total = C.sum(Object.values(score)) || 1;
    const ranked = Object.keys(score).map((k) => ({
      source: k, meta: SOURCE_META[k],
      sharePct: C.round((score[k] / total) * 100, 1),
      rawScore: C.round(score[k], 2),
      evidence: evidence[k].sort((a, b) => b.weight - a.weight)
    })).sort((a, b) => b.sharePct - a.sharePct);

    /* --- Confidence ------------------------------------------------------
     * Four independent components, shown separately so an operator can see
     * exactly why a number is or is not trustworthy.                        */
    const wardSensors = D.SENSORS.filter((s) => s.wardId === wardId);
    const healthySensors = wardSensors.filter((s) => !s.fault).length;
    const sensorQuality = wardSensors.length
      ? C.clamp(0.35 + 0.65 * (healthySensors / wardSensors.length) +
          (wardSensors.some((s) => s.kind === 'caaqms') ? 0.14 : 0), 0.2, 1)
      : 0.28;
    const evidenceCount = C.sum(Object.values(evidence).map((e) => e.length));
    const evidenceBreadth = C.clamp(evidenceCount / 12, 0.25, 1);
    const distinctFeeds = new Set();
    Object.values(evidence).forEach((arr) => arr.forEach((e) => distinctFeeds.add(e.adapterId)));
    const corroboration = C.clamp(distinctFeeds.size / 6, 0.25, 1);
    // A dominant single source is easier to call than an even 5-way split.
    const separation = C.clamp((ranked[0].sharePct - ranked[1].sharePct) / 30, 0.15, 1);
    const windSteady = C.clamp(met.windSpeed / 3.0, 0.3, 1);

    const confidence = C.round(
      C.clamp(0.30 + 0.22 * sensorQuality + 0.18 * evidenceBreadth + 0.15 * corroboration +
        0.09 * separation + 0.10 * windSteady, 0.28, 0.93), 2);

    return {
      wardId, ward, h: h || 0, at: D.hourToDate(h || 0),
      observation: obs, met, ranked, confidence,
      confidenceComponents: [
        { label: 'Sensor coverage & health', value: C.round(sensorQuality, 2),
          detail: healthySensors + ' of ' + wardSensors.length + ' ward sensors healthy' +
            (wardSensors.some((s) => s.kind === 'caaqms') ? ', includes a CAAQMS reference station' : ', no reference station in ward') },
        { label: 'Evidence breadth', value: C.round(evidenceBreadth, 2),
          detail: evidenceCount + ' independent evidence items collected' },
        { label: 'Cross-feed corroboration', value: C.round(corroboration, 2),
          detail: distinctFeeds.size + ' distinct data feeds agree on the picture' },
        { label: 'Source separation', value: C.round(separation, 2),
          detail: 'Top source leads the second by ' + C.round(ranked[0].sharePct - ranked[1].sharePct, 1) + ' pp' },
        { label: 'Wind field steadiness', value: C.round(windSteady, 2),
          detail: met.windSpeed + ' m/s from ' + met.windFrom + ' — ' +
            (met.windSpeed < 1.5 ? 'near-calm, transport direction poorly constrained' : 'transport direction well constrained') }
      ],
      disclaimer: 'Probabilistic intelligence for prioritising field verification. ' +
        'These shares are model estimates from indirect evidence — they are not a legally ' +
        'established attribution and must not be cited as proof against any specific operator.',
      method: 'Evidence-weighted source apportionment: land-use activity priors modulated by ' +
        'time-of-day profiles, wind-transport weighting from upwind registries, chemical ratio ' +
        'tracers (NO₂:PM2.5, PM10:PM2.5, SO₂), satellite column/thermal retrievals and citizen reports.'
    };
  }

  /* ==========================================================================
   * 4. Gaussian plume dispersion
   * Briggs urban dispersion coefficients, ground-level receptor, full
   * reflection at the ground and trapping at the mixing height.
   * ========================================================================*/
  const BRIGGS_URBAN = {
    A: { sy: (x) => 0.32 * x / Math.sqrt(1 + 0.0004 * x), sz: (x) => 0.24 * x * Math.sqrt(1 + 0.001 * x) },
    B: { sy: (x) => 0.32 * x / Math.sqrt(1 + 0.0004 * x), sz: (x) => 0.24 * x * Math.sqrt(1 + 0.001 * x) },
    C: { sy: (x) => 0.22 * x / Math.sqrt(1 + 0.0004 * x), sz: (x) => 0.20 * x },
    D: { sy: (x) => 0.16 * x / Math.sqrt(1 + 0.0004 * x), sz: (x) => 0.14 * x / Math.sqrt(1 + 0.0003 * x) },
    E: { sy: (x) => 0.11 * x / Math.sqrt(1 + 0.0004 * x), sz: (x) => 0.08 * x / Math.sqrt(1 + 0.0015 * x) },
    F: { sy: (x) => 0.11 * x / Math.sqrt(1 + 0.0004 * x), sz: (x) => 0.08 * x / Math.sqrt(1 + 0.0015 * x) }
  };

  /**
   * Ground-level concentration (µg/m³) at a receptor from one point source.
   * @param source {lat, lon, emissionGs, stackHeightM}
   */
  function plumeConcentration(source, receptor, met) {
    const off = C.kmOffset({ lat: source.lat, lon: source.lon }, receptor);
    const rad = (met.windDir + 180) * Math.PI / 180;
    const ux = Math.sin(rad), uy = Math.cos(rad);
    // Downwind (x) and crosswind (y) distances in metres.
    const x = (off.east * ux + off.north * uy) * 1000;
    const y = (-off.east * uy + off.north * ux) * 1000;
    if (x <= 20) return 0;                       // upwind or at the source itself

    const coef = BRIGGS_URBAN[met.stability] || BRIGGS_URBAN.D;
    const sy = Math.max(1, coef.sy(x));
    let sz = Math.max(1, coef.sz(x));
    const H = source.stackHeightM || 10;
    const L = met.mixingHeight;
    const u = Math.max(0.5, met.windSpeed);      // plume model invalid at true calm

    // Once sigma_z approaches the mixing height the plume is well mixed
    // through the boundary layer -> switch to the uniform-slab limit.
    const Q = source.emissionGs * 1e6;           // g/s -> µg/s
    if (sz > 1.15 * L) {
      return Q / (Math.sqrt(2 * Math.PI) * sy * u * L) * Math.exp(-(y * y) / (2 * sy * sy));
    }
    sz = Math.min(sz, L);
    const lateral = Math.exp(-(y * y) / (2 * sy * sy));
    const vertical = Math.exp(-(H * H) / (2 * sz * sz)) * 2;   // ground reflection
    return (Q / (2 * Math.PI * u * sy * sz)) * lateral * vertical;
  }

  /**
   * Rasterise a plume across the city bbox for map rendering, and integrate
   * the ward-level increment each ward receives.
   */
  function dispersionField(source, h, opts) {
    const met = D.weatherAt(h || 0);
    const o = Object.assign({ nx: 56, ny: 56 }, opts);
    const { bbox } = D.CITY;
    const cells = [];
    let maxC = 0;
    for (let j = 0; j < o.ny; j++) {
      for (let i = 0; i < o.nx; i++) {
        const lon = bbox.minLon + (i + 0.5) / o.nx * (bbox.maxLon - bbox.minLon);
        const lat = bbox.maxLat - (j + 0.5) / o.ny * (bbox.maxLat - bbox.minLat);
        const c = plumeConcentration(source, { lat, lon }, met);
        if (c > maxC) maxC = c;
        cells.push({ i, j, lon, lat, conc: c });
      }
    }
    const wardImpact = D.WARDS.map((w) => ({
      wardId: w.id, ward: w,
      deltaPm25: C.round(plumeConcentration(source, w.centroid, met), 2)
    })).sort((a, b) => b.deltaPm25 - a.deltaPm25);

    return {
      source, met, h: h || 0, cells, maxConc: maxC, nx: o.nx, ny: o.ny, wardImpact,
      assumptions: [
        { k: 'Model', v: 'Steady-state Gaussian plume, ground-level receptor (z = 0)' },
        { k: 'Dispersion coefficients', v: 'Briggs urban σy/σz, stability class ' + met.stability + ' (Pasquill–Gifford)' },
        { k: 'Wind', v: met.windSpeed + ' m/s from ' + met.windFrom + ' (' + met.windDir + '°), assumed uniform and steady over the domain' },
        { k: 'Mixing height', v: met.mixingHeight + ' m; plume treated as well mixed once σz > 1.15 × mixing height' },
        { k: 'Effective stack height', v: (source.stackHeightM || 10) + ' m; no plume rise (buoyancy/momentum) computed' },
        { k: 'Emission rate', v: C.round(source.emissionGs, 2) + ' g/s PM2.5 — an ESTIMATE from registry data, not a measured stack rate' },
        { k: 'Chemistry & deposition', v: 'None. PM2.5 treated as inert over the ~1 h transport time in this domain' },
        { k: 'Terrain', v: 'Flat. Building downwash, street canyons and thermal circulations are not represented' },
        { k: 'Temperature / humidity', v: met.temp + ' °C, ' + met.humidity + '% RH — used for stability classing only, not for hygroscopic growth' },
        { k: 'Validity', v: 'Gaussian plume theory is unreliable below ~1 m/s wind. Current wind is ' + met.windSpeed + ' m/s' + (met.windSpeed < 1.0 ? ' — RESULTS ARE INDICATIVE ONLY' : '') }
      ],
      limitations: 'A steady-state plume cannot represent recirculation, calm-wind accumulation or ' +
        'multi-hour build-up. For those, the ward box model (scenario simulation) is used instead.'
    };
  }

  /* ==========================================================================
   * 5. Counterfactual box model — scenarios and intervention impact
   * Re-runs the same emissions/ventilation/advection structure as the data
   * generator with multipliers applied, so "before vs after" is consistent.
   * ========================================================================*/
  const SCENARIOS = [
    { id: 'base', label: 'Baseline (no change)', desc: 'Current forecast conditions with no intervention.', mult: {}, met: {} },
    { id: 'traffic40', label: 'Traffic volume +40%', desc: 'Festival, diversion or event-driven surge in vehicle load.', mult: { traffic: 1.4 }, met: {} },
    { id: 'dust', label: 'Major construction dust event', desc: 'Uncovered excavation and debris handling across active sites.', mult: { construction: 2.2 }, met: {} },
    { id: 'stack', label: 'Industrial stack emission spike', desc: 'Abatement equipment bypassed or failed at estate scale.', mult: { industrial: 3.0 }, met: {} },
    { id: 'burn', label: 'Open waste-burning incident', desc: 'Large uncontrolled waste fire during the evening window.', mult: { waste: 3.5 }, met: {} },
    { id: 'inversion', label: 'Low-wind winter inversion', desc: 'Wind drops to 0.6 m/s with a 140 m nocturnal boundary layer.', mult: {}, met: { windSpeed: 0.6, mixingHeight: 140, stability: 'F' } },
    { id: 'windshift', label: 'Wind direction shift to W (270°)', desc: 'Industrial belt moves upwind of the residential core.', mult: {}, met: { windDir: 270 } },
    { id: 'intervene', label: 'Intervention: construction dust controlled', desc: 'Dust suppression enforced at all active sites in the target ward.', mult: { construction: 0.55 }, met: {} }
  ];

  /**
   * Run the box model for hour h.
   * @param mult    {traffic, construction, industrial, waste} global multipliers
   * @param metOver overrides for {windSpeed, windDir, mixingHeight, stability}
   * @param wardMult per-ward-per-category multipliers: {W05: {construction: 0.5}}
   */
  function runBoxModel(h, mult, metOver, wardMult) {
    const base = D.weatherAt(h);
    const met = Object.assign({}, base, metOver || {});
    met.windFrom = C.compass(met.windDir);
    const m = Object.assign({ traffic: 1, construction: 1, industrial: 1, waste: 1 }, mult || {});
    const hour = met.hour;
    const isWeekend = met.date.getDay() === 0 || met.date.getDay() === 6;
    const weekday = isWeekend ? 0.68 : 1.0;
    // Must mirror buildTruth() in data.js exactly — see the note there.
    const dilution = C.clamp(1300 / Math.max(80, met.windSpeed * met.mixingHeight), 0.30, 12);

    const local = {};
    D.WARDS.forEach((w) => {
      const wm = (wardMult && wardMult[w.id]) || {};
      const lu = w.landUse;
      // Emission constants mirror buildTruth() in data.js — see the note there.
      // D.EMISSION_SCALE is the shared severity dial; regional is read straight
      // from the (already-scaled) ground truth below, so it needs no factor here.
      const es = D.EMISSION_SCALE;
      local[w.id] = {
        traffic: lu.traffic * D.diurnalTraffic(hour) * weekday * 15 * es * m.traffic * (wm.traffic || 1),
        construction: lu.construction * D.diurnalConstruction(hour) * weekday * 11 * es * m.construction * (wm.construction || 1),
        industrial: lu.industrial * D.diurnalIndustry(hour) * 9 * es * m.industrial * (wm.industrial || 1),
        waste: lu.waste * D.diurnalWaste(hour) * 8 * es * m.waste * (wm.waste || 1)
      };
    });

    // Reuse the ground-truth regional level so scenarios only change what the
    // user asked to change (no re-rolled noise between before and after).
    const regional = D.truthAt(D.WARDS[0].id, h).contrib.regional;

    const out = {};
    D.WARDS.forEach((w) => {
      const contrib = {
        traffic: local[w.id].traffic * dilution,
        construction: local[w.id].construction * dilution,
        industrial: local[w.id].industrial * dilution,
        waste: local[w.id].waste * dilution,
        regional
      };
      D.WARDS.forEach((o) => {
        if (o.id === w.id) return;
        const wgt = D.transportWeight(o, w, met);
        if (wgt <= 0.001) return;
        contrib.traffic += local[o.id].traffic * wgt * dilution * 0.62;
        contrib.construction += local[o.id].construction * wgt * dilution * 0.40;
        contrib.industrial += local[o.id].industrial * wgt * dilution * 0.78;
        contrib.waste += local[o.id].waste * wgt * dilution * 0.55;
      });
      const rainScrub = met.rainfall > 0 ? C.clamp(1 - met.rainfall * 0.11, 0.45, 1) : 1;
      Object.keys(contrib).forEach((k) => { contrib[k] *= rainScrub; });

      const pm25 = C.clamp(C.sum(Object.values(contrib)), 6, 480);
      const dustShare = (contrib.construction + contrib.waste * 0.4) / Math.max(1, pm25);
      const pm10 = C.clamp(pm25 * (1.75 + dustShare * 1.5), 10, 900);
      const no2 = C.clamp(contrib.traffic * 0.72 + contrib.industrial * 0.30 + 8, 4, 400);
      const so2 = C.clamp(contrib.industrial * 0.46 + 4, 2, 300);
      const co = C.clamp(contrib.traffic * 0.030 + contrib.waste * 0.020 + 0.35, 0.2, 22);
      const sun = Math.max(0, Math.sin((hour - 6) / 12 * Math.PI));
      const o3 = C.clamp(18 + sun * 62 - no2 * 0.14, 3, 220);
      const conc = { pm25, pm10, no2, so2, co, o3 };
      const a = C.computeAQI(conc);
      out[w.id] = {
        wardId: w.id, pm25: C.round(pm25, 1), pm10: C.round(pm10, 1), no2: C.round(no2, 1),
        so2: C.round(so2, 1), co: C.round(co, 2), o3: C.round(o3, 1),
        aqi: a.aqi, primary: a.primary, category: C.aqiCategory(a.aqi), contrib
      };
    });
    return { h, met, wards: out, multipliers: m, overrides: metOver || {} };
  }

  function runScenario(scenarioId, h, wardMult) {
    const s = SCENARIOS.find((x) => x.id === scenarioId) || SCENARIOS[0];
    const before = runBoxModel(h, {}, {}, null);
    const after = runBoxModel(h, s.mult, s.met, wardMult);
    const deltas = D.WARDS.map((w) => ({
      wardId: w.id, ward: w,
      before: before.wards[w.id], after: after.wards[w.id],
      deltaPm25: C.round(after.wards[w.id].pm25 - before.wards[w.id].pm25, 1),
      deltaAqi: after.wards[w.id].aqi - before.wards[w.id].aqi
    })).sort((a, b) => Math.abs(b.deltaPm25) - Math.abs(a.deltaPm25));
    return { scenario: s, h, before, after, deltas, exposure: exposureDelta(before, after) };
  }

  /* ==========================================================================
   * 6. Population exposure
   * ========================================================================*/
  function exposureFor(wardState) {
    let exposedPoor = 0, exposedVeryPoor = 0, total = 0;
    let elderly = 0, children = 0, outdoor = 0;
    const affectedWards = [];
    D.WARDS.forEach((w) => {
      const st = wardState[w.id];
      if (!st) return;
      total += w.population;
      if (st.aqi >= 201) {
        exposedPoor += w.population;
        elderly += w.demographics.elderly;
        children += w.demographics.children;
        outdoor += w.demographics.outdoorWorkers;
        affectedWards.push({ wardId: w.id, name: w.name, aqi: st.aqi, population: w.population });
      }
      if (st.aqi >= 301) exposedVeryPoor += w.population;
    });
    const schools = D.POIS.schools.filter((s) => wardState[s.wardId] && wardState[s.wardId].aqi >= 201);
    const hospitals = D.POIS.hospitals.filter((s) => wardState[s.wardId] && wardState[s.wardId].aqi >= 201);
    return {
      totalPopulation: total, exposedPoor, exposedVeryPoor,
      elderly, children, outdoorWorkers: outdoor,
      schools, hospitals,
      students: C.sum(schools.map((s) => s.students)),
      beds: C.sum(hospitals.map((h) => h.beds)),
      affectedWards: affectedWards.sort((a, b) => b.aqi - a.aqi)
    };
  }

  function exposureDelta(before, after) {
    const b = exposureFor(before.wards), a = exposureFor(after.wards);
    return {
      before: b, after: a,
      populationDelta: a.exposedPoor - b.exposedPoor,
      schoolsDelta: a.schools.length - b.schools.length,
      hospitalsDelta: a.hospitals.length - b.hospitals.length
    };
  }

  /**
   * Health-impact severity 0–100 for one ward at a given AQI, weighted by
   * population, vulnerable fractions, sensitive facilities and duration.
   */
  function healthSeverity(ward, aqi, durationH) {
    const excess = Math.max(0, aqi - 100);
    const intensity = C.clamp(excess / 250, 0, 1.35);
    const schools = D.POIS.schools.filter((s) => s.wardId === ward.id);
    const hospitals = D.POIS.hospitals.filter((s) => s.wardId === ward.id);
    const vulnFrac = ward.demographics.elderlyPct + ward.demographics.childrenPct + ward.demographics.outdoorPct;
    const popScore = C.clamp(ward.population / 200000, 0.2, 1.2);
    const facilityScore = C.clamp((schools.length * 0.10 + hospitals.length * 0.16), 0, 0.85);
    const durationScore = C.clamp((durationH || 1) / 12, 0.15, 1.1);

    const score = C.clamp(
      100 * (0.40 * intensity + 0.22 * popScore * intensity + 0.16 * vulnFrac +
             0.12 * facilityScore + 0.10 * durationScore), 0, 100);
    return {
      score: Math.round(score),
      band: score >= 75 ? 'Critical' : score >= 55 ? 'High' : score >= 35 ? 'Elevated' : 'Moderate',
      components: [
        { label: 'AQI intensity above 100', value: C.round(intensity, 2), detail: aqi + ' AQI = ' + excess + ' points above the satisfactory ceiling' },
        { label: 'Population at scale', value: C.round(popScore, 2), detail: C.fmtInt(ward.population) + ' residents in ward' },
        { label: 'Vulnerable fraction', value: C.round(vulnFrac, 2), detail: C.fmtInt(ward.demographics.children) + ' children, ' + C.fmtInt(ward.demographics.elderly) + ' elderly, ' + C.fmtInt(ward.demographics.outdoorWorkers) + ' outdoor workers' },
        { label: 'Sensitive facilities', value: C.round(facilityScore, 2), detail: schools.length + ' schools, ' + hospitals.length + ' hospitals inside the ward' },
        { label: 'Expected duration', value: C.round(durationScore, 2), detail: (durationH || 1) + ' h above threshold in the forecast window' }
      ],
      schools, hospitals
    };
  }

  /* ==========================================================================
   * 7. Enforcement intelligence
   * ========================================================================*/
  /** Hours the ward is forecast to stay at/above the event threshold. */
  function breachDuration(fc) {
    return fc.points.filter((p) => p.kind === 'forecast' && p.h <= 24 && p.pm25 >= EVENT_THRESHOLD_PM25).length;
  }

  function rankHotspots() {
    const forecasts = forecastAll();
    return D.WARDS.map((w) => {
      const fc = forecasts[w.id];
      const attribution = attribute(w.id, EVENT_HORIZON);
      const duration = breachDuration(fc);
      const peak = fc.max24h;
      const health = healthSeverity(w, peak.aqi, duration);
      const topSource = attribution.ranked[0];

      // Prior violations at candidate targets inside this ward.
      const sites = D.SOURCES.construction.filter((c) => c.wardId === w.id && c.activeNow);
      const inds = D.SOURCES.industrial.filter((s) => s.wardId === w.id);
      const priorViolations = C.sum(sites.map((s) => s.priorViolations)) + C.sum(inds.map((s) => s.priorViolations));

      const nearest = D.INSPECTORS.filter((i) => i.available)
        .map((i) => ({ inspector: i, km: C.kmBetween(i, w.centroid) }))
        .sort((a, b) => a.km - b.km)[0];
      const proximityScore = nearest ? C.clamp(1 - nearest.km / 18, 0.05, 1) : 0;

      const candidate = bestIntervention(w, attribution);
      const effectiveness = candidate ? candidate.score : 0.3;

      // Transparent weighted sum — the weights are shown to the operator.
      const components = [
        { label: 'Predicted AQI severity', weight: 0.26, value: C.clamp((peak.aqi - 100) / 250, 0, 1), detail: 'Peak AQI ' + peak.aqi + ' at ' + C.fmtHour(peak.date) },
        { label: 'Attribution confidence', weight: 0.11, value: attribution.confidence, detail: 'Top source ' + topSource.meta.label + ' at ' + topSource.sharePct + '%' },
        { label: 'Population exposed', weight: 0.18, value: C.clamp(w.population / 210000, 0, 1), detail: C.fmtInt(w.population) + ' residents' },
        { label: 'Schools & hospitals', weight: 0.13, value: C.clamp((health.schools.length * 0.12 + health.hospitals.length * 0.2), 0, 1), detail: health.schools.length + ' schools, ' + health.hospitals.length + ' hospitals' },
        { label: 'Expected exposure duration', weight: 0.10, value: C.clamp(duration / 12, 0, 1), detail: duration + ' h above PM2.5 ' + EVENT_THRESHOLD_PM25 + ' µg/m³' },
        { label: 'Previous violations', weight: 0.07, value: C.clamp(priorViolations / 6, 0, 1), detail: priorViolations + ' recorded violations at sites in ward' },
        { label: 'Inspector proximity', weight: 0.07, value: proximityScore, detail: nearest ? C.round(nearest.km, 1) + ' km — ' + nearest.inspector.name : 'no inspector available' },
        { label: 'Intervention effectiveness', weight: 0.08, value: effectiveness, detail: candidate ? candidate.intervention.label : 'no strong intervention identified' }
      ];
      const priority = C.round(C.sum(components.map((c) => c.weight * c.value)) * 100, 1);

      return {
        wardId: w.id, ward: w, forecast: fc, attribution, health, duration,
        peak, priority, components, priorViolations,
        nearestInspector: nearest, candidateIntervention: candidate,
        topSource
      };
    }).sort((a, b) => b.priority - a.priority);
  }

  /* --- Inspector assignment ------------------------------------------------
   * Greedy assignment by descending hotspot priority: each hotspot takes the
   * available inspector with the best (travel time, capability) trade-off.
   * A true deployment would solve this as a capacitated VRP; greedy is
   * documented as a prototype simplification.
   * ========================================================================*/
  function optimiseDeployment(hotspots, maxMissions) {
    const limit = maxMissions || 5;
    const pool = D.INSPECTORS.filter((i) => i.available).map((i) => Object.assign({}, i));
    const missions = [];
    let travelSaved = 0;

    hotspots.slice(0, limit).forEach((hs, rank) => {
      if (!pool.length) return;
      const scored = pool.map((ins) => {
        const km = C.kmBetween(ins, hs.ward.centroid);
        const etaMin = (km / ins.speedKmph) * 60;
        // Capability bonus when the inspector carries the right kit.
        const src = hs.topSource.source;
        let capability = 0.5;
        if (src === 'industrial' && ins.equipment.indexOf('Stack sampling kit') >= 0) capability = 1;
        if (src === 'construction' && ins.equipment.indexOf('Dust suppression liaison') >= 0) capability = 1;
        if (src === 'traffic' || src === 'waste') capability = 0.75;
        const load = C.clamp(1 - ins.missionsThisWeek / 12, 0.3, 1);
        return { ins, km, etaMin, score: 0.60 * C.clamp(1 - etaMin / 75, 0, 1) + 0.25 * capability + 0.15 * load, capability };
      }).sort((a, b) => b.score - a.score);

      const pick = scored[0];
      const naive = C.mean(scored.map((s) => s.etaMin));   // random-assignment baseline
      travelSaved += Math.max(0, naive - pick.etaMin);
      pool.splice(pool.indexOf(pick.ins), 1);

      const target = pickTarget(hs);
      const intervention = hs.candidateIntervention;
      missions.push({
        id: 'MSN-' + String(rank + 1).padStart(3, '0'),
        rank: rank + 1, hotspot: hs, wardId: hs.wardId, ward: hs.ward,
        target, inspector: pick.ins,
        distanceKm: C.round(pick.km, 1),
        etaMin: Math.round(pick.etaMin),
        etaAt: new Date(D.NOW.getTime() + pick.etaMin * 60000),
        route: buildRoute(pick.ins, target),
        suspectedSource: hs.topSource,
        priority: hs.priority,
        reason: missionRationale(hs, target),
        intervention: intervention ? intervention.intervention : null,
        impact: intervention ? intervention.impact : null,
        checklist: evidenceChecklist(hs.topSource.source, target),
        status: 'pending',
        createdAt: new Date(),
        approvals: []
      });
    });

    return {
      missions,
      travelMinutesSaved: Math.round(travelSaved),
      unassignedInspectors: pool.length,
      method: 'Greedy priority-first assignment weighting travel time (60%), equipment ' +
        'capability match (25%) and current workload (15%). Production deployment would ' +
        'solve this as a capacitated vehicle-routing problem with time windows.'
    };
  }

  /** Choose the most defensible specific target inside the ward. */
  function pickTarget(hs) {
    const src = hs.topSource.source;
    const w = hs.ward;
    if (src === 'construction') {
      const sites = D.SOURCES.construction.filter((c) => c.wardId === w.id && c.activeNow)
        .sort((a, b) => (b.priorViolations - a.priorViolations) ||
          ((a.dustControlDeclared ? 1 : 0) - (b.dustControlDeclared ? 1 : 0)) || (b.areaSqm - a.areaSqm));
      if (sites.length) {
        return { kind: 'construction', id: sites[0].id, name: sites[0].name, lat: sites[0].lat, lon: sites[0].lon,
          detail: 'Permit ' + sites[0].permitId + ' · ' + C.fmtInt(sites[0].areaSqm) + ' m² · dust control ' +
            (sites[0].dustControlDeclared ? 'declared' : 'NOT declared') + ' · last inspected ' + sites[0].lastInspected + ' days ago',
          priorViolations: sites[0].priorViolations, ref: sites[0] };
      }
    }
    if (src === 'industrial') {
      const inds = D.SOURCES.industrial.filter((s) => s.wardId === w.id)
        .sort((a, b) => b.priorViolations - a.priorViolations || b.estimatedPm25Gs - a.estimatedPm25Gs);
      if (inds.length) {
        return { kind: 'industrial', id: inds[0].id, name: inds[0].name, lat: inds[0].lat, lon: inds[0].lon,
          detail: inds[0].units + ' units · ' + inds[0].category + ' · estimated ' + inds[0].estimatedPm25Gs + ' g/s PM2.5',
          priorViolations: inds[0].priorViolations, ref: inds[0] };
      }
    }
    if (src === 'waste') {
      const fires = D.SATELLITE.thermal.filter((t) => t.wardId === w.id);
      const cmp = D.SOURCES.complaints.filter((c) => c.wardId === w.id).sort((a, b) => a.hoursAgo - b.hoursAgo);
      const pt = fires[0] || cmp[0];
      if (pt) {
        return { kind: 'waste', id: pt.id, name: 'Suspected open-burning location, ' + w.name,
          lat: pt.lat, lon: pt.lon,
          detail: fires[0] ? ('Thermal anomaly ' + fires[0].frpMw + ' MW, ' + fires[0].satellite + ', ' + fires[0].confidence + ' confidence')
            : ('Citizen report via ' + cmp[0].channel + ', ' + C.round(cmp[0].hoursAgo, 1) + ' h ago'),
          priorViolations: 0, ref: pt };
      }
    }
    if (src === 'traffic') {
      const cor = D.SOURCES.corridors.filter((c) => c.wardIds.indexOf(w.id) >= 0)
        .sort((a, b) => b.aadt - a.aadt)[0];
      if (cor) {
        const pt = cor.path[cor.wardIds.indexOf(w.id)] || cor.path[0];
        return { kind: 'traffic', id: cor.id, name: cor.name + ' — ' + w.name + ' stretch',
          lat: pt.lat, lon: pt.lon,
          detail: C.fmtInt(cor.aadt) + ' AADT · congestion index ' + cor.congestionNow,
          priorViolations: 0, ref: cor };
      }
    }
    return { kind: 'ward', id: w.id, name: w.name + ' ward centre', lat: w.centroid.lat, lon: w.centroid.lon,
      detail: 'No single dominant point source identified — ward-level survey recommended', priorViolations: 0 };
  }

  /**
   * Route from the inspector to the target. A straight-line corridor with two
   * deterministic waypoints stands in for a real road-network route.
   */
  function buildRoute(inspector, target) {
    const pts = [{ lat: inspector.lat, lon: inspector.lon }];
    const rng = C.mulberry32(C.hashStr(inspector.id + target.id));
    for (let k = 1; k <= 2; k++) {
      const f = k / 3;
      pts.push({
        lat: C.lerp(inspector.lat, target.lat, f) + (rng() - 0.5) * 0.012,
        lon: C.lerp(inspector.lon, target.lon, f) + (rng() - 0.5) * 0.012
      });
    }
    pts.push({ lat: target.lat, lon: target.lon });
    return pts;
  }

  function missionRationale(hs, target) {
    const bits = [];
    bits.push('Forecast peak AQI ' + hs.peak.aqi + ' (' + hs.peak.category.name + ') at ' + C.fmtHour(hs.peak.date));
    bits.push(hs.topSource.meta.label + ' assessed as leading contributor at ' + hs.topSource.sharePct +
      '% (confidence ' + Math.round(hs.attribution.confidence * 100) + '%)');
    bits.push(C.fmtInt(hs.ward.population) + ' residents, ' + hs.health.schools.length + ' schools and ' +
      hs.health.hospitals.length + ' hospitals inside the affected ward');
    if (hs.duration > 0) bits.push('Exposure expected to persist ' + hs.duration + ' h');
    if (target.priorViolations > 0) bits.push(target.priorViolations + ' previous violation(s) recorded at this target');
    return bits;
  }

  function evidenceChecklist(source, target) {
    const common = [
      { id: 'geo', text: 'Geotagged photographs of the site with timestamp', done: false },
      { id: 'pm', text: 'Handheld PM2.5/PM10 reading at boundary and 50 m downwind', done: false },
      { id: 'wit', text: 'Record site supervisor name and contact', done: false }
    ];
    const specific = {
      construction: [
        { id: 'barricade', text: 'Verify barricading height ≥ 3 m on all open sides', done: false },
        { id: 'cover', text: 'Check debris/material stockpiles are covered', done: false },
        { id: 'sprinkler', text: 'Confirm water sprinkler operation and log', done: false },
        { id: 'wheel', text: 'Inspect wheel-washing facility at exit gate', done: false },
        { id: 'permit', text: 'Match activity against permit ' + (target.ref && target.ref.permitId ? target.ref.permitId : 'on record'), done: false }
      ],
      industrial: [
        { id: 'stack', text: 'Stack emission sample where safely accessible', done: false },
        { id: 'apc', text: 'Verify air pollution control device is operational', done: false },
        { id: 'consent', text: 'Check consent-to-operate validity and conditions', done: false },
        { id: 'log', text: 'Collect operating logs for the last 72 hours', done: false }
      ],
      waste: [
        { id: 'site', text: 'Photograph burning site and residue', done: false },
        { id: 'owner', text: 'Identify land owner / responsible agency', done: false },
        { id: 'swm', text: 'Record SWM Rules 2016 Rule 15(a) contravention if confirmed', done: false }
      ],
      traffic: [
        { id: 'count', text: 'Spot vehicle count and heavy-vehicle share', done: false },
        { id: 'puc', text: 'Random PUC certificate verification with traffic police', done: false },
        { id: 'road', text: 'Assess road-shoulder dust and paving condition', done: false }
      ],
      regional: [
        { id: 'survey', text: 'Ward-wide visual survey for unregistered sources', done: false }
      ]
    };
    return (specific[source] || specific.regional).concat(common);
  }

  /* ==========================================================================
   * 8. Intervention optimiser
   * ========================================================================*/
  function rankInterventions(ward, attribution, forecastPeakAqi) {
    const topSource = attribution.ranked[0].source;
    const shareOf = {};
    attribution.ranked.forEach((r) => { shareOf[r.source] = r.sharePct / 100; });

    return D.INTERVENTIONS.map((iv) => {
      const applicable = iv.appliesTo === 'any' || shareOf[iv.appliesTo] > 0.05;
      // Reduction only bites on the share of the load that source contributes.
      const share = iv.appliesTo === 'any' ? 1 : (shareOf[iv.appliesTo] || 0);
      const lo = iv.reductionPct[0] * share, hi = iv.reductionPct[1] * share;

      const before = D.truthAt(ward.id, EVENT_HORIZON).pm25;
      const afterLo = before * (1 - hi / 100), afterHi = before * (1 - lo / 100);
      const aqiBefore = C.computeAQI({ pm25: before }).aqi;
      const aqiAfterMid = C.computeAQI({ pm25: (afterLo + afterHi) / 2 }).aqi;

      // Population protected: everyone whose ward drops out of the Poor band,
      // plus advisory reach for exposure-reduction measures.
      let protectedPop = 0;
      if (iv.exposureReductionPct) {
        const reach = C.mean(iv.exposureReductionPct) / 100;
        protectedPop = Math.round((ward.demographics.children + ward.demographics.elderly +
          ward.demographics.outdoorWorkers) * reach);
      } else if (aqiBefore >= 201 && aqiAfterMid < 201) {
        protectedPop = ward.population;
      } else {
        protectedPop = Math.round(ward.population * C.clamp((aqiBefore - aqiAfterMid) / 100, 0, 0.6));
      }

      const confidence = C.round(C.clamp(
        attribution.confidence * 0.55 + iv.feasibility * 0.30 +
        (iv.appliesTo === topSource ? 0.15 : 0.04), 0.2, 0.94), 2);

      const costPerPerson = protectedPop ? iv.costINR / protectedPop : Infinity;
      const score = C.clamp(
        0.34 * C.clamp((lo + hi) / 2 / 14, 0, 1) +
        0.26 * C.clamp(protectedPop / 200000, 0, 1) +
        0.14 * iv.feasibility +
        0.12 * confidence +
        0.08 * C.clamp(1 - iv.hoursToImplement / 8, 0, 1) +
        0.06 * C.clamp(1 - iv.costINR / 40000, 0, 1), 0, 1);

      return {
        intervention: iv, applicable, score: C.round(score, 3),
        reductionRange: [C.round(lo, 1), C.round(hi, 1)],
        pm25Before: C.round(before, 1),
        pm25After: [C.round(afterLo, 1), C.round(afterHi, 1)],
        aqiBefore, aqiAfter: aqiAfterMid,
        protectedPopulation: protectedPop,
        costINR: iv.costINR, costPerPerson: isFinite(costPerPerson) ? C.round(costPerPerson, 2) : null,
        hoursToImplement: iv.hoursToImplement, feasibility: iv.feasibility, confidence,
        requiresApproval: iv.requiresApproval, legalBasis: iv.legalBasis,
        summary: iv.exposureReductionPct
          ? 'Expected exposure reduction: ' + iv.exposureReductionPct[0] + '–' + iv.exposureReductionPct[1] +
            '% for sensitive groups. Approximately ' + C.fmtInt(protectedPop) + ' people reached. Confidence: ' +
            Math.round(confidence * 100) + '%.'
          : 'Expected PM2.5 reduction: ' + C.round(lo, 1) + '–' + C.round(hi, 1) + '%. Approximately ' +
            C.fmtInt(protectedPop) + ' residents protected. Confidence: ' + Math.round(confidence * 100) + '%.'
      };
    }).filter((r) => r.applicable).sort((a, b) => b.score - a.score);
  }

  function bestIntervention(ward, attribution) {
    const ranked = rankInterventions(ward, attribution, 0);
    if (!ranked.length) return null;
    const top = ranked[0];
    return { intervention: top.intervention, score: top.score, impact: top, alternatives: ranked };
  }

  /** "Do nothing" comparator for the optimiser view. */
  function doNothingOption(ward) {
    const fc = forecastAll()[ward.id];
    const peak = fc.max24h;
    const hours = breachDuration(fc);
    return {
      label: 'Do nothing',
      peakAqi: peak.aqi, peakAt: peak.date, hoursAboveThreshold: hours,
      exposedPopulation: peak.aqi >= 201 ? ward.population : 0,
      schools: D.POIS.schools.filter((s) => s.wardId === ward.id).length,
      hospitals: D.POIS.hospitals.filter((s) => s.wardId === ward.id).length,
      note: 'Baseline forecast with no intervention. Exposure accrues for the full ' +
        hours + ' h window the ward is expected to remain above PM2.5 ' + EVENT_THRESHOLD_PM25 + ' µg/m³.'
    };
  }

  global.Models = {
    trainGBM, trainForecaster, forecastWard, forecastAll, forecastDrivers,
    FEATURES, FEATURE_LABELS, HORIZONS, EVENT_THRESHOLD_PM25, EVENT_HORIZON,
    getEvaluation: () => FORECAST_EVAL,
    getModel: () => FORECAST_MODEL,
    attribute, SOURCE_META,
    plumeConcentration, dispersionField, BRIGGS_URBAN,
    SCENARIOS, runBoxModel, runScenario,
    exposureFor, exposureDelta, healthSeverity,
    rankHotspots, optimiseDeployment, pickTarget, buildRoute, evidenceChecklist,
    rankInterventions, bestIntervention, doNothingOption, breachDuration
  };
})(window);
