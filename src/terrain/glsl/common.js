// Shared declarations of the terrain shaders: uniforms, varyings, small helpers.
// The base mesh and the detail cells use one fragment shader; DETAIL is defined for the cells.

export const vertexGlsl = /* glsl */ `
uniform vec4 uGrid;        // base grid in model metres: x0, z0, 1 / width, 1 / depth
#ifdef DETAIL
  in vec2 aGrid;           // 0..1 inside the cell (the skirt ring repeats the edge)
  in float aHeight;        // metres
  uniform vec3 uCell;      // x0, z0, edge length in metres
#endif
out vec3 vPos;             // model frame, true metres
out vec3 vWorld;           // world frame (vertical exaggeration applied)
out vec2 vUv;              // into uAttr

void main() {
  #ifdef DETAIL
    vec3 p = vec3(uCell.x + aGrid.x * uCell.z, aHeight, uCell.y + aGrid.y * uCell.z);
    vUv = aGrid;
  #else
    vec3 p = position;
    vUv = (p.xz - uGrid.xy) * uGrid.zw;
  #endif
  vPos = p;
  vec4 world = modelMatrix * vec4(p, 1.0);
  vWorld = world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

export const commonGlsl = /* glsl */ `
uniform sampler2D uAttr;            // RG = normal x, z; B = steepness / 90 degrees; A = inside Bavaria
uniform sampler2D uRelief;          // Blender ambient occlusion; north is row zero, linear grayscale
uniform highp sampler2D uRegion;    // R = region byte (bits 0-6 index, bit 7 Bavaria), base grid, NEAREST
uniform sampler2D uField;           // signed distance to the region outlines, one channel per colour class
uniform highp sampler2D uBulletin;  // packBulletin, 16 x 11 float texels, texelFetch only
uniform highp sampler2D uSnow;      // packSnow, float texels, texelFetch only
uniform sampler2D uCells;           // one texel per detail cell: fade 0..1 of the loaded cell (base only)
uniform sampler2D uOrtho;           // aerial photo of the cell (detail only)

uniform vec4 uGrid;                 // base grid: x0, z0, 1 / width, 1 / depth (model metres)
uniform vec2 uGridSize;             // base grid cells
uniform vec4 uFieldGrid;            // region field: x0, z0, 1 / width, 1 / depth
uniform vec3 uCellGrid;             // detail cell lattice: x0, z0, cell edge
uniform vec4 uSnowBox;              // snow pack bounds: x0, z0, 1 / width, 1 / depth
uniform vec2 uSnowSize;             // snow pack texels
uniform vec3 uSnowSupport;          // station elevation range: min, max, margin (0 = not given)
uniform float uSnowStrength;        // pack.strength: how much the estimate may show (0.25..1)

uniform float uSchnee, uGefahr, uGefahrenstellen, uHangneigung, uRegionen;   // layer opacities 0..1
uniform float uHasBulletin, uHasSnow;
uniform int uPeriod;                // 0 = am, 1 = pm
uniform vec4 uHiMask;               // colour class of the highlighted region (one-hot)
uniform vec4 uHiBox;                // its bounding box plus the field range: x0, z0, x1, z1
uniform float uHi;                  // highlight strength 0..1

uniform vec3 uSun;                  // direction to the sun, world frame
uniform vec3 uSunColor, uSkyColor, uFillColor;
uniform float uExag;                // vertical exaggeration of the world group
uniform vec3 uHorizon;              // haze colour
uniform vec2 uHaze;                 // 1 / range in metres, maximum amount
uniform float uGain;                // look exposure / renderer exposure
uniform float uFade;                // detail cell fade-in 0..1
uniform float uOrthoMix;            // photo opacity of this cell
uniform int uDebug;                 // 0 = picture; 1..4 = raw facts for the self-check
uniform float uAA;                  // 1 = antialias class edges, 0 = exact steps (self-check)

in vec3 vPos;
in vec3 vWorld;
in vec2 vUv;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float sat01(float v) { return clamp(v, 0.0, 1.0); }

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

// Value noise, 0..1.
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
             mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
}

// Screen-door threshold for the cross-fade between the base mesh and a detail cell.
float dither(vec2 frag) {
  return fract(52.9829189 * fract(dot(frag, vec2(0.06711056, 0.00583715))));
}

// Soft step with a half width that may be zero (then it is the exact step, bound inclusive).
float edge(float bound, float halfWidth, float x) {
  return halfWidth > 0.0 ? smoothstep(bound - halfWidth, bound + halfWidth, x) : step(bound, x);
}

// Layer colour over a base colour.
vec3 over(vec3 base, vec4 layer) { return mix(base, layer.rgb, layer.a); }
`;
