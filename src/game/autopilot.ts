/** Flies a real glider by itself: used behind the menu and as a gentle demonstration. */
import { clamp, wrapPi } from '../core/math';
import type { PilotInput, Session } from './session';

export class Autopilot {
  private wp = 0;
  private circling = 0;
  private side = 1;
  private readonly out: PilotInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };

  constructor(private readonly s: Session, private readonly points: { x: number; z: number }[], private readonly heightAt: (x: number, z: number) => number) {}

  update(dt: number): PilotInput {
    const { s, out } = this, g = s.g, x = g.pos[0], y = g.pos[1], z = g.pos[2], hd = g.heading;
    // climb where the air climbs
    if (this.circling > 0) {
      this.circling -= dt;
      if (s.varioAvg < -0.2 && this.circling < 25) this.circling = 0;
    } else if (s.vario > 0.9 && s.agl > 90) {
      this.circling = 45;
      this.side = g.bank >= 0 ? 1 : -1;
    }
    const p = this.points[this.wp % this.points.length];
    if (Math.hypot(p.x - x, p.z - z) < 160) this.wp++;
    let want = Math.atan2(p.x - x, -(p.z - z));
    let bank: number;
    if (this.circling > 0) bank = this.side * 0.5;
    else bank = clamp(wrapPi(want - hd) * 0.9, -0.42, 0.42);
    // stay off the hillside
    let worst = 1e9, turn = 0;
    for (const a of [-0.7, -0.35, 0, 0.35, 0.7]) for (const d of [70, 150]) {
      const h = y - d / 8 - this.heightAt(x + Math.sin(hd + a) * d, z - Math.cos(hd + a) * d);
      if (h < worst) { worst = h; turn = a; }
    }
    if (worst < 45) { bank = turn > 0 ? -0.6 : 0.6; this.circling = 0; }
    const u = clamp(bank * 1.35 + (bank - g.bank) * 1.6 + g.w[2] * 0.6, -1, 1);
    out.shift = u;
    out.brakeR = Math.max(0, u) * 0.34 + 0.05;
    out.brakeL = Math.max(0, -u) * 0.34 + 0.05;
    return out;
  }
}
