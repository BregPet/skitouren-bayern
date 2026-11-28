// Layer "schnee": a faint, smooth tint from the snow pack that says "more snow with height".
// The estimate behind it is rough (see CONTRACT.md, stream C2), so this is deliberately not a
// class map: the class colours are blended continuously and the relief stays readable.
// snowDepth() is the twin of evalSnow() in src/terrain/pack-eval.js: keep them in step.

export const schneeGlsl = /* glsl */ `
// (hs_cm, confidence, gradient in cm per m) at a model position and elevation. Four texels are
// blended by hand: float textures are not filterable everywhere, and this way the JS twin gives
// the same numbers.
vec3 snowDepth(vec2 xz, float ele) {
  vec2 f = clamp((xz - uSnowBox.xy) * uSnowBox.zw * uSnowSize - 0.5, vec2(0.0), uSnowSize - 1.0);
  ivec2 size = ivec2(uSnowSize);
  ivec2 i0 = min(ivec2(floor(f)), max(size - 2, ivec2(0)));
  ivec2 i1 = min(i0 + 1, size - 1);
  vec2 t = f - vec2(i0);
  vec4 nw = texelFetch(uSnow, i0, 0);
  vec4 ne = texelFetch(uSnow, ivec2(i1.x, i0.y), 0);
  vec4 sw = texelFetch(uSnow, ivec2(i0.x, i1.y), 0);
  vec4 se = texelFetch(uSnow, i1, 0);
  vec4 p = (nw * (1.0 - t.x) + ne * t.x) * (1.0 - t.y) + (sw * (1.0 - t.x) + se * t.x) * t.y;
  // p = (snowline_m, gradient_cm_per_m, confidence, cap_cm)
  float hs = clamp(p.y * (ele - p.x), 0.0, p.w);
  float conf = p.z;
  if (uSnowSupport.z > 0.0) {
    // outside the elevation range of the stations the estimate counts for less
    float q = max(0.0, max(uSnowSupport.x - ele, ele - uSnowSupport.y)) / uSnowSupport.z;
    conf /= 1.0 + q * q;
  }
  return vec3(hs, conf, p.y);
}

// Colour of a depth: each class colour sits in the middle of its class, linear in between.
vec3 snowColour(float hs) {
  vec3 col = SNOW_COL[0];
  for (int k = 1; k < 6; k++) {
    float upper = k < 5 ? SNOW_MIN[k + 1] : SNOW_MIN[5] + 50.0;
    float here = 0.5 * (SNOW_MIN[k] + upper);
    float before = 0.5 * (SNOW_MIN[k - 1] + SNOW_MIN[k]);
    col = mix(col, SNOW_COL[k], sat01((hs - before) / (here - before)));
  }
  return col;
}

// Tint colour and coverage. Thin snow is patchy and goes first on steep sunny slopes, so the
// snow line is a loose fringe and not a drawn contour; from far away the patches average out.
// footprint: metres per pixel.
vec4 layerSchnee(vec2 hsConf, vec2 xz, vec3 n, float steep, float footprint) {
  float hs = hsConf.x;
  float thin = SNOW_MIN[1] - SNOW_MIN[0];                       // the patchy range in cm
  float grain = 0.5 * vnoise(xz / 310.0) + 0.3 * vnoise(xz / 95.0 + 17.0) + 0.2 * vnoise(xz / 29.0 + 71.0);
  float sunny = max(0.0, dot(normalize(n.xz + 1e-5), normalize(uSun.xz + 1e-5))) * smoothstep(12.0, 38.0, steep);
  float need = SNOW_MIN[0] + thin * clamp(grain * 0.85 + sunny * 0.45, 0.0, 1.2);   // depth at which this spot is covered
  float soft = clamp(footprint * 0.12, 0.8, 3.0);                // crisp patches up close, softer with distance
  float patchy = smoothstep(need - soft, need + soft, hs);
  float even = sat01((hs - SNOW_MIN[0]) / thin);             // the same on average, for far views
  float cover = mix(patchy, even, smoothstep(40.0, 140.0, footprint));
  cover = max(cover, smoothstep(thin, thin * 1.6, hs));
  cover *= smoothstep(0.0, SNOW_MIN[0], hs);
  cover *= 1.0 - 0.5 * smoothstep(46.0, 62.0, steep);           // rock faces shed their snow
  return vec4(snowColour(hs), cover * sat01(hsConf.y));
}
`;
