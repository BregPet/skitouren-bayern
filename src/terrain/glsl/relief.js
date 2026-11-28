// The always-on relief: ground colour by elevation and steepness, light, dimming outside Bavaria
// and distance haze. Colours are linear sRGB.

export const reliefGlsl = /* glsl */ `
// Bare winter ground of a relief model: valley floor, forest belt, alpine meadow, rock.
vec3 reliefAlbedo(float ele, float steep, vec2 xz) {
  const vec3 VALLEY = vec3(0.330, 0.300, 0.195);    // dry winter grass
  const vec3 FOREST = vec3(0.078, 0.098, 0.066);    // dark conifers, more olive than green
  const vec3 MEADOW = vec3(0.320, 0.275, 0.180);    // straw-coloured alpine meadow
  const vec3 ROCK   = vec3(0.170, 0.160, 0.145);    // limestone, kept warm and mid-grey so bare rock never reads as snow
  const vec3 SCREE  = vec3(0.240, 0.228, 0.210);    // pale high rock

  // large, slow variation keeps big faces from looking printed
  float drift = vnoise(xz / 2600.0) * 0.6 + vnoise(xz / 700.0) * 0.4;
  float e = ele + (drift - 0.5) * 220.0;

  // forest sits on slopes between the valley floor and the treeline, flat ground stays open
  float belt = smoothstep(560.0, 760.0, e) * (1.0 - smoothstep(1480.0, 1780.0, e));
  float onSlope = smoothstep(4.0, 13.0, steep);
  float forest = belt * mix(0.28, 1.0, onSlope) * (1.0 - smoothstep(38.0, 50.0, steep));

  vec3 open = mix(VALLEY, MEADOW, smoothstep(1100.0, 1750.0, e));
  open = mix(open, SCREE, smoothstep(1900.0, 2500.0, e));
  vec3 col = mix(open, FOREST, forest);

  // rock where it is steep, earlier the higher up
  float rockAt = mix(46.0, 36.0, smoothstep(1300.0, 2300.0, e));
  float rock = smoothstep(rockAt - 5.0, rockAt + 6.0, steep);
  col = mix(col, mix(ROCK, SCREE, smoothstep(1700.0, 2700.0, e)), rock);
  return col * (0.94 + 0.12 * drift);
}

// Sun plus a soft sky and a weak counter light, so shaded faces keep their shape.
// flatten 0..1 takes contrast out where a layer colour should stay readable.
vec3 shade(vec3 albedo, vec3 nTrue, float flatten) {
  vec3 n = normalize(vec3(nTrue.x * uExag, nTrue.y, nTrue.z * uExag));   // normal of the exaggerated surface
  float ndl = dot(n, uSun);
  float direct = max(ndl, 0.0);
  direct = mix(direct, direct * direct * (3.0 - 2.0 * direct), 0.35);    // a little crisper around the terminator
  float skyDome = 0.62 + 0.38 * n.y;                                      // open sky above
  vec3 back = normalize(vec3(-uSun.x, 0.45, -uSun.z));
  float fill = max(dot(n, back), 0.0);
  vec3 light = uSunColor * direct + uSkyColor * skyDome + uFillColor * fill;
  vec3 even = uSunColor * 0.52 + uSkyColor * 0.9 + uFillColor * 0.2;
  return albedo * mix(light, even, flatten);
}

// Terrain outside Bavaria steps back: grey, darker, a touch cooler. Where a layer colour lies
// (keep 0..1) some of its hue stays, so a slope class can still be read across the border.
vec3 dimOutside(vec3 col, float inside, float keep) {
  float g = luma(col);
  vec3 muted = g / (1.0 + 0.8 * g) * vec3(0.93, 0.98, 1.07) * 0.72;      // highlights pressed down as well
  muted = mix(muted, col * 0.55, keep * 0.3);
  return mix(muted, col, inside);
}

vec3 applyHaze(vec3 col, vec3 world) {
  float d = length(world - cameraPosition) * uHaze.x;
  float amount = uHaze.y * (1.0 - exp(-d * d));
  return mix(col, uHorizon, amount);
}
`;
