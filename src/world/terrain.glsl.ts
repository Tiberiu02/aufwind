import { WATER_GLSL } from '../render/water';

export const TERRAIN_VERT = /* glsl */ `
layout(location = 0) in vec3 position;
layout(location = 1) in float aH;
layout(location = 2) in vec4 aS; // way to the coarser piece, way to half the grid, level, sea
uniform vec4 uLike; // how much it looks like the coarser piece, like half the grid, m of the ways, bias of the photo
uniform vec4 uRel; // node corner x, z relative to the camera, size, -camera height
uniform float uSkirt;
out vec2 vUv;
out vec3 vRel;
out vec2 vWater;
out vec3 vExt;
out vec3 vIns;
void main() {
  vUv = position.xz;
  float h = aH + uLike.z * mix(aS.y * uLike.y, aS.x, uLike.x);
  vec3 rel = vec3(uRel.x + position.x * uRel.z, h + uRel.w - position.y * uSkirt, uRel.y + position.z * uRel.z);
  vWater = aS.zw;
  vRel = rel;
  gl_Position = project(rel);
  aerialClear(rel, 0.5 * uSunSeen + 0.5 * terrainShade(uCam.xz + rel.xz), vExt, vIns);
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
uniform vec4 uLike;
uniform sampler2D uMap;    // the aerial photo
uniform sampler2D uGeo;    // normal x, normal z, cavity, vegetation height
uniform sampler2D uMask;   // water, paved, gravel path, things painted on the ground
uniform sampler2D uGround; // colour of the open ground without those things
uniform sampler2DArray uMat; // close-up surfaces: relief x, relief z, light and dark, openness; the last one holds hummocks
uniform float uMatN;       // their pixels a side, as a power of two
uniform vec3 uUv;
uniform vec3 uGrade;
uniform vec3 uPhotoSun;
uniform float uTexel;
uniform float uDepthOfMap;
uniform vec2 uWrap;
uniform float uSpace; // the pictures were taken from space, ten metres to a pixel
uniform float uFirn; // above this height what is white in the photo is snow, not limestone
uniform vec3 uTint; // colour balance of the land
uniform float uDune; // everything that is not green is sand
uniform vec2 uTrees;
uniform float uReliefN;   // pixels a side of uGeo, as a power of two
uniform sampler2D uGliderMap;
uniform mat4 uGliderMat;
uniform float uGliderShade;
uniform float uGliderLod;
uniform vec4 uPad;
uniform vec4 uClear[2];  // strips without trees at launch and landing: both ends
uniform vec2 uClearR;    // and how wide they are
out vec4 fragColor;

vec2 gDx, gDy; // how far the ground moves from pixel to pixel
float gFoot; // size of a pixel on the ground, metres, as a power of two
${WATER_GLSL}
float lumOf(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 grade(vec3 c) {
  float l = lumOf(c), hi = max(c.r, max(c.g, c.b)), sat = (hi - min(c.r, min(c.g, c.b))) / max(hi, 1e-3);
  c = max(vec3(0.0), mix(vec3(l), c, mix(uGrade.x, 0.8, smoothstep(0.45, 0.95, sat)))); // vivid lawns are calmed, pale pastures lifted
  return pow(c * uGrade.z, vec3(uGrade.y));
}

// ---- close-up surfaces, mixed by weight and height so that stones stick out of the grass
vec4 gMat;   // relief x, z, light and dark, openness
float gSum;
/** @param ls size of the pattern in metres, as a power of two */
vec4 surface(float id, vec2 p, float ls) {
  return textureLod(uMat, vec3(p * exp2(-ls), id), gFoot + uMatN - ls);
}
void layer(float id, vec2 p, float ls, float w) {
  vec4 c = surface(id, p, ls);
  float t = w * (0.22 + c.a);
  t *= t;
  gMat += t * vec4(c.xy * 2.0 - 1.0, c.b * c.b * 4.0, c.a);
  gSum += t;
}

// ---- rock faces, projected from the side: grain close by, ribs and ledges, whole buttresses far away
vec4 face(vec2 p, float close, float far) {
  vec4 b = surface(4.0, p + 13.4, 6.0);
  vec4 o = vec4((b.xy * 2.0 - 1.0) * 1.15, mix(1.0, b.b * b.b * 4.0, 0.8), b.a * 1.25);
  if (close > 0.0) { vec4 a = surface(4.0, p, 3.0); o = vec4(o.xy + (a.xy * 2.0 - 1.0) * 0.8 * close, o.z * mix(1.0, a.b * a.b * 4.0, close), o.w * mix(0.8, a.a, close)); } else o.w *= 0.8;
  if (far > 0.0) { vec4 c = surface(4.0, p + 150.0, 9.0); o = vec4(o.xy + (c.xy * 2.0 - 1.0) * 1.3 * far, o.z * mix(1.0, c.b * c.b * 4.0, 0.75 * far), o.w * mix(1.0, c.a * 1.25, far)); }
  return o;
}

void main() {
  vec2 uv = uUv.xy + vUv * uUv.z;
  vec3 raw = texture(uMap, uv, uLike.w).rgb, photo = grade(raw); // blurred a little while it takes the place of a coarser one
  vec4 g = texture(uGeo, vUv, uLike.x - 0.4), m = uDepthOfMap > 12.5 ? texture(uMask, vUv, uLike.x) : vec4(0.0); // further out it is empty
  vec3 n = vec3(g.x * 2.00787 - 1.0, 0.0, g.y * 2.00787 - 1.0);
  n.y = sqrt(max(0.02, 1.0 - dot(n.xz, n.xz)));
  float lake = m.r * smoothstep(0.90, 0.975, n.y); // water does not climb the banks
  n = normalize(mix(n, vec3(0.0, 1.0, 0.0), lake));
  vec3 slope0 = n;
  float dist = length(vRel);
  vec3 world = vRel + uCam;
  vec2 pos = uWrap + vUv * uRel.z;
  // The pixel's footprint: on ground seen at a low angle it is long and narrow, and something between its length and width looks best.
  vec3 ex = dFdx(vRel), ey = dFdy(vRel);
  float ea = max(max(dot(ex, ex), dot(ey, ey)), 1e-9), eb = length(cross(ex, ey));
  gDx = ex.xz; gDy = ey.xz;
  gFoot = 0.5 * log2(clamp(eb, ea * 0.09, ea));

  // The photo brings its own sun along: take that out before ours goes on.
  float baked = clamp(dot(n, uPhotoSun) / uPhotoSun.y, 0.35, 1.7);
  photo /= mix(1.0, baked, 0.5);
  photo *= mix(uTint, vec3(1.0), max(m.r, smoothstep(0.3, 0.9, max(vWater.x, vWater.y))));

  // ---- painted trees, houses and shadows give way to the bare ground where the real ones stand
#ifdef FAR
  const float trees = 0.0;
  float wood = 0.0;
#else
  float trees = 1.0 - smoothstep(uTrees.x, uTrees.y, dist), wood = 0.0;
#endif
  vec3 bare = photo;
#ifndef FAR
  if (trees > 0.0) {
    float node = log2(uRel.z);
    bare = mix(photo, textureLod(uGround, vUv, gFoot + 7.0 - node).rgb, smoothstep(0.0, 0.25, trees)); // graded in the worker
    bare = mix(bare, photo, m.r); // the bare ground of a lake is only guessed from its shores
    // under a closed canopy, not under single trees: the mean height over some fifteen metres
    wood = smoothstep(2.6, 7.5, textureLod(uGeo, vUv, clamp(3.9 - node + uReliefN, 0.0, 6.0)).a * 51.0) * trees;
    if (wood > 0.0) {
      float field = 0.0;
      for (int i = 0; i < 2; i++) { vec2 ab = uClear[i].zw - uClear[i].xy, ap = world.xz - uClear[i].xy; field = max(field, 1.0 - smoothstep(0.75, 1.15, length(ap - ab * clamp(dot(ap, ab) / dot(ab, ab), 0.0, 1.0)) / uClearR[i])); }
      bare = mix(bare, grade(vec3(0.122, 0.163, 0.045)), field * wood * uSpace); // from space the clearing itself cannot be seen
      wood *= 1.0 - field;
    }
  }
#endif
  // Woods seen from far away keep the green of their crowns, which haze and shade have taken from the photo.
  float dry = (1.0 - lake) * (1.0 - smoothstep(0.3, 0.9, max(vWater.x, vWater.y)));
  float grove = smoothstep(4.0, 8.0, g.a * 51.0) * (1.0 - trees) * dry * smoothstep(uFirn + 400.0, uFirn + 100.0, world.y);
  photo = mix(photo, lumOf(photo) * vec3(0.82, 1.10, 0.50), 0.45 * grove);
  photo *= 1.0 + 0.7 * dry * smoothstep(0.09, 0.01, lumOf(photo)); // the shadows of that day are not those of today
  float L = lumOf(bare);
  // Shadows in the photo are blue from the sky; the ground itself hardly ever is.
  photo.b = mix(photo.b, min(photo.b, 0.88 * max(photo.r, photo.g)), (1.0 - smoothstep(0.05, 0.16, L)) * dry);
  vec3 base = mix(photo, bare, m.a * trees);
  base = mix(base, mix(bare * 0.42, vec3(0.052, 0.042, 0.026), 0.62), wood * 0.85);

  // ---- what the ground is made of, from its colour, height and slope
  float gr = bare.g / max(bare.r, 0.003), rb = bare.r / max(bare.b, 0.003);
  float green = smoothstep(1.22, 1.7, gr * rb) * smoothstep(0.66, 0.82, gr) * mix(1.0, smoothstep(0.86, 0.98, gr), smoothstep(0.2, 0.4, L)) * smoothstep(0.56, 0.42, L); // no grass is as bright as a beach
  float snow = smoothstep(0.40, 0.60, L) * (1.0 - smoothstep(1.05, 1.32, rb)) * smoothstep(uFirn - 800.0, uFirn, world.y);
  // the brightest limestone reflects less than half of the light
  if (L > 0.34) { float calm = mix((0.34 + (L - 0.34) * 0.35) / L, 1.0, max(snow, lake)); base *= calm; bare *= calm; }
  // away from the coast the yellow ground is not sand but grass at the end of a dry summer
  float inland = (1.0 - uDune) * smoothstep(40.0, 90.0, world.y);
  green = max(green, 0.9 * inland * smoothstep(1.30, 1.50, rb) * smoothstep(0.72, 0.80, gr) * smoothstep(0.14, 0.24, L) * (1.0 - snow));
  float sand = smoothstep(1.35, 1.65, rb) * smoothstep(0.26, 0.42, L) * (1.0 - snow) * (1.0 - green) * (1.0 - inland);
  float beach = 0.85 * sand * dry; // whatever cast the photo has
  base = mix(base, lumOf(base) * vec3(1.16, 0.985, 0.74), beach); bare = mix(bare, lumOf(bare) * vec3(1.16, 0.985, 0.74), beach);
  sand = max(sand, uDune * (1.0 - green) * smoothstep(0.10, 0.22, L));
  float wall = (1.0 - uDune) * smoothstep(0.80, 0.60, n.y) * (1.0 - 0.7 * green * smoothstep(0.56, 0.68, n.y)) * (1.0 - 0.6 * snow) * (1.0 - 0.9 * grove);
  float paved = m.g, path = m.b * (1.0 - m.g);

#ifdef FAR
  const float close = 0.0;
#else
  float close = 1.0 - smoothstep(90.0, 380.0, dist); // blades and stones are smaller than a pixel from there on
#endif
  float cavity = (g.z - 0.502) * 2.0, open = 1.0;
  vec3 albedo = base;
  // hummocks and tufts between the size of a hand and a few metres, which no survey resolves
#ifndef FAR
  float rough = (1.0 - smoothstep(60.0, 560.0, dist)) * (1.0 - max(paved, lake)) * (1.0 - wall) * (1.0 - 0.7 * snow);
#endif
#ifdef NO_SEASON
  const float lies = 0.0;
#else
  float lies = snowOn(world, slope0), crowns = uSnow.y + uFall.x + uFall.y > 0.0 ? grove : 0.0;
#endif
#ifndef FAR
  bool buried = lies > 0.985 && wall < 0.01 && slope0.y > 0.80 && max(max(paved, path), max(wood, lake)) < 0.01;
  if (!buried && (close > 0.0 || rough > 0.01)) {
    vec3 t0 = surface(8.0, pos, 5.0).xyz;
    if (close > 0.0 && wall < 0.97) {
      gMat = vec4(0.0); gSum = 1e-5;
      float rest = 1.0 - max(paved, path), w1 = wood * rest, w2 = snow * rest * (1.0 - wood), w3 = sand * rest * (1.0 - wood), w4 = green * rest * (1.0 - wood) * (1.0 - snow);
      float w5 = max(0.0, rest - w1 - w2 - w3 - w4), tall = w4 > 0.04 ? smoothstep(0.42, 0.60, textureLod(uMat, vec3(pos / 256.0, 8.0), 0.0).b) : 0.0;
      if (w4 * (1.0 - tall) > 0.04) layer(0.0, pos, 1.0, w4 * (1.0 - tall));
      if (w4 * tall > 0.04) layer(1.0, pos, 2.0, w4 * tall);
      if (w1 > 0.04) layer(2.0, pos, 2.0, w1);
      // bare ground: loose stones on slopes and high up, yards and squares down in the valley
      float scree = max(smoothstep(0.985, 0.94, n.y), smoothstep(1500.0, 2000.0, world.y));
      if (w5 * scree > 0.04) layer(3.0, pos, 3.0, w5 * scree);
      if (w5 * (1.0 - scree) > 0.04) layer(7.0, pos, 2.0, w5 * (1.0 - scree));
      if (path > 0.04) layer(3.0, pos, 1.0, path);
      if (w2 > 0.04) layer(5.0, pos, 3.0, w2);
      if (w3 > 0.04) layer(6.0, pos, 1.0, w3);
      if (paved > 0.04) layer(7.0, pos, 2.0, paved);
      // right in front the photo is only blots; further away it is sharper than anything else
      vec3 tone = mix(base, bare, 0.55 * (1.0 - wood) * smoothstep(260.0, 60.0, dist));
      tone = mix(tone, mix(bare, vec3(0.115, 0.115, 0.12), 0.7), paved);
      tone = mix(tone, mix(bare, vec3(0.30, 0.27, 0.22), 0.45), path);
      vec4 k = gMat / gSum;
      k.xyz = mix(k.xyz, vec3(0.0, 0.0, 1.0), w3 * (0.75 - 0.6 * smoothstep(0.35, 0.65, t0.z))); // the wind ripples sand in patches
      // the place decides the colour, the surface its light and dark; what the sun reaches is a little yellower
      vec3 paint = k.z * mix(vec3(1.0), vec3(1.10, 1.02, 0.70), clamp((k.z - 1.0) * 0.8, -0.5, 0.6) * max(green, wood));
      paint *= 0.79 + 0.42 * t0.z; // breaks the repetition
      albedo = mix(base, tone * paint, close);
      n = normalize(n + vec3(k.x, 0.0, k.y) * close * 0.85);
      open = mix(1.0, k.w, close);
      albedo *= 1.0 - 0.38 * close * smoothstep(0.03, 0.35, m.r) * (1.0 - paved); // wet along the shore
    }
    if (rough > 0.01) {
      vec3 s0 = surface(8.0, pos, 3.0).xyz;
      vec2 slope = (t0.xy - 0.502) * 2.4 + (s0.xy - 0.502) * 2.0;
      n = normalize(n + vec3(slope.x, 0.0, slope.y) * rough * (0.35 + 0.65 * green));
      albedo *= 1.0 + rough * ((t0.z - 0.5) * 0.42 + (s0.z - 0.5) * 0.36) * (0.4 + 0.6 * green);
    }
  }
#endif
  if (wall > 0.01 && dist < 6000.0) {
    vec2 side = n.xz * n.xz;
    side *= side * side;
    side /= side.x + side.y + 1e-7;
    side = max(vec2(0.0), side - 0.14);
    side /= side.x + side.y;
#ifdef FAR
    const float near = 0.0;
#else
    float near = 1.0 - smoothstep(350.0, 1000.0, dist);
#endif
    float far = smoothstep(800.0, 2200.0, dist);
    vec4 q = vec4(0.0);
    vec3 nr = n;
    if (side.x > 0.0) { vec4 r = face(vec2(pos.y, -world.y), near, far); q += r * side.x; nr += vec3(0.0, -r.y, r.x) * side.x; }
    if (side.y > 0.0) { vec4 r = face(vec2(pos.x, -world.y), near, far); q += r * side.y; nr += vec3(r.x, -r.y, 0.0) * side.y; }
    nr = normalize(nr);
    vec3 wide = textureLod(uGround, vUv, clamp(10.0 - log2(uRel.z), 0.0, 4.0)).rgb; // over some eight metres, whatever the size of the piece
    float fl = lumOf(wide);
    vec3 stone = mix(vec3(fl), wide, 0.45);
    stone *= mix(0.15, 0.32, smoothstep(0.04, 0.32, fl)) / max(fl, 0.02); // dark in the photo is mostly shade: hardly any stone is that dark
    // from further away the photo knows the bands and gullies of this very face
    vec3 rock = stone * q.z * mix(1.0, clamp(lumOf(photo) / max(fl, 0.02), 0.55, 1.8), 0.75 * smoothstep(150.0, 900.0, dist));
    // grass and snow settle on the ledges
    float ledge = smoothstep(0.42, 0.66, nr.y + 0.10 * (q.w - 0.8));
    rock = mix(rock, bare * 0.85, ledge * max(green, 0.35 * smoothstep(2300.0, 1500.0, world.y)));
    rock = mix(rock, vec3(0.75, 0.79, 0.85), ledge * snow);
    float mixIn = wall * mix(0.94, 0.55, smoothstep(700.0, 4200.0, dist)) * smoothstep(6000.0, 4500.0, dist); // then the photo alone
    albedo = mix(albedo, rock, mixIn);
    n = normalize(mix(n, nr, mixIn));
    open = mix(open, clamp(q.w, 0.25, 1.0), mixIn);
  }

  // ---- this winter's snow
  float ice = 0.0;
#ifndef NO_SEASON
  if (uFall.x + uFall.y > 0.0) {
    // grass goes yellow in autumn and sleeps through the winter
    float l = lumOf(albedo), sleep = green * (1.0 - crowns) * (1.0 - wood) * (1.0 - lake) * (0.30 * uFall.x + 0.62 * uFall.y);
    albedo = mix(albedo, l * vec3(1.36, 0.98, 0.50), sleep);
    // the leafy woods further down lose their colour with their leaves
    float leafy = crowns * smoothstep(1750.0, 1100.0, world.y) * (0.45 + 0.75 * texture(uDetail, world.xz / 310.0).b);
    albedo = mix(albedo, l * mix(vec3(1.32, 0.94, 0.72), vec3(2.6, 1.35, 0.32), uFall.x * (1.0 - uFall.y)), min(1.0, leafy) * max(uFall.x * 0.7, uFall.y));
  }
  if (uSnow.y > 0.0) {
    ice = smoothstep(420.0, 620.0, world.y - uSnow.x) * uSnow.y; // small lakes high up freeze
    float white = lies;
    if (white > 0.0) {
      // it slides off steep rock and stays on the ledges
      float d0 = texture(uDetail, world.xz / 57.0).b, hold = 0.22 * (texture(uDetail, vec2(world.x + world.z, world.y * 2.6) / 610.0).g - 0.5) + clamp((L - 0.17) * 0.8, -0.10, 0.10);
      white *= mix(smoothstep(0.50, 0.68, slope0.y + hold), smoothstep(0.46, 0.76, n.y + 0.16 * (open - 0.6) + hold), wall);
      white *= 1.0 - paved * 0.9 * smoothstep(1100.0, 700.0, world.y - uSnow.x) - path * 0.35;
      // painted forest far away stays dark, with white between the crowns
      white *= (1.0 - (0.84 + 0.12 * d0) * crowns) * (1.0 - 0.25 * wood) * (1.0 - lake * (1.0 - ice));
      vec3 lying = slope0, tone = SNOW;
      if (dist < 2600.0) {
        // drifts and ripples the wind has left
        vec3 q0 = surface(8.0, pos.yx * vec2(1.0, 0.55), 6.0).xyz, q1 = surface(8.0, pos * vec2(1.0, 0.6), 3.0).xyz;
        float k = 1.0 - smoothstep(700.0, 2600.0, dist), k1 = 1.0 - smoothstep(60.0, 500.0, dist);
        lying += vec3((q0.x - 0.502) * 0.62 * k + (q1.x - 0.502) * 0.40 * k1, 0.0, (q0.y - 0.502) * 0.62 * k + (q1.y - 0.502) * 0.40 * k1);
        if (close > 0.0) { vec4 s = surface(5.0, pos, 3.0); lying += vec3(s.x * 2.0 - 1.0, 0.0, s.y * 2.0 - 1.0) * 0.55 * close; tone *= mix(1.0, 0.86 + 0.17 * s.b * s.b * 4.0, close); }
        // single crystals flash
        if (dist < 90.0) { float f = texture(uDetail, world.xz * 2.9 + vRel.xz * 0.004).r * texture(uDetail, world.xz * 4.7 - vRel.zx * 0.005).g; tone += smoothstep(0.52, 0.62, f) * 1.6 * (1.0 - smoothstep(25.0, 90.0, dist)); }
      }
      tone *= 0.95 + 0.10 * d0;
      albedo = mix(albedo, tone, white);
      n = normalize(mix(n, normalize(lying), white));
      open = mix(open, 1.0, white * 0.8);
      cavity *= 1.0 - 0.6 * white;
    }
  }

#endif
#ifndef FAR
  if (uPad.w > 0.0) {
    float pr = length(world.xz - uPad.xy);
    if (pr < uPad.z * 1.2) {
      float pw = max(exp2(gFoot), 0.03);
      float ring = smoothstep(pw, 0.0, abs(pr - uPad.z) - 0.35) + smoothstep(pw, 0.0, abs(pr - uPad.z * 0.5) - 0.22);
      float blades = 0.8 + 0.4 * textureLod(uDetail, world.xz * 0.4, clamp(gFoot + 6.7, 0.0, 8.0)).r;
      albedo = mix(albedo, vec3(0.78, 0.78, 0.74) * blades, clamp(ring, 0.0, 1.0) * 0.85);
      albedo = mix(albedo, vec3(0.86, 0.5, 0.01), smoothstep(pw, 0.0, pr - 1.0) * 0.95);
    }
  }

#endif
  // ---- light
  float nl = max(dot(n, uSunDir), 0.0), sunny = sunAt(world);
#ifndef FAR
  if (sunny > 0.02 && nl > 0.0) sunny *= sunShadow(vRel, n);
  if (uGliderShade > 0.0) {
    vec4 q = uGliderMat * vec4(vRel, 1.0);
    if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) sunny *= 1.0 - uGliderShade * textureLod(uGliderMap, q.xy, uGliderLod).r;
  }
#endif
  float ao = clamp(1.0 + cavity * 0.55, mix(0.45, 0.62, wall), 1.2) * mix(0.55, 1.0, open) * (1.0 - 0.42 * wood);
  vec3 light = uSunLight * nl * sunny * mix(0.72, 1.0, open) + uAmbient * (0.66 + 0.40 * n.y) * ao * (1.0 + 0.25 * (1.0 - sunny)) + uSunLight * uSunDir.y * (0.085 - 0.067 * n.y) * ao; // steep places see the sunlit country across
  vec3 c = albedo * light;

  // ---- water: from the map close by, further out level ground that is bluer than it is red
  float blue = smoothstep(0.72, 0.9, raw.b / max(raw.g, 0.004)) * smoothstep(-0.012, 0.012, raw.b - raw.r * 1.02);
  float dark = smoothstep(0.06, 0.03, dot(raw, vec3(0.3, 0.6, 0.1))); // deep lakes are nearly black in some surveys, level meadows never are
  // far away the grid only knows where the lake surely is; from there to the shore the photo decides, not the corners of the grid
  float level = smoothstep(0.03, 0.25, vWater.x) * smoothstep(0.980, 0.997, slope0.y);
  float wet = max(max(smoothstep(0.75, 0.98, vWater.x) * max(blue, dark), level * blue), smoothstep(0.35, 0.65, lake));
  wet *= 1.0 - ice;
  // At sea level everything is water, except surf and beaches, which are bright. Close by the map draws the coast, not the corners of the grid.
  float coast = m.r * smoothstep(3.0, 1.2, world.y), sea = max(smoothstep(0.3, 0.95, vWater.y), smoothstep(0.3, 0.7, coast)), surf = 0.0;
  wet *= 1.0 - sea;
  if (sea > 0.0) {
    vec3 calm = grade(textureLod(uMap, uv, clamp(log2(uTexel) + 0.6, 0.0, 4.5)).rgb); // satellite pixels are ten metres wide
    float foam = smoothstep(0.32, 0.6, dot(raw, vec3(0.3, 0.6, 0.1)));
    // From space the white specks are clouds and glint; only sand, which is yellowish, is real.
    foam *= mix(1.0, smoothstep(0.80, 0.95, raw.r / max(raw.g, 0.01)), coast); // sand under water is green, foam is white
    foam *= 1.0 - smoothstep(3000.0, 5000.0, dist); // the seams between the pictures out there would look like it
    foam *= mix(1.0, smoothstep(1.03, 1.22, raw.r / max(raw.b, 0.01)), uSpace);
    // Surveys leave the open sea blank white.
    float blank = max(smoothstep(0.72, 0.82, dot(textureLod(uMap, uv, 6.0).rgb, vec3(0.3, 0.6, 0.1))), smoothstep(0.88, 0.95, dot(textureLod(uMap, uv, 3.0).rgb, vec3(0.3, 0.6, 0.1))));
    vec3 m4 = textureLod(uMap, uv, 4.0).rgb;
    blank = max(blank, smoothstep(0.42, 0.6, dot(m4, vec3(0.3, 0.6, 0.1))) * smoothstep(0.93, 0.98, m4.b / max(m4.r, 0.01)) * smoothstep(2000.0, 5000.0, dist));
    foam *= 1.0 - blank;
    calm = mix(calm, vec3(0.012, 0.055, 0.11), blank);
    albedo = mix(albedo, calm, sea * blank);
    albedo = mix(albedo, max(calm, vec3(0.006, 0.026, 0.05)), sea * (1.0 - foam) * max(uSpace, smoothstep(1.2, 4.0, exp2(gFoot))));
    // half blank pictures out there: no water is that bright
    float glare = lumOf(albedo);
    albedo *= mix(1.0, min(1.0, 0.10 / max(glare, 0.001)), sea * smoothstep(2500.0, 4500.0, dist));
    wet = max(wet, sea * (1.0 - foam));
#ifndef FAR
    if (coast > 0.3 && dist < 1500.0) {
      // small waves run up the shore; how far out a place lies shows in the map seen through a blur
      float off = clamp(textureLod(uMask, vUv, clamp(4.3 - log2(uRel.z) + uReliefN, 0.0, 6.0)).r * 2.0 - 1.0, 0.0, 1.0), k = texture(uDetail, world.xz / 41.0).b;
      surf = smoothstep(0.40, 0.04, fract(off * 1.6 + k * 1.3 + uTime * 0.10)) * (1.0 - off) * (1.0 - off) * smoothstep(0.30, 0.62, texture(uDetail, world.xz / 7.0).g + 0.25 * (1.0 - off)) * smoothstep(1500.0, 700.0, dist);
    }
#endif
  }
  if (wet > 0.0) c = mix(c, waterLight(vRel, mix(photo, albedo, sea), sunny, sea), wet);
  c = mix(c, 0.72 * (uSunLight * max(uSunDir.y, 0.0) * sunny + uAmbient), surf * 0.85);

  vec3 ext = vExt, ins = vIns;
  fogged(vRel, ext, ins);
#ifndef NO_FOG
  if (gFogShare > 0.02 && uCam.y > gFogAt.y + 1.0) {
    // one's own shadow on the fog, with a small rainbow around its head
    vec3 q = gFogAt - uCam;
    float far = length(q), off = degrees(acos(clamp(dot(q / max(far, 1e-3), -uSunDir), -1.0, 1.0))), near = 1.0 - smoothstep(250.0, 1100.0, far);
    if (uGliderShade > 0.0) {
      vec4 g4 = uGliderMat * vec4(q, 1.0);
      if (g4.x > 0.0 && g4.x < 1.0 && g4.y > 0.0 && g4.y < 1.0) ins *= 1.0 - 0.62 * uGliderShade * gFogShare * textureLod(uGliderMap, g4.xy, uGliderLod).r;
    }
    if (near > 0.0 && off < 12.0) {
      vec3 r1 = (vec3(off) - vec3(4.3, 3.65, 3.05)) / 0.62, r2 = (vec3(off) - vec3(8.2, 7.1, 6.1)) / 0.9;
      ins += uSunLight * (0.17 * exp(-r1 * r1) + 0.06 * exp(-r2 * r2) + 0.10 * exp(-off * off * 0.5)) * near * gFogShare;
    }
  }
#endif
  c = c * ext + ins;
#ifdef NO_FOG
  fragColor = vec4(finish(c), 1.0);
#else
  fragColor = vec4(finish(c) + DITHER, 1.0);
#endif
}
`;
