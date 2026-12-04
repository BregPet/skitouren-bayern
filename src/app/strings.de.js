// Every string the user sees. German; code, comments and keys stay English.
// Pure: no DOM. Values are plain strings or small functions that take already formatted parts.

export const NBSP = '\u00a0';
/** Printed where a value is missing. Never "null", "NaN" or an empty cell. */
export const DASH = '–';

export const UNITS = Object.freeze({
  m: 'm', km: 'km', cm: 'cm', mm: 'mm', hm: 'Hm', kmh: 'km/h', degC: '°C', deg: '°', percent: '%', clock: 'Uhr',
});

/** Compass sectors N, NE, ... NW in German, index = sector. */
export const SECTOR_NAMES = Object.freeze(['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW']);

/** Small words used by src/app/format.js. */
export const FORMAT = Object.freeze({
  justNow: 'gerade eben',
  ago: (span) => `vor ${span}`,
  minutes: (n) => `${n}${NBSP}min`,
  hours: (n) => `${n}${NBSP}h`,
  days: (n) => (n === 1 ? `1${NBSP}Tag` : `${n}${NBSP}Tagen`),
  windFrom: (speed, dir) => `${speed} aus ${dir}`,
  calm: 'windstill',
  under: (value) => `unter ${value}`,
  over: (value) => `über ${value}`,
  range: (a, b) => `${a} bis ${b}`,
});

export const DANGER_NAMES = Object.freeze({ 0: 'keine Angabe', 1: 'gering', 2: 'mäßig', 3: 'erheblich', 4: 'groß', 5: 'sehr groß' });

export const PROBLEM_NAMES = Object.freeze({
  new_snow: 'Neuschnee',
  wind_slab: 'Triebschnee',
  persistent_weak_layers: 'Altschnee',
  wet_snow: 'Nassschnee',
  gliding_snow: 'Gleitschnee',
  cornices: 'Wechten',
  no_distinct_avalanche_problem: 'kein ausgeprägtes Lawinenproblem',
  favourable_situation: 'günstige Situation',
});
/** Problem types that describe the absence of a hazard: no shares, no hatching. */
export const NON_HAZARD_PROBLEMS = Object.freeze(['no_distinct_avalanche_problem', 'favourable_situation']);

/** German name of a CAAML problem type; an unknown type keeps its raw key in brackets. */
export function problemName(type) {
  if (typeof type === 'string' && Object.hasOwn(PROBLEM_NAMES, type)) return PROBLEM_NAMES[type];
  const raw = typeof type === 'string' ? type.trim().replaceAll('_', ' ') : '';
  return raw ? `Weiteres Lawinenproblem (${raw})` : 'Weiteres Lawinenproblem';
}

export const KIND_NAMES = Object.freeze({ gipfel: 'Gipfeltour', rundtour: 'Rundtour', piste: 'Pistentour' });
export const DIFFICULTY_NAMES = Object.freeze({ leicht: 'leicht', mittel: 'mittel', schwer: 'schwer' });

export const LAYER_NAMES = Object.freeze({
  schnee: 'Schneehöhe (Schätzung)',
  gefahr: 'Gefahrenstufe',
  gefahrenstellen: 'Gefahrenstellen',
  hangneigung: 'Hangneigung',
  regionen: 'Regionen',
  touren: 'Touren',
  gipfel: 'Gipfel',
  stationen: 'Messstationen',
  orthofoto: 'Luftbild',
});

export const S = Object.freeze({
  app: {
    title: 'Skitouren Bayern',
    loading: 'Gelände wird geladen',
    // used by src/main.js: the start failed (shown in #loading-error), a refresh failed (toast)
    loadFailed: (message) => (message ? `Die Anwendung konnte nicht starten: ${message}` : 'Die Anwendung konnte nicht starten.'),
    refreshFailed: 'Die Daten konnten nicht aktualisiert werden. Angezeigt wird der letzte Stand.',
    toastClose: 'Hinweis schließen',
  },

  header: {
    refresh: 'Aktualisieren',
    refreshBusy: 'Daten werden geladen',
    sourcesLabel: 'Datenstand',
    sources: { bulletin: 'Lagebericht', stations: 'Messstationen', weather: 'Wetter' },
    states: { loading: 'lädt', ok: 'aktuell', stale: 'veraltet', error: 'Fehler', missing: 'nicht vorhanden', archive: 'Archiv' },
    stand: (time) => `Stand ${time}`,
    noStand: 'noch kein Stand',
    staleReason: (error) => (error ? `Letzte Abfrage fehlgeschlagen: ${error}` : 'Letzte Abfrage fehlgeschlagen'),
    errorReason: (error) => (error ? `Abfrage fehlgeschlagen: ${error}` : 'Abfrage fehlgeschlagen'),
    missingReason: { bulletin: 'Der Lawinenwarndienst hat keinen Bericht veröffentlicht.', stations: 'Keine Stationsdaten erhalten.', weather: 'Keine Wetterdaten erhalten.' },
    archiveReason: 'Älterer Bericht aus dem Archiv, nicht aktuell.',
    expiredReason: 'Der Bericht gilt nicht mehr.',
  },

  bulletin: {
    title: 'Lawinenlage',
    status: {
      current: (time) => `Gültig bis ${time}`,
      expired: (time) => `Abgelaufen seit ${time}`,
      expiredNote: 'Der Bericht gilt nicht mehr. Alle Angaben stammen aus diesem abgelaufenen Bericht.',
      none: 'Kein Lagebericht vorhanden',
      noneNote: 'Die Saison hat noch nicht begonnen oder der Lawinenwarndienst hat keinen Bericht veröffentlicht.',
      archive: (day) => `Archiv vom ${day}`,
      archiveNote: 'Nicht aktuell. Der Bericht ist ein älterer Stand und dient nur der Ansicht.',
      loading: 'Lagebericht wird geladen',
      error: 'Lagebericht nicht erreichbar',
      errorNote: (error) => (error ? `Abfrage fehlgeschlagen: ${error}` : 'Die Abfrage ist fehlgeschlagen.'),
    },
    badge: { current: 'gültig', expired: 'abgelaufen', none: 'kein Bericht', archive: 'Archiv', loading: 'lädt', error: 'Fehler' },
    published: (time) => `Ausgegeben ${time}`,
    periodLabel: 'Tageszeit',
    period: { am: 'Vormittag', pm: 'Nachmittag' },
    periodNoSplit: 'Der Bericht unterscheidet an diesem Tag nicht zwischen Vormittag und Nachmittag.',
    periodNoBulletin: 'Ohne Lagebericht gibt es keine Tageszeiten.',
    regionsLabel: 'Regionen von West nach Ost',
    regionNoBulletin: 'kein Bericht für diese Region',
    // one line per region: ratings by elevation
    bandsAll: (rating) => `${rating} in allen Höhenlagen`,
    bandsTreeline: (upper, lower) => `${upper} oberhalb der Waldgrenze, ${lower} darunter`,
    bandsSplit: (lower, ele, upper) => `${lower} unter ${ele}, ${upper} darüber`,
    bandPart: (rating, range) => `${rating} ${range}`,
    bandBetween: (from, to) => `von ${from} bis ${to}`,
    bandFromTreeline: 'der Waldgrenze',
    bandToTreeline: 'zur Waldgrenze',
    noRating: 'keine Angabe',
    // elevation ranges
    range: {
      all: 'alle Höhenlagen',
      below: (ele) => `unter ${ele}`,
      above: (ele) => `über ${ele}`,
      belowTreeline: 'unterhalb der Waldgrenze',
      aboveTreeline: 'oberhalb der Waldgrenze',
      treelineTo: (ele) => `Waldgrenze bis ${ele}`,
      toTreeline: (ele) => `${ele} bis Waldgrenze`,
    },
    level: (rating, name) => `Stufe ${rating} (${name})`,
    levelNone: 'ohne Bewertung',
    treelineNote: (ele) => `Die Waldgrenze ist für diese Region bei ${ele} angenommen.`,
    bandsHeading: 'Gefahrenstufen',
    problemsHeading: 'Lawinenprobleme',
    noProblems: 'Der Bericht nennt für diese Tageszeit kein Lawinenproblem.',
    aspectsAll: 'alle Expositionen',
    aspectsNone: 'keine Exposition genannt',
    problemPeriod: { all_day: 'ganztags', am: 'vormittags', pm: 'nachmittags' },
    roseLabel: (aspects) => `Expositionen: ${aspects}`,
    textHeading: 'Wortlaut des Lawinenwarndienstes',
    text: { activity: 'Lawinengefahr', snowpack: 'Schneedecke', tendency: 'Tendenz' },
    weatherHeading: 'Wetter in der Regionsmitte',
    weatherSource: 'Modell ICON-D2 über Open-Meteo',
    weatherRows: {
      temp: 'Temperatur',
      freezing: 'Nullgradgrenze',
      wind: 'Wind auf etwa 3.000 m',
      snow: (period) => `Neuschnee laut Modell, ${period}`,
    },
    regionNoData: 'Für diese Region liegt kein Bericht vor.',
  },

  layers: {
    title: 'Ebenen',
    reasons: {
      noBulletin: 'kein Lagebericht vorhanden',
      noHazards: 'der Bericht nennt keine Gefahrenstellen',
      noSnowModel: 'zu wenige aktuelle Stationswerte',
      noStations: 'keine Stationsdaten',
      noTours: 'keine Touren geladen',
      noPeaks: 'keine Gipfel geladen',
    },
    legend: {
      danger: 'Gefahrenstufe',
      dangerPeriod: (period) => `Gefahrenstufe, ${period}`,
      expired: 'Lagebericht abgelaufen',
      archive: 'Archiv, nicht aktuell',
      snow: 'Schneehöhe',
      snowNote: (error) => `Grobe Schätzung aus Messstationen, typischer Fehler heute ${error}.`,
      snowNoteNoError: 'Grobe Schätzung aus Messstationen. Der Fehler lässt sich heute nicht bestimmen.',
      slope: 'Hangneigung',
      slopeFrom: (deg) => `ab ${deg}`,
      hazards: 'Gefahrenstellen',
      hazardsNote: 'Gelände ab 30° in den Expositionen und Höhenlagen, die der Lagebericht nennt.',
    },
  },

  tours: {
    title: 'Touren',
    searchLabel: 'Tour oder Gipfel suchen',
    searchPlaceholder: 'Tour oder Gipfel',
    filterRegion: 'Region',
    filterKind: 'Art',
    filterDifficulty: 'Schwierigkeit',
    filterAscent: 'Höhenmeter',
    ascentFrom: 'von',
    ascentTo: 'bis',
    ascentFromLabel: 'Höhenmeter von',
    ascentToLabel: 'Höhenmeter bis',
    allRegions: 'alle Regionen',
    allKinds: 'alle Arten',
    allDifficulties: 'alle',
    difficultyUnknown: 'ohne Angabe',
    count: (shown, total) => (shown === total ? `${total} Touren` : `${shown} von ${total} Touren`),
    groupCount: (n) => (n === 1 ? '1 Tour' : `${n} Touren`),
    empty: 'Keine Tour passt zu diesen Filtern.',
    noneLoaded: 'Keine Touren geladen.',
    reset: 'Filter zurücksetzen',
    highest: 'höchster Punkt',
    rowLabel: (name, facts) => `${name}: ${facts}`,
    noRegion: 'ohne Region',
  },

  card: {
    title: 'Tourenkarte',
    fly: 'Route abfliegen',
    flying: 'Flug läuft',
    overview: 'Zur Übersicht',
    close: 'Tourenkarte schließen',
    facts: {
      ascent: 'Höhenmeter', descent: 'Abstieg', length: 'Länge', start: 'Start', summit: 'Gipfel', highest: 'Höchster Punkt',
      kind: 'Art', difficulty: 'Schwierigkeit',
    },
    profile: {
      title: 'Höhenprofil',
      label: (name, from, to) => `Höhenprofil ${name}, von ${from} auf ${to}`,
      bands: (period) => `Hintergrund: Gefahrenstufen ${period}`,
      bandsAllDay: 'Hintergrund: Gefahrenstufen',
      bandsNone: 'Ohne Gefahrenstufen: kein Lagebericht vorhanden.',
      steep: 'Streifen unter dem Profil: Gelände im Umkreis von 100 m',
      treeline: 'Waldgrenze',
      top: 'höchster Punkt',
    },
    terrain: {
      title: 'Gelände an der Route',
      corridorTitle: 'Anteil der Route mit steilem Gelände im Umkreis von 100 m',
      corridor: (deg) => `ab ${deg}`,
      maxOwn: 'Steilste Stelle der Spur',
      rose: 'Expositionen der Route',
    },
    avalanche: {
      title: 'Lawinenlage auf der Route',
      status: {
        current: (time) => `Lagebericht gültig bis ${time}`,
        expired: (time) => `Lagebericht abgelaufen seit ${time}`,
        none: 'Kein Lagebericht vorhanden',
        archive: (day) => `Lagebericht aus dem Archiv vom ${day}, nicht aktuell`,
      },
      noneNote: 'Ohne Bericht gibt es keine Angaben zu Gefahrenstufen und Lawinenproblemen.',
      allDay: 'ganztags',
      wholeRoute: 'ganze Route',
      regionShare: (share) => `${share} der Route`,
      bandShare: (share) => `${share} der Route`,
      regionMax: (level) => `Höchste Stufe der Region, auch abseits der Route: ${level}`,
      regionNoBulletin: 'Für diese Region liegt kein Bericht vor.',
      outside: (share) => `${share} der Route liegen außerhalb der bayerischen Warnregionen. Dafür gibt es hier keinen Lagebericht.`,
      noProblems: 'Kein Lawinenproblem genannt.',
      sharesHeading: 'Anteil der Route',
      inElevation: 'in der Höhenlage des Problems',
      inAspect: 'zusätzlich in seinen Expositionen',
      steep: 'zusätzlich mit Gelände ab 30° im Umkreis von 100 m',
      steepest: (deg) => `Steilstes Gelände dort: ${deg}`,
      notReached: 'Die Route erreicht die Höhenlage dieses Problems nicht.',
      roseLegend: 'Ring: Expositionen des Problems. Keile: Anteil der Route je Exposition.',
      roseLabel: (aspects) => `Expositionen des Problems: ${aspects}. Die Keile zeigen den Anteil der Route je Exposition.`,
      treeline: (ele) => `Die Waldgrenze ist bei ${ele} angenommen.`,
    },
    snow: {
      title: 'Schnee',
      estimate: 'Schätzung',
      atStart: 'am Start',
      atTop: 'am höchsten Punkt',
      about: (depth) => `etwa ${depth}`,
      error: (error, n) => `Typischer Fehler heute ${error}, geschätzt aus ${n} Stationen.`,
      errorUnknown: (n) => `Geschätzt aus ${n} Stationen, der Fehler lässt sich heute nicht bestimmen.`,
      extrapolated: 'hochgerechnet, außerhalb des Höhenbereichs der Stationen',
      noModel: 'Keine Schätzung: zu wenige aktuelle Stationswerte.',
      stations: 'Nächste Messstationen',
      noStations: 'Keine Station mit aktuellem Messwert im Umkreis von 25 km.',
      cols: { d24: '24 h', ele: 'Höhe', dist: 'Entfernung', age: 'Messwert' },
      stationOpen: (name) => `Messstation ${name} öffnen`,
    },
    weather: {
      title: 'Wetter',
      source: 'Modell ICON-D2 über Open-Meteo, gerechnet für den höchsten Punkt der Route. Ab dem dritten Tag stammt die Vorhersage aus dem gröberen ICON-EU und ist weniger genau.',
      snowNote: 'Neuschnee rechnet das Modell fest mit 0,7 cm je mm Niederschlag. Lockerer Pulverschnee fällt höher aus.',
      none: 'Keine Daten',
      cols: { now: 'Jetzt', next24: 'nächste 24 h', next48: 'nächste 48 h' },
      coveredHours: (covered, total) => covered === 0 ? `${total} h · Keine Daten` : `${covered} von ${total} h`,
      partialValue: (value, covered) => `${value} (${covered})`,
      rows: {
        temp: 'Temperatur',
        newSnow: 'Neuschnee laut Modell',
        freezing: 'Nullgradgrenze',
        snowLine: 'Schneefallgrenze',
        wind700: 'Wind auf etwa 3.000 m (700 hPa)',
        wind850: 'Wind auf etwa 1.500 m (850 hPa)',
        gusts: 'Böen',
        cloud: 'Bewölkung',
        visibility: 'Sicht',
      },
      windMax: (wind) => `bis ${wind}`,
      gustMax: (speed) => `bis ${speed}`,
      visibilityMin: (dist) => `ab ${dist}`,
      mean: (value) => `im Mittel ${value}`,
      daysHeading: 'Tage',
      dayCoarse: 'ICON-EU',
      today: 'heute',
    },
    links: {
      title: 'Links',
      bergfexTour: 'Tour auf Bergfex',
      bergfexList: 'Skitouren in Bayern auf Bergfex',
      bulletin: 'Amtlicher Lawinenlagebericht',
      dav: 'DAV Bergwetter',
      osm: 'Route auf OpenStreetMap',
      newTab: 'öffnet in neuem Tab',
    },
  },

  station: {
    title: 'Messstation',
    close: 'Station schließen',
    operator: 'Betreiber',
    elevation: 'Höhe',
    region: 'Region',
    hs: 'Schneehöhe',
    change: 'Änderung der Schneehöhe',
    d24: '24 h', d48: '48 h', d72: '72 h',
    temp: 'Lufttemperatur',
    wind: 'Wind, 3-Stunden-Mittel',
    gust: 'Böen, 3-Stunden-Maximum',
    humidity: 'Luftfeuchte',
    reading: (age, time) => `Messwert ${age}, ${time}`,
    readingUnknown: 'Zeitpunkt des Messwerts unbekannt',
    outside: 'außerhalb der bayerischen Warnregionen',
    gone: 'Die Station ist im aktuellen Datenstand nicht enthalten.',
  },

  readout: {
    title: 'Punkt unter dem Zeiger',
    ele: 'Höhe',
    slope: 'Neigung',
    slopeUpTo: (slope, steep) => `${slope} (bis ${steep})`,
    aspect: 'Exposition',
    flat: 'flach',
    region: 'Region',
    outsideBavaria: 'außerhalb Bayerns',
    outsideRegions: 'außerhalb der Warnregionen',
    danger: 'Gefahrenstufe',
    dangerBoth: (am, pm) => `vorm. ${am}, nachm. ${pm}`,
    snow: 'Schnee, Schätzung',
    snowAbout: (depth) => `etwa ${depth}`,
    snowExtrapolated: (depth) => `etwa ${depth}, hochgerechnet`,
  },

  footer: {
    note: 'Orientierungshilfe. Die Anwendung ersetzt weder den amtlichen Lawinenlagebericht noch die eigene Beurteilung vor Ort.',
    sourcesTitle: 'Quellen und Lizenzen',
    sources: [
      'Routen und Gipfel: © OpenStreetMap-Mitwirkende (ODbL)',
      'Lawinenlagebericht: Lawinenwarndienst Bayern',
      'Messstationen: avalanche.report / Lawinenwarndienste',
      'Wetter: Open-Meteo (CC BY 4.0), DWD ICON-D2',
      'Luftbild: Bayerische Vermessungsverwaltung – www.geodaten.bayern.de (CC BY 4.0)',
    ],
  },

  sheet: {
    tabsLabel: 'Bereiche',
    tabs: { lawine: 'Lawine', ebenen: 'Ebenen', touren: 'Touren', quellen: 'Quellen' },
    open: 'Bereich aufklappen',
    close: 'Bereich zuklappen',
    panelLeft: 'Lawinenlage und Ebenen',
    panelRight: 'Touren',
    collapse: (name) => `${name} einklappen`,
    expand: (name) => `${name} ausklappen`,
  },
});

/** External pages the card links to. */
export const LINKS = Object.freeze({
  bergfexList: 'https://www.bergfex.de/sommer/bayern/touren/skitour/',
  bulletin: 'https://lawinenwarndienst.bayern.de/',
  dav: 'https://www.alpenverein.de/bergwetter',
});
