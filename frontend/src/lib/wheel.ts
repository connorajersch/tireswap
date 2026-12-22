import {
  DAYS_IN_YEAR,
  MONTH_SPANS,
  type Season,
  dayOffset,
  dayOfYear,
  dayParts,
  daysUntil,
  wrapDay,
} from "./dates";
import { Ratchet } from "./ratchet";
import {
  FONT,
  INK,
  PHONE_WIDTH,
  SUMMER,
  WINTER,
  YELLOW,
  clamp01,
  fitCanvas,
  lerp,
} from "./theme";

/**
 * The spinning tire. One full turn is one year, and the day under the pointer is the
 * app's current date. This class owns the physics and the drawing and knows nothing
 * about React: components call its methods and read `getSnapshot()` through
 * `useWheelState()`.
 *
 * One instance lives for the whole session, so the same tire carries over between the
 * landing page, the swap page and the map.
 */

export type WheelPage = "landing" | "swap" | "explore";

/** A year that was left out of the average, drawn as a flag on the tread. */
export type WheelFlag = { day: number; year: number };

export type WheelSubject = {
  season: Season;
  /** False while the season is only a stand-in because no place is chosen yet. */
  named: boolean;
  flags: WheelFlag[];
  /** Small lettering around the sidewall. */
  sidewall: string;
};

export type WheelSnapshot = {
  day: number;
  dragging: boolean;
  playing: boolean;
};

type FrameListener = (time: number, seconds: number) => void;

type SpinOptions = {
  milliseconds?: number;
  /** Extra full turns before landing. */
  turns?: number;
  /** Always go forward in time and ease in, for telling the story of the year. */
  forward?: boolean;
};

type Spin = {
  from: number;
  distance: number;
  start: number;
  duration: number;
  forward: boolean;
};

type Geometry = {
  width: number;
  height: number;
  /** Outer radius of the tire. */
  radius: number;
  /** Scale of everything drawn on the tire; 1 on a 1440 px wide screen. */
  unit: number;
  centerX: number;
  centerY: number;
};

const TAU = Math.PI * 2;
const DAY_ANGLE = TAU / DAYS_IN_YEAR;
const TREAD_BLOCKS = 73; // five days each

/** Stand-in season before a place is chosen: the middle of the Canadian range. */
export const TYPICAL_SEASON: Season = { summer: 127, winter: 292 };

const normalizeAngle = (angle: number): number =>
  Math.atan2(Math.sin(angle), Math.cos(angle));

export class WheelEngine {
  readonly today: number;
  readonly ratchet = new Ratchet();

  private canvas: HTMLCanvasElement | null = null;
  private frame = 0;
  // There is no window when the homepage is rendered at build time.
  private readonly motion =
    typeof window === "undefined"
      ? null
      : window.matchMedia("(prefers-reduced-motion: reduce)");

  /** Day under the pointer. Not wrapped, so several turns are just a bigger number. */
  private rotation: number;
  private velocity = 0; // days per second
  private spin: Spin | null = null;
  private lastDay: number;
  private touched = false;
  private lastActive = 0;
  private dragAngle = 0;
  private dragTime = 0;

  private page: WheelPage = "landing";
  private landing = 1; // eased 0..1
  private explore = 0; // eased 0..1
  private settling = false;
  private strip = { size: "", height: 238 };

  private subject: WheelSubject = {
    season: TYPICAL_SEASON,
    named: false,
    flags: [],
    sidewall: "",
  };
  private summer = TYPICAL_SEASON.summer; // eased toward the subject's season
  private winter = TYPICAL_SEASON.winter;

  private readonly flakes = Array.from({ length: 120 }, () => ({
    x: Math.random(),
    y: Math.random(),
    radius: 1.5 + Math.random() * 4.5,
    speed: 0.03 + Math.random() * 0.07,
    phase: Math.random() * TAU,
  }));

  private snapshot: WheelSnapshot;
  private readonly subscribers = new Set<() => void>();
  private readonly frameListeners = new Set<FrameListener>();

  constructor(now: Date = new Date()) {
    this.today = dayOfYear(now);
    this.rotation = this.today;
    this.lastDay = this.today;
    this.snapshot = { day: this.today, dragging: false, playing: false };
  }

  // --- React bindings -----------------------------------------------------------

  getSnapshot = (): WheelSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  };

  /** Called on every drawn frame while the map is at least partly open. */
  onFrame(listener: FrameListener): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  /** Start drawing into a canvas. Returns a function that stops. */
  attach(canvas: HTMLCanvasElement): () => void {
    this.canvas = canvas;
    canvas.addEventListener("pointerdown", this.handleDown);
    canvas.addEventListener("pointermove", this.handleMove);
    canvas.addEventListener("pointerup", this.handleUp);
    canvas.addEventListener("pointercancel", this.handleUp);
    // Canvas text does not trigger a font load by itself.
    void document.fonts?.load(`900 60px ${FONT}`, "NOV").catch(() => undefined);

    let previous = performance.now();
    let drawn = 0;
    const loop = (time: number) => {
      const seconds = Math.min(0.05, (time - previous) / 1000);
      previous = time;
      this.step(time, seconds);
      // An idle tire only has snow falling, which does not need every frame.
      const idle = time - this.lastActive > 9000;
      if (this.isMoving() || time - drawn > (idle ? 66 : 30)) {
        const elapsed = Math.min(0.1, (time - drawn) / 1000);
        drawn = time;
        this.draw(time, elapsed);
        if (this.explore > 0.02) {
          this.frameListeners.forEach((listener) => listener(time, elapsed));
        }
      }
      this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(this.frame);
      canvas.removeEventListener("pointerdown", this.handleDown);
      canvas.removeEventListener("pointermove", this.handleMove);
      canvas.removeEventListener("pointerup", this.handleUp);
      canvas.removeEventListener("pointercancel", this.handleUp);
      this.canvas = null;
    };
  }

  // --- Controls -----------------------------------------------------------------

  get reducedMotion(): boolean {
    return this.motion?.matches ?? true;
  }

  setPage(page: WheelPage): void {
    if (page === this.page) {
      return;
    }
    // The landing tire idles at an arbitrary date; the map should open on today.
    if (this.page === "landing" && page === "explore") {
      this.rotation = this.today;
    }
    this.page = page;
    this.touch();
    this.update({ playing: false });
  }

  setSubject(subject: WheelSubject): void {
    this.subject = subject;
  }

  /** Roll to a day, the short way round unless `turns` or `forward` is set. */
  spinTo(day: number, options: SpinOptions = {}): void {
    const { turns = 0, forward = false } = options;
    this.touch();
    this.velocity = 0;
    this.update({ playing: false });

    const short = turns === 0 && !forward;
    const distance =
      (short ? dayOffset(this.rotation, day) : daysUntil(this.rotation, day)) +
      turns * DAYS_IN_YEAR;
    if (this.reducedMotion) {
      this.rotation += distance;
      this.spin = null;
      return;
    }
    this.spin = {
      from: this.rotation,
      distance,
      start: performance.now(),
      duration: options.milliseconds ?? 900 + Math.min(1100, Math.abs(distance) * 8),
      forward,
    };
  }

  /** Jump without animation, for the keyboard-accessible slider. */
  setDay(day: number): void {
    this.touch();
    this.spin = null;
    this.velocity = 0;
    this.rotation += dayOffset(wrapDay(Math.round(this.rotation)), day);
    this.update({ playing: false });
  }

  setPlaying(playing: boolean): void {
    this.touch();
    this.spin = null;
    this.velocity = 0;
    this.update({ playing });
  }

  // --- Physics ------------------------------------------------------------------

  private touch(): void {
    this.lastActive = performance.now();
  }

  private update(change: Partial<WheelSnapshot>): void {
    const next = { ...this.snapshot, ...change };
    if (
      next.day !== this.snapshot.day ||
      next.dragging !== this.snapshot.dragging ||
      next.playing !== this.snapshot.playing
    ) {
      this.snapshot = next;
      this.subscribers.forEach((listener) => listener());
    }
  }

  private isMoving(): boolean {
    return (
      this.spin !== null ||
      this.snapshot.dragging ||
      this.snapshot.playing ||
      this.velocity !== 0 ||
      this.page === "landing" ||
      this.settling
    );
  }

  private step(time: number, seconds: number): void {
    const ease = this.reducedMotion ? 1 : 1 - Math.exp(-seconds * 5);
    const { season, named } = this.subject;
    const exploreGoal = this.page === "explore" ? 1 : 0;
    const landingGoal = this.page === "landing" ? 1 : 0;
    this.summer += (season.summer - this.summer) * ease;
    this.winter += (season.winter - this.winter) * ease;
    this.explore += (exploreGoal - this.explore) * ease;
    this.landing += (landingGoal - this.landing) * ease;
    this.settling =
      Math.abs(exploreGoal - this.explore) +
        Math.abs(landingGoal - this.landing) +
        Math.abs(season.summer - this.summer) / 50 >
      0.004;

    if (this.spin) {
      this.stepSpin(this.spin, time);
    } else if (this.snapshot.playing) {
      this.rotation += seconds * 30;
    } else if (!this.snapshot.dragging) {
      const coasting = Math.abs(this.velocity) > 3;
      if (this.page === "landing" && !coasting && !this.reducedMotion) {
        this.velocity = 0;
        this.rotation += seconds * 12;
      } else if (coasting) {
        this.rotation += this.velocity * seconds;
        this.velocity *= Math.exp(-seconds * 1.7);
      } else {
        this.velocity = 0;
        this.settleOnDay(seconds);
      }
    }

    const rounded = Math.round(this.rotation);
    if (rounded !== this.lastDay) {
      this.lastDay = rounded;
      const day = wrapDay(rounded);
      if (this.page !== "landing") {
        if (named && (day === season.summer || day === season.winter)) {
          this.clunk();
        } else {
          this.ratchet.tick(time);
        }
      }
      this.update({ day });
    }
  }

  private stepSpin(spin: Spin, time: number): void {
    const progress = Math.min(1, (time - spin.start) / spin.duration);
    const back = progress - 1;
    let eased = 1 + back ** 3;
    if (spin.forward) {
      eased = progress < 0.5 ? 4 * progress ** 3 : 1 + 4 * back ** 3;
    } else if (Math.abs(spin.distance) > 12) {
      // Long spins overshoot a little, then roll back onto the date.
      eased = 1 + 1.392 * back ** 3 + 0.392 * back ** 2;
    }
    this.rotation = spin.from + spin.distance * eased;
    if (progress >= 1) {
      this.spin = null;
      this.clunk();
    }
  }

  /** Come to rest on a whole day, or on a swap date if one is within reach. */
  private settleOnDay(seconds: number): void {
    let target = Math.round(this.rotation);
    if (this.subject.named) {
      for (const day of [this.subject.season.summer, this.subject.season.winter]) {
        const offset = dayOffset(this.rotation, day);
        if (Math.abs(offset) < 4) {
          target = this.rotation + offset;
        }
      }
    }
    const gap = target - this.rotation;
    this.rotation =
      Math.abs(gap) > 0.002
        ? this.rotation + gap * (1 - Math.exp(-seconds * 14))
        : target;
  }

  private clunk(): void {
    if (this.page === "landing") {
      return;
    }
    if (this.touched) {
      navigator.vibrate?.(14);
    }
    this.ratchet.clunk();
  }

  // --- Dragging -----------------------------------------------------------------

  /** Pointer position as an angle around the hub, 0 at the top, clockwise. */
  private pointerAngle(event: PointerEvent): number {
    if (!this.canvas) {
      return 0;
    }
    const box = this.canvas.getBoundingClientRect();
    const { centerX, centerY } = this.geometry(
      this.canvas.clientWidth,
      this.canvas.clientHeight,
    );
    return Math.atan2(
      event.clientX - box.left - centerX,
      centerY - (event.clientY - box.top),
    );
  }

  private handleDown = (event: PointerEvent): void => {
    this.touched = true;
    this.touch();
    this.spin = null;
    this.velocity = 0;
    this.canvas?.setPointerCapture(event.pointerId);
    this.dragAngle = this.pointerAngle(event);
    this.dragTime = performance.now();
    this.update({ dragging: true, playing: false });
  };

  private handleMove = (event: PointerEvent): void => {
    this.touch();
    if (!this.snapshot.dragging) {
      return;
    }
    const angle = this.pointerAngle(event);
    const now = performance.now();
    const days = -normalizeAngle(angle - this.dragAngle) / DAY_ANGLE;
    const speed = days / (Math.max(4, now - this.dragTime) / 1000);
    this.rotation += days;
    this.velocity = this.velocity * 0.6 + speed * 0.4;
    this.dragAngle = angle;
    this.dragTime = now;
  };

  private handleUp = (): void => {
    if (!this.snapshot.dragging) {
      return;
    }
    // Holding still before letting go means "stop here", not "flick".
    const held = performance.now() - this.dragTime > 90;
    this.velocity =
      held || this.reducedMotion ? 0 : Math.max(-900, Math.min(900, this.velocity));
    this.update({ dragging: false });
  };

  // --- Drawing ------------------------------------------------------------------

  /** Height of the tire strip under the map: --strip in index.css, read once per size. */
  private stripHeight(width: number, height: number): number {
    const size = `${width}x${height}`;
    if (this.canvas && this.strip.size !== size) {
      const value = getComputedStyle(this.canvas).getPropertyValue("--strip");
      this.strip = { size, height: parseFloat(value) || 238 };
    }
    return this.strip.height;
  }

  private geometry(width: number, height: number): Geometry {
    const phone = width < PHONE_WIDTH;
    const strip = this.stripHeight(width, height);

    // Past 1800 px the tire stops growing, or only its lettering would fit on screen.
    const swapRadius = Math.max(Math.min(width, 1800) * 0.53, height * 0.55);
    const swapUnit = swapRadius / 760;

    // The tire sits a set way down the screen, but on short ones it gives way to the
    // text above it. These sums mirror the paddings and font sizes in index.css.
    const headline = 0.98 * Math.min(138, 0.096 * width);
    const belowSwapText = phone ? 400 : 166 + headline + 92 * swapUnit;
    const swapTop = Math.max(height * (phone ? 0.535 : 0.49), belowSwapText);
    const title = Math.max(40, Math.min(0.062 * width, 0.11 * height, 90));
    const belowLandingText = phone ? 520 : 350 + 1.96 * title;
    const landingTop = Math.max(height * (phone ? 0.665 : 0.645), belowLandingText);
    const exploreTop = height - strip + 0.225 * strip;

    const radius = lerp(swapRadius, Math.max(width * 0.8, 620), this.explore);
    const top = lerp(lerp(swapTop, landingTop, this.landing), exploreTop, this.explore);
    return {
      width,
      height,
      radius,
      unit: lerp(swapUnit, phone ? 0.62 : 0.82, this.explore),
      centerX: width / 2,
      centerY: top + radius,
    };
  }

  private draw(time: number, seconds: number): void {
    const fitted = this.canvas && fitCanvas(this.canvas);
    if (!fitted) {
      return;
    }
    const { ctx, width, height } = fitted;
    const geometry = this.geometry(width, height);
    this.drawSeasons(ctx, geometry, time, seconds);

    const { radius, centerX, centerY } = geometry;
    const halfWidth = width / 2 + 90;
    // Furthest angle from the top that can still be on screen.
    const reach = halfWidth >= radius ? 2.2 : Math.asin(halfWidth / radius) + 0.06;
    ctx.save();
    ctx.translate(centerX, centerY);
    this.drawTread(ctx, geometry, reach);
    this.drawTicks(ctx, geometry, reach);
    this.drawLettering(ctx, geometry, reach);
    if (this.subject.named) {
      this.drawSwapStripes(ctx, geometry);
      this.drawFlags(ctx, geometry, reach);
    }
    this.drawRim(ctx, geometry);
    ctx.restore();
    this.drawPointer(ctx, geometry);
  }

  private angleOf(day: number): number {
    return (day - this.rotation) * DAY_ANGLE;
  }

  /** The sky: one wedge per season, turning with the tire. Snow falls in the cold one. */
  private drawSeasons(
    ctx: CanvasRenderingContext2D,
    { width, height, radius, unit, centerX, centerY }: Geometry,
    time: number,
    seconds: number,
  ): void {
    const far = width + height * 2 + radius;
    const wedge = (from: number, to: number) => {
      ctx.beginPath();
      ctx.moveTo(centerX, centerY);
      ctx.arc(
        centerX,
        centerY,
        far,
        this.angleOf(from) - Math.PI / 2,
        this.angleOf(to) - Math.PI / 2,
      );
      ctx.closePath();
    };

    ctx.fillStyle = SUMMER;
    ctx.fillRect(0, 0, width, height);
    wedge(this.winter, this.summer + DAYS_IN_YEAR);
    ctx.fillStyle = WINTER;
    ctx.fill();

    ctx.fillStyle = "rgba(255, 255, 255, 0.1)";
    for (const month of MONTH_SPANS) {
      if (month.index % 2 === 0) {
        wedge(month.start + 0.5, month.start + month.length + 0.5);
        ctx.fill();
      }
    }

    ctx.save();
    wedge(this.winter, this.summer + DAYS_IN_YEAR);
    ctx.clip();
    ctx.fillStyle = "#FFFFFF";
    for (const flake of this.flakes) {
      if (!this.reducedMotion) {
        flake.y += flake.speed * seconds * (0.6 + flake.radius * 0.25);
        flake.x += Math.sin(time / 900 + flake.phase) * 0.0004;
        if (flake.y > 1.02) {
          flake.y = -0.02;
          flake.x = Math.random();
        }
      }
      ctx.beginPath();
      ctx.arc(
        flake.x * width,
        flake.y * height,
        flake.radius * Math.max(0.7, unit),
        0,
        TAU,
      );
      ctx.fill();
    }
    ctx.restore();
  }

  /** 0 in summer, 1 in winter, easing across the few days around each swap. */
  private coldness(day: number): number {
    const length = daysUntil(this.winter, this.summer);
    const since = daysUntil(this.winter, day);
    return since <= length
      ? Math.min(1, 0.5 + Math.min(since, length - since) / 5)
      : Math.max(0, 0.5 - Math.min(since - length, DAYS_IN_YEAR - since) / 5);
  }

  /** Tread blocks: deep and siped in winter, shallow and tight in summer. */
  private drawTread(
    ctx: CanvasRenderingContext2D,
    { radius, unit }: Geometry,
    reach: number,
  ): void {
    const base = radius - 34 * unit;
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(0, 0, base, 0, TAU);
    ctx.fill();

    const pitch = DAY_ANGLE * 5 * base;
    for (let block = 0; block < TREAD_BLOCKS; block++) {
      const middle = block * 5 + 3;
      const angle = this.angleOf(middle);
      if (Math.abs(normalizeAngle(angle)) > reach + 0.1) {
        continue;
      }
      const cold = this.coldness(middle);
      const half = (pitch * (0.94 - cold * 0.2)) / 2;
      const top = -base - (9 + cold * (block % 2 ? 34 : 27)) * unit;
      const height = -base - top;
      const bevel = cold * 5 * unit;
      const flare = cold * 3 * unit;

      ctx.save();
      ctx.rotate(angle);
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.moveTo(-half - flare, -base + 8 * unit);
      ctx.lineTo(-half, top + bevel);
      ctx.lineTo(-half + bevel, top);
      ctx.lineTo(half - bevel, top);
      ctx.lineTo(half, top + bevel);
      ctx.lineTo(half + flare, -base + 8 * unit);
      ctx.fill();

      if (cold > 0.5) {
        const sipes = Math.max(3, Math.round((half * 2) / (16 * unit)) - 1);
        ctx.globalAlpha = (cold - 0.5) * 2;
        ctx.strokeStyle = WINTER;
        ctx.lineWidth = 1.7 * unit;
        ctx.lineJoin = "round";
        for (let sipe = 1; sipe <= sipes; sipe++) {
          const x = (sipe / (sipes + 1) - 0.5) * half * 2;
          ctx.beginPath();
          ctx.moveTo(x, top);
          ctx.lineTo(x + 3 * unit, -base - height * 0.7);
          ctx.lineTo(x - 3 * unit, -base - height * 0.4);
          ctx.lineTo(x, -base - height * 0.14);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }

      ctx.strokeStyle = "#34383F";
      ctx.lineWidth = (2 + cold * 4) * unit;
      ctx.beginPath();
      ctx.moveTo(pitch / 2, -base + 2 * unit);
      ctx.lineTo(pitch / 2, -base + (18 + cold * 13) * unit);
      ctx.stroke();
      ctx.restore();
    }

    const ring = (offset: number, color: string, thickness: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = thickness * unit;
      ctx.beginPath();
      ctx.arc(0, 0, radius - offset * unit, 0, TAU);
      ctx.stroke();
    };
    ring(72, "#2A2D33", 2);
    ring(77, "#2A2D33", 2);
    ring(235, "#2A2D33", 2);
    ring(262, "#22252A", 10);
  }

  /** One tick a day, with the 10th and 20th of each month numbered. */
  private drawTicks(
    ctx: CanvasRenderingContext2D,
    { radius, unit }: Geometry,
    reach: number,
  ): void {
    const r = radius - 81 * unit;
    const center = Math.round(this.rotation);
    const count = Math.ceil(reach / DAY_ANGLE);
    for (let day = center - count; day <= center + count; day++) {
      const { date } = dayParts(day);
      const first = date === 1;
      const length = first ? 24 : date % 5 === 0 ? 13 : 7;
      const thickness = (first ? 4 : 2) * unit;
      ctx.save();
      ctx.rotate(this.angleOf(day));
      ctx.fillStyle = first ? "#FFFFFF" : "#8E96A1";
      ctx.fillRect(-thickness / 2, -r, thickness, length * unit);
      if (date === 10 || date === 20) {
        ctx.globalAlpha = 1 - this.landing;
        ctx.font = `700 ${15 * Math.max(unit, 0.78)}px ${FONT}`;
        ctx.textAlign = "center";
        ctx.fillStyle = "#B9C0CA";
        ctx.fillText(String(date), 0, -r + 33 * unit);
      }
      ctx.restore();
    }
  }

  private drawLettering(
    ctx: CanvasRenderingContext2D,
    { radius, unit }: Geometry,
    reach: number,
  ): void {
    const write = (
      text: string,
      middle: number,
      r: number,
      color: string,
      spacing: number,
      alpha: number,
    ) => {
      if (alpha < 0.02) {
        return;
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      const letters = Array.from(text, (letter) => ({
        letter,
        width: ctx.measureText(letter).width + spacing,
      }));
      let position = -letters.reduce((sum, { width }) => sum + width, 0) / 2;
      for (const { letter, width } of letters) {
        const angle = middle + (position + width / 2) / r;
        position += width;
        if (Math.abs(normalizeAngle(angle)) <= reach + 0.1) {
          ctx.save();
          ctx.rotate(angle);
          ctx.fillText(letter, 0, -r);
          ctx.restore();
        }
      }
      ctx.globalAlpha = 1;
    };

    ctx.font = `900 extra-expanded ${74 * unit}px ${FONT}`;
    const largeRadius = radius - 189 * unit;
    for (const month of MONTH_SPANS) {
      const name = month.name.slice(0, 3).toUpperCase();
      const middle = this.angleOf(month.start + month.length / 2 + 0.5);
      write(name, middle, largeRadius, "#FFFFFF", 3 * unit, 1 - this.landing);
    }
    for (let i = 0; i < 4; i++) {
      const middle = this.angleOf((i * DAYS_IN_YEAR) / 4);
      write("TIRESWAP", middle, largeRadius, "#FFFFFF", 10 * unit, this.landing);
    }

    if (this.subject.named) {
      ctx.font = `700 expanded ${15 * Math.max(unit, 0.78)}px ${FONT}`;
      const alpha = (1 - this.landing) * (1 - this.explore);
      const text = this.subject.sidewall;
      const r = radius - 228 * unit;
      const length = ctx.measureText(text).width + (text.length + 12) * 3.4 * unit;
      // Repeat it only as often as it fits, so long names never run into themselves.
      const repeats = Math.max(1, Math.min(3, Math.floor((TAU * r) / length)));
      for (let i = 0; i < repeats; i++) {
        const middle = this.angleOf((i * DAYS_IN_YEAR) / repeats);
        write(text, middle, r, "#B9C0CA", 3.4 * unit, alpha);
      }
    }
  }

  private drawSwapStripes(ctx: CanvasRenderingContext2D, g: Geometry): void {
    for (const day of [this.summer, this.winter]) {
      ctx.save();
      ctx.globalAlpha = 1 - this.landing;
      ctx.rotate(this.angleOf(day));
      ctx.fillStyle = YELLOW;
      ctx.fillRect(-4 * g.unit, -g.radius - 12 * g.unit, 8 * g.unit, 290 * g.unit);
      ctx.restore();
    }
  }

  private drawFlags(
    ctx: CanvasRenderingContext2D,
    { radius, unit }: Geometry,
    reach: number,
  ): void {
    const alpha = 1 - Math.max(this.landing, this.explore) * 2;
    if (alpha <= 0) {
      return;
    }
    const size = Math.max(unit, 0.8);
    let previousDay = -DAYS_IN_YEAR;
    let level = 0;
    for (const flag of [...this.subject.flags].sort((a, b) => a.day - b.day)) {
      // Stack flags that would otherwise overlap.
      level = flag.day - previousDay < 9 ? level + 1 : 0;
      previousDay = flag.day;
      const angle = this.angleOf(flag.day);
      const offset = normalizeAngle(angle);
      if (Math.abs(offset) > reach) {
        continue;
      }
      const top = -radius - (76 + level * 30) * unit;
      const text = String(flag.year);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.rotate(angle);
      ctx.fillStyle = INK;
      ctx.fillRect(-1.5 * unit, top, 3 * unit, (82 + level * 30) * unit);
      ctx.font = `800 ${17 * size}px ${FONT}`;
      const width = ctx.measureText(text).width + 14 * unit;
      // Fly toward the middle of the screen, clear of the date cards at the sides.
      const left = offset > 0.06 ? 1.5 * unit - width : -1.5 * unit;
      ctx.fillRect(left, top - 4 * unit, width, 26 * size);
      ctx.fillStyle = "#FFFFFF";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(text, left + 7 * unit, top + 15 * size);
      ctx.restore();
    }
  }

  private drawRim(ctx: CanvasRenderingContext2D, g: Geometry): void {
    const r = g.radius - 277 * g.unit;
    if (g.centerY - r >= g.height) {
      return;
    }
    const disc = (size: number, color: string) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(0, 0, size, 0, TAU);
      ctx.fill();
    };
    disc(r, "#DCE1E7");
    disc(r * 0.93, "#23262B");
    for (let spoke = 0; spoke < 10; spoke++) {
      ctx.save();
      ctx.rotate((spoke * TAU) / 10 - this.rotation * DAY_ANGLE);
      ctx.fillStyle = spoke % 2 ? "#B6BDC7" : "#E9EDF1";
      ctx.beginPath();
      ctx.moveTo(-r * 0.05, 0);
      ctx.lineTo(-r * 0.115, -r * 0.95);
      ctx.lineTo(r * 0.115, -r * 0.95);
      ctx.lineTo(r * 0.05, 0);
      ctx.fill();
      ctx.restore();
    }
    ctx.lineWidth = 3 * g.unit;
    ctx.strokeStyle = "#9AA2AD";
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.955, 0, TAU);
    ctx.stroke();
  }

  private drawPointer(ctx: CanvasRenderingContext2D, g: Geometry): void {
    const tip = g.centerY - g.radius - 20 * g.unit;
    const size = 17 * Math.max(g.unit, 0.78);
    ctx.globalAlpha = clamp01(1 - this.landing);
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.moveTo(g.centerX - size, tip - size * 1.5);
    ctx.lineTo(g.centerX + size, tip - size * 1.5);
    ctx.lineTo(g.centerX, tip);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}
