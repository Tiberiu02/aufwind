export const TERRAIN_VERT = /* glsl */ `
in vec3 position;
in float aH;
in vec4 aS;
uniform vec4 uRel; // node corner x, z relative to the camera, size, -camera height
uniform float uSkirt;
out vec2 vUv;
out vec3 vRel;
out vec3 vN;
out vec2 vWater;
out vec3 vExt;
out vec3 vIns;
void main() {
  vUv = position.xz;
  vec3 rel = vec3(uRel.x + position.x * uRel.z, aH + uRel.w - position.y * uSkirt, uRel.y + position.z * uRel.z);
  vN = vec3(aS.x, sqrt(max(0.0, 1.0 - aS.x * aS.x - aS.y * aS.y)), aS.y);
  vWater = aS.zw;
  vRel = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;

export const TERRAIN_FRAG = /* glsl */ `
in vec2 vUv;
in vec3 vRel;
in vec3 vN;
in vec2 vWater;
in vec3 vExt;
in vec3 vIns;
uniform sampler2D uMap;
uniform vec3 uUv;
uniform vec3 uGrade;
uniform float uTexel;
uniform sampler2D uGliderMap;
uniform mat4 uGliderMat;
uniform float uGliderShade;
uniform float uGliderLod;
uniform vec4 uPad;
out vec4 fragColor;

vec3 grade(vec3 c) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float hi = max(c.r, max(c.g, c.b)), sat = (hi - min(c.r, min(c.g, c.b))) / max(hi, 1e-3);
  c = max(vec3(0.0), mix(vec3(l), c, mix(uGrade.x, 0.8, smoothstep(0.45, 0.95, sat)))); // vivid lawns are calmed, pale pastures lifted
  return pow(c * uGrade.z, vec3(uGrade.y)) ;
}

void main() {
  vec2 uv = uUv.xy + vUv * uUv.z;
  vec3 photo = texture(uMap, uv).rgb;
  vec3 n = normalize(vN);
  float dist = length(vRel);
  vec3 world = vRel + uCam;
  vec3 albedo = photo;

  // ---- close-up detail: the photo runs out of pixels below about one metre
  float near = 1.0 - smoothstep(60.0, 520.0, dist);
  float steep = smoothstep(0.75, 0.5, n.y);
  if (near > 0.0 || steep > 0.0) {
    vec2 g1 = world.xz;
    vec3 an = abs(n);
    vec2 side = an.x > an.z ? world.zy : world.xy;
    vec4 a = texture(uDetail, g1 * 0.021), b = texture(uDetail, g1 * 0.19);
    vec4 r = texture(uDetail, side * vec2(0.011, 0.017)), r2 = texture(uDetail, side * 0.071);
    float veg = smoothstep(0.0, 0.06, photo.g - max(photo.r, photo.b) * 0.94);
    float grain = mix(b.g * 0.6 + a.b * 0.4, b.r * 0.65 + a.b * 0.35, veg);
    float k = near * (1.0 - steep) * clamp(uTexel * 0.9, 0.25, 0.75);
    albedo *= mix(1.0, 0.45 + 1.1 * grain, k);
    // Walls: the vertical photo is smeared there. Rebuild rock from its blurred colour and noise.
    float wall = steep * (1.0 - smoothstep(400.0, 5000.0, dist));
    vec3 soft = textureLod(uMap, uv, 4.0).rgb;
    float rock = 0.45 + 0.7 * r.g + 0.6 * (r2.g - 0.5);
    albedo = mix(albedo, mix(photo, soft, 0.6) * rock * 1.2, wall * 0.75);
  }
  albedo = grade(albedo);
  float pr = length(world.xz - uPad.xy), pw = max(fwidth(pr), 0.03);
  if (uPad.w > 0.0 && pr < uPad.z * 1.2) {
    float ring = smoothstep(pw, 0.0, abs(pr - uPad.z) - 0.35) + smoothstep(pw, 0.0, abs(pr - uPad.z * 0.5) - 0.22);
    float blades = 0.8 + 0.4 * texture(uDetail, world.xz * 0.4).r;
    albedo = mix(albedo, vec3(0.78, 0.78, 0.74) * blades, clamp(ring, 0.0, 1.0) * 0.85);
    albedo = mix(albedo, vec3(0.86, 0.5, 0.01), smoothstep(pw, 0.0, pr - 1.0) * 0.95);
  }

  // ---- light
  float sunny = terrainShade(world.xz) * cloudShade(world.xz) * nearShade(world.xz);
  if (uGliderShade > 0.0) {
    vec4 q = uGliderMat * vec4(vRel, 1.0);
    vec2 e = step(vec2(0.0), q.xy) * step(q.xy, vec2(1.0));
    sunny *= 1.0 - uGliderShade * e.x * e.y * textureLod(uGliderMap, q.xy, uGliderLod).r;
  }
  // The photo already carries midday shading, so our own relief shading stays moderate until the sun is low.
  float relief = mix(1.0, 0.55, smoothstep(0.25, 0.75, uSunDir.y));
  float nl = mix(max(uSunDir.y, 0.05), max(dot(n, uSunDir), 0.0), relief);
  vec3 light = uSunLight * nl * sunny + uAmbient * (0.72 + 0.43 * n.y) * (1.0 + 0.35 * (1.0 - sunny));
  vec3 c = albedo * light;

  // ---- water: level ground that is bluer than it is red
  float blue = smoothstep(0.72, 0.9, photo.b / max(photo.g, 0.004)) * smoothstep(-0.012, 0.012, photo.b - photo.r * 1.02);
  float dark = smoothstep(0.06, 0.03, dot(photo, vec3(0.3, 0.6, 0.1))); // deep lakes are nearly black in some surveys, level meadows never are
  float wet = smoothstep(0.75, 0.98, vWater.x) * max(blue, dark);
  // At sea level everything is water, except surf and beaches, which are bright.
  float sea = smoothstep(0.3, 0.95, vWater.y);
  if (sea > 0.0) {
    vec3 calm = grade(textureLod(uMap, uv, clamp(log2(uTexel) + 0.6, 0.0, 4.5)).rgb); // satellite pixels are ten metres wide
    float foam = smoothstep(0.32, 0.6, dot(photo, vec3(0.3, 0.6, 0.1)));
    // From space the white specks are clouds and glint; only sand, which is yellowish, is real.
    foam *= mix(1.0, smoothstep(1.03, 1.22, photo.r / max(photo.b, 0.01)), smoothstep(2.0, 6.0, uTexel));
    // Surveys leave the open sea blank white.
    float blank = smoothstep(0.72, 0.82, dot(textureLod(uMap, uv, 6.0).rgb, vec3(0.3, 0.6, 0.1)));
    foam *= 1.0 - blank;
    calm = mix(calm, vec3(0.012, 0.055, 0.11), blank);
    albedo = mix(albedo, calm, sea * blank);
    albedo = mix(albedo, max(calm, vec3(0.006, 0.026, 0.05)), sea * (1.0 - foam) * smoothstep(1.2, 4.0, uTexel));
    wet = max(wet, sea * (1.0 - foam));
  }
  if (wet > 0.0) {
    vec3 v = vRel / dist;
    float fade = 1.0 / (1.0 + dist * 0.0016);
    vec2 w = world.xz * 0.018;
    vec3 t1 = texture(uDetail, w + uTime * vec2(0.006, 0.004)).aab, t2 = texture(uDetail, w * 2.7 - uTime * vec2(0.009, -0.005)).aab;
    float h0 = t1.x + t2.x * 0.5;
    float hx = texture(uDetail, w + uTime * vec2(0.006, 0.004) + vec2(0.004, 0.0)).a + texture(uDetail, w * 2.7 - uTime * vec2(0.009, -0.005) + vec2(0.0108, 0.0)).a * 0.5;
    float hz = texture(uDetail, w + uTime * vec2(0.006, 0.004) + vec2(0.0, 0.004)).a + texture(uDetail, w * 2.7 - uTime * vec2(0.009, -0.005) + vec2(0.0, 0.0108)).a * 0.5;
    vec3 wn = normalize(vec3((h0 - hx) * 1.1 * fade, 1.0, (h0 - hz) * 1.1 * fade));
    vec3 r = reflect(v, wn);
    r.y = abs(r.y);
    float cosT = clamp(dot(-v, wn), 0.0, 1.0);
    float fres = 0.02 + 0.98 * pow(1.0 - cosT, 5.0);
    fres *= mix(1.0, 0.62, smoothstep(500.0, 8000.0, dist)); // unresolved waves tilt towards the viewer
    float rough = mix(900.0, 90.0, smoothstep(100.0, 6000.0, dist));
    float glint = pow(max(dot(r, uSunDir), 0.0), rough) * rough * 0.014;
    vec3 body = albedo * (uSunLight * max(uSunDir.y, 0.0) * 0.8 * sunny + uAmbient);
    vec3 sky = skyRadiance(normalize(vec3(r.x, max(r.y, 0.03), r.z)));
    c = mix(c, body * (1.0 - fres) + sky * fres + uSunLight * glint * sunny, wet);
  }

  c = c * vExt + vIns;
  fragColor = vec4(finish(c), 1.0);
}
`;
