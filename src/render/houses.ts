/**
 * How buildings look: plaster and planks, windows with frames, shutters and the sky in their
 * panes, rows of tiles, sheet metal, solar panels. Everything is worked out from where a point
 * lies on its wall or roof, so it stays sharp however close you land.
 */
import * as THREE from 'three';
import { sharedMaterial } from './shared';

const VERT = /* glsl */ `
in vec3 position;
in vec4 normal; // and a random number per house
in vec4 wall;
in vec4 color;
uniform mat4 modelViewMatrix;
out vec3 vN;
out vec3 vRel;
out vec4 vWall;
out vec3 vCol;
flat out vec2 vKind; // kind, random
out vec3 vExt;
out vec3 vIns;
void main() {
  vec3 rel = (modelViewMatrix * vec4(position, 1.0)).xyz * mat3(viewMatrix);
  vN = normal.xyz;
  vWall = wall;
  vCol = color.rgb * color.rgb;
  vKind = vec2(floor(color.a * 255.0 / 20.0 + 0.5), normal.w * 0.5 + 0.5);
  vRel = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const FRAG = /* glsl */ `
in vec3 vN;
in vec3 vRel;
in vec4 vWall;
in vec3 vCol;
flat in vec2 vKind;
in vec3 vExt;
in vec3 vIns;
out vec4 fragColor;
float dice(float a, float b) { return fract(sin(a * 12.9898 + b * 78.233 + vKind.y * 351.7) * 43758.5453); }
/** 1 inside [a, b], with edges as wide as a pixel. */
float band(float x, float a, float b, float w) { return smoothstep(a - w, a + w, x) * (1.0 - smoothstep(b - w, b + w, x)); }
void main() {
  vec3 n = normalize(vN), v = normalize(vRel), world = vRel + uCam;
  float k = vKind.x, seed = vKind.y, dist = length(vRel), ao = 1.0, gloss = 0.0;
  vec3 base = vCol;
  if (!gl_FrontFacing && k > 1.5 && k < 4.5) { n = -n; k = 6.0; base = vec3(0.20, 0.15, 0.10); } // boards under the eaves
  if (k > 0.5 && k < 1.5 && vWall.y < 2.45 && vWall.w > 4.0) { k = 0.0; base = vec3(0.46, 0.42, 0.36) * (0.9 + 0.2 * fract(seed * 9.1)); } // chalets stand on a plastered ground floor
  vec4 noise = texture(uDetail, vec2(world.x + world.z, world.y * 1.3) * 0.11);
  vec2 w = fwidth(vWall.xy) * 0.75 + 1e-3;
  float near = 1.0 - smoothstep(0.35, 1.1, max(w.x, w.y)); // 1 while windows can be told apart
  vec3 lamp = vec3(0.0);
  if (k < 1.5) {
    float u = vWall.x, y = vWall.y, len = vWall.z, top = vWall.w;
    base *= 0.90 + 0.20 * noise.b;
    if (k > 0.5) {
      // planks, each with its own tone
      float p = y / 0.17, row = floor(p), f = fract(p), fine = 1.0 - smoothstep(0.03, 0.12, w.y);
      base *= mix(1.0, (0.78 + 0.4 * dice(row, floor(u / 3.7 + dice(row, 3.0)))) * (1.0 - 0.55 * smoothstep(0.86, 1.0, f)), fine);
      base *= 0.86 + 0.28 * texture(uDetail, vec2(u * 0.06, y * 1.7)).g;
    } else base *= 1.0 - 0.14 * smoothstep(0.55, 0.0, y); // splashed foot
    // windows: one per bay and storey
    float bays = floor(len / (2.45 + 0.9 * fract(seed * 7.7)));
    float fl = floor(y / 2.75), h = y - fl * 2.75;
    if (bays >= 1.0 && y > 0.0 && near > 0.0) {
      float cell = u / len * bays, bay = floor(cell), x = (fract(cell) - 0.5) * len / bays;
      float half_ = 0.46 + 0.16 * fract(seed * 13.1), has = step(dice(bay, fl), 0.86) * step((fl + 1.0) * 2.75, top + 0.5);
      bool door = fl < 0.5 && bay == floor(fract(seed * 5.3) * bays) && len > 6.0;
      float lo = door ? 0.05 : 0.92, hi = door ? 2.1 : 2.18, ax = abs(x);
      float frame = band(ax, -1.0, half_ + 0.09, w.x) * band(h, lo - 0.09, hi + 0.09, w.y) * has * near;
      float pane = band(ax, 0.035, half_, w.x) * band(h, lo + 0.03, hi - 0.03, w.y) * (1.0 - band(h, hi - 0.52, hi - 0.47, w.y)) * has * near;
      vec3 trim = k > 0.5 ? vec3(0.62, 0.58, 0.50) : vec3(0.72, 0.71, 0.68);
      if (fract(seed * 3.9) < 0.55 && !door) {
        // shutters, folded open on both sides
        float leaf = band(ax, half_ + 0.12, half_ * 2.0 + 0.1, w.x) * band(h, lo - 0.02, hi + 0.02, w.y) * has * near, c = fract(seed * 17.3);
        vec3 paint = c < 0.4 ? vec3(0.035, 0.085, 0.045) : c < 0.7 ? vec3(0.10, 0.045, 0.025) : c < 0.85 ? vec3(0.17, 0.025, 0.02) : vec3(0.05, 0.08, 0.13);
        float lamella = 0.75 + 0.25 * smoothstep(0.2, 0.8, fract(h / 0.09));
        base = mix(base, paint * mix(1.0, lamella, 1.0 - smoothstep(0.02, 0.07, w.y)), leaf);
      }
      base = mix(base, trim, frame);
      if (door) base = mix(base, vec3(0.09, 0.05, 0.03), pane);
      else {
        vec3 dark = vec3(0.016, 0.019, 0.022), curtain = vec3(0.30, 0.29, 0.26);
        dark = mix(dark, curtain, 0.55 * smoothstep(half_ * 0.45, half_, ax) * step(0.4, dice(fl, bay + 9.0)));
        dark *= 1.0 - 0.5 * smoothstep(hi - 0.35, hi, h); // the lintel shades the top
        base = mix(base, dark, pane);
        gloss = pane;
        float at = dice(bay + 31.0, fl); // lamps are on inside, which shows when it gets dark
        lamp = vec3(0.075, 0.041, 0.014) * step(at, 0.38) * (0.5 + at * 1.6) * pane;
      }
      ao *= 1.0 - 0.22 * band(h, lo - 0.22, lo - 0.09, w.y) * band(ax, -1.0, half_ + 0.09, w.x) * has * near;
    }
    float under = top - y;
    ao *= mix(0.62, 1.0, smoothstep(0.0, 1.0, under)) * mix(0.66, 1.0, smoothstep(-0.2, 1.4, y));
  } else if (k < 3.5) {
    float u = vWall.x, d = vWall.y, moss = texture(uDetail, world.xz * 0.045).b;
    if (k < 2.5) {
      float p = d / 0.34, row = floor(p), f = fract(p), c = u / 0.25 + 0.5 * mod(row, 2.0), fine = 1.0 - smoothstep(0.05, 0.2, w.y);
      float tone = 0.80 + 0.40 * dice(row, floor(c)), curve = 0.86 + 0.28 * sin(fract(c) * 3.14159);
      base *= mix(1.0, tone * curve * mix(0.60, 1.08, smoothstep(0.0, 0.25, f)), fine);
      n = normalize(n + vec3(0.0, 0.0, 0.0) + (fine * 0.18) * vec3(sin(fract(c) * 6.283), 0.0, cos(fract(c) * 6.283)) * 0.5);
    } else {
      float seam = abs(fract(u / 0.62) - 0.5) * 0.62;
      base *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.03 + w.x, 0.31 - seam)) * (1.0 - smoothstep(0.05, 0.3, w.x));
      gloss = 0.12;
    }
    base *= mix(0.78, 1.16, moss);
    base = mix(base, vec3(0.055, 0.065, 0.03), 0.35 * smoothstep(0.58, 0.8, moss) * step(k, 2.5));
    // solar panels on some roofs that face the sun
    if (fract(seed * 23.1) < 0.2 && n.z > 0.18 && vWall.w > 3.4) {
      vec2 q = vec2(abs(u), d) / vec2(min(vWall.z * 0.3, 4.2), 1.0);
      float on = step(q.x, 1.0) * step(0.8, d) * step(d, vWall.w - 1.1);
      vec2 g = abs(fract(vec2(u / 1.05, d / 1.7)) - 0.5);
      base = mix(base, mix(vec3(0.012, 0.018, 0.04), vec3(0.20), step(0.475, max(g.x, g.y)) * near), on);
      gloss = mix(gloss, 0.8, on);
    }
  } else if (k < 4.5) base = mix(base, vec3(0.26, 0.255, 0.24), 0.55) * (0.90 + 0.20 * texture(uDetail, world.xz * 0.05).b) * (0.80 + 0.40 * mix(0.5, texture(uDetail, world.xz * 2.1).g, 1.0 - smoothstep(0.06, 0.4, w.y))); // gravel
  else if (k < 5.5) { float f = fract(vWall.x / 0.14); base *= (0.8 + 0.35 * dice(floor(vWall.x / 0.14), 1.0)) * (1.0 - 0.6 * smoothstep(0.88, 1.0, f) * (1.0 - smoothstep(0.03, 0.1, w.x))); }
  else base *= 0.75 + 0.5 * noise.b;

  if (uSnow.y > 0.0 && vN.y > 0.3 && k > 1.5) {
    // a white cover on the roof, thinner towards the ridge and gone in places where it slid off
    float white = snowOn(world, vec3(0.0, 1.0, 0.0)) * smoothstep(0.18, 0.34, noise.b + 0.30 * smoothstep(0.86, 0.6, vN.y) * (noise.g - 0.2)) * smoothstep(0.30, 0.55, vN.y);
    base = mix(base, SNOW * (0.94 + 0.1 * noise.g), white);
    n = normalize(mix(n, normalize(vN), white));
    gloss *= 1.0 - white;
  }
  float sun = sunAt(world) * sunShadow(vRel, n), nl = max(dot(n, uSunDir), 0.0);
  vec3 light = uSunLight * nl * sun + uAmbient * (0.72 + 0.38 * n.y) * ao + uSunLight * uSunDir.y * vec3(0.075, 0.08, 0.05) * (0.6 - 0.5 * n.y) * ao;
  vec3 c = base * light;
  if (gloss > 0.01) {
    vec3 r = reflect(v, n);
    float f = 0.05 + 0.95 * pow(1.0 - max(dot(-v, n), 0.0), 5.0);
    c += (skyRadiance(normalize(vec3(r.x, max(r.y, 0.02), r.z))) * f * mix(1.0, 0.45, step(r.y, 0.0)) + uSunLight * pow(max(dot(r, uSunDir), 0.0), 600.0) * 6.0 * sun) * gloss;
  }
  fragColor = vec4(finish((c + lamp) * vExt + vIns), 1.0);
}
`;

export const houseMaterial = () => sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide });
