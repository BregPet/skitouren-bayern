// Layer "regionen": outlines of the avalanche regions and the highlight of one region.
//
// The outlines come from a signed distance field built from the region polygons
// (buildRegionField in src/terrain/material.js): regions are split into four colour classes so
// that neighbours never share one, and each channel holds the distance to the outline of its
// class (0.5 = on the outline, FIELD_RANGE metres to either end, positive inside). A signed field
// stays a straight line under bilinear filtering, so the outline is smooth at every zoom although
// the texture is coarse.

export const regionenGlsl = /* glsl */ `
// Signed distances in metres, one per colour class.
vec4 regionField(vec2 xz) {
  return (texture(uField, (xz - uFieldGrid.xy) * uFieldGrid.zw) - 0.5) * (2.0 * FIELD_RANGE);
}

// 1 on a line of the given width in pixels around distance 0. The field is only good to a few
// metres, so the line never gets thinner than that on the ground; and it ends at FIELD_RANGE, so
// from very far away the line stops growing instead of flooding the model.
float fieldLine(float d, float widthPx, float footprint) {
  float soft = clamp(footprint, 4.0, 0.4 * FIELD_RANGE);
  float halfWidth = clamp(0.5 * widthPx * footprint, 8.0, 0.75 * FIELD_RANGE - 0.5 * soft);
  return 1.0 - smoothstep(halfWidth - 0.5 * soft, halfWidth + 0.5 * soft, abs(d));
}

// Thin outlines of all regions.
vec4 layerRegionen(vec4 sd, float footprint) {
  vec4 a = abs(sd);
  float d = min(min(a.x, a.y), min(a.z, a.w));
  return vec4(vec3(0.030, 0.045, 0.075), 0.80 * fieldLine(d, 1.5, footprint));
}

// The highlighted region keeps its colours; everything else steps back and a light rim marks it.
vec3 highlightRegion(vec3 col, vec4 sd, vec2 xz, float footprint) {
  float inBox = step(uHiBox.x, xz.x) * step(xz.x, uHiBox.z) * step(uHiBox.y, xz.y) * step(xz.y, uHiBox.w);
  float d = mix(-FIELD_RANGE, dot(sd, uHiMask), inBox);
  float soft = clamp(footprint, 4.0, 0.4 * FIELD_RANGE);
  float inside = smoothstep(-soft, soft, d);
  float g = luma(col);
  col = mix(col, mix(vec3(g), col, 0.45) * 0.66, uHi * (1.0 - inside));
  float rim = fieldLine(d, 3.0, footprint);
  float glow = (1.0 - smoothstep(0.0, min(9.0 * footprint + 30.0, 0.9 * FIELD_RANGE), abs(d))) * 0.22;
  return mix(col, vec3(1.0, 0.985, 0.94), uHi * max(rim * 0.92, glow * inside));
}
`;
