/** What there is to hear where the camera is: the pilot's own noises, and the country around with its directions. */
import type { PerspectiveCamera } from 'three';
import { clamp, clamp01, damp, smoothstep } from '../core/math';
import type { Session } from '../game/session';
import type { World } from '../game/world';
import { STRIPS } from '../sim/glider';
import { COVER } from '../workers/cover';
import type { Surface } from './samples';

/** How loud, 0..1, and from where: -1 left, 1 right. */
export interface Source {
  level: number;
  pan: number;
}

export interface SoundScene {
  /** Overall level: behind the menu everything is quieter. */
  presence: number;
  /** How close the listener is to the pilot, 0..1, and on which side he is seen from further away. */
  near: number;
  at: number;
  flying: boolean;
  /** Speed of the air at the pilot's head, m/s, and the side it blows from. */
  airspeed: number;
  side: number;
  rough: number;
  /** Rate of climb for the instrument, m/s; null when it is off. */
  vario: number | null;
  /** Cloth that beats loosely on either side, 0..1. */
  looseL: number;
  looseR: number;
  /** How fast the wing comes up or down on the ground, and the hands and hips move in flight. */
  rise: number;
  handling: number;
  /** Footfalls so far, speed on foot, how much the wing carries, and what lies under the feet. */
  steps: number;
  running: number;
  lift: number;
  surface: Surface;
  /** Wind around the listener, m/s. */
  breeze: number;
  heading: number;
  wood: Source;
  shore: Source;
  falls: Source;
  road: Source;
  village: Source;
  cows: (Source & { id: number })[];
  /** How much birds feel like singing, 0..1, and whether they are those of Europe. */
  birds: number;
  europe: boolean;
}

const quiet = (): Source => ({ level: 0, pan: 0 });
export const silence = (): SoundScene => ({
  presence: 1, near: 1, at: 0, flying: false, airspeed: 0, side: 0, rough: 0, vario: null, looseL: 0, looseR: 0, rise: 0, handling: 0, steps: 0, running: 0, lift: 0, surface: 'grass',
  breeze: 0, heading: 0, wood: quiet(), shore: quiet(), falls: quiet(), road: quiet(), village: quiet(), cows: [], birds: 0, europe: false,
});

const WAYS = 8, SEA = [30, 90, 200, 420, 850];

export class Ears {
  private readonly s = silence();
  private readonly wet = new Uint8Array(WAYS * SEA.length);
  private at = 0;
  private look = 1;
  private timer = 0;
  private world: World | null = null;
  private brakes = 0;
  private hips = 0;
  private pitch = 0;
  private readonly trees = { sum: 0, x: 0, z: 0 };
  private herd: { x: number; y: number; z: number; id: number }[] = [];

  /**
   * @param how presence: overall level; vario: is it switched on; head: the listener looks where the pilot looks;
   * steps: footfalls so far
   */
  hear(dt: number, world: World, g: Session, cam: PerspectiveCamera, { presence, vario, head, steps }: { presence: number; vario: boolean; head: boolean; steps: number }): SoundScene {
    const { s } = this, q = g.g, e = cam.matrixWorld.elements, x = e[12], y = e[13], z = e[14], flat = Math.hypot(e[0], e[2]) || 1, rx = e[0] / flat, rz = e[2] / flat;
    if (world !== this.world) { this.world = world; this.wet.fill(0); this.herd = []; this.timer = this.at = 0; this.look = 1; }
    /** Side on which something lies, and less so when it is above or below. */
    const pan = (dx: number, dy: number, dz: number) => (dx * rx + dz * rz) / (Math.hypot(dx, dy, dz) + 2);
    s.presence = presence;
    s.heading = Math.atan2(rz, rx);

    // ---- the pilot
    const px = q.pos[0] - x, py = q.pos[1] - y, pz = q.pos[2] - z, away = Math.max(0, Math.hypot(px, py, pz) - 24);
    s.near = 1 / (1 + (away / 40) ** 1.6);
    s.at = 0.8 * pan(px, py, pz) * (1 - s.near);
    s.flying = g.phase === 'fly';
    const ux = (s.flying ? q.vel[0] - q.windP[0] : Math.sin(g.heading) * g.runSpeed - g.wind[0]), uz = (s.flying ? q.vel[2] - q.windP[2] : -Math.cos(g.heading) * g.runSpeed - g.wind[2]), u = Math.hypot(ux, uz);
    s.airspeed = s.flying ? q.airspeed : u;
    // in a turn the pilot looks into it, and the outer ear is in the wind
    s.side = clamp((ux * rx + uz * rz) / (u + 1) + (head && s.flying ? Math.tanh(q.w[1] * 1.2) * 0.6 : 0), -1, 1);
    s.rough = g.rough;
    s.vario = vario && s.flying ? g.vario : null;
    const loose = (o: number) => { let v = 0; for (let i = o; i < o + STRIPS / 2; i++) v += 1 - q.infl[i]; return v / (STRIPS / 2); }, ears = q.ears * 0.35;
    s.looseL = s.flying ? clamp01(1.6 * Math.max(0, loose(0) - ears) + 0.8 * smoothstep(0.25, 0.9, q.soft(-1)) + 0.05 * q.ears) : 0;
    s.looseR = s.flying ? clamp01(1.6 * Math.max(0, loose(STRIPS / 2) - ears) + 0.8 * smoothstep(0.25, 0.9, q.soft(1)) + 0.05 * q.ears) : 0;
    if (dt > 0) {
      const b = q.brakeL + q.brakeR, h = q.shift + q.bar, turn = Math.abs(g.canopyPitch - this.pitch) / dt;
      s.handling = damp(s.handling, s.flying ? clamp01((Math.abs(b - this.brakes) + 0.7 * Math.abs(h - this.hips)) / dt / 2.5) : 0, 9, dt);
      s.rise = damp(s.rise, s.flying || g.phase === 'ready' || turn > 9 ? 0 : clamp01(turn / 1.3) * (g.phase === 'inflate' ? 1 : 0.6), 8, dt);
      this.brakes = b; this.hips = h; this.pitch = g.canopyPitch;
    }
    s.steps = steps;
    s.running = g.runSpeed;
    s.lift = clamp01((s.airspeed / 9.5) ** 2) * g.inflation;
    s.breeze = Math.hypot(g.wind[0], g.wind[2]);

    // ---- the country, fifteen times a second: it changes slowly, and what is heard of it glides
    this.look += dt;
    if (this.look < 0.06) return s;
    dt = this.look;
    this.look = 0;
    const t = world.terrain, over = Math.max(0, y - t.heightAt(x, z)), site = world.site;
    if (site.coastal && y < 900) {
      for (let k = 0; k < 4; k++) {
        this.at = (this.at + 1) % this.wet.length;
        const a = ((this.at % WAYS) / WAYS) * 2 * Math.PI, r = SEA[Math.floor(this.at / WAYS)];
        this.wet[this.at] = t.heightAt(x + Math.sin(a) * r, z - Math.cos(a) * r) < 0.3 ? 1 : 0;
      }
      this.beach(s.shore, y, t.heightAt(x, z) < 0.3, rx, rz);
    } else s.shore.level = 0;
    const f = world.falls.roar(x, y, z);
    s.falls.level = f;
    if (f) s.falls.pan = pan(world.falls.loudest.x - x, 0, world.falls.loudest.z - z);
    world.roads.noise(x, z, over, rx, rz, s.road);
    s.village.level = world.village(x, z, over);
    if (world.steeple) s.village.pan = pan(world.steeple.x - x, 0, world.steeple.z - z);
    if ((this.timer -= dt) <= 0) {
      this.timer = 1.6;
      this.listen(world, x, y, z, over);
      this.herd = world.props.grazing(x, z, 650).map((c) => ({ ...c, y: t.heightAt(c.x, c.z) }));
      const { lat, lon } = site.launch, c = world.cond;
      s.europe = lat > 36 && lat < 66 && lon > -11 && lon < 40;
      s.birds = (1 - 0.85 * world.season.bare) * (1 - 0.45 * smoothstep(0, 1, world.season.gold)) * smoothstep(-0.05, 0.05, world.sun[1]) * clamp(1.25 - 0.05 * c.windSpeed, 0.2, 1);
      s.surface = this.ground(world, q.pos[0], q.pos[2]);
    }
    s.wood.level = this.trees.sum;
    s.wood.pan = (this.trees.x * rx + this.trees.z * rz) / (this.trees.sum + 0.05);
    s.cows.length = this.herd.length;
    this.herd.forEach((c, i) => { const d = Math.hypot(c.x - x, c.y - y, c.z - z); s.cows[i] ??= { id: 0, ...quiet() }; const o = s.cows[i]; o.id = c.id; o.level = (1 / (1 + (d / 70) ** 1.5)) * (1 - smoothstep(350, 650, d)); o.pan = 0.9 * pan(c.x - x, c.y - y, c.z - z); });
    return s;
  }

  /** Every tree nearby rustles a little; the grass around one's feet too. */
  private listen(world: World, x: number, y: number, z: number, over: number) {
    const T = this.trees;
    let sum = 0, ex = 0, ez = 0;
    if (over < 500) world.forest.each(x, z, 170, (tx, ty, tz) => { const dx = tx - x, dz = tz - z, d2 = dx * dx + dz * dz + (ty - y) ** 2, w = 1 / (1 + d2 / 5600), d = Math.sqrt(d2) + 2; sum += w; ex += (w * dx) / d; ez += (w * dz) / d; });
    const k = 1 - Math.exp(-sum / 220);
    T.sum = Math.min(1, k + 0.12 / (1 + (over / 25) ** 2)); T.x = sum ? (ex / sum) * k : 0; T.z = sum ? (ez / sum) * k : 0;
  }

  /** Surf is heard from the line where land and sea meet. */
  private beach(out: Source, high: number, afloat: boolean, rx: number, rz: number) {
    let sum = 0, side = 0;
    for (let d = 0; d < WAYS; d++) for (let i = 0; i < SEA.length; i++) if (!!this.wet[i * WAYS + d] !== afloat) {
      const a = (d / WAYS) * 2 * Math.PI, r = i ? (SEA[i] + SEA[i - 1]) / 2 : SEA[0] / 2, w = 1 / (1 + (r * r + high * high) / 32400);
      sum += w; side += w * (Math.sin(a) * rx - Math.cos(a) * rz);
      break;
    }
    out.level = clamp01(sum / 3);
    out.pan = sum ? side / sum : 0;
  }

  private ground(world: World, x: number, z: number): Surface {
    const y = world.heightAt(x, z), S = world.season, k = world.scenery.kindAt(x, z);
    if ((S.amount > 0.3 && y > S.line + 60) || k === COVER.ice) return 'snow';
    return k === COVER.sand || world.site.id === 'pilat' ? 'sand' : k === COVER.rock ? 'rock' : 'grass';
  }
}
