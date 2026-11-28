// Layer "gefahr": danger rating per region and elevation band from the bulletin pack.
// dangerBands() is the twin of bandWeights() / evalBands() in src/terrain/pack-eval.js.

export const gefahrGlsl = /* glsl */ `
// Premultiplied danger colour and coverage for a region row at an elevation; hardRating gets the
// rating of the hard step (lower bound inclusive). Bands: texels 0-2 (am) or 3-5 (pm) =
// (lower_m, rating, blend in m at the lower bound, used); texel 14 = band counts.
// aa: half width in metres for antialiasing a hard bound (0 = exact step).
vec4 dangerBands(int region, float ele, float aa, out float hardRating) {
  vec4 acc = vec4(0.0);
  hardRating = 0.0;
  vec4 counts = texelFetch(uBulletin, ivec2(14, region), 0);
  int n = int(min(3.0, uPeriod == 0 ? counts.r : counts.g));
  for (int k = 0; k < 3; k++) {
    if (k >= n) break;
    vec4 band = texelFetch(uBulletin, ivec2(uPeriod * 3 + k, region), 0);
    if (band.a <= 0.5) continue;
    int rating = clamp(int(floor(band.g + 0.5)), 0, 5);
    // a treeline bound fades from bound - blend to bound + blend, any other bound is a step
    float t = edge(band.r, max(band.b, aa), ele);
    vec4 colour = rating > 0 ? vec4(DANGER_COL[rating], 1.0) : vec4(0.0);
    acc = mix(acc, colour, t);
    if (ele >= band.r) hardRating = float(rating);
  }
  return acc;
}

vec4 layerGefahr(vec4 bands) {
  return bands.a > 0.0 ? vec4(bands.rgb / bands.a, bands.a) : vec4(0.0);
}
`;
