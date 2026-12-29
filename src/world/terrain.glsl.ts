export const TERRAIN_VERT = /* glsl */ `
in vec3 position;
in float aH;
in vec4 aS;
uniform vec4 uRel; // node corner x, z relative to the camera, size, -camera height
uniform float uSkirt;
out vec2 vUv;
out vec3 vRel;
out vec2 vWater;
out vec3 vExt;
out vec3 vIns;
void main() {
  vUv = position.xz;
  vec3 rel = vec3(uRel.x + position.x * uRel.z, aH + uRel.w - position.y * uSkirt, uRel.y + position.z * uRel.z);
  vWater = aS.zw;
  vRel = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;

export const TERRAIN_FRAG = /* glsl */ `
precision highp sampler2DArray;
in vec2 vUv;
in vec3 vRel;
in vec2 vWater;
in vec3 vExt;
in vec3 vIns;
uniform vec4 uRel;
uniform sampler2D uMap;    // the aerial photo
uniform sampler2D uGeo;    // normal x, normal z, cavity, vegetation height
uniform sampler2D uMask;   // water, paved, gravel path, things painted on the ground
uniform sampler2D uGround; // colour of the open ground without those things
uniform sampler2DArray uMatC;
uniform sampler2DArray uMatR;
uniform vec3 uUv;
uniform vec3 uGrade;
uniform vec3 uPhotoSun;
uniform float uTexel;
uniform float uDepthOfMap;
uniform vec2 uWrap;
uniform vec2 uTrees;
uniform float uReliefN;
uniform sampler2D uGliderMap;
uniform mat4 uGliderMat;
uniform float uGliderShade;
uniform float uGliderLod;
uniform vec4 uPad;
out vec4 fragColor;

float lumOf(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 grade(vec3 c) {
  float l = lumOf(c), hi = max(c.r, max(c.g, c.b)), sat = (hi - min(c.r, min(c.g, c.b))) / max(hi, 1e-3);
  c = max(vec3(0.0), mix(vec3(l), c, mix(uGrade.x, 0.8, smoothstep(0.45, 0.95, sat)))); // vivid lawns are calmed, pale pastures lifted
  return pow(c * uGrade.z, vec3(uGrade.y));
}

// ---- close-up surfaces, mixed by weight and height so that stones stick out of the grass
vec3 gCol;
vec3 gRel; // relief x, z, openness
float gSum;
vec2 gDx, gDy;
void layer(float id, vec2 p, float size, float w) {
  float k = 1.0 / size;
  vec3 q = vec3(p * k, id);
  vec4 c = textureGrad(uMatC, q, gDx * k, gDy * k);
  vec3 r = textureGrad(uMatR, q, gDx * k, gDy * k).xyz;
  vec3 far = textureGrad(uMatC, vec3(q.xy * 0.125 + 0.37, id), gDx * k * 0.125, gDy * k * 0.125).rgb; // breaks the repetition
  float t = w * (0.22 + c.a);
  t *= t;
  gCol += t * c.rgb * c.rgb * 4.0 * mix(vec3(1.0), far * far * 4.0, 0.5);
  gRel += t * vec3(r.xy * 2.0 - 1.0, r.z);
  gSum += t;
}

// ---- rock faces, projected from the side at two sizes
void face(vec2 p, vec2 dx, vec2 dy, float w, inout vec3 col, inout vec3 rel) {
  vec3 a = vec3(p / 8.0, 4.0), b = vec3(p / 64.0 + 0.21, 4.0);
  vec3 ca = textureGrad(uMatC, a, dx / 8.0, dy / 8.0).rgb, cb = textureGrad(uMatC, b, dx / 64.0, dy / 64.0).rgb;
  vec3 ra = textureGrad(uMatR, a, dx / 8.0, dy / 8.0).xyz, rb = textureGrad(uMatR, b, dx / 64.0, dy / 64.0).xyz;
  col += w * ca * ca * 4.0 * mix(vec3(1.0), cb * cb * 4.0, 0.8);
  rel += w * vec3((ra.xy * 2.0 - 1.0) * 0.8 + (rb.xy * 2.0 - 1.0) * 1.15, ra.z * rb.z * 1.25);
}

void main() {
  vec2 uv = uUv.xy + vUv * uUv.z;
  vec3 raw = texture(uMap, uv).rgb;
  vec4 g = texture(uGeo, vUv), m = texture(uMask, vUv);
  vec3 photo = grade(raw), bare = grade(texture(uGround, vUv).rgb);
  vec3 n = vec3(g.x * 2.00787 - 1.0, 0.0, g.y * 2.00787 - 1.0);
  n.y = sqrt(max(0.02, 1.0 - dot(n.xz, n.xz)));
  float lake = m.r * step(12.5, uDepthOfMap);
  n = normalize(mix(n, vec3(0.0, 1.0, 0.0), lake));
  float dist = length(vRel);
  vec3 world = vRel + uCam;
  vec2 pos = uWrap + vUv * uRel.z;
  gDx = dFdx(pos); gDy = dFdy(pos);
  float upX = dFdx(vRel.y), upY = dFdy(vRel.y);

  // The photo brings its own sun along: take that out before ours goes on.
  float baked = clamp(dot(n, uPhotoSun) / uPhotoSun.y, 0.35, 1.7);
  photo /= mix(1.0, baked, 0.5);
  bare /= mix(1.0, baked, 0.35);

  // ---- painted trees, houses and shadows give way to the bare ground where the real ones stand
  float trees = 1.0 - smoothstep(uTrees.x, uTrees.y, dist);
  // under a closed canopy, not under single trees: the mean height over some fifteen metres
  float wood = smoothstep(2.6, 7.5, textureLod(uGeo, vUv, clamp(log2(15.0 / uRel.z * uReliefN), 0.0, 6.0)).a * 51.0) * trees;
  vec3 base = mix(photo, bare, m.a * trees);
  vec3 floorCol = mix(bare * 0.42, vec3(0.052, 0.042, 0.026), 0.62);
  base = mix(base, floorCol, wood * 0.85);

  // ---- what the ground is made of, from its colour, height and slope
  float L = lumOf(bare), gb = bare.g / max(bare.b, 0.003), gr = bare.g / max(bare.r, 0.003), rb = bare.r / max(bare.b, 0.003);
  float green = smoothstep(1.22, 1.7, gb) * smoothstep(0.66, 0.82, gr) * mix(1.0, smoothstep(0.86, 0.98, gr), smoothstep(0.2, 0.4, L));
  float snow = smoothstep(0.40, 0.60, L) * (1.0 - smoothstep(1.05, 1.32, rb)) * smoothstep(1100.0, 1900.0, world.y);
  float sand = smoothstep(1.35, 1.65, rb) * smoothstep(0.26, 0.42, L) * (1.0 - snow) * (1.0 - green);
  float wall = smoothstep(0.80, 0.60, n.y) * (1.0 - 0.7 * green * smoothstep(0.56, 0.68, n.y)) * (1.0 - 0.6 * snow);
  float paved = m.g, path = m.b * (1.0 - m.g);

  float close = 1.0 - smoothstep(120.0, 640.0, dist), cavity = (g.z - 0.502) * 2.0, open = 1.0;
  vec3 albedo = base;
  if (close > 0.0 && wall < 0.97) {
    gCol = gRel = vec3(0.0); gSum = 1e-5;
    float rest = 1.0 - max(paved, path), w1 = wood * rest, w2 = snow * rest * (1.0 - wood), w3 = sand * rest * (1.0 - wood), w4 = green * rest * (1.0 - wood) * (1.0 - snow);
    float w5 = max(0.0, rest - w1 - w2 - w3 - w4), tall = smoothstep(0.42, 0.60, texture(uDetail, pos / 256.0).b);
    if (w4 * (1.0 - tall) > 0.04) layer(0.0, pos, 2.0, w4 * (1.0 - tall));
    if (w4 * tall > 0.04) layer(1.0, pos, 4.0, w4 * tall);
    if (w1 > 0.04) layer(2.0, pos, 4.0, w1);
    // bare ground: loose stones on slopes and high up, yards and squares down in the valley
    float scree = max(smoothstep(0.985, 0.94, n.y), smoothstep(1500.0, 2000.0, world.y));
    if (w5 * scree > 0.04) layer(3.0, pos, 8.0, w5 * scree);
    if (w5 * (1.0 - scree) > 0.04) layer(7.0, pos, 4.0, w5 * (1.0 - scree));
    if (path > 0.04) layer(3.0, pos, 2.0, path);
    if (w2 > 0.04) layer(5.0, pos, 8.0, w2);
    if (w3 > 0.04) layer(6.0, pos, 4.0, w3);
    if (paved > 0.04) layer(7.0, pos, 4.0, paved);
    vec3 tone = mix(base, bare, 0.55 * (1.0 - wood));
    tone = mix(tone, mix(bare, vec3(0.115, 0.115, 0.12), 0.7), paved);
    tone = mix(tone, mix(bare, vec3(0.30, 0.27, 0.22), 0.45), path);
    vec3 k = gRel / gSum;
    albedo = mix(base, tone * gCol / gSum, close);
    n = normalize(n + vec3(k.x, 0.0, k.y) * close * 0.85);
    open = mix(1.0, k.z, close);
  }
  // hummocks and tufts between the size of a hand and a few metres, which no survey resolves
  float rough = (1.0 - smoothstep(60.0, 900.0, dist)) * (1.0 - max(paved, lake)) * (1.0 - wall) * (1.0 - 0.7 * snow);
  if (rough > 0.01) {
    vec4 t0 = texture(uDetail, pos / 32.0), tx = texture(uDetail, (pos + vec2(0.35, 0.0)) / 32.0), tz = texture(uDetail, (pos + vec2(0.0, 0.35)) / 32.0);
    vec4 s0 = texture(uDetail, pos / 8.0), sx = texture(uDetail, (pos + vec2(0.09, 0.0)) / 8.0), sz = texture(uDetail, (pos + vec2(0.0, 0.09)) / 8.0);
    vec2 slope = vec2(t0.b - tx.b, t0.b - tz.b) * 2.4 + vec2(s0.b - sx.b, s0.b - sz.b) * 2.0;
    n = normalize(n + vec3(slope.x, 0.0, slope.y) * rough * (0.35 + 0.65 * green));
    albedo *= 1.0 + rough * ((t0.b - 0.5) * 0.42 + (s0.b - 0.5) * 0.36) * (0.4 + 0.6 * green);
  }
  if (wall > 0.01 && dist < 9000.0) {
    vec2 side = n.xz * n.xz * abs(n.xz);
    side /= side.x + side.y + 1e-5;
    vec3 col = vec3(0.0), rel = vec3(0.0), nr = n;
    if (side.x > 0.12) { vec3 r = vec3(0.0); face(vec2(pos.y, -world.y), vec2(gDx.y, -upX), vec2(gDy.y, -upY), 1.0, col, r); col *= side.x; rel += r * side.x; nr += vec3(0.0, -r.y, r.x) * side.x; }
    if (side.y > 0.12) { vec3 c = vec3(0.0), r = vec3(0.0); face(vec2(pos.x, -world.y), vec2(gDx.x, -upX), vec2(gDy.x, -upY), 1.0, c, r); col += c * side.y; rel += r * side.y; nr += vec3(r.x, -r.y, 0.0) * side.y; }
    float sum = step(0.12, side.x) * side.x + step(0.12, side.y) * side.y;
    col /= sum; rel /= sum;
    nr = normalize(nr);
    vec3 far = grade(textureLod(uGround, vUv, 4.0).rgb);
    float fl = lumOf(far);
    vec3 stone = mix(vec3(fl), far, 0.45);
    stone *= clamp(fl, 0.13, 0.33) / max(fl, 0.02);
    vec3 rock = stone * col;
    // grass and snow settle on the ledges
    float ledge = smoothstep(0.42, 0.66, nr.y + 0.10 * (rel.z - 0.8));
    rock = mix(rock, bare * 0.85, ledge * max(green, 0.35 * smoothstep(2300.0, 1500.0, world.y)));
    rock = mix(rock, vec3(0.75, 0.79, 0.85), ledge * snow);
    float mixIn = wall * mix(0.94, 0.4, smoothstep(700.0, 4200.0, dist));
    albedo = mix(albedo, rock, mixIn);
    n = normalize(mix(n, nr, mixIn));
    open = mix(open, clamp(rel.z, 0.25, 1.0), mixIn);
  }

  float pr = length(world.xz - uPad.xy), pw = max(fwidth(pr), 0.03);
  if (uPad.w > 0.0 && pr < uPad.z * 1.2) {
    float ring = smoothstep(pw, 0.0, abs(pr - uPad.z) - 0.35) + smoothstep(pw, 0.0, abs(pr - uPad.z * 0.5) - 0.22);
    float blades = 0.8 + 0.4 * texture(uDetail, world.xz * 0.4).r;
    albedo = mix(albedo, vec3(0.78, 0.78, 0.74) * blades, clamp(ring, 0.0, 1.0) * 0.85);
    albedo = mix(albedo, vec3(0.86, 0.5, 0.01), smoothstep(pw, 0.0, pr - 1.0) * 0.95);
  }

  // ---- light
  float sunny = terrainShade(world.xz) * cloudShade(world.xz);
  if (sunny > 0.02) sunny *= sunShadow(vRel, n);
  if (uGliderShade > 0.0) {
    vec4 q = uGliderMat * vec4(vRel, 1.0);
    vec2 e = step(vec2(0.0), q.xy) * step(q.xy, vec2(1.0));
    sunny *= 1.0 - uGliderShade * e.x * e.y * textureLod(uGliderMap, q.xy, uGliderLod).r;
  }
  float ao = clamp(1.0 + cavity * 0.55, 0.45, 1.2) * mix(0.55, 1.0, open) * (1.0 - 0.42 * wood);
  float nl = max(dot(n, uSunDir), 0.0);
  vec3 light = uSunLight * nl * sunny * mix(0.72, 1.0, open) + uAmbient * (0.66 + 0.40 * n.y) * ao * (1.0 + 0.25 * (1.0 - sunny)) + uSunLight * uSunDir.y * 0.045 * (1.0 - 0.6 * n.y) * ao;
  vec3 c = albedo * light;

  // ---- water: from the map close by, further out level ground that is bluer than it is red
  float blue = smoothstep(0.72, 0.9, raw.b / max(raw.g, 0.004)) * smoothstep(-0.012, 0.012, raw.b - raw.r * 1.02);
  float dark = smoothstep(0.06, 0.03, dot(raw, vec3(0.3, 0.6, 0.1))); // deep lakes are nearly black in some surveys, level meadows never are
  float wet = max(smoothstep(0.75, 0.98, vWater.x) * max(blue, dark), smoothstep(0.35, 0.65, lake));
  // At sea level everything is water, except surf and beaches, which are bright.
  float sea = smoothstep(0.3, 0.95, vWater.y);
  if (sea > 0.0) {
    vec3 calm = grade(textureLod(uMap, uv, clamp(log2(uTexel) + 0.6, 0.0, 4.5)).rgb); // satellite pixels are ten metres wide
    float foam = smoothstep(0.32, 0.6, dot(raw, vec3(0.3, 0.6, 0.1)));
    // From space the white specks are clouds and glint; only sand, which is yellowish, is real.
    foam *= mix(1.0, smoothstep(1.03, 1.22, raw.r / max(raw.b, 0.01)), smoothstep(2.0, 6.0, uTexel));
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
    float h0 = texture(uDetail, w + uTime * vec2(0.006, 0.004)).a + texture(uDetail, w * 2.7 - uTime * vec2(0.009, -0.005)).a * 0.5;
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
    vec3 deep = mix(photo, albedo, sea);
    vec3 body = deep * (uSunLight * max(uSunDir.y, 0.0) * 0.8 * sunny + uAmbient);
    vec3 sky = skyRadiance(normalize(vec3(r.x, max(r.y, 0.03), r.z)));
    c = mix(c, body * (1.0 - fres) + sky * fres + uSunLight * glint * sunny, wet);
  }

  c = c * vExt + vIns;
  fragColor = vec4(finish(c), 1.0);
}
`;
