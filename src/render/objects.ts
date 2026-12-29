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
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
out vec3 vN;
out vec3 vRel;
out vec4 vColor;
out vec3 vExt;
out vec3 vIns;
void main() {
  vec4 p = vec4(position, 1.0);
  vec3 n = normal;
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
out vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 world = vRel + uCam;
  float sun = terrainShade(world.xz) * cloudShade(world.xz) * uLit * sunShadow(vRel, n);
  float nl = dot(n, uSunDir);
  vec3 light = uSunLight * max(nl, 0.0) * sun + uAmbient * (0.75 + 0.45 * n.y) + uSunLight * 0.05 * (0.6 - 0.4 * n.y);
  vec3 base = vColor.rgb;
  vec3 c = base * light;
  if (vColor.a > 0.02) {
    vec3 v = normalize(vRel), r = reflect(v, n);
    float f = 0.04 + 0.6 * vColor.a * pow(1.0 - max(dot(-v, n), 0.0), 4.0);
    float s = mix(20.0, 400.0, vColor.a);
    c += skyRadiance(normalize(vec3(r.x, max(r.y, 0.02), r.z))) * f * vColor.a * step(0.0, r.y + 0.3);
    c += uSunLight * pow(max(dot(r, uSunDir), 0.0), s) * vColor.a * sun * 0.8;
  }
  c = c * vExt + vIns;
  fragColor = vec4(finish(c), 1.0);
}
`;

export function solidMaterial(opts: { instanced?: boolean; side?: THREE.Side } = {}) {
  const d = opts.instanced ? '#define INSTANCED\n' : '';
  return sharedMaterial({
    vertexShader: d + VERT,
    fragmentShader: d + FRAG,
    side: opts.side ?? THREE.FrontSide,
    uniforms: { uLit: { value: 1 } },
  });
}
