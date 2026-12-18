/** The tire's ratchet sound, synthesized so there are no audio files to ship. */
export class Ratchet {
  enabled = false;
  private context: AudioContext | null = null;
  private lastTick = 0;

  /** Call from a click: browsers only start audio from a user gesture. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled) {
      this.context ??= new AudioContext();
      void this.context.resume();
    }
  }

  tick(time: number): void {
    if (time - this.lastTick >= 22) {
      this.lastTick = time;
      this.blip(1900, 0.022, 0.05, "square");
    }
  }

  clunk(): void {
    this.blip(150, 0.14, 0.35, "triangle");
    this.blip(2600, 0.03, 0.08, "square");
  }

  private blip(hz: number, seconds: number, volume: number, type: OscillatorType): void {
    if (!this.enabled || !this.context) {
      return;
    }
    const now = this.context.currentTime;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(hz, now);
    oscillator.frequency.exponentialRampToValueAtTime(hz / 2, now + seconds);
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
    oscillator.connect(gain).connect(this.context.destination);
    oscillator.start(now);
    oscillator.stop(now + seconds);
  }
}
