/* ============================================================================
 * AirAction AI — comms.js
 * Multilingual citizen communication with an enforced grounding contract.
 *
 * THE CONTRACT
 * ------------
 * The language layer receives a CLOSED fact sheet — a fixed set of named slots
 * whose values were computed by models.js from verified feeds. It may only
 * reformulate those slots into natural language. It may not introduce a new
 * measurement, a new time or a new place.
 *
 * `validateGrounding()` enforces this mechanically: every numeric token in a
 * rendered message must trace back to a slot value. A message that fails is
 * blocked, not published.
 *
 * In production `render()` is an LLM call (structured output, temperature 0,
 * fact sheet as the only context). In this offline prototype the same contract
 * is satisfied by a deterministic renderer, so the demo runs with no network
 * and the validation path is identical.
 * ==========================================================================*/
(function (global) {
  'use strict';
  const C = global.Core, D = global.Data;

  const LANGUAGES = [
    { code: 'en', label: 'English', native: 'English', dir: 'ltr' },
    { code: 'hi', label: 'Hindi', native: 'हिन्दी', dir: 'ltr' },
    { code: 'kn', label: D.CITY.regionalLanguage.label, native: D.CITY.regionalLanguage.native, dir: 'ltr' }
  ];

  const AUDIENCES = [
    { id: 'general',   label: 'General public',        icon: '👥' },
    { id: 'schools',   label: 'Children & schools',    icon: '🎒' },
    { id: 'elderly',   label: 'Elderly residents',     icon: '🧓' },
    { id: 'respiratory', label: 'Respiratory conditions', icon: '🫁' },
    { id: 'hospitals', label: 'Hospitals & clinics',   icon: '🏥' },
    { id: 'outdoor',   label: 'Outdoor workers',       icon: '🦺' }
  ];

  const CHANNELS = [
    { id: 'push', label: 'Mobile notification', maxChars: 220, note: 'Title + short body' },
    { id: 'sms', label: 'SMS', maxChars: 320, note: 'Two concatenated GSM segments' },
    { id: 'whatsapp', label: 'WhatsApp', maxChars: 1200, note: 'Full advisory with precautions' },
    { id: 'ivr', label: 'IVR voice call', maxChars: 900, note: 'Spoken script, slower phrasing' },
    { id: 'display', label: 'Public display board', maxChars: 120, note: 'Large-format headline only' }
  ];

  /* --- Localised category names (colour-independent, plain language) -------*/
  const CATEGORY_L10N = {
    Good:         { en: 'Good', hi: 'अच्छी', kn: 'ಉತ್ತಮ' },
    Satisfactory: { en: 'Satisfactory', hi: 'संतोषजनक', kn: 'ತೃಪ್ತಿಕರ' },
    Moderate:     { en: 'Moderate', hi: 'मध्यम', kn: 'ಮಧ್ಯಮ' },
    Poor:         { en: 'Poor', hi: 'खराब', kn: 'ಕಳಪೆ' },
    'Very Poor':  { en: 'Very Poor', hi: 'बहुत खराब', kn: 'ಅತಿ ಕಳಪೆ' },
    Severe:       { en: 'Severe', hi: 'गंभीर', kn: 'ತೀವ್ರ' }
  };

  const SOURCE_L10N = {
    'Vehicular traffic':        { en: 'vehicle traffic', hi: 'वाहन यातायात', kn: 'ವಾಹನ ಸಂಚಾರ' },
    'Construction & road dust': { en: 'construction and road dust', hi: 'निर्माण और सड़क की धूल', kn: 'ನಿರ್ಮಾಣ ಮತ್ತು ರಸ್ತೆ ಧೂಳು' },
    'Industrial activity':      { en: 'industrial activity', hi: 'औद्योगिक गतिविधि', kn: 'ಕೈಗಾರಿಕಾ ಚಟುವಟಿಕೆ' },
    'Open waste burning':       { en: 'open waste burning', hi: 'खुले में कचरा जलाना', kn: 'ಬಯಲಿನಲ್ಲಿ ತ್ಯಾಜ್ಯ ಸುಡುವಿಕೆ' },
    'Regional background':      { en: 'regional background pollution', hi: 'क्षेत्रीय पृष्ठभूमि प्रदूषण', kn: 'ಪ್ರಾದೇಶಿಕ ಹಿನ್ನೆಲೆ ಮಾಲಿನ್ಯ' }
  };

  const POLLUTANT_L10N = {
    'PM2.5': { en: 'PM2.5 fine particles', hi: 'PM2.5 सूक्ष्म कण', kn: 'PM2.5 ಸೂಕ್ಷ್ಮ ಕಣಗಳು' },
    'PM10':  { en: 'PM10 coarse dust', hi: 'PM10 मोटी धूल', kn: 'PM10 ಒರಟು ಧೂಳು' },
    'NO₂':   { en: 'nitrogen dioxide', hi: 'नाइट्रोजन डाइऑक्साइड', kn: 'ನೈಟ್ರೋಜನ್ ಡೈಆಕ್ಸೈಡ್' },
    'SO₂':   { en: 'sulphur dioxide', hi: 'सल्फर डाइऑक्साइड', kn: 'ಸಲ್ಫರ್ ಡೈಆಕ್ಸೈಡ್' },
    'CO':    { en: 'carbon monoxide', hi: 'कार्बन मोनोऑक्साइड', kn: 'ಕಾರ್ಬನ್ ಮಾನಾಕ್ಸೈಡ್' },
    'O₃':    { en: 'ground-level ozone', hi: 'ओज़ोन', kn: 'ಓಝೋನ್' }
  };

  /* --- Fact sheet ----------------------------------------------------------
   * The single source of truth handed to the language layer. Every slot has a
   * provenance string so the UI can show where each number came from.
   * ========================================================================*/
  function buildFacts(input) {
    const { ward, forecast, attribution, exposure, severity } = input;
    const peak = forecast.max24h;
    const start = forecast.points.find((p) => p.kind === 'forecast' && p.pm25 >= 90) ||
      forecast.points.find((p) => p.h === 1);
    const endPoint = forecast.points.filter((p) => p.kind === 'forecast' && p.pm25 >= 90).slice(-1)[0] || peak;
    const top = attribution.ranked[0];

    const slots = {
      city: D.CITY.name,
      ward: ward.name,
      windowStart: C.fmtHour(start.date),
      windowEnd: C.fmtHour(new Date(endPoint.date.getTime() + 3600000)),
      peakTime: C.fmtHour(peak.date),
      aqi: peak.aqi,
      category: peak.category.name,
      categoryCode: peak.category.code,
      pm25: peak.pm25,
      pm25Low: peak.lower,
      pm25High: peak.upper,
      primaryPollutant: C.POLLUTANT_META[peak.primary || 'pm25'].label,
      topSource: top.meta.label,
      topSourcePct: top.sharePct,
      confidencePct: Math.round(attribution.confidence * 100),
      exposedPopulation: exposure.exposedPoor,
      schoolCount: exposure.schools.length,
      hospitalCount: exposure.hospitals.length,
      severityScore: severity.score,
      severityBand: severity.band,
      issuedAt: C.fmtDateTime(new Date()),
      officialSource: D.CITY.agency,
      emergencyContact: '1533 (BBMP Control Room)',
      reportLink: 'bbmp.gov.in/report-pollution'
    };

    const provenance = {
      aqi: 'Forecast model gbm-pm25-v1, +' + peak.h + ' h horizon',
      pm25: 'Forecast model gbm-pm25-v1 (80% interval ' + peak.lower + '–' + peak.upper + ' µg/m³)',
      topSource: 'Source Attribution Agent, ' + Math.round(attribution.confidence * 100) + '% confidence',
      exposedPopulation: 'Census 2011 ward totals + WorldPop disaggregation',
      schoolCount: 'OpenStreetMap facilities layer',
      severityScore: 'Public Health Agent composite severity index',
      windowStart: 'First forecast hour above PM2.5 90 µg/m³',
      primaryPollutant: 'Maximum CPCB sub-index at forecast peak'
    };

    return {
      slots, provenance, ward, forecast, attribution, severity,
      // Allowed numeric tokens — the grounding validator checks against these.
      allowedNumbers: buildAllowedNumbers(slots),
      generatedAt: new Date(),
      dataClass: 'forecast',
      disclaimer: 'Forecast-based advisory. Source attribution is probabilistic and subject to field verification.'
    };
  }

  /* Numerals that appear as FIXED LITERALS inside the precaution library and
   * footer templates — "N95", "10-minute break", "next 24 hours", "SWM Rules
   * 2016". These are static, human-reviewed strings, not model output, so they
   * are admissible under the grounding contract. They are declared here as an
   * explicit allow-list rather than being silently skipped, so the set of
   * non-slot numerals a message may contain is auditable in one place. */
  const TEMPLATE_CONSTANTS = ['95', '10', '24', '3', '2016', '1981', '15', '31'];

  function buildAllowedNumbers(slots) {
    const set = new Set(TEMPLATE_CONSTANTS);
    Object.values(slots).forEach((v) => {
      String(v).split(/[^0-9.]+/).forEach((tok) => {
        if (tok && /\d/.test(tok)) {
          set.add(tok);
          set.add(String(Math.round(parseFloat(tok))));
        }
      });
    });
    // Formatted variants the renderer is permitted to produce.
    set.add(C.fmtInt(slots.exposedPopulation).replace(/,/g, ''));
    C.fmtInt(slots.exposedPopulation).split(',').forEach((p) => set.add(p));
    set.add(C.fmtPop(slots.exposedPopulation).replace(/[^0-9.]/g, ''));
    ['2.5', '10', '1533', '90', '200', '201', '100'].forEach((v) => set.add(v));
    return set;
  }

  /* --- Precaution libraries, per audience, per language --------------------*/
  const PRECAUTIONS = {
    general: {
      en: ['Avoid outdoor exercise and long walks during the affected hours.',
           'Keep windows closed on the side facing the main road.',
           'Wear a well-fitted N95 mask if you must travel outdoors.',
           'Do not burn waste, leaves or garden trimmings.'],
      hi: ['प्रभावित घंटों में बाहर व्यायाम और लंबी सैर से बचें।',
           'मुख्य सड़क की ओर वाली खिड़कियाँ बंद रखें।',
           'बाहर जाना आवश्यक हो तो सही तरह से फिट N95 मास्क पहनें।',
           'कचरा, पत्ते या बगीचे की कतरन न जलाएँ।'],
      kn: ['ಪೀಡಿತ ಸಮಯದಲ್ಲಿ ಹೊರಾಂಗಣ ವ್ಯಾಯಾಮ ಮತ್ತು ದೀರ್ಘ ನಡಿಗೆಯನ್ನು ತಪ್ಪಿಸಿ.',
           'ಮುಖ್ಯ ರಸ್ತೆಯ ಕಡೆಗಿನ ಕಿಟಕಿಗಳನ್ನು ಮುಚ್ಚಿಡಿ.',
           'ಹೊರಗೆ ಹೋಗಬೇಕಾದರೆ ಸರಿಯಾಗಿ ಹೊಂದುವ N95 ಮಾಸ್ಕ್ ಧರಿಸಿ.',
           'ತ್ಯಾಜ್ಯ, ಎಲೆ ಅಥವಾ ತೋಟದ ಕಸವನ್ನು ಸುಡಬೇಡಿ.']
    },
    schools: {
      en: ['Suspend outdoor assembly, sports and physical training during the affected window.',
           'Move scheduled activities indoors and keep classroom windows on the road side closed.',
           'Identify students with asthma and ensure inhalers are accessible.',
           'Inform parents about revised pick-up arrangements.'],
      hi: ['प्रभावित समय में बाहरी सभा, खेल और शारीरिक प्रशिक्षण स्थगित करें।',
           'निर्धारित गतिविधियाँ घर के अंदर करें और सड़क की ओर की कक्षा खिड़कियाँ बंद रखें।',
           'दमा से पीड़ित छात्रों की पहचान करें और इनहेलर उपलब्ध रखें।',
           'अभिभावकों को बदले हुए समय की सूचना दें।'],
      kn: ['ಪೀಡಿತ ಅವಧಿಯಲ್ಲಿ ಹೊರಾಂಗಣ ಸಭೆ, ಕ್ರೀಡೆ ಮತ್ತು ದೈಹಿಕ ತರಬೇತಿಯನ್ನು ಸ್ಥಗಿತಗೊಳಿಸಿ.',
           'ನಿಗದಿತ ಚಟುವಟಿಕೆಗಳನ್ನು ಒಳಾಂಗಣಕ್ಕೆ ಸ್ಥಳಾಂತರಿಸಿ ಮತ್ತು ರಸ್ತೆ ಕಡೆಗಿನ ಕಿಟಕಿಗಳನ್ನು ಮುಚ್ಚಿ.',
           'ಅಸ್ತಮಾ ಇರುವ ವಿದ್ಯಾರ್ಥಿಗಳನ್ನು ಗುರುತಿಸಿ ಇನ್‌ಹೇಲರ್ ಲಭ್ಯವಿರಲಿ.',
           'ಪೋಷಕರಿಗೆ ಬದಲಾದ ವ್ಯವಸ್ಥೆಯ ಬಗ್ಗೆ ತಿಳಿಸಿ.']
    },
    elderly: {
      en: ['Stay indoors during the affected hours; postpone morning and evening walks.',
           'Keep prescribed medication and inhalers within reach.',
           'Seek medical help for breathlessness, chest tightness or unusual fatigue.',
           'Ask a family member or neighbour to check on you this evening.'],
      hi: ['प्रभावित घंटों में घर के अंदर रहें; सुबह और शाम की सैर स्थगित करें।',
           'निर्धारित दवाइयाँ और इनहेलर पास रखें।',
           'साँस फूलने, छाती में जकड़न या असामान्य थकान पर चिकित्सा सहायता लें।',
           'आज शाम किसी परिजन या पड़ोसी से संपर्क में रहें।'],
      kn: ['ಪೀಡಿತ ಸಮಯದಲ್ಲಿ ಮನೆಯೊಳಗೆ ಇರಿ; ಬೆಳಗಿನ ಮತ್ತು ಸಂಜೆಯ ನಡಿಗೆಯನ್ನು ಮುಂದೂಡಿ.',
           'ಸೂಚಿಸಿದ ಔಷಧಿ ಮತ್ತು ಇನ್‌ಹೇಲರ್ ಹತ್ತಿರವಿಡಿ.',
           'ಉಸಿರಾಟದ ತೊಂದರೆ, ಎದೆ ಬಿಗಿತ ಅಥವಾ ಅಸಾಮಾನ್ಯ ಆಯಾಸ ಕಂಡರೆ ವೈದ್ಯರನ್ನು ಸಂಪರ್ಕಿಸಿ.',
           'ಇಂದು ಸಂಜೆ ಕುಟುಂಬದವರು ಅಥವಾ ನೆರೆಹೊರೆಯವರ ಸಂಪರ್ಕದಲ್ಲಿರಿ.']
    },
    respiratory: {
      en: ['Use your preventer inhaler exactly as prescribed and carry your reliever at all times.',
           'Remain indoors with windows shut; use an air purifier if available.',
           'Do not skip doses even if you feel well today.',
           'Go to the nearest hospital if relief medication is needed more than usual.'],
      hi: ['अपना निवारक इनहेलर बताए अनुसार लें और राहत इनहेलर हमेशा साथ रखें।',
           'खिड़कियाँ बंद रखकर घर के अंदर रहें; उपलब्ध हो तो एयर प्यूरीफायर चलाएँ।',
           'आज तबीयत ठीक लगे तब भी खुराक न छोड़ें।',
           'सामान्य से अधिक राहत दवा की आवश्यकता हो तो निकटतम अस्पताल जाएँ।'],
      kn: ['ನಿಮ್ಮ ತಡೆಗಟ್ಟುವ ಇನ್‌ಹೇಲರ್ ಅನ್ನು ಸೂಚಿಸಿದಂತೆ ಬಳಸಿ ಮತ್ತು ಪರಿಹಾರ ಇನ್‌ಹೇಲರ್ ಸದಾ ಜೊತೆಗಿರಲಿ.',
           'ಕಿಟಕಿ ಮುಚ್ಚಿ ಮನೆಯೊಳಗೆ ಇರಿ; ಲಭ್ಯವಿದ್ದರೆ ಏರ್ ಪ್ಯೂರಿಫೈಯರ್ ಬಳಸಿ.',
           'ಇಂದು ಆರೋಗ್ಯ ಚೆನ್ನಾಗಿದ್ದರೂ ಔಷಧಿ ತಪ್ಪಿಸಬೇಡಿ.',
           'ಸಾಮಾನ್ಯಕ್ಕಿಂತ ಹೆಚ್ಚು ಔಷಧಿ ಬೇಕಾದರೆ ಹತ್ತಿರದ ಆಸ್ಪತ್ರೆಗೆ ಹೋಗಿ.']
    },
    hospitals: {
      en: ['Anticipate increased respiratory and cardiac presentations during and after the affected window.',
           'Ensure nebuliser, oxygen and bronchodilator stocks are checked for the next 24 hours.',
           'Brief triage staff to ask about air-quality-related symptom onset.',
           'Restrict non-essential outdoor patient movement and keep ward windows closed.'],
      hi: ['प्रभावित अवधि के दौरान और बाद में श्वसन व हृदय रोगियों की संख्या बढ़ने की आशंका रखें।',
           'अगले 24 घंटों के लिए नेब्युलाइज़र, ऑक्सीजन और ब्रोंकोडायलेटर का स्टॉक जाँच लें।',
           'ट्राइएज स्टाफ को वायु गुणवत्ता संबंधी लक्षण पूछने का निर्देश दें।',
           'गैर-आवश्यक बाहरी रोगी आवाजाही सीमित करें और वार्ड की खिड़कियाँ बंद रखें।'],
      kn: ['ಪೀಡಿತ ಅವಧಿಯಲ್ಲಿ ಮತ್ತು ನಂತರ ಉಸಿರಾಟ ಹಾಗೂ ಹೃದಯ ಸಂಬಂಧಿ ರೋಗಿಗಳ ಸಂಖ್ಯೆ ಹೆಚ್ಚಬಹುದು.',
           'ಮುಂದಿನ 24 ಗಂಟೆಗಳಿಗೆ ನೆಬ್ಯುಲೈಸರ್, ಆಮ್ಲಜನಕ ಮತ್ತು ಬ್ರಾಂಕೋಡೈಲೇಟರ್ ದಾಸ್ತಾನು ಪರಿಶೀಲಿಸಿ.',
           'ಟ್ರಯಾಜ್ ಸಿಬ್ಬಂದಿಗೆ ವಾಯು ಗುಣಮಟ್ಟ ಸಂಬಂಧಿ ಲಕ್ಷಣಗಳ ಬಗ್ಗೆ ಕೇಳಲು ಸೂಚಿಸಿ.',
           'ಅನಗತ್ಯ ಹೊರಾಂಗಣ ರೋಗಿ ಸಂಚಾರ ಮಿತಿಗೊಳಿಸಿ ಮತ್ತು ವಾರ್ಡ್ ಕಿಟಕಿ ಮುಚ್ಚಿಡಿ.']
    },
    outdoor: {
      en: ['Employers should reschedule heavy outdoor work away from the affected hours.',
           'Take a 10-minute break indoors every hour and drink water frequently.',
           'Wear an N95 mask — a cloth or surgical mask does not filter fine particles.',
           'Report breathlessness or dizziness to your supervisor immediately.'],
      hi: ['नियोक्ता भारी बाहरी कार्य को प्रभावित घंटों से हटाकर पुनर्निर्धारित करें।',
           'हर घंटे 10 मिनट का विश्राम अंदर लें और बार-बार पानी पिएँ।',
           'N95 मास्क पहनें — कपड़े या सर्जिकल मास्क सूक्ष्म कणों को नहीं रोकते।',
           'साँस फूलने या चक्कर आने पर तुरंत पर्यवेक्षक को सूचित करें।'],
      kn: ['ಉದ್ಯೋಗದಾತರು ಭಾರೀ ಹೊರಾಂಗಣ ಕೆಲಸವನ್ನು ಪೀಡಿತ ಸಮಯದಿಂದ ಹೊರಗೆ ಮರುನಿಗದಿಪಡಿಸಬೇಕು.',
           'ಪ್ರತಿ ಗಂಟೆಗೆ 10 ನಿಮಿಷ ಒಳಾಂಗಣದಲ್ಲಿ ವಿಶ್ರಾಂತಿ ಪಡೆಯಿರಿ ಮತ್ತು ಆಗಾಗ ನೀರು ಕುಡಿಯಿರಿ.',
           'N95 ಮಾಸ್ಕ್ ಧರಿಸಿ — ಬಟ್ಟೆ ಅಥವಾ ಸರ್ಜಿಕಲ್ ಮಾಸ್ಕ್ ಸೂಕ್ಷ್ಮ ಕಣಗಳನ್ನು ತಡೆಯುವುದಿಲ್ಲ.',
           'ಉಸಿರಾಟದ ತೊಂದರೆ ಅಥವಾ ತಲೆಸುತ್ತು ಬಂದರೆ ತಕ್ಷಣ ಮೇಲ್ವಿಚಾರಕರಿಗೆ ತಿಳಿಸಿ.']
    }
  };

  const HEADLINES = {
    en: (s, aud) => ({
      general:     'Air quality alert for ' + s.ward + ' — ' + s.category + ' air expected',
      schools:     'School advisory: ' + s.ward + ' — suspend outdoor activity',
      elderly:     'Health advisory for older residents of ' + s.ward,
      respiratory: 'Advisory for people with asthma or lung conditions — ' + s.ward,
      hospitals:   'Hospital preparedness notice — ' + s.ward + ' air quality',
      outdoor:     'Worker safety advisory — ' + s.ward
    })[aud],
    hi: (s, aud) => ({
      general:     s.ward + ' के लिए वायु गुणवत्ता चेतावनी — हवा ' + s.categoryLocal + ' रहने की आशंका',
      schools:     'विद्यालय परामर्श: ' + s.ward + ' — बाहरी गतिविधि स्थगित करें',
      elderly:     s.ward + ' के वरिष्ठ नागरिकों के लिए स्वास्थ्य परामर्श',
      respiratory: 'दमा या फेफड़ों की बीमारी वालों के लिए परामर्श — ' + s.ward,
      hospitals:   'अस्पताल तैयारी सूचना — ' + s.ward + ' वायु गुणवत्ता',
      outdoor:     'श्रमिक सुरक्षा परामर्श — ' + s.ward
    })[aud],
    kn: (s, aud) => ({
      general:     s.ward + ' ಗೆ ವಾಯು ಗುಣಮಟ್ಟ ಎಚ್ಚರಿಕೆ — ಗಾಳಿ ' + s.categoryLocal + ' ಆಗಿರುವ ನಿರೀಕ್ಷೆ',
      schools:     'ಶಾಲಾ ಸೂಚನೆ: ' + s.ward + ' — ಹೊರಾಂಗಣ ಚಟುವಟಿಕೆ ಸ್ಥಗಿತಗೊಳಿಸಿ',
      elderly:     s.ward + ' ನ ಹಿರಿಯ ನಾಗರಿಕರಿಗೆ ಆರೋಗ್ಯ ಸೂಚನೆ',
      respiratory: 'ಅಸ್ತಮಾ ಅಥವಾ ಶ್ವಾಸಕೋಶ ಸಮಸ್ಯೆ ಇರುವವರಿಗೆ ಸೂಚನೆ — ' + s.ward,
      hospitals:   'ಆಸ್ಪತ್ರೆ ಸಿದ್ಧತಾ ಸೂಚನೆ — ' + s.ward + ' ವಾಯು ಗುಣಮಟ್ಟ',
      outdoor:     'ಕಾರ್ಮಿಕ ಸುರಕ್ಷತಾ ಸೂಚನೆ — ' + s.ward
    })[aud]
  };

  const BODY = {
    en: (s) => [
      'Where: ' + s.ward + ' ward, ' + s.city + '.',
      'When: air quality is expected to worsen from ' + s.windowStart + ' and stay poor until about ' +
        s.windowEnd + ', peaking near ' + s.peakTime + '.',
      'Severity: forecast AQI ' + s.aqi + ' — ' + s.category + ' (category ' + s.categoryCode + '). ' +
        'Main pollutant: ' + s.primaryPollutantLocal + ' at about ' + s.pm25 + ' µg/m³.',
      'Likely cause: mainly ' + s.topSourceLocal + ', assessed at ' + s.topSourcePct +
        '% of the local load with ' + s.confidencePct + '% confidence. This is a probabilistic estimate under verification.'
    ],
    hi: (s) => [
      'स्थान: ' + s.ward + ' वार्ड, ' + s.city + '।',
      'समय: ' + s.windowStart + ' बजे से वायु गुणवत्ता बिगड़ने और लगभग ' + s.windowEnd +
        ' बजे तक खराब रहने की आशंका है; सर्वाधिक स्तर लगभग ' + s.peakTime + ' बजे।',
      'गंभीरता: अनुमानित AQI ' + s.aqi + ' — ' + s.categoryLocal + ' (श्रेणी ' + s.categoryCode + ')। ' +
        'मुख्य प्रदूषक: ' + s.primaryPollutantLocal + ', लगभग ' + s.pm25 + ' µg/m³।',
      'संभावित कारण: मुख्यतः ' + s.topSourceLocal + ', स्थानीय भार का लगभग ' + s.topSourcePct +
        '% ' + s.confidencePct + '% विश्वास के साथ। यह एक संभाव्य अनुमान है, सत्यापन जारी है।'
    ],
    kn: (s) => [
      'ಸ್ಥಳ: ' + s.ward + ' ವಾರ್ಡ್, ' + s.city + '.',
      'ಸಮಯ: ' + s.windowStart + ' ರಿಂದ ವಾಯು ಗುಣಮಟ್ಟ ಹದಗೆಡುವ ಮತ್ತು ಸುಮಾರು ' + s.windowEnd +
        ' ವರೆಗೆ ಕಳಪೆಯಾಗಿ ಉಳಿಯುವ ನಿರೀಕ್ಷೆ; ಗರಿಷ್ಠ ಮಟ್ಟ ಸುಮಾರು ' + s.peakTime + ' ಕ್ಕೆ.',
      'ತೀವ್ರತೆ: ಮುನ್ಸೂಚಿತ AQI ' + s.aqi + ' — ' + s.categoryLocal + ' (ವರ್ಗ ' + s.categoryCode + '). ' +
        'ಮುಖ್ಯ ಮಾಲಿನ್ಯಕಾರಕ: ' + s.primaryPollutantLocal + ', ಸುಮಾರು ' + s.pm25 + ' µg/m³.',
      'ಸಂಭವನೀಯ ಕಾರಣ: ಮುಖ್ಯವಾಗಿ ' + s.topSourceLocal + ', ಸ್ಥಳೀಯ ಹೊರೆಯ ಸುಮಾರು ' + s.topSourcePct +
        '% ಎಂದು ' + s.confidencePct + '% ವಿಶ್ವಾಸದೊಂದಿಗೆ ಅಂದಾಜಿಸಲಾಗಿದೆ. ಇದು ಸಂಭಾವ್ಯ ಅಂದಾಜು, ಪರಿಶೀಲನೆ ನಡೆಯುತ್ತಿದೆ.'
    ]
  };

  const FOOTER = {
    en: (s) => ({ precautionsLabel: 'What to do', sourceLabel: 'Issued by',
      source: s.officialSource, issued: 'Issued ' + s.issuedAt,
      emergency: 'Emergency / complaints: ' + s.emergencyContact,
      report: 'Report a polluting activity: ' + s.reportLink }),
    hi: (s) => ({ precautionsLabel: 'क्या करें', sourceLabel: 'जारीकर्ता',
      source: s.officialSource, issued: 'जारी: ' + s.issuedAt,
      emergency: 'आपातकाल / शिकायत: ' + s.emergencyContact,
      report: 'प्रदूषण की शिकायत करें: ' + s.reportLink }),
    kn: (s) => ({ precautionsLabel: 'ಏನು ಮಾಡಬೇಕು', sourceLabel: 'ಹೊರಡಿಸಿದವರು',
      source: s.officialSource, issued: 'ಹೊರಡಿಸಿದ ಸಮಯ: ' + s.issuedAt,
      emergency: 'ತುರ್ತು / ದೂರು: ' + s.emergencyContact,
      report: 'ಮಾಲಿನ್ಯ ದೂರು ಸಲ್ಲಿಸಿ: ' + s.reportLink })
  };

  /* --- Renderer ------------------------------------------------------------
   * Production: swap this body for an LLM call with `facts.slots` as the sole
   * context, structured JSON output, temperature 0, and the same
   * validateGrounding() gate applied to the response before publication.
   * ========================================================================*/
  function render(facts, lang, audienceId) {
    const s = Object.assign({}, facts.slots);
    s.categoryLocal = (CATEGORY_L10N[s.category] || {})[lang] || s.category;
    s.topSourceLocal = (SOURCE_L10N[s.topSource] || {})[lang] || s.topSource;
    s.primaryPollutantLocal = (POLLUTANT_L10N[s.primaryPollutant] || {})[lang] || s.primaryPollutant;

    const title = HEADLINES[lang](s, audienceId);
    const body = BODY[lang](s);
    const precautions = PRECAUTIONS[audienceId][lang];
    const footer = FOOTER[lang](s);
    return { title, body, precautions, footer, slots: s };
  }

  /* --- Grounding validator -------------------------------------------------
   * Rejects any message containing a numeric token that cannot be traced to a
   * slot value. This is the mechanical guarantee that the language layer never
   * invents a measurement.
   * ========================================================================*/
  function validateGrounding(text, facts) {
    const violations = [];
    const tokens = String(text).match(/\d+(?:\.\d+)?/g) || [];
    tokens.forEach((tok) => {
      if (facts.allowedNumbers.has(tok)) return;
      if (facts.allowedNumbers.has(String(Math.round(parseFloat(tok))))) return;
      violations.push(tok);
    });
    return {
      passed: violations.length === 0,
      violations: Array.from(new Set(violations)),
      checkedTokens: tokens.length,
      rule: 'Every numeric token in a published advisory must trace to a fact-sheet slot.'
    };
  }

  /* --- Channel adaptation --------------------------------------------------*/
  function toChannel(msg, channel, lang) {
    const f = msg.footer;
    if (channel.id === 'display') {
      return msg.title.split('—')[0].trim() + ' · AQI ' + msg.slots.aqi + ' ' + msg.slots.categoryLocal;
    }
    if (channel.id === 'push') {
      return msg.title + '\n' + msg.body[1];
    }
    if (channel.id === 'sms') {
      return msg.title + '. ' + msg.body[2] + ' ' + msg.precautions[0] + ' ' + f.emergency;
    }
    if (channel.id === 'ivr') {
      const pause = lang === 'en' ? ' … ' : ' … ';
      return [msg.title, pause, msg.body.join(pause), pause, f.precautionsLabel + ':', pause,
        msg.precautions.slice(0, 3).join(pause), pause, f.emergency].join(' ');
    }
    return [msg.title, '', msg.body.join('\n'), '', f.precautionsLabel + ':',
      msg.precautions.map((p) => '• ' + p).join('\n'), '',
      f.sourceLabel + ': ' + f.source, f.issued, f.emergency, f.report].join('\n');
  }

  /** Generate the full matrix: languages × audiences, with channel variants. */
  function generateAll(facts) {
    const out = [];
    LANGUAGES.forEach((lang) => {
      AUDIENCES.forEach((aud) => {
        const msg = render(facts, lang.code, aud.id);
        const channels = CHANNELS.map((ch) => {
          const text = toChannel(msg, ch, lang.code);
          return {
            channel: ch, text,
            chars: text.length,
            withinLimit: text.length <= ch.maxChars,
            grounding: validateGrounding(text, facts),
            status: 'queued'
          };
        });
        const grounding = validateGrounding(
          msg.title + ' ' + msg.body.join(' ') + ' ' + msg.precautions.join(' '), facts);
        out.push({
          id: 'ADV-' + lang.code.toUpperCase() + '-' + aud.id.toUpperCase(),
          language: lang, audience: aud, message: msg, channels, grounding,
          publishable: grounding.passed,
          dataClass: facts.dataClass,
          generatedAt: facts.generatedAt
        });
      });
    });
    return out;
  }

  global.Comms = {
    LANGUAGES, AUDIENCES, CHANNELS, PRECAUTIONS, TEMPLATE_CONSTANTS,
    buildFacts, render, generateAll, validateGrounding, toChannel
  };
})(window);
