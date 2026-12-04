# Skitouren Bayern

Ein animiertes 3D-Modell der Bayerischen Alpen (Allgäu bis Berchtesgaden) für die Planung von
Skitouren: Touren, Schneelage, Lawinenlagebericht und Bergwetter auf einer Seite. Private
Anwendung für eine Person, statische Webseite ohne Server.

Die App stellt Fakten nebeneinander. Sie bewertet keine Tour und ersetzt weder den amtlichen
Lawinenlagebericht noch die eigene Beurteilung im Gelände.

## Starten

```bash
npm install
npm run dev            # http://localhost:5179
npm test               # alle Tests (reine Logik, ohne Netz)
npm run build          # statische Fassung in dist/ (nur die App, läuft aus jedem Unterordner)
```

„Aktualisieren“ oben links holt Lagebericht, Stationen und Wetter neu; daneben steht je Quelle der
Stand. Fällt eine Quelle aus, bleiben die anderen nutzbar. Bleibt die Seite offen, lädt sie beim
Zurückkehren nach mehr als 15 Minuten von selbst nach.

Nützliche Adressen:

| Adresse | Zweck |
|---|---|
| `/` | die App mit Live-Daten |
| `/?datum=2026-02-15` | Lagebericht eines vergangenen Tages aus dem Archiv, als Archiv gekennzeichnet |
| `/?fixture=2026-02-15` | aufgezeichneter Datensatz ohne Netzzugriff (Lagebericht vom 15.02.2026, Stationen und Wetter vom 28.11.2026) |
| `/?tour=osm:r2667740` | öffnet eine Tour mit ihrer Tourenkarte (die Adresse folgt der Auswahl, lässt sich also als Lesezeichen ablegen) |
| `/?region=DE-BY-42` | öffnet eine Region |
| `/?zeit=pm` | Nachmittag statt Vormittag |
| `/?layer=schnee,-gefahr` | Ebenen ein- oder mit Minus ausschalten (`schnee`, `gefahr`, `gefahrenstellen`, `hangneigung`, `regionen`, `touren`, `gipfel`, `stationen`, `orthofoto`) |
| `/?intro=0` | ohne Kameraflug zu Beginn |
| `/mockups/tours-qa.html` | Prüfseite für die Tourenauswahl (nur auf dem Entwicklungsserver) |

Im aufgezeichneten Datensatz verwenden auch die Touren das mitgelieferte Gelände. Detailkacheln
und Luftbilder werden nur in der Live- und Archivansicht geladen. Ein Touren-Lesezeichen öffnet
auf dem Smartphone die Tourenkarte und zeigt die Route im freien Kartenausschnitt.

Bei unvollständiger Wettervorhersage nennen Regions- und Tourenkarte die abgedeckten Stunden.
Ein Zeitraum ohne Vorhersage trägt den Hinweis „Keine Daten“.

Solange der Lawinenwarndienst noch keinen Lagebericht veröffentlicht (vor Saisonbeginn), zeigt
die App „kein Lagebericht vorhanden“. Die Lawinenebenen lassen sich dann nur über `?datum=` oder
`?fixture=` ansehen.

## Daten

| Was | Quelle | Wann |
|---|---|---|
| Gelände (Höhen, Steilheit) | Mapterhorn, in Bayern das DGM1 der Bayerischen Vermessungsverwaltung (CC BY 4.0) | einmal gebacken |
| Lawinenwarnregionen | EAWS (CC0), Landesgrenze aus OpenStreetMap | einmal gebacken |
| Touren und Gipfel | OpenStreetMap (ODbL), `piste:type=skitour` | einmal gebacken |
| Lawinenlagebericht | Lawinenwarndienst Bayern, CAAML v6 | live im Browser |
| Messstationen | Stationsdaten der Lawinenwarndienste über avalanche.report | live im Browser |
| Wetter | Open-Meteo (CC BY 4.0), DWD ICON | live im Browser |
| Luftbild in den Detailkacheln | Bayerische Vermessungsverwaltung – www.geodaten.bayern.de (CC BY 4.0) | live bei Tourauswahl |

Von Bergfex wird nichts abgerufen: die Seite untersagt automatisierte Zugriffe. Jede Tour kann
einen von Hand eingetragenen Link dorthin bekommen (`data/tours.curated.json`, Feld
`bergfex_url`), sonst führt der Link zur Bergfex-Übersicht.

### Grenzen der Daten

- **Schneehöhe ist eine grobe Schätzung.** In den zehn bayerischen Regionen messen nur rund 20
  Stationen die Schneehöhe, die tiefste auf etwa 1.090 m. Die Schätzung trifft im Mittel auf
  etwa ± 8 cm (Stand 28.11.2026, bei rund 20 cm mittlerer Schneehöhe). Die Karte zeichnet sie
  deshalb nur schwach und nennt den Fehler; maßgeblich sind die Stationen mit ihren Messwerten.
- **Waldgrenze ist eine Annahme.** Nennt der Lagebericht „Waldgrenze“ statt einer Höhe, rechnet
  die App mit dem Wert aus `data/regions.config.json` (Startwert 1.700 m je Region) und sagt das dazu.
- **Tourenauswahl ist ungleich verteilt.** OpenStreetMap enthält 64 brauchbare Routen, viele in
  den Ammergauer Alpen, den Bayerischen Voralpen und im Chiemgau, wenige im Werdenfelser Land und
  keine in den Allgäuer Alpen (die dortigen Routen verlaufen überwiegend in Tirol).
- **Steilheit in der Übersicht ist grob** (52-m-Raster, oberes Viertel der Hangneigung je Zelle).
  Die Zahlen der Tourenkarte stammen aus dem 6,5-m-Gelände.

## Daten neu erzeugen

Nur nötig, wenn sich Quellen ändern. Rohdaten liegen unter `data/raw/` (im Repository),
heruntergeladene Geländekacheln unter `data/cache/` (nicht im Repository, etwa 150 MB).

```bash
npm run fetch:terrain && npm run bake:terrain     # Gelände und Steilheit (prüft Gipfel- und Seehöhen)
npm run bake:terrain -- --check                   # nur die gebackenen Dateien prüfen
npm run bake:relief                               # Blender-Szene und Relieftextur aus dem Höhenraster erzeugen
npm run fetch:regions && npm run bake:regions     # Regionen, Landesgrenze, Waldgrenzen
npm run fetch:osm                                 # Touren und Gipfel aus OpenStreetMap, Prüftabelle
npm run bake:peaks && npm run bake:tours          # Gipfel und Tourenauswahl
node scripts/snapshot-live.mjs <name> [--bulletin-date JJJJ-MM-TT]   # Datensatz für ?fixture=<name>
```

Die editierbare Szene liegt unter `blender/skitouren-bayern.blend`. Für die Schummerung berechnet
Blender Cycles, wie viel Himmel über jedem Geländepunkt sichtbar ist. So treten Grate und Mulden
auch bei wechselndem Sonnenstand hervor. Die nordorientierte Graustufentextur
(`public/data/static/relief-ao.png`, 2.048 × 636 Pixel) ist im Repository enthalten.
Der gewöhnliche Web-Build benötigt nur Node.js.

Für `npm run bake:relief` muss `blender` im Suchpfad liegen. Alternativ lässt sich das offizielle
Python-Modul von Blender in einer isolierten Umgebung verwenden (getestet mit Python 3.13):

```bash
uv venv --python 3.13 /tmp/skitour-blender
uv pip install --python /tmp/skitour-blender/bin/python 'bpy==5.3.0'
BLENDER_PYTHON=/tmp/skitour-blender/bin/python npm run bake:relief
```

Von Hand gepflegt:

- `data/tours.curated.json`: Touren aufnehmen oder weglassen, Namen, Schwierigkeit, `bergfex_url`.
  Kandidaten und ihre Auffälligkeiten stehen in `data/raw/osm/stitch-qa.json`.
- `data/regions.config.json`: angenommene Waldgrenze je Region.

## Aufbau

```
CONTRACT.md           Schnittstellen zwischen allen Teilen
src/geo               Projektion, Polygone, Rasterfüllung
src/domain            Lagebericht, Klassifikation, Stationen, Schneemodell, Wetter, Touren, Tourenkarte
src/terrain           Höhenkodierung, Höhenfeld, Netz, Material und Shader-Ebenen, Detailkacheln
src/live              Abruf der Live-Daten mit Zwischenspeicher
src/app               Szene, Geländeansicht, Touren, Beschriftung, Stationen, Kamera, Oberfläche
src/main.js           Zustand, Daten, Verdrahtung
scripts/fetch|bake    Rohdaten holen und statische Dateien erzeugen
public/data/static    gebackene Daten, public/data/fixtures aufgezeichnete Datensätze
mockups               Testseiten, Prüfseiten, Headless-Skript (Bildschirmfotos unter _shots, nicht im Repository)
test                  Tests und Testdaten
```

Alles unter `src/geo`, `src/domain` und die reinen Teile von `src/terrain` läuft ohne Browser
und ist in Node getestet.

Prüfen im Browser ohne Fenster (Entwicklungsserver muss laufen):

```bash
CHROME_GPU=metal zsh mockups/bench/chrome.sh debug '?fixture=2026-02-15&probe=1' 30000   # erwartet: ready=1 errors=0
CHROME_GPU=metal zsh mockups/bench/chrome.sh shot  '?fixture=2026-02-15&probe=1' 30000 mockups/_shots/app.png 1440,987
```

Das klappt nur mit `?fixture=`: mit eingefrorener Uhr (`--virtual-time-budget`) werden die
Live-Abfragen nicht fertig. Live-Daten in einem echten Browserfenster prüfen.

## Hinweise zur Weitergabe

Die Inhalte des Lawinenwarndienstes Bayern sind für den privaten Gebrauch bestimmt. Das
Repository und eine später gehostete Fassung dürfen deshalb nicht öffentlich sein (Zugriffsschutz
und `noindex`); die aufgezeichneten Lageberichte liegen in `test/fixtures/` und
`public/data/fixtures/`.
