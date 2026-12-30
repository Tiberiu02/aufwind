/** Material for solid things near the camera: vertex colours, sun, sky light and a little gloss. */
import * as THREE from 'three';
import { sharedMaterial } from './shared';

const VERT = /* glsl */ `
in vec3 position;
in vec3 normal;
in vec4 color;
#ifdef INSTANCED
in mat4 instanceMatrix;
in vec4 aTint;
#endif
#ifdef GEAR
in vec4 detail;
uniform vec2 uFold; // how far it is done, and the angle, rad
out vec4 vDetail;
out vec3 vLocal;
#endif
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
out vec3 vN;
out vec3 vRel;
out vec4 vColor;
out vec3 vExt;
out vec3 vIns;
void main() {
  vec4 p = vec4(position, 1.0);
#ifdef GEAR
  vDetail = detail;
  vLocal = position;
#endif
  vec3 n = normal;
#ifdef GEAR
  float ahead = 0.20 - position.z;
  if (detail.z > 4.5 && uFold.x > 0.0 && ahead > 0.0) {
    // the pilot stands: the seat and the empty leg cover hang down behind the legs
    float a = uFold.x * uFold.y * smoothstep(0.0, 0.25, ahead), ca = cos(a), sa = sin(a);
    vec2 q = vec2((position.y + 0.47) * mix(1.0, 0.65, uFold.x), -ahead * mix(1.0, detail.z > 5.5 ? 0.85 : 0.46, uFold.x));
    p.yz = vec2(-0.47, 0.20 + 0.05 * uFold.x) + vec2(q.x * ca + q.y * sa, q.y * ca - q.x * sa);
    n.yz = vec2(n.y * ca + n.z * sa, n.z * ca - n.y * sa);
  }
#endif
  vColor = color;
#ifdef INSTANCED
  p = instanceMatrix * p;
  mat3 im = mat3(instanceMatrix);
  n = im * (n / vec3(dot(im[0], im[0]), dot(im[1], im[1]), dot(im[2], im[2]))); // stay perpendicular under uneven scale
  vColor.rgb = mix(vColor.rgb, vColor.rgb * aTint.rgb, aTint.a);
#endif
  vN = mat3(modelMatrix) * n;
  // modelViewMatrix is computed in double precision on the CPU; going through it avoids jitter far from the origin.
  vec3 rel = (modelViewMatrix * p).xyz * mat3(viewMatrix);
  vRel = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const FRAG = /* glsl */ `
in vec3 vN;
in vec3 vRel;
in vec4 vColor;
in vec3 vExt;
in vec3 vIns;
uniform float uLit;
uniform float uClip; // in the cockpit nothing closer than this is drawn
uniform vec3 uGlow; // light that comes through the wing when it stands before the sun
#ifdef GEAR
in vec4 vDetail;
in vec3 vLocal;
uniform vec3 uTrim; // colour of the panels and stripes
/** Tilts the normal as if the surface had the height h (metres). */
vec3 bump(vec3 n, vec3 p, float h) {
  vec3 px = dFdx(p), py = dFdy(p), a = cross(py, n), b = cross(n, px);
  float det = dot(px, a);
  return normalize(abs(det) * n - sign(det) * (dFdx(h) * a + dFdy(h) * b));
}
#endif
out vec4 fragColor;
void main() {
  if (uClip > 0.0 && dot(vRel, vRel) < uClip * uClip) discard;
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 base = vColor.rgb;
#ifdef GEAR
  if (vDetail.z > 2.5) {
    float e = vDetail.z > 3.5 ? vDetail.y - abs(vDetail.x) : vDetail.x, w = fwidth(vDetail.x) * 0.6 + 1e-5, z = fwidth(vDetail.w) * 0.6 + 1e-5;
    base = mix(base, uTrim, smoothstep(-w, w, e));
    base *= 1.0 - 0.35 * smoothstep(w * 2.0 + 0.0015, w, abs(e)); // the seam
    base = mix(vec3(0.013), base, smoothstep(0.0035 - z, 0.0035 + z, abs(vDetail.w)));
  }
  if (vDetail.z > 0.5 && vDetail.z < 2.5) {
    // webbing: ribs across, darker selvedge, two rows of stitches
    float u = abs(vDetail.x), along = vDetail.y, w = fwidth(along), near = 1.0 - smoothstep(0.0004, 0.0013, w), mid = 1.0 - smoothstep(0.0012, 0.004, w);
    base *= 1.0 + (vDetail.z > 1.5 ? 0.12 : 0.30) * near * sin(along * 3300.0 + u * 5.0);
    base *= mix(1.0, 0.62, smoothstep(0.78, 0.92, u));
    float row = vDetail.z > 1.5 ? smoothstep(0.80, 0.83, u) * (1.0 - smoothstep(0.86, 0.89, u)) : smoothstep(0.44, 0.49, u) * (1.0 - smoothstep(0.57, 0.62, u)), dash = smoothstep(0.22, 0.30, abs(fract(along / 0.0052) - 0.5));
    base = mix(base, base * 0.4 + vec3(0.30), row * mix(0.45, dash, near) * mid * 0.75);
  } else if (vColor.a < 0.1) {
    // cloth: soft folds, and the fine squares of ripstop
    float h = texture(uDetail, vLocal.xy * 1.7 + vLocal.z * vec2(1.1, 1.9)).b * 0.0075 + texture(uDetail, vLocal.zy * 5.3 + vLocal.x * vec2(3.7, 2.9)).b * 0.0022;
    float away = length(vRel);
    n = bump(n, vRel, h * (1.0 - smoothstep(2.0, 7.0, away)));
    vec3 q = abs(fract(vLocal / 0.0048) - 0.5), fw = fwidth(vLocal) / 0.0048;
    float grid = max(max(smoothstep(0.40, 0.47, q.x) * (1.0 - smoothstep(0.1, 0.4, fw.x)), smoothstep(0.40, 0.47, q.y) * (1.0 - smoothstep(0.1, 0.4, fw.y))), smoothstep(0.40, 0.47, q.z) * (1.0 - smoothstep(0.1, 0.4, fw.z)));
    base *= 1.0 - 0.10 * grid;
  }
#endif
  vec3 world = vRel + uCam;
  float sun = sunAt(world) * uLit * sunShadow(vRel, n);
  float nl = dot(n, uSunDir);
  vec3 light = uSunLight * max(nl, 0.0) * sun + uAmbient * (0.75 + 0.45 * n.y) + uSunLight * uSunDir.y * vec3(0.075, 0.08, 0.055) * (0.7 - 0.5 * n.y) + uGlow * (0.55 + 0.45 * n.y);
#ifdef INSTANCED
  // sailcloth lets the light through
  if (abs(vColor.a - 0.07) < 0.004) light = uSunLight * (0.30 + 0.62 * abs(nl)) * sun + uAmbient * 0.95;
#endif
  vec3 c = base * light;
  if (vColor.a > 0.02) {
    vec3 v = normalize(vRel), r = reflect(v, n);
    float f = 0.04 + 0.6 * vColor.a * pow(clamp(1.0 + dot(v, n), 0.0, 1.0), 4.0);
    float s = mix(20.0, 400.0, vColor.a);
    c += skyRadiance(normalize(vec3(r.x, max(r.y, 0.02), r.z))) * f * vColor.a * step(0.0, r.y + 0.3);
    c += uSunLight * pow(max(dot(r, uSunDir), 0.0), s) * vColor.a * sun * 0.8;
  }
  c = c * vExt + vIns;
  fragColor = vec4(finish(c), 1.0);
}
`;

export function solidMaterial(opts: { instanced?: boolean; gear?: boolean; side?: THREE.Side } = {}) {
  const d = (opts.instanced ? '#define INSTANCED\n' : '') + (opts.gear ? '#define GEAR\n' : '');
  return sharedMaterial({
    vertexShader: d + VERT,
    fragmentShader: d + FRAG,
    side: opts.side ?? THREE.FrontSide,
    uniforms: { uClip: { value: 0 }, uLit: { value: 1 }, uGlow: { value: new THREE.Vector3() }, uTrim: { value: new THREE.Vector3() }, uFold: { value: new THREE.Vector2() } },
  });
}
