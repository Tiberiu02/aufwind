/** How the first words between two browsers travel, before they are connected with each other. */
export interface Signal {
  /** Everybody who listens on the same topic hears it. */
  send(text: string): void;
  onText: (text: string) => void;
  /** Called when a way out opens or closes. */
  onChange: () => void;
  /** Ways out that are open, and whether it is hopeless. */
  readonly open: number;
  readonly dead: boolean;
  /** Back from the background, or the network has changed. */
  wake(): void;
  close(): void;
}

/** Between tabs of one browser, for tests. */
export class LocalSignal implements Signal {
  onText: (text: string) => void = () => {};
  onChange = () => {};
  readonly dead = false;
  open = 0;
  private readonly ch: BroadcastChannel;

  constructor(topic: string) {
    this.ch = new BroadcastChannel(`aufwind ${topic}`);
    this.ch.onmessage = (e) => { if (typeof e.data === 'string') this.onText(e.data); };
    queueMicrotask(() => { this.open = 1; this.onChange(); });
  }

  send(text: string) {
    if (this.open) this.ch.postMessage(text);
  }
  wake() {}
  close() {
    this.open = 0;
    this.ch.close();
  }
}
