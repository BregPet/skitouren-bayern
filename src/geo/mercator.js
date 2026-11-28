// Web Mercator <-> model coordinates and tile-pixel grids. Pure: no three.js, no DOM.
//
// Model frame (see CONTRACT.md): x = east, z = south (north is -z), y = elevation in metres.
// Horizontal model units are Web Mercator metres scaled by cos(ORIGIN.lat), so one model unit is
// one true metre at the origin latitude and within 0.6 % of a true metre anywhere in the box.
// Mercator is conformal, so directions (aspect) are true and every tile source stays axis-aligned.

const D2R = Math.PI / 180;

export const R = 6378137;
/** Model origin. */
export const ORIGIN = Object.freeze({ lon: 11.55, lat: 47.55 });
/** Mercator-to-model scale. */
export const K0 = Math.cos(ORIGIN.lat * D2R);
/** Geographic box of the model: the ten Bavarian avalanche regions plus about 8 km of margin. */
export const BBOX = Object.freeze({ west: 9.86, east: 13.2, south: 47.2, north: 47.9 });
/** Zoom and tile size of the base terrain grid. */
export const BASE_ZOOM = 10;
export const TILE_SIZE = 512;

export const mercX = (lon) => R * lon * D2R;
export const mercY = (lat) => R * Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2));

const MX0 = mercX(ORIGIN.lon);
const MY0 = mercY(ORIGIN.lat);
const WORLD_M = 2 * Math.PI * R;

/** lon/lat (degrees) -> model [x, z] in metres. */
export function toModel(lon, lat) {
  return [(mercX(lon) - MX0) * K0, -(mercY(lat) - MY0) * K0];
}

/** model [x, z] -> [lon, lat] in degrees. */
export function toLonLat(x, z) {
  const mx = x / K0 + MX0;
  const my = -z / K0 + MY0;
  return [mx / R / D2R, (2 * Math.atan(Math.exp(my / R)) - Math.PI / 2) / D2R];
}

/** True ground metres per model metre at a latitude (1 at the origin latitude). */
export function groundScale(lat) {
  return Math.cos(lat * D2R) / K0;
}

/** Global pixel coordinates [px, py] at a zoom (py grows to the south). */
export function lonLatToPixel(lon, lat, zoom, tileSize = TILE_SIZE) {
  const world = tileSize * 2 ** zoom;
  return [((mercX(lon) + WORLD_M / 2) / WORLD_M) * world, ((WORLD_M / 2 - mercY(lat)) / WORLD_M) * world];
}

export function pixelToLonLat(px, py, zoom, tileSize = TILE_SIZE) {
  const world = tileSize * 2 ** zoom;
  const mx = (px / world) * WORLD_M - WORLD_M / 2;
  const my = WORLD_M / 2 - (py / world) * WORLD_M;
  return [mx / R / D2R, (2 * Math.atan(Math.exp(my / R)) - Math.PI / 2) / D2R];
}

/** Model metres per pixel at a zoom. */
export function pixelSizeModel(zoom, tileSize = TILE_SIZE) {
  return (WORLD_M / (tileSize * 2 ** zoom)) * K0;
}

/** Global pixel coordinates -> model [x, z]. */
export function pixelToModel(px, py, zoom, tileSize = TILE_SIZE) {
  const world = tileSize * 2 ** zoom;
  const mx = (px / world) * WORLD_M - WORLD_M / 2;
  const my = WORLD_M / 2 - (py / world) * WORLD_M;
  return [(mx - MX0) * K0, -(my - MY0) * K0];
}

/** Model [x, z] -> global pixel coordinates. */
export function modelToPixel(x, z, zoom, tileSize = TILE_SIZE) {
  const world = tileSize * 2 ** zoom;
  const mx = x / K0 + MX0;
  const my = -z / K0 + MY0;
  return [((mx + WORLD_M / 2) / WORLD_M) * world, ((WORLD_M / 2 - my) / WORLD_M) * world];
}

/**
 * Grid of whole pixels covering a lon/lat box at a zoom.
 * Sample (i, j) is the value of pixel (px0 + i, py0 + j); its centre sits at (px0 + i + 0.5, py0 + j + 0.5).
 * @returns {{zoom:number,tileSize:number,px0:number,py0:number,width:number,height:number}}
 */
export function gridSpec(box = BBOX, zoom = BASE_ZOOM, tileSize = TILE_SIZE) {
  const [xa, ya] = lonLatToPixel(box.west, box.north, zoom, tileSize);
  const [xb, yb] = lonLatToPixel(box.east, box.south, zoom, tileSize);
  const px0 = Math.floor(xa);
  const py0 = Math.floor(ya);
  return { zoom, tileSize, px0, py0, width: Math.ceil(xb) - px0, height: Math.ceil(yb) - py0 };
}

/** Tile x/y ranges (inclusive) that a grid touches. */
export function gridTiles(grid) {
  const t = grid.tileSize;
  return {
    x0: Math.floor(grid.px0 / t),
    x1: Math.floor((grid.px0 + grid.width - 1) / t),
    y0: Math.floor(grid.py0 / t),
    y1: Math.floor((grid.py0 + grid.height - 1) / t),
  };
}

/** Model [x, z] -> fractional grid index [fi, fj]; integer values are sample centres. */
export function modelToGrid(x, z, grid) {
  const [px, py] = modelToPixel(x, z, grid.zoom, grid.tileSize);
  return [px - grid.px0 - 0.5, py - grid.py0 - 0.5];
}

/** Grid index (may be fractional) -> model [x, z]. */
export function gridToModel(i, j, grid) {
  return pixelToModel(grid.px0 + i + 0.5, grid.py0 + j + 0.5, grid.zoom, grid.tileSize);
}

export function lonLatToGrid(lon, lat, grid) {
  const [px, py] = lonLatToPixel(lon, lat, grid.zoom, grid.tileSize);
  return [px - grid.px0 - 0.5, py - grid.py0 - 0.5];
}

/** Model-space extent of a grid: outer edges of the first and last cells. */
export function gridBounds(grid) {
  const [x0, z0] = pixelToModel(grid.px0, grid.py0, grid.zoom, grid.tileSize);
  const [x1, z1] = pixelToModel(grid.px0 + grid.width, grid.py0 + grid.height, grid.zoom, grid.tileSize);
  return { x0, z0, x1, z1 };
}
