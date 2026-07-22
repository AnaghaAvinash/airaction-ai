/* ============================================================================
 * AirAction AI — data.js
 * Seeded demo data layer + replaceable source adapters.
 *
 * IMPORTANT: every value produced here is SIMULATED. The adapter registry at
 * the bottom mirrors the shape a real CPCB / Sentinel-5P / IMD feed would
 * return, so a live client can be dropped in without touching the models or
 * the UI. Each adapter reports its own name, mode, freshness and quality.
 * ==========================================================================*/
(function (global) {
  'use strict';
  const C = global.Core;

  const SEED = 20260719;
  const HOURS_HISTORY = 24 * 21;   // 21 days of hourly history for model training
  const HOURS_FUTURE = 72;         // forecast horizon

  /* --- Air-quality severity dial ------------------------------------------
   * Uniformly scales every simulated emission source (and the regional
   * background) so the whole city reads at a chosen severity WITHOUT changing
   * any internal relationship — source shares, tracer ratios, diurnal surge
   * and scenario directionality are all preserved because the scale is applied
   * equally everywhere. 1.0 = the original Poor/Very-Poor operating range;
   * 0.30 keeps the whole city in the Good/Satisfactory ("safe") band; 0.55 is a
   * calmer-but-not-spotless city that mostly reads Satisfactory/Moderate while a
   * few wards still reach the Poor/emergency band, so the exposure and
   * enforcement panels stay populated for the demo.
   * models.js runBoxModel() reads this same constant, so the two stay in sync. */
  const EMISSION_SCALE = 0.55;

  /* --- Simulated clock -----------------------------------------------------
   * Anchored to 17:00 local on the current date so the "Evening Pollution
   * Surge" story always sits ~6 h ahead of the operator's "now".            */
  const NOW = (function () {
    const d = new Date();
    d.setHours(17, 0, 0, 0);
    return d;
  })();
  const hourToDate = (h) => new Date(NOW.getTime() + h * 3600 * 1000);

  const CITY = {
    id: 'blr',
    name: 'Bengaluru',
    state: 'Karnataka',
    agency: 'Karnataka State Pollution Control Board · BBMP Command Centre',
    regionalLanguage: { code: 'kn', label: 'Kannada', native: 'ಕನ್ನಡ' },
    bbox: { minLon: 77.50, maxLon: 77.74, minLat: 12.88, maxLat: 13.12 },
    grid: { rows: 4, cols: 4 }
  };

  /* --- Ward definitions ----------------------------------------------------
   * indices are 0..1 activity weights used by the ground-truth simulator and,
   * separately, exposed to the attribution model as land-use priors.        */
  const WARD_SPEC = [
    // row 0 (north)
    { name: 'Peenya Industrial',  traffic: 0.55, construction: 0.30, industrial: 0.95, waste: 0.45, pop: 148000, elderly: 0.07, children: 0.19, outdoor: 0.24 },
    { name: 'Yelahanka',          traffic: 0.42, construction: 0.55, industrial: 0.18, waste: 0.30, pop: 121000, elderly: 0.09, children: 0.21, outdoor: 0.14 },
    { name: 'Jakkur',             traffic: 0.35, construction: 0.72, industrial: 0.10, waste: 0.35, pop: 96000,  elderly: 0.08, children: 0.22, outdoor: 0.17 },
    { name: 'Thanisandra',        traffic: 0.48, construction: 0.88, industrial: 0.12, waste: 0.40, pop: 134000, elderly: 0.07, children: 0.23, outdoor: 0.21 },
    // row 1
    { name: 'Nandini Layout',     traffic: 0.58, construction: 0.34, industrial: 0.42, waste: 0.50, pop: 162000, elderly: 0.11, children: 0.20, outdoor: 0.19 },
    { name: 'Hebbal',             traffic: 0.92, construction: 0.46, industrial: 0.22, waste: 0.28, pop: 178000, elderly: 0.09, children: 0.19, outdoor: 0.16 },
    { name: 'Nagavara',           traffic: 0.64, construction: 0.61, industrial: 0.20, waste: 0.44, pop: 143000, elderly: 0.08, children: 0.21, outdoor: 0.18 },
    { name: 'Ramamurthy Nagar',   traffic: 0.56, construction: 0.52, industrial: 0.30, waste: 0.52, pop: 156000, elderly: 0.10, children: 0.22, outdoor: 0.20 },
    // row 2
    { name: 'Vijayanagar',        traffic: 0.71, construction: 0.28, industrial: 0.24, waste: 0.38, pop: 187000, elderly: 0.12, children: 0.18, outdoor: 0.15 },
    { name: 'Malleswaram',        traffic: 0.63, construction: 0.22, industrial: 0.12, waste: 0.24, pop: 165000, elderly: 0.15, children: 0.17, outdoor: 0.11 },
    { name: 'Shivajinagar',       traffic: 0.97, construction: 0.41, industrial: 0.18, waste: 0.58, pop: 211000, elderly: 0.13, children: 0.20, outdoor: 0.26 },
    { name: 'Indiranagar',        traffic: 0.84, construction: 0.37, industrial: 0.08, waste: 0.22, pop: 149000, elderly: 0.11, children: 0.16, outdoor: 0.12 },
    // row 3 (south)
    { name: 'Banashankari',       traffic: 0.66, construction: 0.33, industrial: 0.14, waste: 0.36, pop: 194000, elderly: 0.13, children: 0.19, outdoor: 0.16 },
    { name: 'Jayanagar',          traffic: 0.59, construction: 0.19, industrial: 0.09, waste: 0.20, pop: 172000, elderly: 0.17, children: 0.16, outdoor: 0.10 },
    { name: 'Koramangala',        traffic: 0.88, construction: 0.44, industrial: 0.07, waste: 0.26, pop: 141000, elderly: 0.09, children: 0.15, outdoor: 0.13 },
    { name: 'Bommanahalli',       traffic: 0.76, construction: 0.91, industrial: 0.38, waste: 0.55, pop: 168000, elderly: 0.08, children: 0.22, outdoor: 0.27 }
  ];

  /* Build ward objects with geometry. Boundaries are a regular grid with a
   * deterministic organic jitter — real deployments load BBMP ward polygons
   * from PostGIS instead (see adapters.osm).                                */
  function buildWards() {
    const rng = C.mulberry32(SEED ^ 0x5741);
    const { rows, cols } = CITY.grid;
    const lonStep = (CITY.bbox.maxLon - CITY.bbox.minLon) / cols;
    const latStep = (CITY.bbox.maxLat - CITY.bbox.minLat) / rows;
    const jitter = () => (rng() - 0.5) * lonStep * 0.16;

    // Shared corner lattice so adjacent wards tessellate without gaps.
    const corners = [];
    for (let r = 0; r <= rows; r++) {
      corners[r] = [];
      for (let c = 0; c <= cols; c++) {
        const edge = r === 0 || c === 0 || r === rows || c === cols;
        corners[r][c] = {
          lon: CITY.bbox.minLon + c * lonStep + (edge ? 0 : jitter()),
          lat: CITY.bbox.maxLat - r * latStep + (edge ? 0 : jitter())
        };
      }
    }

    return WARD_SPEC.map((spec, i) => {
      const r = Math.floor(i / cols), c = i % cols;
      const poly = [corners[r][c], corners[r][c + 1], corners[r + 1][c + 1], corners[r + 1][c]];
      const centroid = {
        lon: C.mean(poly.map((p) => p.lon)),
        lat: C.mean(poly.map((p) => p.lat))
      };
      const areaKm2 = C.round(
        C.kmBetween(poly[0], poly[1]) * C.kmBetween(poly[1], poly[2]), 1
      );
      return {
        id: 'W' + String(i + 1).padStart(2, '0'),
        name: spec.name, row: r, col: c, index: i,
        polygon: poly, centroid, areaKm2,
        population: spec.pop,
        density: Math.round(spec.pop / areaKm2),
        landUse: {
          traffic: spec.traffic, construction: spec.construction,
          industrial: spec.industrial, waste: spec.waste
        },
        demographics: {
          elderly: Math.round(spec.pop * spec.elderly),
          children: Math.round(spec.pop * spec.children),
          outdoorWorkers: Math.round(spec.pop * spec.outdoor),
          elderlyPct: spec.elderly, childrenPct: spec.children, outdoorPct: spec.outdoor
        },
        neighbours: []
      };
    });
  }

  const WARDS = buildWards();
  const wardById = {};
  WARDS.forEach((w) => { wardById[w.id] = w; });
  // 4-connected neighbours, used by the dispersion cross-ward transport step.
  WARDS.forEach((w) => {
    WARDS.forEach((o) => {
      if (o.id === w.id) return;
      if (Math.abs(o.row - w.row) + Math.abs(o.col - w.col) === 1) w.neighbours.push(o.id);
    });
  });

  /** Deterministic point placed inside a ward, offset from its centroid. */
  function pointInWard(ward, rng, spreadKm) {
    const s = spreadKm || 1.1;
    const dEast = (rng() - 0.5) * 2 * s, dNorth = (rng() - 0.5) * 2 * s;
    const latRad = ward.centroid.lat * Math.PI / 180;
    return {
      lat: ward.centroid.lat + (dNorth / 6371.0088) * 180 / Math.PI,
      lon: ward.centroid.lon + (dEast / (6371.0088 * Math.cos(latRad))) * 180 / Math.PI
    };
  }

  /* --- Points of interest: schools, hospitals -----------------------------*/
  const SCHOOL_NAMES = ['Govt. Higher Primary School', 'St. Anne\'s Convent', 'Vidya Mandir Public School',
    'BBMP Model School', 'Sri Vidya Kendra', 'National Public School', 'Kendriya Vidyalaya',
    'Little Flower School', 'Sarvodaya Vidyalaya', 'Presidency School'];
  const HOSPITAL_NAMES = ['General Hospital', 'Community Health Centre', 'Maternity Hospital',
    'Chest & TB Clinic', 'Multi-speciality Hospital', 'ESI Hospital', 'Primary Health Centre'];

  function buildPOIs() {
    const rng = C.mulberry32(SEED ^ 0x504f49);
    const schools = [], hospitals = [];
    WARDS.forEach((w) => {
      const nSchools = 2 + Math.floor(rng() * 3);
      for (let i = 0; i < nSchools; i++) {
        const p = pointInWard(w, rng);
        schools.push({
          id: 'SCH-' + w.id + '-' + (i + 1), type: 'school',
          name: SCHOOL_NAMES[Math.floor(rng() * SCHOOL_NAMES.length)] + ', ' + w.name,
          wardId: w.id, lat: p.lat, lon: p.lon,
          students: 240 + Math.floor(rng() * 1100)
        });
      }
      const nHosp = 1 + Math.floor(rng() * 2);
      for (let i = 0; i < nHosp; i++) {
        const p = pointInWard(w, rng);
        hospitals.push({
          id: 'HOS-' + w.id + '-' + (i + 1), type: 'hospital',
          name: w.name + ' ' + HOSPITAL_NAMES[Math.floor(rng() * HOSPITAL_NAMES.length)],
          wardId: w.id, lat: p.lat, lon: p.lon,
          beds: 40 + Math.floor(rng() * 320)
        });
      }
    });
    return { schools, hospitals };
  }
  const POIS = buildPOIs();

  /* --- Emission sources ---------------------------------------------------*/
  function buildSources() {
    const rng = C.mulberry32(SEED ^ 0x53524d);

    // Traffic corridors: polylines threading through high-traffic wards.
    const corridorSpec = [
      { name: 'Outer Ring Road (Hebbal–Nagavara)', wards: ['W06', 'W07', 'W08'], aadt: 148000 },
      { name: 'Bellary Road / NH-44',              wards: ['W02', 'W06', 'W11'], aadt: 121000 },
      { name: 'Old Madras Road corridor',          wards: ['W12', 'W11', 'W10'], aadt: 96000 },
      { name: 'Hosur Road (Koramangala–Bommanahalli)', wards: ['W15', 'W16'],    aadt: 134000 },
      { name: 'Tumkur Road industrial corridor',   wards: ['W01', 'W05', 'W09'], aadt: 88000 }
    ];
    const corridors = corridorSpec.map((s, i) => ({
      id: 'TRF-' + (i + 1), type: 'traffic', name: s.name,
      aadt: s.aadt, wardIds: s.wards,
      path: s.wards.map((wid) => {
        const w = wardById[wid];
        const p = pointInWard(w, rng, 0.5);
        return { lat: p.lat, lon: p.lon };
      }),
      congestionNow: C.round(0.55 + rng() * 0.35, 2)
    }));

    // Industrial estates — emission intensity is an ESTIMATE from the state
    // pollution board's consent-to-operate registry, not a measured stack rate.
    const industrialSpec = [
      { wardId: 'W01', name: 'Peenya Phase II Estate', units: 412, category: 'Red (foundry, metal finishing)', stackM: 30 },
      { wardId: 'W01', name: 'Peenya Phase IV Estate', units: 268, category: 'Orange (engineering)', stackM: 24 },
      { wardId: 'W05', name: 'Nandini Layout Small Units', units: 96, category: 'Orange (textile processing)', stackM: 18 },
      { wardId: 'W16', name: 'Bommanahalli Industrial Belt', units: 154, category: 'Red (rubber, chemicals)', stackM: 27 },
      { wardId: 'W08', name: 'Ramamurthy Nagar Workshops', units: 78, category: 'Orange (auto refinishing)', stackM: 15 }
    ];
    const industrial = industrialSpec.map((s, i) => {
      const w = wardById[s.wardId];
      const p = pointInWard(w, rng, 0.7);
      return {
        id: 'IND-' + (i + 1), type: 'industrial', name: s.name, wardId: s.wardId,
        lat: p.lat, lon: p.lon, units: s.units, category: s.category,
        stackHeightM: s.stackM,
        estimatedPm25Gs: C.round(2.5 + rng() * 9, 2),   // g/s, estimated
        consentValidTill: '2027-03-31',
        priorViolations: Math.floor(rng() * 4)
      };
    });

    // Construction sites, keyed to (simulated) BBMP building permits.
    const construction = [];
    WARDS.forEach((w) => {
      const n = Math.round(w.landUse.construction * 4);
      for (let i = 0; i < n; i++) {
        const p = pointInWard(w, rng);
        const areaSqm = 1800 + Math.floor(rng() * 42000);
        construction.push({
          id: 'CON-' + w.id + '-' + (i + 1), type: 'construction', wardId: w.id,
          name: ['Residential tower', 'Commercial complex', 'Metro station works',
                 'Road widening', 'Tech park block', 'Flyover ramp'][Math.floor(rng() * 6)] + ' — ' + w.name,
          lat: p.lat, lon: p.lon,
          permitId: 'BBMP/BP/' + (2024 + Math.floor(rng() * 2)) + '/' + (1000 + Math.floor(rng() * 8999)),
          areaSqm,
          dustControlDeclared: rng() > 0.34,     // barricading + sprinkler declared on permit
          lastInspected: Math.floor(rng() * 180),
          priorViolations: rng() > 0.7 ? 1 + Math.floor(rng() * 3) : 0,
          activeNow: rng() > 0.18
        });
      }
    });

    // Citizen waste-burning complaints (last 48 h), a crowd-sourced signal.
    const complaints = [];
    WARDS.forEach((w) => {
      const n = Math.round(w.landUse.waste * 5);
      for (let i = 0; i < n; i++) {
        const p = pointInWard(w, rng);
        const hoursAgo = C.round(rng() * 48, 1);
        complaints.push({
          id: 'CMP-' + w.id + '-' + (i + 1), type: 'waste_burning', wardId: w.id,
          lat: p.lat, lon: p.lon,
          reportedAt: hourToDate(-hoursAgo),
          hoursAgo,
          channel: ['Sahaaya app', 'Twitter/X', '1533 helpline', 'Ward WhatsApp'][Math.floor(rng() * 4)],
          text: ['Garbage being burnt at empty site', 'Smoke from roadside waste heap',
                 'Leaf and plastic burning near park', 'Construction debris burning at night'][Math.floor(rng() * 4)],
          verified: rng() > 0.6
        });
      }
    });

    return { corridors, industrial, construction, complaints };
  }
  const SOURCES = buildSources();

  /* --- Meteorology ---------------------------------------------------------
   * Hourly series across [-HOURS_HISTORY, +HOURS_FUTURE]. Winter-evening
   * Bengaluru pattern: NE drainage flow, calm nights, low mixing height after
   * sunset. windDir is the METEOROLOGICAL direction the wind blows FROM.     */
  function buildWeather() {
    const rng = C.mulberry32(SEED ^ 0x574541);
    const series = [];
    let dirState = 55;                       // NE-ish prevailing
    for (let h = -HOURS_HISTORY; h <= HOURS_FUTURE; h++) {
      const d = hourToDate(h);
      const hour = d.getHours();
      const dayFrac = hour / 24;

      // Diurnal wind: afternoon breeze peak ~15:00, calm ~04:00 and post-sunset.
      const diurnalWind = 1.45 + 1.75 * Math.max(0, Math.sin((dayFrac - 0.20) * 2 * Math.PI));
      let windSpeed = C.clamp(diurnalWind + C.gauss(rng, 0, 0.35), 0.35, 7.5);

      // Direction random-walks and swings after sunset (land breeze onset).
      dirState += C.gauss(rng, 0, 6) + (hour === 18 ? 42 : 0) - (hour === 8 ? 30 : 0);
      const windDir = ((dirState % 360) + 360) % 360;

      // Mixing height collapses at night -> pollutants trapped in shallow layer.
      const mixBase = hour >= 10 && hour <= 16 ? 900 + 450 * Math.sin((hour - 10) / 6 * Math.PI) : 180;
      const mixingHeight = C.clamp(mixBase + C.gauss(rng, 0, 60), 110, 1500);

      const temp = C.round(22 + 7 * Math.sin((dayFrac - 0.30) * 2 * Math.PI) + C.gauss(rng, 0, 1.1), 1);
      const humidity = C.round(C.clamp(74 - 26 * Math.sin((dayFrac - 0.30) * 2 * Math.PI) + C.gauss(rng, 0, 4), 22, 96), 0);
      const rainfall = rng() > 0.965 ? C.round(rng() * 5.5, 1) : 0;

      // Pasquill–Gifford stability class from wind speed + insolation proxy.
      const day = hour >= 8 && hour <= 17;
      let stability;
      if (day && windSpeed < 2) stability = 'A';
      else if (day && windSpeed < 3) stability = 'B';
      else if (day && windSpeed < 5) stability = 'C';
      else if (day) stability = 'D';
      else if (windSpeed < 2) stability = 'F';
      else if (windSpeed < 3) stability = 'E';
      else stability = 'D';

      series.push({
        h, date: d, hour,
        windSpeed: C.round(windSpeed, 2), windDir: C.round(windDir, 0),
        windFrom: C.compass(windDir),
        mixingHeight: Math.round(mixingHeight),
        temp, humidity, rainfall, stability,
        isForecast: h > 0
      });
    }
    return series;
  }
  const WEATHER = buildWeather();
  const weatherAt = (h) => WEATHER[C.clamp(h + HOURS_HISTORY, 0, WEATHER.length - 1)];

  /* --- Ground-truth concentration simulator --------------------------------
   * A deliberately simple box model:
   *   C = background + (local emissions / ventilation) + advected upwind load
   * It is NOT the forecasting model — it stands in for reality, and the
   * forecaster in models.js has to learn it from history like any real model.
   * ==========================================================================*/
  function diurnalTraffic(hour) {
    // Twin peaks: 08–10 and 18–21, with the evening peak larger and later.
    const am = Math.exp(-Math.pow(hour - 9.0, 2) / 4.5);
    const pm = Math.exp(-Math.pow(hour - 19.5, 2) / 6.5) * 1.28;
    return 0.30 + 0.70 * Math.min(1.35, am + pm);
  }
  function diurnalConstruction(hour) {
    return hour >= 7 && hour <= 19 ? 1 : 0.08;   // permitted working hours
  }
  function diurnalIndustry(hour) {
    return hour >= 6 && hour <= 22 ? 1 : 0.42;   // two-shift operation
  }
  function diurnalWaste(hour) {
    // Evening/early-morning open burning, the classic Indian city signature.
    return 0.10 + 0.90 * (Math.exp(-Math.pow(hour - 19.0, 2) / 3.0) +
                          0.55 * Math.exp(-Math.pow(hour - 6.5, 2) / 2.5));
  }

  /** Fraction of ward `from`'s plume that lands on ward `to` given wind. */
  function transportWeight(from, to, met) {
    const off = C.kmOffset(from.centroid, to.centroid);
    const dist = Math.sqrt(off.east * off.east + off.north * off.north);
    if (dist < 0.1) return 0;
    // Unit vector pointing downwind (wind blows FROM windDir).
    const rad = (met.windDir + 180) * Math.PI / 180;
    const ux = Math.sin(rad), uy = Math.cos(rad);
    const cosAng = (off.east * ux + off.north * uy) / dist;
    if (cosAng <= 0.15) return 0;                       // target is not downwind
    const alignment = Math.pow(cosAng, 2.6);
    const decay = Math.exp(-dist / (2.2 + met.windSpeed * 1.4));
    return alignment * decay * C.clamp(met.windSpeed / 3.2, 0.25, 1.4);
  }

  function buildTruth() {
    const rng = C.mulberry32(SEED ^ 0x545255);
    const truth = {};   // truth[wardId] = array indexed by (h + HOURS_HISTORY)
    WARDS.forEach((w) => { truth[w.id] = []; });

    // Seasonal + synoptic regional background (crop residue / regional haze).
    // Mean-reverting random walk around ~18 µg/m³, which is roughly the
    // non-local floor a South Indian city sees in winter.
    const regional = [];
    let regState = 18;
    for (let i = 0; i < WEATHER.length; i++) {
      regState = C.clamp(regState + C.gauss(rng, 0, 0.9) - (regState - 18) * 0.045, 8, 44);
      regional.push(regState);
    }

    for (let i = 0; i < WEATHER.length; i++) {
      const met = WEATHER[i];
      const isWeekend = met.date.getDay() === 0 || met.date.getDay() === 6;
      const weekday = isWeekend ? 0.68 : 1.0;

      // Ventilation coefficient (m2/s): wind speed x mixing height. Low value
      // at night is what turns ordinary evening traffic into a severe event.
      // The floor and ceiling bound the response so a near-calm hour cannot
      // produce an unphysical concentration, while still leaving enough
      // dynamic range for a winter inversion to be visibly worse than a
      // normal evening. runBoxModel() in models.js MUST mirror this exactly,
      // otherwise a scenario's "before" state would not match observed truth.
      const ventilation = met.windSpeed * met.mixingHeight;
      const dilution = C.clamp(1300 / Math.max(80, ventilation), 0.30, 12);

      // Step 1: local emission load per ward, by source category.
      const local = {};
      WARDS.forEach((w) => {
        const lu = w.landUse;
        // Emission strength constants are tuned so the city sits in the
        // Moderate/Poor range by day and the worst wards reach Very Poor /
        // Severe during the evening surge — the realistic operating range a
        // command centre actually works in. runBoxModel() mirrors these.
        local[w.id] = {
          traffic: lu.traffic * diurnalTraffic(met.hour) * weekday * 15 * EMISSION_SCALE,
          construction: lu.construction * diurnalConstruction(met.hour) * weekday * 11 * EMISSION_SCALE,
          industrial: lu.industrial * diurnalIndustry(met.hour) * 9 * EMISSION_SCALE,
          waste: lu.waste * diurnalWaste(met.hour) * 8 * EMISSION_SCALE
        };
      });

      // Step 2: advection — each ward receives a share of its upwind neighbours.
      WARDS.forEach((w) => {
        const contrib = {
          traffic: local[w.id].traffic * dilution,
          construction: local[w.id].construction * dilution,
          industrial: local[w.id].industrial * dilution,
          waste: local[w.id].waste * dilution,
          regional: regional[i] * EMISSION_SCALE
        };
        WARDS.forEach((o) => {
          if (o.id === w.id) return;
          const wgt = transportWeight(o, w, met);
          if (wgt <= 0.001) return;
          contrib.traffic += local[o.id].traffic * wgt * dilution * 0.62;
          contrib.construction += local[o.id].construction * wgt * dilution * 0.40;
          contrib.industrial += local[o.id].industrial * wgt * dilution * 0.78;
          contrib.waste += local[o.id].waste * wgt * dilution * 0.55;
        });

        const rainScrub = met.rainfall > 0 ? C.clamp(1 - met.rainfall * 0.11, 0.45, 1) : 1;
        Object.keys(contrib).forEach((k) => { contrib[k] *= rainScrub; });

        const pm25 = C.clamp(C.sum(Object.values(contrib)) + C.gauss(rng, 0, 3.2), 6, 480);

        // Co-pollutants derived from the same source mix with realistic ratios.
        const dustShare = (contrib.construction + contrib.waste * 0.4) / Math.max(1, pm25);
        const pm10 = C.clamp(pm25 * (1.75 + dustShare * 1.5) + C.gauss(rng, 0, 5), 10, 900);
        const no2 = C.clamp(contrib.traffic * 0.72 + contrib.industrial * 0.30 + 8 + C.gauss(rng, 0, 2.5), 4, 400);
        const so2 = C.clamp(contrib.industrial * 0.46 + 4 + C.gauss(rng, 0, 1.4), 2, 300);
        const co = C.clamp(contrib.traffic * 0.030 + contrib.waste * 0.020 + 0.35 + C.gauss(rng, 0, 0.12), 0.2, 22);
        // Ozone is photochemical: high in sunny afternoons, suppressed at night.
        const sun = Math.max(0, Math.sin((met.hour - 6) / 12 * Math.PI));
        const o3 = C.clamp(18 + sun * 62 - no2 * 0.14 + C.gauss(rng, 0, 5), 3, 220);

        truth[w.id].push({
          h: met.h,
          pm25: C.round(pm25, 1), pm10: C.round(pm10, 1), no2: C.round(no2, 1),
          so2: C.round(so2, 1), co: C.round(co, 2), o3: C.round(o3, 1),
          contrib: {
            traffic: C.round(contrib.traffic, 2),
            construction: C.round(contrib.construction, 2),
            industrial: C.round(contrib.industrial, 2),
            waste: C.round(contrib.waste, 2),
            regional: C.round(contrib.regional, 2)
          }
        });
      });
    }
    return truth;
  }
  const TRUTH = buildTruth();

  /** Ground-truth record for a ward at hour offset h. */
  function truthAt(wardId, h) {
    const arr = TRUTH[wardId];
    return arr[C.clamp(h + HOURS_HISTORY, 0, arr.length - 1)];
  }

  /** Observed (measured) AQI record for a ward — what operators see today. */
  function wardObservation(wardId, h) {
    const t = truthAt(wardId, h);
    const aqi = C.computeAQI(t);
    return {
      wardId, h, date: hourToDate(h),
      pm25: t.pm25, pm10: t.pm10, no2: t.no2, so2: t.so2, co: t.co, o3: t.o3,
      aqi: aqi.aqi, primary: aqi.primary, subIndices: aqi.subIndices,
      category: C.aqiCategory(aqi.aqi),
      contrib: t.contrib
    };
  }

  /* --- Sensor network ------------------------------------------------------
   * 6 reference-grade CAAQMS + 24 low-cost IoT nodes. Some nodes are given a
   * calibration drift, an intermittent dropout or a stuck reading so that the
   * Sensor Intelligence Agent has genuine faults to find.                    */
  function buildSensors() {
    const rng = C.mulberry32(SEED ^ 0x534e53);
    const sensors = [];

    const caaqmsWards = ['W01', 'W06', 'W11', 'W14', 'W16', 'W09'];
    caaqmsWards.forEach((wid, i) => {
      const w = wardById[wid];
      const p = pointInWard(w, rng, 0.6);
      sensors.push({
        id: 'CAAQMS-' + (i + 1), kind: 'caaqms', wardId: wid,
        name: w.name + ' CAAQMS', operator: 'CPCB / KSPCB',
        lat: p.lat, lon: p.lon,
        bias: C.round(C.gauss(rng, 1.0, 0.015), 3),
        noise: 1.6, driftPerDay: 0, fault: null,
        latencySec: 60 + Math.floor(rng() * 240),
        installedDaysAgo: 400 + Math.floor(rng() * 900)
      });
    });

    WARDS.forEach((w, i) => {
      const n = 1 + (i % 2);
      for (let k = 0; k < n; k++) {
        const p = pointInWard(w, rng);
        // Deterministically injected faults for the demo.
        const roll = rng();
        let fault = null, drift = 0, noise = 5.5, bias = C.round(C.gauss(rng, 1.0, 0.06), 3);
        if (roll > 0.90) { fault = 'drift'; drift = C.round(0.9 + rng() * 1.8, 2); }
        else if (roll > 0.84) { fault = 'stuck'; noise = 0.05; }
        else if (roll > 0.78) { fault = 'dropout'; }
        else if (roll > 0.72) { fault = 'noisy'; noise = 19; }
        sensors.push({
          id: 'IOT-' + w.id + '-' + (k + 1), kind: 'iot', wardId: w.id,
          name: 'Low-cost node ' + w.id + '-' + (k + 1) + ' · ' + w.name,
          operator: 'BBMP low-cost network',
          lat: p.lat, lon: p.lon,
          bias, noise, driftPerDay: drift, fault,
          latencySec: 30 + Math.floor(rng() * 900),
          installedDaysAgo: 20 + Math.floor(rng() * 500)
        });
      }
    });
    return sensors;
  }
  const SENSORS = buildSensors();

  /**
   * Reading from one sensor at hour h. Applies the sensor's bias, drift and
   * fault model on top of ward ground truth — this is what the ingestion
   * service would receive over MQTT from a real node.
   */
  function sensorReading(sensor, h) {
    const rng = C.mulberry32(C.hashStr(sensor.id) ^ ((h + 100000) >>> 0));
    const t = truthAt(sensor.wardId, h);
    const daysRunning = sensor.installedDaysAgo + h / 24;

    if (sensor.fault === 'dropout' && rng() > 0.68) {
      return { sensorId: sensor.id, h, pm25: null, missing: true };
    }
    let pm25 = t.pm25 * sensor.bias + C.gauss(rng, 0, sensor.noise);
    if (sensor.driftPerDay) pm25 += sensor.driftPerDay * (daysRunning - sensor.installedDaysAgo + 30);
    if (sensor.fault === 'stuck') {
      // Frozen ADC: reports the same value it saw ~14 h ago.
      pm25 = truthAt(sensor.wardId, h - 14).pm25 * sensor.bias;
    }
    const scale = pm25 / Math.max(1, t.pm25);
    return {
      sensorId: sensor.id, wardId: sensor.wardId, h, missing: false,
      pm25: C.round(Math.max(0, pm25), 1),
      pm10: C.round(Math.max(0, t.pm10 * scale), 1),
      no2: C.round(Math.max(0, t.no2 * (sensor.kind === 'caaqms' ? 1 : scale * 0.94)), 1),
      so2: C.round(Math.max(0, t.so2), 1),
      co: C.round(Math.max(0, t.co * scale), 2),
      o3: C.round(Math.max(0, t.o3), 1),
      receivedAt: new Date(hourToDate(h).getTime() + sensor.latencySec * 1000)
    };
  }

  /* --- Satellite observations ---------------------------------------------
   * Sentinel-5P TROPOMI overpass ~13:30 local; MODIS Terra ~10:30 / Aqua
   * ~13:30. We expose the most recent overpass before "now".                */
  function buildSatellite() {
    const rng = C.mulberry32(SEED ^ 0x534154);
    const lastOverpassH = -(NOW.getHours() - 13) - 0.5;   // ~13:30 today

    const s5p = WARDS.map((w) => {
      const t = truthAt(w.id, Math.round(lastOverpassH));
      return {
        wardId: w.id,
        // Tropospheric NO2 column, mol/m2 — scaled from surface NO2 with noise.
        no2Column: C.round((t.no2 * 3.1e-6 + 1.2e-5) * (1 + C.gauss(rng, 0, 0.07)), 7),
        qaValue: C.round(0.62 + rng() * 0.36, 2),
        cloudFraction: C.round(rng() * 0.42, 2)
      };
    });

    const aod = WARDS.map((w) => {
      const t = truthAt(w.id, Math.round(lastOverpassH));
      return {
        wardId: w.id,
        aod550: C.round(C.clamp(t.pm25 / 118 + C.gauss(rng, 0, 0.045), 0.05, 2.4), 3),
        confidence: rng() > 0.2 ? 'high' : 'medium'
      };
    });

    // MODIS/VIIRS thermal anomalies — candidate open-burning fires.
    const thermal = [];
    WARDS.forEach((w) => {
      if (w.landUse.waste < 0.42) return;
      const n = rng() > 0.45 ? 1 + Math.floor(rng() * 2) : 0;
      for (let i = 0; i < n; i++) {
        const p = pointInWard(w, rng);
        thermal.push({
          id: 'FRP-' + w.id + '-' + (i + 1), wardId: w.id, lat: p.lat, lon: p.lon,
          frpMw: C.round(1.8 + rng() * 14, 1),
          brightnessK: C.round(304 + rng() * 42, 1),
          confidence: rng() > 0.35 ? 'nominal' : 'low',
          detectedAt: hourToDate(-C.round(rng() * 20 + 1, 1)),
          satellite: rng() > 0.5 ? 'VIIRS SNPP' : 'MODIS Aqua'
        });
      }
    });

    return { s5p, aod, thermal, overpassH: lastOverpassH, overpassAt: hourToDate(lastOverpassH) };
  }
  const SATELLITE = buildSatellite();

  /* --- Replaceable source adapters ----------------------------------------
   * Each adapter exposes: id, name, mode ('simulated' | 'live'), fetch(),
   * plus freshness metadata rendered as a provenance chip in the UI.
   * Swapping to production == replacing `fetch` with an HTTP client.        */
  function adapter(spec) {
    return Object.assign({
      mode: 'simulated',
      status: 'ok',
      lastSyncAt: new Date(NOW.getTime() - (spec.staleMin || 3) * 60000),
      cadence: 'hourly',
      docs: ''
    }, spec);
  }

  const ADAPTERS = [
    adapter({
      id: 'cpcb', name: 'CPCB / CAAQMS reference stations',
      upstream: 'app.cpcbccr.com — Continuous Ambient AQ Monitoring',
      cadence: '15 min', staleMin: 4, quality: 'reference-grade',
      fetch: (h) => SENSORS.filter((s) => s.kind === 'caaqms').map((s) => sensorReading(s, h)),
      replaceWith: 'CPCB CCR REST API + station master list'
    }),
    adapter({
      id: 'iot', name: 'BBMP low-cost IoT sensor mesh',
      upstream: 'MQTT broker (simulated)', cadence: '1 min', staleMin: 1,
      quality: 'indicative — requires calibration',
      fetch: (h) => SENSORS.filter((s) => s.kind === 'iot').map((s) => sensorReading(s, h)),
      replaceWith: 'MQTT/Kafka consumer -> TimescaleDB hypertable'
    }),
    adapter({
      id: 's5p', name: 'Sentinel-5P TROPOMI (NO₂ column)',
      upstream: 'Copernicus Data Space Ecosystem', cadence: 'daily overpass',
      staleMin: Math.round((NOW - SATELLITE.overpassAt) / 60000), quality: 'L2 QA-filtered',
      fetch: () => SATELLITE.s5p,
      replaceWith: 'openEO / Sentinel Hub statistical API'
    }),
    adapter({
      id: 'modis', name: 'MODIS / VIIRS aerosol + thermal anomalies',
      upstream: 'NASA FIRMS + MAIAC AOD', cadence: '2–4 per day',
      staleMin: Math.round((NOW - SATELLITE.overpassAt) / 60000), quality: 'L2 nominal-confidence',
      fetch: () => ({ aod: SATELLITE.aod, thermal: SATELLITE.thermal }),
      replaceWith: 'NASA FIRMS area API + LAADS DAAC'
    }),
    adapter({
      id: 'weather', name: 'IMD / NWP weather + forecast',
      upstream: 'IMD AWS + GFS 0.25° downscaled', cadence: 'hourly', staleMin: 8,
      quality: 'model-blended', fetch: (h) => weatherAt(h),
      replaceWith: 'Open-Meteo / IMD AWS ingest'
    }),
    adapter({
      id: 'traffic', name: 'Traffic density & congestion',
      upstream: 'BTP ITMS loop counters (simulated)', cadence: '5 min', staleMin: 2,
      quality: 'derived index', fetch: () => SOURCES.corridors,
      replaceWith: 'HERE/TomTom flow API or ITMS feed'
    }),
    adapter({
      id: 'permits', name: 'BBMP construction permit registry',
      upstream: 'BBMP building-plan approval DB', cadence: 'daily', staleMin: 640,
      quality: 'authoritative record', fetch: () => SOURCES.construction,
      replaceWith: 'BBMP e-Khata / BPAS export'
    }),
    adapter({
      id: 'industry', name: 'KSPCB industrial consent registry',
      upstream: 'Consent-to-Operate database', cadence: 'weekly', staleMin: 2880,
      quality: 'authoritative record', fetch: () => SOURCES.industrial,
      replaceWith: 'KSPCB XGN consent export'
    }),
    adapter({
      id: 'osm', name: 'OpenStreetMap facilities & ward boundaries',
      upstream: 'OSM Overpass + BBMP ward GeoJSON', cadence: 'static', staleMin: 10080,
      quality: 'community-maintained', fetch: () => POIS,
      replaceWith: 'Overpass API -> PostGIS'
    }),
    adapter({
      id: 'census', name: 'Population & vulnerability grid',
      upstream: 'Census 2011 ward totals + WorldPop disaggregation',
      cadence: 'static', staleMin: 100000, quality: 'synthetic disaggregation',
      fetch: () => WARDS.map((w) => ({ wardId: w.id, population: w.population, demographics: w.demographics })),
      replaceWith: 'WorldPop 100 m raster zonal stats'
    }),
    adapter({
      id: 'complaints', name: 'Citizen complaints (waste burning)',
      upstream: 'Sahaaya grievance portal + social listening', cadence: 'realtime',
      staleMin: 1, quality: 'unverified until field-checked',
      fetch: () => SOURCES.complaints,
      replaceWith: 'Sahaaya API + moderated social ingest'
    })
  ];
  const adapterById = {};
  ADAPTERS.forEach((a) => { adapterById[a.id] = a; });

  /* --- Inspectors ----------------------------------------------------------*/
  const INSPECTOR_NAMES = [
    'R. Krishnamurthy', 'A. Fernandes', 'S. Nadeem', 'P. Deshpande',
    'M. Iyer', 'K. Venkatesh', 'D. Rao', 'L. Mathew'
  ];
  function buildInspectors() {
    const rng = C.mulberry32(SEED ^ 0x494e53);
    return INSPECTOR_NAMES.map((name, i) => {
      const w = WARDS[Math.floor(rng() * WARDS.length)];
      const p = pointInWard(w, rng);
      const roll = rng();
      return {
        id: 'INS-' + (i + 1), name,
        designation: i < 2 ? 'Senior Environmental Officer' : i < 5 ? 'Environmental Inspector' : 'Field Officer',
        team: i < 4 ? 'KSPCB Enforcement' : 'BBMP Ward Enforcement',
        baseWardId: w.id, lat: p.lat, lon: p.lon,
        available: roll > 0.22,
        status: roll > 0.22 ? 'available' : (roll > 0.1 ? 'on another mission' : 'off shift'),
        speedKmph: 18 + Math.round(rng() * 8),          // urban average incl. traffic
        equipment: ['Handheld PM sampler', 'Camera + GPS log'].concat(
          rng() > 0.5 ? ['Stack sampling kit'] : []).concat(rng() > 0.6 ? ['Dust suppression liaison'] : []),
        missionsThisWeek: Math.floor(rng() * 9)
      };
    });
  }
  const INSPECTORS = buildInspectors();

  /* --- Interventions catalogue --------------------------------------------
   * Effectiveness ranges are order-of-magnitude planning figures drawn from
   * published dust/traffic control literature, deliberately shown as ranges.*/
  const INTERVENTIONS = [
    { id: 'INT-CON-STOP', label: 'Inspect and halt uncovered construction activity',
      appliesTo: 'construction', reductionPct: [8, 16], costINR: 12000, hoursToImplement: 2,
      feasibility: 0.86, requiresApproval: true, legalBasis: 'CPCB Dust Mitigation Guidelines 2020; BBMP permit condition 7(c)' },
    { id: 'INT-CON-WATER', label: 'Deploy road-dust suppression / water sprinkler vehicle',
      appliesTo: 'construction', reductionPct: [5, 11], costINR: 8500, hoursToImplement: 1.5,
      feasibility: 0.93, requiresApproval: false, legalBasis: 'BBMP dust control SOP' },
    { id: 'INT-TRF-DIVERT', label: 'Temporarily divert heavy commercial vehicles',
      appliesTo: 'traffic', reductionPct: [6, 13], costINR: 26000, hoursToImplement: 3,
      feasibility: 0.61, requiresApproval: true, legalBasis: 'MV Act s.115 — traffic police concurrence required' },
    { id: 'INT-TRF-SIGNAL', label: 'Adaptive signal timing on congested corridor',
      appliesTo: 'traffic', reductionPct: [3, 7], costINR: 4000, hoursToImplement: 1,
      feasibility: 0.78, requiresApproval: false, legalBasis: 'BTP ITMS operating protocol' },
    { id: 'INT-IND-AUDIT', label: 'Stack emission audit at flagged industrial units',
      appliesTo: 'industrial', reductionPct: [7, 18], costINR: 32000, hoursToImplement: 6,
      feasibility: 0.55, requiresApproval: true, legalBasis: 'Air (Prevention & Control of Pollution) Act 1981, s.31A' },
    { id: 'INT-WST-PATROL', label: 'Night patrol against open waste burning',
      appliesTo: 'waste', reductionPct: [4, 10], costINR: 6000, hoursToImplement: 2,
      feasibility: 0.72, requiresApproval: false, legalBasis: 'SWM Rules 2016, Rule 15(a)' },
    { id: 'INT-ADV-SCHOOL', label: 'Issue school & hospital advisories (suspend outdoor activity)',
      appliesTo: 'any', reductionPct: [0, 0], costINR: 500, hoursToImplement: 0.25,
      feasibility: 0.98, requiresApproval: false, exposureReductionPct: [28, 42],
      legalBasis: 'GRAP-equivalent public health advisory' }
  ];

  /* --- Public API ---------------------------------------------------------*/
  global.Data = {
    SEED, NOW, HOURS_HISTORY, HOURS_FUTURE, EMISSION_SCALE, CITY,
    WARDS, wardById, POIS, SOURCES, WEATHER, SENSORS, SATELLITE,
    ADAPTERS, adapterById, INSPECTORS, INTERVENTIONS, TRUTH,
    hourToDate, weatherAt, truthAt, wardObservation, sensorReading,
    transportWeight, pointInWard,
    diurnalTraffic, diurnalConstruction, diurnalIndustry, diurnalWaste
  };
})(window);
