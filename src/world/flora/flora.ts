/**
 * Draws trees. Close by they are full models. Further out each tree is a picture of that model,
 * taken at start-up from 64 directions together with its surface directions, so it keeps its shape
 * from every side and is lit by the sun like a solid thing. That makes whole forests affordable.
 */
import * as THREE from 'three';
import { CUTOUT, sharedMaterial } from '../../render/shared';
import { leafTexture, noLeaf } from './leafpics';
import type { Species } from './leaves';
import { treeModel, type TreeModel } from './models';

/** Views around the tree and from the horizon to straight above. */
export const VIEWS_AZ = 8, VIEWS_EL = 8;

export const FOLIAGE = /* glsl */ `
/** Light on leaves. n: outwards, v: from the camera, ao: openness, sun: share of sunlight. */
vec3 foliage(vec3 albedo, vec3 n, vec3 v, float ao, float sun) {
  float nl = dot(n, uSunDir), wrap = clamp((nl + 0.32) / 1.32, 0.0, 1.0);
  wrap *= mix(0.72, 1.0, wrap);
  float along = max(dot(v, uSunDir), 0.0);
  // leaves glow where the sun stands behind them, and the light that comes through is yellower
  float through = (0.10 + 0.55 * along * along * along) * clamp(0.75 - 0.6 * nl, 0.0, 1.0);
  vec3 direct = uSunLight * sun * mix(0.30, 1.0, ao) * (albedo * wrap * 1.12 + albedo * vec3(1.35, 1.3, 0.45) * through);
  vec3 round = uAmbient * (0.62 + 0.38 * n.y) * (0.22 + 0.78 * ao) + uSunLight * uSunDir.y * vec3(0.030, 0.036, 0.018) * ao * (1.0 - 0.5 * n.y);
  return direct + albedo * round;
}
/** Leaves over the year. change: colour of the autumn, and whether this kind loses its leaves. */
vec3 leafTone(vec3 c, vec4 change) {
  if (change.a <= 0.0 || uFall.x + uFall.y <= 0.0) return c;
  float l = dot(c, vec3(0.25, 0.65, 0.10));
  c = mix(c, change.rgb * (0.35 * l + 0.65 * l * l / (l + 0.05) + 0.018), uFall.x * change.a);
  return mix(c, l * vec3(1.62, 1.43, 1.27), uFall.y * change.a);
}
/** Snow on the branches: on what faces up and is open to the sky. */
vec3 laden(vec3 c, vec3 n, float ao, float snow, float grain) {
  return snow <= 0.0 ? c : mix(c, SNOW * 0.96, snow * smoothstep(0.20, 0.72, n.y * (0.45 + 0.65 * ao) + 0.75 * (grain - 0.5)));
}
`;

const AUTUMN = /* glsl */ `
const vec3 GOLD[4] = vec3[4](vec3(2.65, 1.68, 0.17), vec3(2.6, 1.05, 0.12), vec3(2.2, 0.62, 0.10), vec3(2.5, 1.9, 0.3));
/** Larches turn yellow all at once; beech and maple go from yellow to rust, each in its own time. */
vec4 autumnOf(float falls, float rnd) {
  if (falls <= 0.0) return vec4(0.0);
  if (falls < 0.7) return vec4(mix(GOLD[0], GOLD[3], 0.35 * fract(rnd * 5.7)), 1.0);
  float k = fract(rnd * 11.3) * 2.999;
  int i = int(k);
  return vec4(mix(GOLD[i == 0 ? 3 : i - 1], GOLD[i], fract(k)), 0.82 + 0.18 * fract(rnd * 3.1));
}
`;

/**
 * How much of a tree this far away is still the full model; the picture shows the rest. Both ask
 * the distance of this very moment, so they always add up to one tree.
 * at: reach of the models, how far the viewer may have moved since they were chosen, width of the change
 */
const SHARE = /* glsl */ `
uniform vec3 uNear;
float modelShare(float dist, float rnd) { float end = uNear.x * (0.85 + 0.3 * rnd) - uNear.y; return 1.0 - smoothstep(end - uNear.z, end, dist); }
`;
/** How far the top of a tree leans over in the wind. Small trees swing faster, and gusts run through the woods. */
const SWAY = /* glsl */ `
uniform vec2 uSway;
vec2 lean(vec2 at, float H, float ph) {
  float gust = 0.5 + 0.5 * sin(uTime * 0.55 - dot(at, vec2(0.028, 0.021)) + 1.7 * sin(uTime * 0.13));
  return uSway * H * 0.010 * (1.0 + 0.6 * sin(uTime * 5.5 / sqrt(H + 1.0) + ph)) * (0.55 + 0.9 * gust);
}
`;
/** Noise for dissolving one shape into another, the same for both. Between leaves a regular pattern would show. */
const NOISE = /* glsl */ `
float grainAt(vec2 px) { vec3 q = fract(px.xyx * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
`;

const NEAR_VERT = AUTUMN + SHARE + SWAY + /* glsl */ `
in vec3 position;
in vec3 normal;
in vec2 uv;
in vec3 look;
in vec4 iPos;  // root, height
in vec4 iTint; // colour (square root), random
in vec4 iMore; // width, closeness of the stand, species, how far it has come into view
uniform mat4 modelViewMatrix;
uniform float uFalls;
out vec4 vChange;
out float vSnow;
out vec2 vUv;
out vec3 vN;
out vec3 vRel;
out vec3 vLook;
out vec3 vTint;
out vec3 vExt;
out vec3 vIns;
out float vSun;
out float vRad;
flat out float vShown;
void main() {
  vec3 root = (modelViewMatrix * vec4(iPos.xyz, 1.0)).xyz * mat3(viewMatrix);
  vShown = min(modelShare(length(root), iTint.a), iMore.w);
  float yaw = iTint.a * 6.2831853, c = cos(yaw), s = sin(yaw), H = iPos.w, W = H * iMore.x * 2.0;
  vec3 p = position * vec3(W, H, W);
  p = vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c);
  vN = vec3(normal.x * c + normal.z * s, normal.y, -normal.x * s + normal.z * c);
  float ph = iTint.a * 37.0;
  p.xz += lean(root.xz + uCam.xz, H, ph) * position.y * position.y + look.z * H * 0.0035 * length(uSway) * vec2(sin(uTime * 3.7 + ph + position.x * 40.0), cos(uTime * 3.1 + ph + position.z * 40.0));
  vec3 rel = root + p, world = rel + uCam;
  // In the shadow map a tree is a flat picture that stands across the light. Ask for shadows from
  // before it: those of others count, its own shade is in the colours of the leaves.
  vRad = W * 0.08 + 0.3 - dot(p - vec3(0.0, H * 0.5, 0.0), uSunDir);
  vUv = uv;
  vLook = vec3(look.x * mix(1.0, mix(0.35, 1.0, smoothstep(0.15, 0.75, position.y)), iMore.y), look.y, 0.0);
  vTint = iTint.rgb * iTint.rgb * 4.0;
  vSun = sunAt(world);
  vChange = autumnOf(uFalls, iTint.a);
  vSnow = snowOn(root + uCam, vec3(0.0, 1.0, 0.0)) * (0.45 + 0.55 * fract(iTint.a * 7.7)) * (uFalls > 0.0 ? 0.55 : 1.0);
  gl_Position = project(rel);
  vRel = rel;
  aerial(rel, vExt, vIns);
  if (vShown <= 0.0 || (vExt.g < 0.03 && uFog.z > 0.0)) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
`;
const NEAR_FRAG = /* glsl */ `
in vec2 vUv;
in vec3 vN;
in vec3 vRel;
in vec3 vLook;
in vec3 vTint;
in vec3 vExt;
in vec3 vIns;
in float vSun;
in float vRad;
in vec4 vChange;
in float vSnow;
flat in float vShown;
uniform sampler2D uLeaf;
uniform vec3 uBark;
out vec4 fragColor;
${FOLIAGE}${NOISE}
void main() {
  // what needs the neighbours comes first, then goes whatever the picture of the tree shows already
  vec4 t = texture(uLeaf, vUv);
  float soft = max(fwidth(t.a), 1e-3);
  vec2 ux = dFdx(vUv), uy = dFdy(vUv);
  vec3 face = cross(dFdx(vRel), dFdy(vRel));
  if (vShown < 1.0 && grainAt(gl_FragCoord.xy) >= vShown) discard;
  float a = 1.0;
  if (vLook.y < 0.5) { a = clamp((t.a - 0.5) / soft + 0.5, 0.0, 1.0); if (a < 0.03) discard; }
  else if (vLook.y > 1.5 && uFall.y * vChange.a > 0.5) discard; // no leaves, no shade inside the crown
  vec3 v = normalize(vRel), n = normalize(vN), world = vRel + uCam, c;
  float sun = vSun * sunShadow(vRel + uSunDir * max(vRad, 0.3), n);
  float grain = vSnow > 0.0 ? texture(uDetail, vec2(world.x + world.z, world.y) * 0.37).g : 0.5;
  if (vLook.y > 1.5) {
    // deeper leaves in the shade of the outer ones, ragged where the shape turns away
    t = textureGrad(uLeaf, fract(vUv), ux, uy);
    float leaf = smoothstep(0.3, 0.6, t.a);
    if (leaf < 0.5 && abs(dot(normalize(face), v)) < 0.5) discard;
    c = foliage(laden(leafTone(t.rgb * mix(0.30, 0.68, leaf) * vTint, vChange), n, vLook.x, vSnow * 0.6 * leaf, grain), n, v, vLook.x * mix(0.45, 0.8, leaf), sun * mix(0.35, 0.8, leaf));
  }
  else if (vLook.y > 0.5) {
    vec4 d = texture(uDetail, vec2(vUv.x * 0.6, vUv.y * 0.35));
    c = laden(uBark * (0.55 + 0.9 * d.g), n, 1.0, vSnow, grain) * (uSunLight * max(dot(n, uSunDir), 0.0) * sun + uAmbient * 0.75) * mix(0.35, 1.0, vLook.x);
  } else {
    c = foliage(laden(leafTone(t.rgb * vTint, vChange), n, vLook.x, vSnow, grain), n, v, vLook.x, sun);
  }
  fragColor = vec4(finish(c * vExt + vIns), a);
}
`;

const BAKE_VERT = /* glsl */ `
in vec3 position;
in vec3 normal;
in vec2 uv;
in vec3 look;
uniform mat4 modelViewMatrix;
out vec2 vUv;
out vec3 vN;
out vec3 vLook;
void main() {
  vUv = uv; vN = normal; vLook = look;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const BAKE_FRAG = /* glsl */ `
in vec2 vUv;
in vec3 vN;
in vec3 vLook;
uniform sampler2D uLeaf;
uniform vec3 uBark;
uniform float uPass;
uniform float uBare;
out vec4 fragColor;
void main() {
  vec4 t = texture(uLeaf, vUv);
  vec3 c = t.rgb;
  if (uBare > 0.5 && vLook.y > 1.5) discard; // the dark inside of a leafy crown
  if (vLook.y > 1.5) c = t.rgb * mix(0.36, 0.62, smoothstep(0.3, 0.6, t.a));
  else if (vLook.y > 0.5) c = uBark;
  else if (t.a < 0.5) discard;
  fragColor = uPass < 0.5 ? vec4(sqrt(c), 1.0) : vec4(normalize(vN) * 0.5 + 0.5, vLook.y > 1.5 ? vLook.x * 0.7 : vLook.x);
}
`;
/** Halves the picture and fills the empty part with leaf colour, so edges stay clean. */
const SHRINK_VERT = /* glsl */ `
in vec3 position;
out vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const SHRINK_FRAG = /* glsl */ `
in vec2 vUv;
uniform sampler2D uSrc;
uniform sampler2D uCover;
uniform float uPass;
out vec4 fragColor;
void main() {
  vec2 px = 1.0 / vec2(textureSize(uSrc, 0));
  vec4 sum = vec4(0.0);
  float w = 0.0;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    vec2 q = vUv + (vec2(float(i), float(j)) - 0.5) * px;
    float k = texture(uCover, q).a;
    sum += texture(uSrc, q) * k; w += k;
  }
  // look further out for a colour where nothing was drawn
  vec4 far = vec4(0.0);
  float fw = 0.0;
  if (w < 0.5) for (int j = -3; j <= 3; j++) for (int i = -3; i <= 3; i++) {
    vec2 q = vUv + vec2(float(i), float(j)) * px * 2.0;
    float k = texture(uCover, q).a;
    far += texture(uSrc, q) * k; fw += k;
  }
  vec4 c = w > 0.0 ? sum / w : fw > 0.0 ? far / fw : (uPass < 0.5 ? vec4(0.22, 0.27, 0.17, 0.0) : vec4(0.5, 0.8, 0.5, 0.7));
  fragColor = uPass < 0.5 ? vec4(c.rgb, w * 0.25) : c;
}
`;

/** Part of the way from one picture to the next in which both are mixed, on either side of the middle. */
const MIX = '0.12';
const FAR_VERT = AUTUMN + SHARE + SWAY + /* glsl */ `
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 iPos;
layout(location = 2) in vec4 iTint;
layout(location = 3) in vec4 iMore;
uniform vec4 uBase; // corner of the map tile relative to the camera, and how far its trees have come into view
uniform float uRadius[8];
uniform float uTop[64]; // how wide the upper edge of a picture has to be, by kind and angle from above
uniform vec2 uReach;  // full density up to x, nothing beyond y
uniform float uFalls[8];
flat out vec4 vChange;
flat out float vSnow;
out vec3 vUv;
flat out vec2 vNext; // to the picture next to it
flat out vec4 vPart; // shares of the next column and row, share of the model, share of the whole tree
flat out vec3 vTint;
out vec3 vExt;
out vec3 vIns;
out vec3 vRel;
flat out vec3 vTurn; // cos, sin of the turn from picture to world; closeness of the stand
flat out float vSun;
out float vUp;
out float vRad;
out vec2 vLeaf;
void main() {
  vec3 root = iPos.xyz + uBase.xyz;
  float H = iPos.w, rnd = iTint.a;
  int sp = int(iMore.z * 255.0 + 0.5);
  float rad = uRadius[sp] * H * iMore.x * 2.0;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  float model = modelShare(length(root), rnd);
  if (model >= 1.0) return;
  float flatD = length(root.xz), keep = 1.0 - smoothstep(uReach.x, uReach.y, flatD);
  float show = smoothstep(0.0, 0.16, keep - fract(rnd * 7.13));
  if (show <= 0.0) return;
  H *= show; rad *= show;
  vec3 centre = root + vec3(0.0, H * 0.5, 0.0);
  float d = length(centre);
  vec3 to = -centre / d;
  const float ROWS = ${(VIEWS_EL - 1).toFixed(1)}, COLS = ${VIEWS_AZ.toFixed(1)};
  // Each tree changes pictures at angles of its own, and melts from one into the next.
  float el = asin(clamp(to.y, 0.0, 1.0)), r = el / (PI * 0.5) * ROWS + 0.2 + 0.6 * fract(rnd * 17.3);
  vec2 row = clamp(floor(vec2(r - ${MIX}, r + ${MIX})), 0.0, ROWS);
  float az = atan(to.x, to.z + 1e-5), c = (az / 6.2831853 - rnd + 2.0) * COLS + 0.5;
  vec2 col = floor(vec2(c - ${MIX}, c + ${MIX}));
  float eff = az - (col.x / COLS - 2.0) * 6.2831853;
  vec2 cell = vec2(mod(col.x, COLS), row.x), size = vec2(COLS, ROWS + 1.0);
  vNext = (vec2(mod(col.y, COLS), row.y) - cell) / size;
  vPart = vec4(col.y > col.x ? clamp((c - col.y) / ${MIX} * 0.5 + 0.5, 0.0, 1.0) : 0.0, row.y > row.x ? clamp((r - row.y) / ${MIX} * 0.5 + 0.5, 0.0, 1.0) : 0.0, model, uBase.w);
  // firs are slim at the top, and nothing is gained by looking at the empty air beside them
  vec2 q = vec2(corner.x * (corner.y > 0.0 ? max(uTop[sp * 8 + int(row.x)], uTop[sp * 8 + int(row.y)]) : 1.0), corner.y);
  vUv = vec3((cell + 0.5 + q * 0.49) / size, float(sp));
  vec3 right = normalize(vec3(to.z + 1e-5, 0.0, -to.x)), up = cross(to, right);
  float hx = rad * 1.05, hy = (H * 0.5 * cos(el) + rad * sin(el)) * 1.05;
  vec3 rel = centre + right * q.x * hx + up * q.y * hy;
  vLeaf = q * vec2(hx, hy) / 7.0 + rnd * 9.0;
  vTint = iTint.rgb * iTint.rgb * 4.0;
  vTurn = vec3(cos(eff), sin(eff), iMore.y);
  vUp = clamp(0.5 + (up.y * corner.y * hy) / H, 0.0, 1.0);
  if (d < 400.0) rel.xz += lean(root.xz + uCam.xz, H, rnd * 37.0) * vUp * vUp * smoothstep(400.0, 200.0, d);
  vec3 world = centre + uCam;
  float shade = terrainShade(world.xz);
  vSun = shade * cloudShade(world) * fogShade(world.y);
  vChange = uFall.x + uFall.y > 0.0 ? autumnOf(uFalls[sp], rnd) : vec4(0.0);
  vSnow = uSnow.y > 0.0 ? snowOn(root + uCam, vec3(0.0, 1.0, 0.0)) * (0.45 + 0.55 * fract(rnd * 7.7)) * (uFalls[sp] > 0.0 ? 0.55 : 1.0) : 0.0;
  vRel = rel;
  vRad = rad * 0.5 + 0.3 - dot(rel - centre, uSunDir);
  vec3 near = rel * (1.0 - min(0.5, rad * 0.8 / d));
  gl_Position = project(rel);
  vec4 front = project(near); // in front of the slope it stands on
  gl_Position.z = front.z / front.w * gl_Position.w;
  aerialThrough(rel, 0.5 * uSunSeen + 0.5 * shade, vExt, vIns);
  if (vExt.g < 0.05 && uFog.z > 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // deep in the fog
}
`;
const FAR_FRAG = /* glsl */ `
precision highp sampler2DArray;
in vec3 vUv;
flat in vec2 vNext;
flat in vec4 vPart;
flat in vec3 vTint;
in vec3 vExt;
in vec3 vIns;
in vec3 vRel;
flat in vec3 vTurn;
flat in float vSun;
in float vUp;
in float vRad;
flat in vec4 vChange;
flat in float vSnow;
in vec2 vLeaf;
uniform sampler2DArray uAlb;
uniform sampler2DArray uNor;
out vec4 fragColor;
${FOLIAGE}${NOISE}
void main() {
  vec3 uv = vUv;
  bool side = false;
  if (vPart.x > 0.0 || vPart.y > 0.0) {
    // which of the two pictures: the same for four neighbours, whose differences set the sharpness
    float pick = grainAt(floor(gl_FragCoord.xy * 0.5) + 17.0);
    side = pick < vPart.x;
    uv.xy += vNext * vec2(side, fract(pick * 7.0) < vPart.y);
  }
  vec4 t = texture(uAlb, uv);
  vec2 g = fwidth(vUv.xy) * vec2(textureSize(uAlb, 0).xy);
  float px = max(g.x, g.y), lod = clamp(log2(px), 0.0, 4.0), cut = mix(0.46, 0.24, lod * 0.25), leaf = 0.0;
  // a picture seen larger than it was taken gets back the leaves it is too coarse to show
  if (px < 0.6) {
    leaf = (texture(uDetail, vLeaf).r - 0.5) * smoothstep(0.6, 0.3, px);
    t.a = clamp(t.a + leaf * 0.7 * (1.0 - abs(t.a * 2.0 - 1.0)), 0.0, 1.0);
    t.rgb *= 1.0 + leaf * 0.55;
  }
  float a = clamp((t.a - cut) / max(fwidth(t.a), 2e-3) + 0.5, 0.0, 1.0);
  if (a < 0.04) discard;
  if (vPart.z > 0.0 || vPart.w < 1.0) { float r = grainAt(gl_FragCoord.xy); if (r < vPart.z || r >= vPart.w) discard; }
  vec4 m = texture(uNor, uv);
  vec3 n = normalize(m.xyz * 2.0 - 1.0);
  vec2 turn = side ? vec2(vTurn.x + vTurn.y, vTurn.y - vTurn.x) * 0.70710678 : vTurn.xy; // an eighth of a circle on
  n = vec3(n.x * turn.x + n.z * turn.y, n.y, -n.x * turn.y + n.z * turn.x);
  float ao = m.a * mix(1.0, mix(0.30, 1.0, smoothstep(0.15, 0.8, vUp)), vTurn.z);
  float sun = vSun * sunShadow(vRel + uSunDir * max(vRad, 0.3), n); // from before its own outline, see above
  float grain = vSnow > 0.0 ? texture(uDetail, uv.xy * vec2(7.0, 9.0)).g : 0.5;
  vec3 c = foliage(laden(leafTone(t.rgb * t.rgb * vTint, vChange), n, m.a, vSnow, grain), n, normalize(vRel), ao, sun);
  fragColor = vec4(finish(c * vExt + vIns), a);
}
`;

/** Width of the upper edge of a picture that still holds the whole tree, compared to the lower edge; for each angle from above. */
export function slimness(m: TreeModel): number[] {
  const p = m.geometry.attributes.position.array, out: number[] = [];
  for (let j = 0; j < VIEWS_EL; j++) {
    const e = (j / (VIEWS_EL - 1)) * Math.PI * 0.5, c = Math.cos(e), s = Math.sin(e), hx = m.radius * 1.05, hy = (0.5 * c + m.radius * s) * 1.05;
    let top = 0.05;
    for (let i = 0; i < VIEWS_AZ; i++) {
      const a = (i / VIEWS_AZ) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
      for (let k = 0; k < p.length; k += 3) {
        const x = Math.abs(p[k] * ca - p[k + 2] * sa) / hx, up = ((p[k + 1] - 0.5) * c - (p[k] * sa + p[k + 2] * ca) * s) / hy * 0.5 + 0.5;
        if (x > 1 - up) top = Math.max(top, (x - 1 + up) / up);
      }
    }
    out.push(Math.min(1, top));
  }
  return out;
}

const BARK: Partial<Record<Species, [number, number, number]>> = { spruce: [0.085, 0.062, 0.048], larch: [0.11, 0.082, 0.064], pine: [0.16, 0.085, 0.05], beech: [0.15, 0.14, 0.12], maple: [0.12, 0.10, 0.08], tropic: [0.14, 0.12, 0.10], palm: [0.17, 0.14, 0.11], shrub: [0.09, 0.07, 0.05] };

/** Which trees change with the year: larches 0.5, broad leaves 1. */
const FALLS: Partial<Record<Species, number>> = { larch: 0.5, beech: 1, maple: 1 };

export class Flora {
  readonly models: TreeModel[] = [];
  readonly nearMaterials: THREE.RawShaderMaterial[] = [];
  readonly farMaterial: THREE.RawShaderMaterial;
  /** Where models turn into pictures, see SHARE. */
  readonly near = { value: new THREE.Vector3(0, 0, 1) };
  readonly corner: THREE.BufferAttribute;
  readonly index: THREE.BufferAttribute;
  readonly radii = new Float32Array(8);
  private readonly tops = new Float32Array(64).fill(1);
  readonly albedo: THREE.WebGLArrayRenderTarget;
  readonly normals: THREE.WebGLArrayRenderTarget;
  /** Foliage in summer and in winter, as far as it is painted. */
  private readonly leaves: (THREE.Texture | null)[][] = [];
  private readonly none = noLeaf();
  /** Species whose pictures have to be taken, and how many still wait for their foliage. */
  private readonly todo: number[] = [];
  private waiting = 0;
  private gone = false;

  /** @param frame pixels per picture of a tree */
  constructor(renderer: THREE.WebGLRenderer, readonly species: Species[], frame: number, detail: number, multisampled: boolean) {
    const w = VIEWS_AZ * frame, h = VIEWS_EL * frame;
    const opt = { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter } as const;
    this.albedo = new THREE.WebGLArrayRenderTarget(w, h, species.length, opt);
    this.normals = new THREE.WebGLArrayRenderTarget(w, h, species.length, opt);
    species.forEach((sp, i) => {
      const m = treeModel(sp, detail), bark = new THREE.Vector3(...(BARK[sp] ?? [0.1, 0.08, 0.06]));
      this.models.push(m);
      this.leaves.push([null, null]);
      this.radii[i] = m.radius;
      this.tops.set(slimness(m), i * 8);
      this.nearMaterials.push(sharedMaterial({
        vertexShader: NEAR_VERT, fragmentShader: NEAR_FRAG, side: THREE.DoubleSide, alphaToCoverage: multisampled, ...CUTOUT, defines: { LEAFY: 1 },
        uniforms: { uLeaf: { value: this.none }, uBark: { value: bark }, uSway: swayUniform, uFalls: { value: FALLS[sp] ?? 0 }, uNear: this.near },
      }));
      this.want(i);
    });
    // nothing yet, so that no tree shows before its picture is taken
    for (const rt of [this.albedo, this.normals]) species.forEach((_, i) => { const old = renderer.getRenderTarget(), c = renderer.getClearColor(new THREE.Color()), a = renderer.getClearAlpha(); renderer.setRenderTarget(rt, i); renderer.setClearColor(0, 0); renderer.clear(); renderer.setClearColor(c, a); renderer.setRenderTarget(old); });
    this.farMaterial = sharedMaterial({
      vertexShader: FAR_VERT, fragmentShader: FAR_FRAG, side: THREE.DoubleSide, alphaToCoverage: multisampled, ...CUTOUT, defines: { LEAFY: 1 },
      uniforms: { uAlb: { value: this.albedo.texture }, uNor: { value: this.normals.texture }, uRadius: { value: this.radii }, uTop: { value: this.tops }, uNear: this.near, uReach: { value: new THREE.Vector2(1500, 2000) }, uBase: { value: new THREE.Vector4() }, uSway: swayUniform, uFalls: { value: Array.from({ length: 8 }, (_, i) => FALLS[species[i]] ?? 0) } },
    });
    this.corner = new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2);
    this.index = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 2, 1, 3]), 1);
  }

  private isBare = false;
  /** Trees that lose their leaves get other branches and new pictures. */
  setBare(bare: boolean) {
    if (bare === this.isBare) return;
    this.isBare = bare;
    this.species.forEach((sp, i) => { if (FALLS[sp]) this.want(i); });
  }

  private want(i: number) {
    const sp = this.species[i], bare = this.isBare && !!FALLS[sp], ready = () => { if (!this.todo.includes(i)) this.todo.push(i); };
    if (this.leaves[i][+bare]) { ready(); return; }
    this.waiting++;
    void leafTexture(sp, bare).then((t) => {
      this.waiting--;
      if (this.gone || this.leaves[i][+bare]) { t.dispose(); return; }
      this.leaves[i][+bare] = t;
      if (bare === (this.isBare && !!FALLS[sp])) ready();
    });
  }

  /** The pictures are gone from the graphics card. */
  renew() {
    this.species.forEach((_, i) => this.want(i));
  }

  /** Species still without a picture. */
  get pending() {
    return this.waiting + this.todo.length;
  }

  /** Takes the pictures of one species. False if there was nothing to do. */
  update(r: THREE.WebGLRenderer) {
    const i = this.todo.shift();
    if (i === undefined) return false;
    const bare = this.isBare && !!FALLS[this.species[i]], leaf = this.leaves[i][+bare]!, u = this.nearMaterials[i].uniforms;
    u.uLeaf.value = leaf;
    this.bake(r, i, this.models[i], leaf, u.uBark.value as THREE.Vector3, this.albedo.width, this.albedo.height, bare);
    return true;
  }

  /** Photograph the model from all sides. */
  private bake(r: THREE.WebGLRenderer, layer: number, m: TreeModel, leaf: THREE.Texture, bark: THREE.Vector3, w: number, h: number, bare = false) {
    const big = () => new THREE.WebGLRenderTarget(w * 2, h * 2, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, depthBuffer: true });
    const rts = [big(), big()], scene = new THREE.Scene();
    const mat = sharedMaterial({ vertexShader: BAKE_VERT, fragmentShader: BAKE_FRAG, side: THREE.DoubleSide, uniforms: { uLeaf: { value: leaf }, uBark: { value: bark }, uPass: { value: 0 }, uBare: { value: bare ? 1 : 0 } } });
    const mesh = new THREE.Mesh(m.geometry, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10);
    const old = r.getRenderTarget(), auto = r.autoClear, clear = r.getClearColor(new THREE.Color()), alpha = r.getClearAlpha();
    r.autoClear = false;
    r.setClearColor(0x000000, 0);
    const fw = (w * 2) / VIEWS_AZ, fh = (h * 2) / VIEWS_EL;
    for (let pass = 0; pass < 2; pass++) {
      mat.uniforms.uPass.value = pass;
      const t = rts[pass];
      t.viewport.set(0, 0, w * 2, h * 2); t.scissorTest = false;
      r.setRenderTarget(t);
      r.clear(true, true, false);
      for (let j = 0; j < VIEWS_EL; j++) for (let i = 0; i < VIEWS_AZ; i++) {
        const e = (j / (VIEWS_EL - 1)) * Math.PI * 0.5, a = (i / VIEWS_AZ) * Math.PI * 2;
        const hx = m.radius * 1.05 / 0.98, hy = (0.5 * Math.cos(e) + m.radius * Math.sin(e)) * 1.05 / 0.98;
        cam.left = -hx; cam.right = hx; cam.top = hy; cam.bottom = -hy;
        const ex = Math.min(e, Math.PI * 0.5 - 1e-3);
        cam.position.set(Math.cos(ex) * Math.sin(a) * 4, 0.5 + Math.sin(ex) * 4, Math.cos(ex) * Math.cos(a) * 4);
        cam.up.set(0, 1, 0);
        cam.lookAt(0, 0.5, 0);
        cam.updateProjectionMatrix();
        cam.updateMatrixWorld();
        t.viewport.set(i * fw, j * fh, fw, fh);
        t.scissor.set(i * fw, j * fh, fw, fh); t.scissorTest = true;
        r.setRenderTarget(t);
        r.render(scene, cam);
      }
    }
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const shrink = sharedMaterial({ vertexShader: SHRINK_VERT, fragmentShader: SHRINK_FRAG, depthTest: false, depthWrite: false, uniforms: { uSrc: { value: null }, uCover: { value: rts[0].texture }, uPass: { value: 0 } } });
    const full = new THREE.Mesh(tri, shrink), fs = new THREE.Scene();
    full.frustumCulled = false;
    fs.add(full);
    [this.albedo, this.normals].forEach((dst, pass) => {
      shrink.uniforms.uSrc.value = rts[pass].texture;
      shrink.uniforms.uPass.value = pass;
      r.setRenderTarget(dst, layer);
      r.render(fs, cam);
    });
    r.setRenderTarget(old);
    r.autoClear = auto;
    r.setClearColor(clear, alpha);
    for (const t of rts) t.dispose();
    mat.dispose(); shrink.dispose(); tri.dispose();
  }

  dispose() {
    for (const m of this.models) m.geometry.dispose();
    for (const m of this.nearMaterials) m.dispose();
    this.gone = true;
    for (const t of [this.none, ...this.leaves.flat()]) t?.dispose();
    this.farMaterial.dispose();
    this.albedo.dispose();
    this.normals.dispose();
  }
}

const swayUniform = { value: new THREE.Vector2(1, 0) };
/** Lets the trees feel the wind at their height, m/s. */
export function sway(dt: number, x: number, z: number) {
  const v = swayUniform.value, w = Math.hypot(x, z), k = (0.36 / (1 + 0.045 * w)) * (1 - Math.exp(-0.5 * dt)), old = Math.exp(-0.5 * dt);
  v.set(v.x * old + x * k, v.y * old + z * k);
}
