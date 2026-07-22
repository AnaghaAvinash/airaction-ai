/* ============================================================================
 * AirAction AI — core.js
 * Deterministic RNG, CPCB AQI mathematics, geo + formatting utilities.
 * Loaded first; everything else builds on this. No external dependencies.
 * ==========================================================================*/
(function (global) {
  'use strict';

  /* --- Deterministic PRNG (mulberry32) ------------------------------------
   * Every number in this prototype is reproducible from a single seed, so the
   * demo tells the same story on every machine and every reload.            */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Stable string -> 32-bit hash, so named entities get stable randomness. */
  function hashStr(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** Gaussian sample via Box–Muller, driven by a supplied uniform rng. */
  function gauss(rng, mean, sd) {
    const u = Math.max(1e-9, rng());
    const v = rng();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const round = (v, d) => {
    const p = Math.pow(10, d || 0);
    return Math.round(v * p) / p;
  };
  const sum = (arr) => arr.reduce((a, b) => a + b, 0);
  const mean = (arr) => (arr.length ? sum(arr) / arr.length : 0);

  /* --- CPCB National Air Quality Index -------------------------------------
   * Breakpoints per CPCB "National Air Quality Index" (2014) technical report.
   * Sub-index is piecewise-linear within a band; station AQI = max sub-index,
   * and the pollutant achieving that maximum is the "primary pollutant".
   * PM2.5/PM10/NO2/SO2/O3 in ug/m3; CO in mg/m3.                             */
  const AQI_BREAKPOINTS = {
    pm25: [[0, 30, 0, 50], [30, 60, 51, 100], [60, 90, 101, 200], [90, 120, 201, 300], [120, 250, 301, 400], [250, 500, 401, 500]],
    pm10: [[0, 50, 0, 50], [50, 100, 51, 100], [100, 250, 101, 200], [250, 350, 201, 300], [350, 430, 301, 400], [430, 600, 401, 500]],
    no2:  [[0, 40, 0, 50], [40, 80, 51, 100], [80, 180, 101, 200], [180, 280, 201, 300], [280, 400, 301, 400], [400, 600, 401, 500]],
    so2:  [[0, 40, 0, 50], [40, 80, 51, 100], [80, 380, 101, 200], [380, 800, 201, 300], [800, 1600, 301, 400], [1600, 2400, 401, 500]],
    co:   [[0, 1, 0, 50], [1, 2, 51, 100], [2, 10, 101, 200], [10, 17, 201, 300], [17, 34, 301, 400], [34, 50, 401, 500]],
    o3:   [[0, 50, 0, 50], [50, 100, 51, 100], [100, 168, 101, 200], [168, 208, 201, 300], [208, 748, 301, 400], [748, 1000, 401, 500]]
  };

  const POLLUTANT_META = {
    pm25: { label: 'PM2.5', unit: 'µg/m³', full: 'Fine particulate matter' },
    pm10: { label: 'PM10', unit: 'µg/m³', full: 'Coarse particulate matter' },
    no2:  { label: 'NO₂', unit: 'µg/m³', full: 'Nitrogen dioxide' },
    so2:  { label: 'SO₂', unit: 'µg/m³', full: 'Sulphur dioxide' },
    co:   { label: 'CO', unit: 'mg/m³', full: 'Carbon monoxide' },
    o3:   { label: 'O₃', unit: 'µg/m³', full: 'Ground-level ozone' }
  };

  function subIndex(pollutant, conc) {
    const bands = AQI_BREAKPOINTS[pollutant];
    if (!bands || conc == null || isNaN(conc)) return null;
    const c = Math.max(0, conc);
    for (let i = 0; i < bands.length; i++) {
      const [cLo, cHi, iLo, iHi] = bands[i];
      if (c <= cHi || i === bands.length - 1) {
        return clamp(iLo + ((iHi - iLo) / (cHi - cLo)) * (c - cLo), 0, 500);
      }
    }
    return 500;
  }

  /** Concentrations object -> { aqi, primary, subIndices }. */
  function computeAQI(conc) {
    let best = -1, primary = null;
    const subIndices = {};
    Object.keys(POLLUTANT_META).forEach((p) => {
      if (conc[p] == null) return;
      const si = subIndex(p, conc[p]);
      subIndices[p] = si == null ? null : Math.round(si);
      if (si != null && si > best) { best = si; primary = p; }
    });
    return { aqi: Math.round(Math.max(0, best)), primary, subIndices };
  }

  /* --- AQI categories (CPCB six-band scheme) -------------------------------
   * `code` gives a colour-independent short label so the UI never relies on
   * colour alone to convey severity (accessibility requirement).            */
  const AQI_CATEGORIES = [
    { max: 50,   name: 'Good',         code: 'G1', color: '#2FBF71', text: '#04150c', advice: 'Air quality is satisfactory. Normal outdoor activity.' },
    { max: 100,  name: 'Satisfactory', code: 'S2', color: '#9BCF3B', text: '#0d1603', advice: 'Minor breathing discomfort possible for sensitive people.' },
    { max: 200,  name: 'Moderate',     code: 'M3', color: '#F2C037', text: '#1a1300', advice: 'Breathing discomfort for people with asthma and heart disease.' },
    { max: 300,  name: 'Poor',         code: 'P4', color: '#F08A24', text: '#1a0d00', advice: 'Breathing discomfort on prolonged exposure for most people.' },
    { max: 400,  name: 'Very Poor',    code: 'V5', color: '#E4463C', text: '#ffffff', advice: 'Respiratory illness on prolonged exposure. Avoid outdoor exertion.' },
    { max: 1e9,  name: 'Severe',       code: 'X6', color: '#8E44AD', text: '#ffffff', advice: 'Serious health impact even for healthy people. Stay indoors.' }
  ];

  function aqiCategory(aqi) {
    for (let i = 0; i < AQI_CATEGORIES.length; i++) {
      if (aqi <= AQI_CATEGORIES[i].max) return AQI_CATEGORIES[i];
    }
    return AQI_CATEGORIES[AQI_CATEGORIES.length - 1];
  }

  /* --- Geography -----------------------------------------------------------
   * Small-angle equirectangular approximation. At city scale (<40 km) the
   * error versus haversine is well under 0.5%, which is far below the
   * uncertainty of everything else in this prototype.                        */
  const EARTH_R = 6371.0088;
  function kmBetween(a, b) {
    const latRad = ((a.lat + b.lat) / 2) * Math.PI / 180;
    const dx = (b.lon - a.lon) * Math.PI / 180 * Math.cos(latRad);
    const dy = (b.lat - a.lat) * Math.PI / 180;
    return EARTH_R * Math.sqrt(dx * dx + dy * dy);
  }

  /** Offset in km from `origin` -> {east, north}. */
  function kmOffset(origin, point) {
    const latRad = origin.lat * Math.PI / 180;
    return {
      east: (point.lon - origin.lon) * Math.PI / 180 * Math.cos(latRad) * EARTH_R,
      north: (point.lat - origin.lat) * Math.PI / 180 * EARTH_R
    };
  }

  /** Meteorological bearing (deg, direction wind blows FROM) -> compass name. */
  const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  function compass(deg) {
    return COMPASS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
  }

  /* --- Formatting ----------------------------------------------------------*/
  function fmtInt(n) {
    if (n == null || isNaN(n)) return '—';
    return Math.round(n).toLocaleString('en-IN');
  }
  /** Indian numbering short form: 24,000 -> "24.0K", 1,250,000 -> "12.5L". */
  function fmtPop(n) {
    if (n == null || isNaN(n)) return '—';
    if (n >= 10000000) return round(n / 10000000, 2) + ' Cr';
    if (n >= 100000) return round(n / 100000, 2) + ' L';
    if (n >= 1000) return round(n / 1000, 1) + 'K';
    return String(Math.round(n));
  }
  function fmtHour(date) {
    return date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function fmtDateTime(date) {
    return date.toLocaleString('en-IN', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false
    });
  }
  /** "3 min ago" style freshness label. */
  function fmtAgo(ms) {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return s + 's ago';
    const m = Math.round(s / 60);
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 48) return h + ' h ago';
    return Math.round(h / 24) + ' d ago';
  }
  function fmtHorizon(h) {
    return h === 0 ? 'Now' : '+' + h + ' h';
  }

  global.Core = {
    mulberry32, hashStr, gauss,
    clamp, lerp, round, sum, mean,
    AQI_BREAKPOINTS, POLLUTANT_META, AQI_CATEGORIES,
    subIndex, computeAQI, aqiCategory,
    kmBetween, kmOffset, compass,
    fmtInt, fmtPop, fmtHour, fmtDateTime, fmtAgo, fmtHorizon
  };
})(window);
