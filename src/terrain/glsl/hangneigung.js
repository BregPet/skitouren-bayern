// Layer "hangneigung": steepness classes 30-35, 35-40 and 40 degrees or more.

export const hangneigungGlsl = /* glsl */ `
// w: half width in degrees for antialiasing the class edges.
vec4 layerHangneigung(float steep, float w) {
  vec3 col = SLOPE_COL[0];
  col = mix(col, SLOPE_COL[1], edge(SLOPE_MIN[1], w, steep));
  col = mix(col, SLOPE_COL[2], edge(SLOPE_MIN[2], w, steep));
  return vec4(col, edge(SLOPE_MIN[0], w, steep));
}
`;
