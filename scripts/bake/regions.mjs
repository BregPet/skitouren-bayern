// Bakes the avalanche regions into public/data/static:
//   regions.json    Region[] in model coordinates (see CONTRACT.md)
//   regions.id.bin  one byte per base-grid cell: bits 0-6 region index (0 = none), bit 7 = inside Bavaria
// Inputs: data/raw/regions/* (scripts/fetch/regions.mjs) and data/regions.config.json (treeline per region).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gridSpec, toModel, pixelSizeModel } from '../../src/geo/mercator.js';
import { toMulti, mapMulti } from '../../src/geo/polygon.js';
import { rasterizeMulti } from '../../src/geo/raster.js';
import { buildRegions } from '../../src/domain/regions.js';
import { encodeRaster } from '../../src/terrain/codec.js';

const root = resolve(import.meta.dirname, '../..');
const raw = resolve(root, 'data/raw/regions');
const outDir = resolve(root, 'public/data/static');
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

const geojson = await readJson(resolve(raw, 'DE-BY_micro-regions.geojson'));
const names = await readJson(resolve(raw, 'names.de.json'));
const bayern = await readJson(resolve(raw, 'bayern.geojson'));
const config = await readJson(resolve(root, 'data/regions.config.json'));

const regions = buildRegions(geojson, names, config.regions);
if (regions.length !== 10) throw new Error(`expected 10 active regions, got ${regions.length}`);

const grid = gridSpec();
const ids = new Uint8Array(grid.width * grid.height);

const bayernMulti = mapMulti(toMulti(bayern.features[0].geometry), toModel);
rasterizeMulti(bayernMulti, grid, (i0, i1, j) => ids.fill(128, j * grid.width + i0, j * grid.width + i1 + 1));

const cellKm2 = (pixelSizeModel(grid.zoom) / 1000) ** 2;
for (const region of regions) {
  let cells = 0, outside = 0;
  rasterizeMulti(region.multi, grid, (i0, i1, j) => {
    for (let k = j * grid.width + i0; k <= j * grid.width + i1; k++) {
      if (!(ids[k] & 128)) outside++;
      ids[k] = (ids[k] & 128) | region.index;
      cells++;
    }
  });
  console.log(`${region.id} ${region.name.padEnd(26)} ${(cells * cellKm2).toFixed(0).padStart(5)} km², ${((100 * outside) / cells).toFixed(2)} % of cells outside the state boundary`);
}
let inside = 0;
for (const v of ids) if (v & 128) inside++;
console.log(`inside Bavaria: ${((100 * inside) / ids.length).toFixed(1)} % of the grid`);

await mkdir(outDir, { recursive: true });
const bytes = await encodeRaster(ids, { width: grid.width });
await writeFile(resolve(outDir, 'regions.id.bin'), bytes);
await writeFile(
  resolve(outDir, 'regions.json'),
  JSON.stringify({
    attribution: 'Lawinenwarnregionen: EAWS (CC0); Landesgrenze: © OpenStreetMap-Mitwirkende (ODbL)',
    raster: { file: 'regions.id.bin', dtype: 'u8', codec: 'gzip', bits: 'index in bits 0-6, bit 7 inside Bavaria' },
    regions,
  }) + '\n',
);
console.log(`wrote regions.id.bin ${(bytes.length / 1000).toFixed(0)} kB and regions.json`);
