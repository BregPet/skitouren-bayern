// The ten Bavarian avalanche micro-regions (EAWS). Pure: no three.js, no DOM.

import { toModel } from '../geo/mercator.js';
import { toMulti, mapMulti, multiBBox, multiCentroid, pointInMultiPolygon } from '../geo/polygon.js';

/** Active regions in fixed order; a region's index is its position + 1 (0 means "no region"). */
export const REGION_IDS = Object.freeze([
  'DE-BY-11', 'DE-BY-12', 'DE-BY-20', 'DE-BY-30', 'DE-BY-41',
  'DE-BY-42', 'DE-BY-43', 'DE-BY-51', 'DE-BY-52', 'DE-BY-60',
]);

/** Assumed treeline when a bulletin says "treeline" and no per-region value is configured. */
export const DEFAULT_TREELINE_M = 1700;

export const regionIndex = (id) => REGION_IDS.indexOf(id) + 1;

/**
 * EAWS micro-region GeoJSON -> Region[] in model coordinates, sorted by index.
 * @param {object} geojson FeatureCollection from regions.avalanches.org
 * @param {Record<string,string>} names region id -> German name
 * @param {Record<string,{treeline_m?:number}>} config per-region overrides
 */
export function buildRegions(geojson, names = {}, config = {}) {
  const regions = [];
  for (const feature of geojson.features) {
    const id = feature.properties.id;
    if (feature.properties.end_date || !REGION_IDS.includes(id)) continue;
    const multi = mapMulti(toMulti(feature.geometry), (lon, lat) => {
      const [x, z] = toModel(lon, lat);
      return [Math.round(x), Math.round(z)];
    });
    const b = multiBBox(multi);
    const [cx, cz] = multiCentroid(multi);
    regions.push({
      id,
      index: regionIndex(id),
      name: names[id] ?? id,
      treeline_m: config[id]?.treeline_m ?? DEFAULT_TREELINE_M,
      multi,
      center: [Math.round(cx), Math.round(cz)],
      bbox: { x0: b.minA, z0: b.minB, x1: b.maxA, z1: b.maxB },
    });
  }
  return regions.sort((a, b) => a.index - b.index);
}

/** Region containing model point (x, z), or null. */
export function regionAt(regions, x, z) {
  for (const region of regions) {
    const b = region.bbox;
    if (x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
    if (pointInMultiPolygon(x, z, region.multi)) return region;
  }
  return null;
}
