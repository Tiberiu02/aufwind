/** What phones do to a page in the middle of a flight: go dark, show their bars, and leave when their back button is pressed. */

const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export class Phone {
  private lock: WakeLockSentinel | null = null;
  private light = false;
  private watcher: CloseWatcher | null = null;
  private readonly watching = /Android/.test(navigator.userAgent) && 'CloseWatcher' in window;

  /**
   * @param back one step back, as the button on the screen would do it
   * @param deep whether there is anywhere to step back to; if not, back leaves the page as usual
   * @param bared the full screen has been left
   */
  constructor(private readonly back: () => void, private readonly deep: () => boolean, bared: () => void) {
    document.addEventListener('visibilitychange', () => { if (!document.hidden && this.light) void this.shine(); });
    document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) bared(); });
    for (const e of ['fullscreenchange', 'resize']) (e === 'resize' ? window : document).addEventListener(e, () => { this.cutout(); setTimeout(() => this.cutout(), 400); });
    this.cutout();
    // The keyboard may push the page up on an iPhone, and leaves it there.
    const home = () => { if (scrollX || scrollY) scrollTo(0, 0); };
    addEventListener('scroll', () => { if (!(document.activeElement instanceof HTMLInputElement)) home(); });
    addEventListener('focusout', () => setTimeout(home, 60));
  }

  /**
   * In full screen the page reaches up behind the camera in the glass. Some browsers say how far down that goes, others
   * claim there is nothing, so on tall screens room is left all the same.
   */
  private cutout() {
    const root = document.documentElement, full = !!document.fullscreenElement || matchMedia('(display-mode: fullscreen)').matches;
    root.style.removeProperty('--safe-t');
    if (ios || !full || !matchMedia('(pointer: coarse)').matches || innerHeight < innerWidth * 1.9) return;
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;height:env(safe-area-inset-top, 0px)';
    document.body.append(probe);
    const told = probe.offsetHeight;
    probe.remove();
    if (told < 24) root.style.setProperty('--safe-t', '40px');
  }

  /** @param busy something is happening on the screen: it stays on, nobody touches it on a long glide */
  update(busy: boolean) {
    if (busy !== this.light) {
      this.light = busy;
      if (busy) void this.shine();
      else { void this.lock?.release().catch(() => {}); this.lock = null; }
    }
    if (!this.watching || this.deep() === !!this.watcher) return;
    if (this.watcher) { this.watcher.destroy(); this.watcher = null; return; }
    this.watcher = new CloseWatcher();
    this.watcher.onclose = () => { this.watcher = null; this.back(); };
  }

  private async shine() {
    if (!navigator.wakeLock || (this.lock && !this.lock.released)) return;
    const l = await navigator.wakeLock.request('screen').catch(() => null); // refused when the battery is low
    if (this.light) this.lock = l; else void l?.release();
  }

  /** Only after a tap. iPads leave the full screen when a finger is drawn down the glass, which is how one brakes here. */
  fill() {
    if (!ios && !document.fullscreenElement) void document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }).catch(() => {});
  }
}
