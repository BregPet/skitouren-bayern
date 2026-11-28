// Layer "gefahrenstellen": terrain that matches one of the region's avalanche problems.
// problemZones() is the twin of problemWeight() / evalProblem() in src/terrain/pack-eval.js.

export const gefahrenstellenGlsl = /* glsl */ `
// Aspect sector 0..7 (N, NE, .. NW) of a normal: aspect = atan2(nx, -nz), sectors centred on their direction.
int aspectSector(vec3 n) {
  float nz = -n.z;
  float aspect = (n.x == 0.0 && nz == 0.0) ? 0.0 : degrees(atan(n.x, nz));
  return (int(floor(aspect / 45.0 + 0.5)) + 8) % 8;
}

// Weight 0..1 of the strongest matching problem; hard gets 1 when the exact test passes.
// Problem k: texel 6 + 2k = (aspectMask, lower_m, upper_m, type + 1), texel 7 + 2k =
// (period mask 1 am | 2 pm, blend lower, blend upper, used). Types 7 and 8 are no hazards.
float problemZones(int region, float ele, int sector, float steep, float steepW, out float hard) {
  hard = 0.0;
  float weight = 0.0;
  int n = int(min(4.0, texelFetch(uBulletin, ivec2(14, region), 0).b));
  int periodBit = uPeriod == 0 ? 1 : 2;
  for (int k = 0; k < 4; k++) {
    if (k >= n) break;
    vec4 a = texelFetch(uBulletin, ivec2(6 + 2 * k, region), 0);
    vec4 b = texelFetch(uBulletin, ivec2(7 + 2 * k, region), 0);
    if (b.a <= 0.5 || a.a > 6.5) continue;
    if ((int(floor(b.r + 0.5)) & periodBit) == 0) continue;
    if (((int(floor(a.r + 0.5)) >> sector) & 1) == 0) continue;
    float lower = edge(a.g, b.g, ele);
    float upper = b.b > 0.0 ? 1.0 - smoothstep(a.b - b.b, a.b + b.b, ele) : step(ele, a.b);
    weight = max(weight, lower * upper);
    if (ele >= a.g && ele <= a.b) hard = 1.0;
  }
  if (!(steep >= PROBLEM_MIN_STEEP)) hard = 0.0;
  return weight * edge(PROBLEM_MIN_STEEP, steepW, steep);
}

// One level of the hatching: (ink, light edge) coverage for stripes of the given period in metres.
// A third of each period is ink, with a narrow light edge on both sides so the stripe shows on
// dark forest as well as on a yellow or red fill; the rest stays clear.
vec2 hatchLevel(float u, float period, float footprint) {
  float t = abs(fract(u / period) - 0.5) * 2.0;                 // triangle wave 0..1
  float soft = clamp(footprint / period * 2.0, 0.02, 0.3);
  float ink = smoothstep(0.66 - soft, 0.66 + soft, t);
  float edge_ = smoothstep(0.50 - soft, 0.50 + soft, t) - ink;
  return vec2(ink, edge_);
}

// Ground-fixed diagonal hatching whose spacing follows the zoom (two levels cross-faded), so it
// reads as a pattern at any distance and never as a filled class.
vec2 hatch(vec2 xz, float footprint) {
  float level = log2(max(footprint, 0.01) * 7.0);               // one stripe period is 7 to 14 px
  float lo = floor(level);
  float period = exp2(lo);
  float u = (xz.x + xz.y) * 0.70710678;
  return mix(hatchLevel(u, period, footprint), hatchLevel(u, period * 2.0, footprint), smoothstep(0.3, 0.9, level - lo));
}

vec4 layerGefahrenstellen(float weight, vec2 xz, float footprint) {
  const vec3 INK = vec3(0.250, 0.020, 0.560);      // violet: in neither the danger nor the slope scale
  const vec3 EDGE = vec3(0.960, 0.900, 1.000);
  vec2 h = hatch(xz, footprint);
  float a = h.x * 0.94 + h.y * 0.32;
  return vec4((INK * h.x * 0.94 + EDGE * h.y * 0.32) / max(a, 1e-4), weight * a);
}
`;
