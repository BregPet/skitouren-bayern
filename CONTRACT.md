# Build contract: Skitouren Bayern

Every workstream (lead or subagent) codes against this file. Only the lead edits it. If your work
shows that something here is wrong or missing, say so in your report; do not change it yourself.

## Goal

A private, single-user web app (German UI) that shows the Bavarian Alps as an animated 3D model
with ski tours, the current snow situation, the latest avalanche bulletin and mountain weather.
Static site, no backend: baked terrain/regions/tours/peaks plus live data fetched by the browser.
The app states facts side by side. It never ranks tours and never gives a go/no-go verdict.

## Stack and rules

- three 0.187.0, Vite 8.4, vanilla ES modules, no TypeScript, no framework. `sharp` (devDependency)
  is used only in `scripts/`. No new npm dependency without the lead's approval.
- Tests: `npm test` (`node --test 'test/*.test.js'`, Node 26, built-in runner). Tests never use the
  network; they run on committed fixtures in `test/fixtures/`.
- **Pure layer**: `src/geo/**`, `src/domain/**` and `src/terrain/{codec,heightfield,derive}.js` never
  import three and never touch the DOM at import time. They run in Node and in the browser.
  Scripts import the same pure modules as the app (one implementation, no copies).
- Language: everything the user sees is German and lives in `src/app/strings.de.js`. Code,
  comments, test names and commit messages are English.
- Git: subagents do not run state-changing git commands (no add, commit, reset, checkout, stash).
  The lead commits. List the files you created or changed in your report.
- Network from scripts: plain `fetch` (the corporate CA is configured for Node). Never weaken TLS
  verification. Send `User-Agent: skitouren-bayern/0.1 (private use)`. At most 4 requests in
  parallel per host, cache every download under `data/raw/` (committed, small) or `data/cache/`
  (ignored, large). **Never request bergfex.de.**
- Do not delete files outside your own list and do not `rm -rf` anything; name leftovers in your report.

## Units, frames, conventions

- SI units; field names carry the unit: `ele_m`, `hs_cm`, `length_m`, `wind_kmh`, `age_h`.
- **Model frame**: `x` = east, `z` = south (north is −z), `y` = elevation in true metres. Horizontal
  units are Web Mercator metres × cos(47.55°), origin at 11.55° E / 47.55° N. All conversions go
  through `src/geo/mercator.js` (`toModel`, `toLonLat`, `gridSpec`, `modelToGrid`, `gridToModel`, …).
  True ground distance = model distance × `groundScale(lat)` (within 0.6 % of 1 in the box).
  Vertical exaggeration is applied only as a scale on the world group, never baked into data.
- **Grid**: `{ zoom, tileSize, px0, py0, width, height }` of whole Web Mercator pixels. Sample
  `(i, j)` is row-major at index `j * width + i`; `j` grows to the south. The base grid is
  `gridSpec()` (zoom 10, 512 px tiles, about 4865 × 1512 cells of 51.59 m).
- **Aspect** is the compass direction a slope faces (the downhill direction), degrees clockwise
  from north. For a unit surface normal `(nx, ny, nz)` with `ny > 0`: `aspect = atan2(nx, −nz)`,
  slope `= acos(ny)`. **Sectors** 0..7 = N, NE, E, SE, S, SW, W, NW; an `aspectMask` has bit `i`
  set for sector `i`.
- **Danger rating**: integer 0 (no rating) to 5. Periods: `'am'` (CAAML `earlier`), `'pm'` (`later`).
- Times in data are ISO 8601 UTC strings. Display uses Europe/Berlin and `de-DE` formatting.
- Region ids and their fixed indices (0 = none): `REGION_IDS` in `src/domain/regions.js`:
  DE-BY-11 → 1, -12 → 2, -20 → 3, -30 → 4, -41 → 5, -42 → 6, -43 → 7, -51 → 8, -52 → 9, -60 → 10.

## Owned by the lead (foundation, terrain, regions)

```
src/geo/mercator.js      projection and grids (see file)
src/geo/polygon.js       pointInRing/Polygon/MultiPolygon, toMulti, mapMulti, multiBBox, multiArea,
                         multiCentroid, distPointSegment, simplifyLine
src/geo/raster.js        rasterizeMulti(multi, grid, value, out)  scanline fill on a grid
src/domain/regions.js    REGION_IDS, regionIndex(id), buildRegions(geojson, names, config) -> Region[],
                         regionAt(regions, x, z) -> Region | null
src/terrain/codec.js     decodeTerrarium(rgb, channels) -> Float32Array; encodeRaster / decodeRaster
src/terrain/heightfield.js  createHeightfield({ data, grid }) -> Heightfield
src/terrain/derive.js    normals, slope, attribute raster
scripts/lib/tiles.mjs    fetchTile(z, x, y) -> Float32Array (disk cache, sharp decode),
                         loadGrid(box, zoom) -> { data, grid }
scripts/fetch|bake/{terrain,regions}.mjs
```

`Region = { id, index, name, treeline_m, multi, center: [x, z], bbox: { x0, z0, x1, z1 } }` with
`multi` in model metres (GeoJSON MultiPolygon nesting). Raw source: `data/raw/regions/`.

`Heightfield = { grid, data, heightAt(x, z), heightAtLonLat(lon, lat), normalAt(x, z) -> [nx, ny, nz],
slopeAspectAt(x, z) -> { slopeDeg, aspectDeg } }`; `heightAt` is bilinear and returns `NaN` outside.

Static files in `public/data/static/` (all rasters are on the base grid, gzip inside a `.bin`):

| File | Content |
|---|---|
| `terrain.meta.json` | `{ grid, pixel_m, heights: { file, dtype: 'u16', scale_m: 0.25, offset_m: -500, codec: 'rowdelta+gzip' }, steep: { file, dtype: 'u8', unit: 'deg', codec: 'gzip' }, min_m, max_m, attribution, bakedAt }` |
| `terrain.z10.bin` | heights |
| `steep.z10.bin` | slope in whole degrees that the steepest quarter of each cell reaches, measured at zoom 12 |
| `regions.id.bin` | bits 0–6 region index (0–10), bit 7 set inside Bavaria |
| `regions.json` | `{ attribution, raster: { file, dtype: 'u8', codec: 'gzip' }, regions: Region[] }` |
| `peaks.json` | `Peak[]` (stream B) |
| `tours.json` | `Tour[]` (stream B) |

## Stream C1: bulletin and classification

Files: `src/domain/bulletin.js`, `src/domain/classify.js`, `test/bulletin.test.js`,
`test/classify.test.js`, `test/fixtures/bulletin-*.json`.

```js
// classify.js
SECTORS = ['N','NE','E','SE','S','SW','W','NW']
sectorOfAspect(aspectDeg) -> 0..7
aspectOfNormal(nx, nz) -> degrees          // atan2(nx, -nz), 0..360
aspectMask(aspects: string[]) -> int
PROBLEM_MIN_SLOPE_DEG = 30;  TREELINE_BLEND_M = 100
SLOPE_CLASSES_DEG = [30, 35, 40]
SNOW_CLASSES_CM = [1, 20, 50, 100, 150, 200];  snowClass(hs_cm) -> 0..6
DANGER_COLORS = { 1: '#ccff66', 2: '#ffff00', 3: '#ff9900', 4: '#ff0000', 5: '#73161b' }
ratingAt(regionBulletin, period, ele_m) -> 0..5
problemApplies(problem, period, { ele_m, sector, slopeDeg }) -> boolean

// bulletin.js
normalizeBulletin(caaml, regions) -> BulletinSet
bulletinStatus(set | null, now: Date, { archive = false } = {}) -> 'none' | 'current' | 'expired' | 'archive'
packBulletin(set) -> { data: Float32Array, width: 16, height: 11 }
```

```jsonc
BulletinSet = {
  "publicationTime": "2026-02-14T16:00:00Z",      // latest over all bulletins
  "validFrom": "…", "validTo": "…",                // earliest start, latest end
  "day": "2026-02-15",                              // validity day (customData.ALBINA.mainDate, else the Berlin date of validTo)
  "hasDaytimeSplit": false,                         // any rating or problem with earlier/later
  "regions": { "DE-BY-30": RegionBulletin }         // only regions present in the feed
}
RegionBulletin = {
  "regionId": "DE-BY-30", "bulletinId": "…",
  "bands": { "am": Band[], "pm": Band[] },         // ascending, contiguous from -Infinity to +Infinity; gaps filled with rating 0
  "max": { "am": 2, "pm": 2 },
  "problems": Problem[],
  "text": { "highlights": "", "activity": "", "snowpack": "", "tendency": "" }   // German, HTML stripped
}
Band = { "lower_m": -Infinity | number, "upper_m": number | Infinity, "rating": 0..5,
         "lowerTreeline": false, "upperTreeline": false }   // *Treeline: the bound came from "treeline" (region.treeline_m)
Problem = { "type": "wind_slab", "aspects": ["N","NE"], "aspectMask": 3,
            "lower_m": -Infinity | number, "upper_m": number | Infinity,
            "lowerTreeline": false, "upperTreeline": false,
            "period": "all_day" | "am" | "pm",
            "stability": null, "frequency": null, "size": null }
```

CAAML facts (verified): `dangerRatings[].validTimePeriod` is `all_day | earlier | later`; a rating
can lack `elevation`; a problem can carry `elevation: {}`; bounds are numeric strings or
`"treeline"`; `snowpackStability`, `frequency`, `avalancheSize` are optional. For a period take
that period's entries if present, otherwise the `all_day` entries. Parsing must be tolerant:
unknown shapes degrade to rating 0 or get skipped, never throw.

`packBulletin` (RGBA float texture read with `texelFetch`; row = region index, row 0 is zeros;
open bounds are ∓1e5):

| Texel | R | G | B | A |
|---|---|---|---|---|
| 0–2 | am band `lower_m` | rating | blend at the lower bound in m (100 for treeline, else 0) | 1 if used |
| 3–5 | pm bands, same layout | | | |
| 6, 8, 10, 12 | problem `aspectMask` | `lower_m` | `upper_m` | type index (order of `PROBLEM_TYPES`) + 1 |
| 7, 9, 11, 13 | period mask (1 am, 2 pm, 3 both) | blend lower | blend upper | 1 if used |
| 14 | am band count | pm band count | problem count | `treeline_m` |
| 15 | max am | max pm | 0 | 0 |

More than three bands: the lowest-rated neighbours are merged and the merged band takes the higher
rating, so the texture never understates. More than four problems: the first four.

As built (stream C1, verified on 13 real days):
- `RegionBulletin` also carries `treeline_m` (the value used for its "treeline" bounds).
- Identical `earlier` and `later` problems are merged into one `all_day` problem (split days list
  every problem twice). After merging no sampled day has more than four problems.
- A period's own ratings win; `all_day` ratings fill the elevations they leave open.
- A problem with an unknown type string is kept (packed type index 0, "used" 1); the UI needs a
  fallback label. `PROBLEM_TYPES` order: new_snow, wind_slab, persistent_weak_layers, wet_snow,
  gliding_snow, cornices, no_distinct_avalanche_problem, favourable_situation. The last two (packed
  type 7 and 8) are not hazards: the `gefahrenstellen` layer must not paint them.
- `ratingAt` is a hard step at a bound (lower inclusive, upper exclusive); the map blends ±100 m
  around a treeline bound. Cards therefore say that the treeline is an assumed elevation.
- Text fields keep "\n" paragraph breaks and may contain "<": render with `textContent` and
  `white-space: pre-line`. `stability`, `frequency`, `size` are always null in the Bavarian feed.
- Validity runs 17:00 to 17:00 local time; the feed returns 404 out of season.
- Fixtures: 2026-02-15 (all "treeline"), 2026-04-13 (1,500 m bounds), 2026-04-08 and 2026-04-25
  (real morning/afternoon splits), 2026-03-26 (unscheduled morning update, rating 4).

## Stream C2: stations and snow model

Files: `src/domain/stations.js`, `src/domain/snow.js`, `test/stations.test.js`, `test/snow.test.js`,
`test/fixtures/stations-*.json`.

```js
normalizeStations(geojson, { regions, now: Date, box = BBOX }) -> Station[]
fitSnow(stations, { now: Date, maxAge_h = 6 }) -> SnowModel | null     // null if too few usable stations
snowAt(model, x, z, ele_m) -> { hs_cm, conf, extrapolated }
looError(stations, opts) -> { mae_cm, bias_cm, n }
packSnow(model, bounds, { width = 64, height = 20 } = {}) -> { data: Float32Array, width, height, bounds }
```

```jsonc
Station = { "id": "…", "name": "Zugspitzplatt", "operator": "LWD Bayern",
  "lon": 0, "lat": 0, "ele_m": 2420, "x": 0, "z": 0,
  "regionId": "DE-BY-30" | null,          // by point-in-polygon; the feed's own region id is outdated
  "time": "2026-11-28T16:00:00Z", "age_h": 0.4,
  "hs_cm": 46 | null, "hs24_cm": 3 | null, "hs48_cm": null, "hs72_cm": null,   // depth and its change
  "ta_c": -4.2 | null, "wind_kmh": 12 | null, "gust_kmh": 30 | null, "windDir_deg": 270 | null, "rh_pct": 80 | null }
SnowModel = { "n": 96, "z0_m": 1150, "a_cm_per_m": 0.06, "cap_cm": 400,
  "regionOffset_cm": { "DE-BY-30": 8 }, "residuals": [{ "x": 0, "z": 0, "r_cm": 5 }],
  "support": { "minEle_m": 1090, "maxEle_m": 2960 },
  "loo": { "mae_cm": 14, "bias_cm": 1, "n": 96 }, "fittedAt": "…" }
```

`packSnow` texel = `(snowline_m, gradient_cm_per_m, conf 0..1, cap_cm)`; the shader computes
`hs = clamp(gradient * (ele - snowline), 0, cap)`, so `snowAt` must give the same value for the
same inputs (local snow line = `z0 − (regional offset + residual) / a`). `bounds` are model metres
`{ x0, z0, x1, z1 }`, texel centres spread evenly inside.

Method: one pooled hinge fit `HS = max(0, a·(z − z0))` over all usable stations in the box
(Theil-Sen on stations with snow; clamp `z0` between the highest bare and the lowest snowy
station when they do not interleave), a shrunk regional offset `n/(n+3) · median(residual)`,
inverse-distance residuals `w = 1/(d² + (3 km)²)` within 25 km, confidence from the weight sum
and from elevation support (station range ± 300 m), `extrapolated` outside that range.

As built (stream C2, measured on the feed of 28.11.2026):
- Call `fitSnow(stations, { now, regions })`; the model keeps `regions` for the regional offsets.
- `wind_kmh` and `gust_kmh` are the **3-hour mean** and the **3-hour maximum gust**, not current
  values; label them so. `time`, `age_h` and `ele_m` can be null. `hs24_cm` etc. can be negative.
- 117 usable stations in the box, 20 inside the Bavarian regions (none in DE-BY-11 and -52).
  Snow line 552 m, 2.3 cm per 100 m, leave-one-out error 7.7 cm on a median depth of about 20 cm.
  Only the elevation trend has skill; confidence measures station proximity, not accuracy.
- Therefore the snow surface is a **faint, smooth tint**, never a crisp class map:
  `snowSkill(model, stations, { now }) -> { strength, relError, medianDepth_cm, mae_cm }` gives the
  display strength (0.25..1); the app puts it on the pack as `pack.strength`, the terrain view
  multiplies the layer's opacity by it, and the legend shows the error figure. Stations with
  their measured values are the primary snow display.
- `cap_cm` is data-driven (1.5 x deepest station + 20).

## Stream C3: OpenStreetMap export, route stitching, peaks

Files: `scripts/fetch/osm.mjs`, `scripts/bake/peaks.mjs`, `src/domain/stitch.js`,
`test/stitch.test.js`, `test/fixtures/osm-*.json`, `data/raw/osm/*`, `public/data/static/peaks.json`.

```js
stitchRelation(ways, { eleAt } = {}) -> { line, variants, gaps, fragments, length_m }
// ways: [{ id, nodes: [{ id, lon, lat }] }]; line/variants: [[lon, lat], ...]
// eleAt(lon, lat) -> metres, optional: with it the line runs from the lowest end to the highest point
```

```jsonc
Peak = { "id": "osm:n123", "name": "Zugspitze", "ele_m": 2962, "lon": 0, "lat": 0, "x": 0, "z": 0, "prio": 0..100 }
```

Raw exports keep the Overpass JSON untouched plus a small `meta.json` (query, timestamp, counts).

## Scene foundation (lead) and Stream A1: terrain view

Lead files (do not change): `src/app/data.js` (`loadStatic({ base })`), `src/app/scene.js`
(`createScene(container)` -> `{ renderer, scene, world, camera, controls, sunDir, setSun, onSun,
invalidate, onFrame, onRender, exaggeration }`, `viewPosition`, `OVERVIEW`), `mockups/lib/hud.js`,
`mockups/bench/chrome.sh`, `mockups/bench/collect.mjs`. Rendering is on demand: call
`app.invalidate()` after any visible change; an `onFrame` listener returns `true` while it animates.
Everything geographic is a child of `app.world` (y-scale = vertical exaggeration); geometry stays
in true metres. Measured baseline (`mockups/base.html`, Metal, 1440 x 900): 60 fps with the base
mesh at stride 2 (3.67 M triangles); load about 100 ms, mesh 140 ms, attributes 120 ms.

Stream A1 files: `src/terrain/mesh.js` (taken over from the lead), `src/terrain/material.js`,
`src/terrain/glsl/*.js`, `src/terrain/tiles.js`, `src/terrain/detail.js`, `src/terrain/pack-eval.js`
(pure), `src/app/terrain-view.js`, `mockups/terrain.html`, `mockups/terrain.js`,
`test/pack-eval.test.js`, `mockups/_shots/terrain-*.png`.

```js
createTerrainView(app, data, opts?) -> TerrainView      // app from createScene, data from loadStatic
TerrainView = {
  setLayer(name, opacity)            // 0..1, immediate
  fadeLayer(name, opacity, seconds)  // animated
  getLayer(name) -> opacity
  setPeriod('am' | 'pm')
  setBulletin(pack | null)           // packBulletin result; null = no data (layers draw nothing)
  setSnow(pack | null)               // packSnow result
  setHighlightRegion(index)          // 0 = none; emphasises one region
  setDetail(box | null)              // { x0, z0, x1, z1 } model metres: load and pin sharp cells there
  setOrtho(opacity)                  // aerial photo on the detail cells, 0..1
  pick(clientX, clientY) -> { x, z, ele_m, lon, lat } | null     // CPU ray against the heightfield
  sampleAt(x, z) -> { ele_m, slopeDeg, steepDeg, aspectDeg, sector, regionIndex, inBavaria }
  heightAt(x, z) -> metres           // true height: detail heights where loaded, else base
  surfaceAt(x, z) -> metres          // the drawn surface; use this to place things on the model
  onDetail(fn)                       // fn({ loading, cells, failed }) when detail cells change
  dispose()
}
```

Layer names: `schnee` (snow-depth classes), `gefahr` (danger rating per region and elevation band),
`gefahrenstellen` (terrain matching a bulletin problem: aspect sector in the mask, elevation in
range, steepness >= 30 degrees), `hangneigung` (classes 30-35, 35-40, >= 40 degrees), `regionen`
(region outlines). The relief, the dimming outside Bavaria and the haze are always on.
Colours (exported from `classify.js` once stream C1 lands; use these values meanwhile):
danger 1 `#ccff66`, 2 `#ffff00`, 3 `#ff9900`, 4 `#ff0000`, 5 `#73161b`; slope classes `#f5d800`,
`#f08a00`, `#d9001b`; snow classes (>= 1, 20, 50, 100, 150, 200 cm) `#eef4f8`, `#dceaf5`, `#b9d6ee`,
`#86b8e4`, `#5590d6`, `#3b5fc0`. The shader must evaluate the packs exactly as the tables in this
contract say; `pack-eval.js` holds the same logic in plain JS (`evalBands(pack, regionIndex, period,
ele_m) -> rating`, `evalProblem(pack, regionIndex, period, { ele_m, sector, steepDeg }) -> boolean`,
`evalSnow(pack, x, z, ele_m) -> { hs_cm, conf }`) and the mockup compares rendered pixels with it.

Detail terrain: Mapterhorn zoom 13 (`https://tiles.mapterhorn.com/{z}/{x}/{y}.webp`, terrarium,
512 px, CORS `*`); aerial photo `https://wmtsod{1..5}.bayernwolke.de/wmts/by_dop/smerc/{z}/{x}/{y}`
(256 px JPEG, CC BY 4.0 "Bayerische Vermessungsverwaltung – www.geodaten.bayern.de", blank
outside Bavaria, CORS `*`). Decode terrarium tiles with
`createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })` and a GPU
read-back, never through a 2D canvas, and self-test the decoder against the baked grid.

As built (stream A1):
- `surfaceAt(x, z)` is the height of the surface as it is drawn (triangles of the stride-2 base
  mesh, or of a loaded detail cell). Everything that must lie on the model (tour lines, labels,
  pins, camera) uses `surfaceAt`; `heightAt` is the true bilinear height and can differ by tens of
  metres on ridges. `sampleAt` returns `null` outside the grid.
- `onDetail(fn)`: `fn({ loading, cells: [{ key, x0, z0, x1, z1, pinned }], failed })`, fired once
  heights are usable and on eviction; returns an unsubscribe function. Redrape the tours and
  refresh the labels when `loading` is 0.
- A detail cell is one zoom-12 tile (6.6 km): four zoom-13 terrain tiles, and sixteen zoom-14
  photo tiles once `setOrtho` is above 0. At most 12 cells are kept (about 150 MB on the GPU).
- `setSnow(pack)`: `pack.strength` (from `snowSkill`) scales the tint, `pack.support`
  (`{ minEle_m, maxEle_m, margin_m }`, set by `packSnow`) fades it outside the stations'
  elevation range. The tint is continuous, at most 0.48 x strength x confidence.
- The treeline blend runs from bound - `TREELINE_BLEND_M` to bound + `TREELINE_BLEND_M`.
- Region outlines come from a signed distance field of the polygons; the `gefahr` fill edge
  follows the 51.6 m id raster. Steepness in detail cells is the true zoom-13 slope, in the base
  the baked upper quartile, so `hangneigung` changes slightly at a cell border.
- Extras: `probe`, `stats()`, `getHighlightRegion()`, `objects`, `uniforms`.
- Checks in `mockups/terrain.html`: `?check=1` decoder against the baked grid, `?check=2` shader
  against `pack-eval.js` pixel by pixel, `?check=3` picking, seams, cache and dispose.
- Headless shots with detail cells need `--virtual-time-budget` of about 200000. A second dev
  server for an agent needs its own Vite `cacheDir` (Vite 8.4 locks the project otherwise).

## Later streams (interfaces fixed after the first wave)

```
Tour = { id: 'osm:r…' | 'osm:w…', name, osmName, kind: 'gipfel' | 'rundtour' | 'piste',
         difficulty: 'leicht' | 'mittel' | 'schwer' | null, description, bergfex_url, osm_url,
         regionId, regions: { id: share }, start: { lon, lat, ele_m, x, z }, end: { … },
         summit: { lon, lat, ele_m, x, z, name | null, index },   // highest point; index into the profile
         length_m, ascent_m, descent_m, minEle_m, maxEle_m,
         line: [[lon, lat], ...], variants: [[[lon, lat], ...]],
         profile: { step_m: 25, ele: [], slope: [], corridorSlope: [], aspect: [], region: [] }, qa }
```
`public/data/static/tours.json` holds 64 tours (`npm run bake:tours`): per region 6, 0, 17, 4, 2,
11, 8, 10, 2, 4 from west to east. `kind`: 'gipfel' runs from the lowest end to the highest point,
'rundtour' is a round trip or traverse kept whole, 'piste' follows groomed runs. Profile arrays are
sampled every 25 m from zoom-13 terrain; `slope` and `aspect` describe the terrain at the sample,
`corridorSlope` the steepest terrain within 100 m, `region` the region index (0 = none). A named
summit carries the surveyed elevation from OpenStreetMap (the base terrain reads sharp summits
30 to 40 m too low, so labels must show `ele_m` from the data, not a terrain sample). Peaks cover
Bavaria only. `bergfex_url` is null until entered by hand in `data/tours.curated.json`.

```
src/domain/metrics.js     tourProfile(line, heightfield, { regions }) -> profile and key figures
src/domain/tours.js       cleanTourName, mapDifficulty, selectCandidate, isRoundTrip
src/domain/weather.js     weatherUrl(points), normalizeWeather(json, points)
src/domain/conditions.js  tourConditions(tour, bulletinSet, snowModel, stations, weather, now) -> CardData
src/domain/labels.js      declutter(candidates, viewport, prev) -> Set<id>
src/live/source.js        createSource({ mode: 'live' | 'fixture', datum, fixture }) -> { bulletin(), stations(), weather(points) }
src/live/cache.js         cached(key, ttlMs, loader, { force }) -> { value, fetchedAt, stale }
src/terrain/{tiles,mesh,material}.js, src/terrain/glsl/*.js, src/app/*, src/main.js
```

As built (stream A2: `src/app/tours-view.js`, `labels.js`, `pins.js`, `camera.js`,
`src/domain/labels.js`):

```js
createToursView(app, tours, { heightAt }) -> { setVisible(on), setSelected(id | null), setHover(id | null),
  setFilter(Set<id> | null), pick(clientX, clientY) -> id | null, redrape(heightAt), routePoints(id) -> world points,
  bounds(id) -> { x0, z0, x1, z1 }, selected, hovered, stats(), dispose() }
createLabels(app, container, { heightAt }) -> { setPeaks(peaks), setTours(tours), setSelectedTour(id | null),
  setVisible('gipfel' | 'touren', on), setInset(insets), setBlockers(fn), refresh(), update(), dispose() }
createStationPins(app, container, { heightAt }) -> { setStations(stations), setVisible(on), setSelected(id | null),
  onSelect(fn(station)), onChange(fn), pick(clientX, clientY) -> id | null, rects(), selected, hovered, dispose() }
createCameraRig(app, { heightAt }) -> { flyTo(view, seconds?), flyToBox(box, opts), flyToPoints(points, opts),
  viewOfBox(box, opts), viewOfRoute(points, opts), flyAlong(points, opts) -> { stop(), done }, intro({ end, seconds }),
  stop(), isFlying, getView(), setView(view), setInset(insets), tracks, dispose() }
```
- `heightAt` is always the terrain view's `surfaceAt`. Create the pins before the labels, then
  `labels.setBlockers(() => pins.rects())` and `pins.onChange(() => labels.refresh())`.
- A view is `{ target: [x, y, z], distance, azimuthDeg, pitchDeg, fov }` in world units (y already
  exaggerated); azimuth 0 looks north, pitch is the angle below the horizon. `VIEW_LIMITS` in
  `camera.js` mirrors the control limits in `scene.js`: change both together.
- Tours are one instanced fat-line draw call (not three's `Line2`: per-tour state, two widths,
  dashes and dimming need one shader). Lines stay on the surface; only their depth is biased.
  One purple family (`TOUR_COLORS`) that the danger, snow and slope scales do not use.
- With an inset the rig owns `camera.aspect`, `camera.zoom` and the view offset; create it after
  `createScene`. User input on the controls cancels a flight.
- Label priority: selected summit, landmark peaks, tour summits (closer than 110 km), other peaks.

`src/main.js` (lead): owns `state` and `data`, the live refresh, URL parameters (`datum`,
`fixture`, `tour`, `region`, `zeit`, `layer`, `cam`, `intro`, `probe`) and every call into the
views. `?probe=1` exposes `window.__app` (`state`, `data`, the views, `sampleAt(lon, lat)`,
`onAction`, `refresh`) and sets the title to `ready=1 errors=N` after the first refresh.

## Condition card and Stream D: user interface

`src/domain/conditions.js` (lead, done): `tourConditions(tour, { bulletin, archive, snowModel,
stations, weather, now }) -> CardData`. Facts only, never a verdict:

```jsonc
CardData = {
  "tourId": "osm:r2667740",
  "terrain": { "samples": 266, "aspectShare": [8 shares, N..NW], "steepAspectShare": [8],
               "corridorShare": { "30": 0.4, "35": 0.2, "40": 0.05 },   // route with terrain >= x degrees within 100 m
               "maxSlopeDeg": 31, "maxCorridorSlopeDeg": 44 },
  "bulletin": { "status": "none" | "current" | "expired" | "archive", "day", "validFrom", "validTo",
    "publicationTime", "hasDaytimeSplit": false, "treelineAssumed_m": 1700 | null,
    "am": PeriodFacts | null, "pm": PeriodFacts | null },
  "snow": { "start": SnowPoint | null, "summit": SnowPoint | null, "mae_cm": 7.7 | null,
    "relError": 0.33 | null, "stationsInFit": 117,
    "stations": [{ "id", "name", "operator", "ele_m", "regionId", "dist_km", "hs_cm", "hs24_cm", "hs48_cm",
                   "hs72_cm", "ta_c", "wind_kmh", "gust_kmh", "windDir_deg", "time", "age_h" }] },   // up to 3
  "weather": summarizeWeather(...) | null
}
PeriodFacts = { "maxRating": 2 | null,               // highest rating on the route itself
  "regions": [{ "regionId", "share", "hasBulletin", "max",   // max: the region's highest rating, on or off the route
    "bands": [{ "from_m" | null, "to_m" | null, "rating", "fromTreeline", "toTreeline", "share" }],   // share of the whole route
    "problems": [{ "type", "aspects", "lower_m" | null, "upper_m" | null, "lowerTreeline", "upperTreeline", "period",
                   "shareInElevation", "shareInAspect", "shareSteep", "steepestAffectedDeg" | null }] }] }
SnowPoint = { "ele_m", "hs_cm", "conf", "extrapolated" }
```

Stream D files: `index.html`, `src/app/ui/*.js`, `src/app/strings.de.js`, `src/app/format.js`,
`src/app/app.css`, `src/app/viewmodel.js` (pure), `test/viewmodel.test.js`, `test/format.test.js`,
`mockups/ui.html`, `mockups/ui.js`, `mockups/tours-qa.html`, `mockups/tours-qa.js`,
`mockups/_shots/ui-*.png`.

```js
createUi(root, { onAction }) -> { update(vm), toast(text) }      // src/app/ui/index.js
buildViewModel(state, data) -> vm                                 // src/app/viewmodel.js, pure
state = { now, layers: { [name]: boolean }, period, regionId, tourId, stationId, filter,
          sources: { bulletin | stations | weather: { state: 'loading' | 'ok' | 'stale' | 'error' | 'missing',
                     fetchedAt, error, archive } },
          hover: { ele_m, slopeDeg, steepDeg, aspectDeg, regionIndex, inBavaria } | null, flying: boolean }
data  = { regions, tours, bulletin: BulletinSet | null, stations: Station[], snowModel, snowSkill,
          weatherByRegion: { [regionId]: summary }, card: CardData | null, attribution: { terrain, regions } }
```

Actions sent to `onAction`: `{ type: 'refresh' }`, `{ type: 'layer', name, on }` (names: `schnee`,
`gefahr`, `gefahrenstellen`, `hangneigung`, `regionen`, `touren`, `gipfel`, `stationen`, `orthofoto`),
`{ type: 'period', period }`, `{ type: 'region', id | null }`, `{ type: 'tour', id | null }`,
`{ type: 'tour-hover', id | null }`, `{ type: 'station', id | null }`, `{ type: 'filter', filter }`,
`{ type: 'fly-tour' }`, `{ type: 'overview' }`. The lead's `src/main.js` owns state, data loading
and the 3D views, and calls `ui.update(buildViewModel(state, data))` after every change.

As built (stream D):
- `createUi(root, { onAction, onInsets, initial })` also returns `insets()` (CSS pixels the panels
  cover, `{ left, right, top, bottom }`, also sent to `onInsets` and set as CSS variables on `#ui`)
  and `destroy()`. The camera rig and the labels take these insets.
- `state.filter` is `{ q, region, kind, difficulty, ascentMin, ascentMax }`; the `filter` action
  carries the whole new filter or `null`; store `normalizeFilter(action.filter)`.
- `state.hover` may carry `x` and `z` (model metres); then the readout adds the estimated snow depth.
- The "Luftbild" switch shows only if `orthofoto` is a key of `state.layers`.
- The card's "Zur Übersicht" sends `overview`, its close button `{ type: 'tour', id: null }`;
  `fly-tour` toggles the flight along the route (`state.flying`).
- Every `S.x.y` reference in `src/main.js` and `src/app/**` must resolve in `strings.de.js`
  (a test checks this). All German text lives there.

## Report format for subagents

End with: status (`DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT` or `BLOCKED`), the files you
created or changed, the test command and its result line, measured facts that matter to other
streams (units, counts, error figures), and anything in this contract that you had to bend.
