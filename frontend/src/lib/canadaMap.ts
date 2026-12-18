import type { IndexEntry, MapData } from "../api/types";
import { type Season, dayOffset, daysUntil, isSummer, makeSeason } from "./dates";
import { project } from "./projection";
import { ALL_CANADA, type Region } from "./regions";
import { FONT, INK, SUMMER, WINTER, YELLOW, clamp01, fitCanvas, lerp } from "./theme";

/**
 * The tile map on the Explore page. Like WheelEngine it draws to a canvas and knows
 * nothing about React. Every tile is a real analyzer result for that spot, precomputed
 * into map.json; tiles flip as the date crosses their swap days.
 */

export type MapCity = {
  id: string;
  name: string;
  province: string;
  population: number;
  x: number;
  y: number;
  season: Season | null;
};

type Tile = { x: number; y: number; season: Season | null; flip: number };
type Frame = { x: number; y: number; width: number; height: number };
type Rgb = [number, number, number];
type View = {
  width: number;
  height: number;
  scale: number;
  left: number;
  top: number;
  zoom: number;
};

const TAU = Math.PI * 2;
const FRAME_KEYS = ["x", "y", "width", "height"] as const;

// Pale means the next swap is close, strong means it is months away.
const WINTER_RAMP: [Rgb, Rgb, Rgb] = [
  [255, 255, 255],
  [169, 221, 243],
  [60, 143, 208],
];
const SUMMER_RAMP: [Rgb, Rgb, Rgb] = [
  [255, 233, 160],
  [255, 181, 58],
  [255, 116, 32],
];
const NO_DATA = "#2A2E35";

/** Cities with dots: enough to feel full, few enough to tap. */
const DOTS_NATIONAL = 44;
const DOTS_PER_TERRITORY = 2;
const DOTS_REGIONAL = 36;
const LABELS_NATIONAL = 9;
const LABELS_REGIONAL = 14;
/** Cities this many days from their swap count as "swapping this week". */
export const WEEK = 3;

const HEXAGON = Array.from({ length: 6 }, (_, corner) => ({
  x: Math.sin((corner * Math.PI) / 3),
  y: Math.cos((corner * Math.PI) / 3),
}));

const ramp = ([a, b, c]: [Rgb, Rgb, Rgb], amount: number): string => {
  const t = clamp01(amount) * 2;
  const [from, to, part] = t < 1 ? [a, b, t] : [b, c, t - 1];
  const channel = (i: 0 | 1 | 2) => Math.round(lerp(from[i], to[i], part));
  return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
};

/** Two-week steps, so the map reads as bands rather than a blur. */
const inFortnights = (days: number): number => Math.floor(days / 14) * 14;

export const toMapCities = (locations: IndexEntry[]): MapCity[] =>
  locations
    .filter((entry) => entry.postal_code === null)
    .map((entry) => ({
      id: entry.id,
      name: entry.city,
      province: entry.province,
      population: entry.population,
      ...project(entry.lat, entry.lon),
      season: makeSeason(entry.summer_day, entry.winter_day),
    }))
    .sort((a, b) => b.population - a.population);

export class CanadaMap {
  private readonly tiles: Tile[];
  private readonly national: MapCity[];
  private region: Region = ALL_CANADA;
  private goal: Frame;
  private frame: Frame;
  private dots: MapCity[];
  private selected: MapCity | null = null;
  private hovered: MapCity | null = null;
  private started = false;

  constructor(
    private readonly data: MapData,
    /** Every city, largest first. */
    private readonly cities: MapCity[],
  ) {
    this.tiles = data.tiles.map(([x, y, summer, winter]) => ({
      x,
      y,
      season: makeSeason(summer, winter),
      flip: 0,
    }));
    const territories = ["YT", "NT", "NU"].flatMap((province) =>
      cities.filter((city) => city.province === province).slice(0, DOTS_PER_TERRITORY),
    );
    this.national = [...new Set([...cities.slice(0, DOTS_NATIONAL), ...territories])];
    this.dots = this.national;
    this.goal = this.frameFor(ALL_CANADA);
    this.frame = { ...this.goal };
  }

  setRegion(region: Region): void {
    this.region = region;
    this.goal = this.frameFor(region);
    const { provinces } = region;
    this.dots = provinces
      ? [
          ...new Set([
            ...this.cities
              .filter((city) => provinces.includes(city.province))
              .slice(0, DOTS_REGIONAL),
            ...this.national,
          ]),
        ]
      : this.national;
  }

  /** Any location can be selected, including postal areas that have no dot. */
  setSelected(city: MapCity | null): void {
    this.selected = city;
  }

  setHovered(city: MapCity | null): void {
    this.hovered = city;
  }

  /** The dot nearest to a point in CSS pixels, if one is close enough to mean it. */
  cityAt(canvas: HTMLCanvasElement, clientX: number, clientY: number): MapCity | null {
    const box = canvas.getBoundingClientRect();
    const view = this.view(canvas.clientWidth, canvas.clientHeight);
    let nearest: MapCity | null = null;
    let distance = 48;
    for (const city of this.dots) {
      const x = view.left + city.x * view.scale;
      const y = view.top + city.y * view.scale;
      const gap = Math.hypot(x - (clientX - box.left), y - (clientY - box.top));
      if (gap < distance) {
        distance = gap;
        nearest = city;
      }
    }
    return nearest;
  }

  private frameFor(region: Region): Frame {
    const { width, height } = this.data;
    if (!region.provinces) {
      return { x: width / 2, y: height / 2, width: width + 20, height: height + 20 };
    }
    const members = this.cities.filter(
      (city) => region.provinces?.includes(city.province) && city.population >= 1000,
    );
    if (members.length === 0) {
      return this.frameFor(ALL_CANADA);
    }
    const xs = members.map((city) => city.x);
    const ys = members.map((city) => city.y);
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
    return {
      x: (left + right) / 2,
      y: (top + bottom) / 2,
      width: Math.max(220, right - left + 130),
      height: Math.max(190, bottom - top + 120),
    };
  }

  private view(width: number, height: number): View {
    const fit = (frame: Frame) => Math.min(width / frame.width, height / frame.height);
    const scale = fit(this.frame);
    return {
      width,
      height,
      scale,
      left: width / 2 - this.frame.x * scale,
      top: height / 2 - this.frame.y * scale,
      zoom: scale / fit(this.frameFor(ALL_CANADA)),
    };
  }

  draw(
    canvas: HTMLCanvasElement,
    day: number,
    time: number,
    seconds: number,
    still: boolean,
  ): void {
    const fitted = fitCanvas(canvas);
    if (!fitted) {
      return;
    }
    const { ctx, width, height } = fitted;
    const ease = still ? 1 : 1 - Math.exp(-seconds * 6);
    for (const key of FRAME_KEYS) {
      this.frame[key] += (this.goal[key] - this.frame[key]) * ease;
    }
    const view = this.view(width, height);

    // Zoomed in, tiles shrink away toward the edges instead of being cut off, and stay
    // clear of the header that overlaps the top left of the map on wide screens.
    const zoomed = clamp01((view.zoom - 1.02) / 0.3);
    const wide = width > 560;
    const visibility = (x: number, y: number): number => {
      const header = 100 - 64 * clamp01((x - 110) / 130);
      const top = wide ? (y - header) / 70 : y / 44;
      const edge = Math.min(x / 80, (width - x) / 80, top, (height - y) / 44);
      return lerp(1, clamp01(edge), zoomed);
    };

    ctx.clearRect(0, 0, width, height);
    this.drawTiles(
      ctx,
      view,
      day,
      still || !this.started ? 1 : seconds * 3.4,
      visibility,
    );
    this.started = true;
    this.drawDots(ctx, view, time, still, visibility);
    this.drawLabels(ctx, view, day, visibility);
  }

  private drawTiles(
    ctx: CanvasRenderingContext2D,
    view: View,
    day: number,
    step: number,
    visibility: (x: number, y: number) => number,
  ): void {
    const size = this.data.tile_size * view.scale * 0.9;
    for (const tile of this.tiles) {
      const summer = tile.season !== null && isSummer(day, tile.season);
      tile.flip = summer ? Math.min(1, tile.flip + step) : Math.max(0, tile.flip - step);

      // Halfway through a flip the tile is edge-on, lifted and slightly larger.
      const lift = Math.sin(tile.flip * Math.PI);
      const x = view.left + tile.x * view.scale;
      const y = view.top + tile.y * view.scale - lift * size * 1.1;
      if (x < -size || x > view.width + size || y < -size || y > view.height + size) {
        continue;
      }
      const shown = visibility(x, y);
      if (shown < 0.06) {
        continue;
      }
      ctx.fillStyle = this.tileColor(tile, day, summer);
      const spread = size * (1 + lift * 0.35) * shown;
      const squash = Math.max(0.08, Math.abs(Math.cos(tile.flip * Math.PI)));
      ctx.beginPath();
      for (const corner of HEXAGON) {
        ctx.lineTo(x + corner.x * spread, y + corner.y * spread * squash);
      }
      ctx.fill();
    }
  }

  private tileColor({ season, flip }: Tile, day: number, summer: boolean): string {
    if (!season) {
      return NO_DATA;
    }
    // A tile that has just passed its date keeps the pale end of its old color until it
    // turns over; otherwise "days until the next swap" would jump to nearly a year.
    if (flip >= 0.5) {
      const days = summer ? daysUntil(day, season.winter) : 0;
      return ramp(SUMMER_RAMP, inFortnights(days) / 190);
    }
    const days = summer ? 0 : daysUntil(day, season.summer);
    return ramp(WINTER_RAMP, inFortnights(days) / 200);
  }

  private drawDots(
    ctx: CanvasRenderingContext2D,
    view: View,
    time: number,
    still: boolean,
    visibility: (x: number, y: number) => number,
  ): void {
    const circle = (x: number, y: number, radius: number) => {
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, TAU);
    };
    ctx.fillStyle = INK;
    const radius = Math.min(6, Math.max(2.4, 3.4 * view.scale));
    for (const city of this.dots) {
      const x = view.left + city.x * view.scale;
      const y = view.top + city.y * view.scale;
      if (visibility(x, y) >= 0.5) {
        circle(x, y, radius);
        ctx.fill();
      }
    }
    if (this.selected) {
      const x = view.left + this.selected.x * view.scale;
      const y = view.top + this.selected.y * view.scale;
      if (!still) {
        const pulse = (time / 1500) % 1;
        ctx.globalAlpha = 1 - pulse;
        ctx.strokeStyle = YELLOW;
        ctx.lineWidth = 4;
        circle(x, y, 9 + pulse * 30);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = INK;
      circle(x, y, 10);
      ctx.fill();
      ctx.fillStyle = YELLOW;
      circle(x, y, 6);
      ctx.fill();
    }
  }

  /** Labels in order of importance; any that would overlap an earlier one is skipped. */
  private drawLabels(
    ctx: CanvasRenderingContext2D,
    view: View,
    day: number,
    visibility: (x: number, y: number) => number,
  ): void {
    const fontSize = view.width < 560 ? 13 : 15;
    const height = fontSize + 10;
    const placed: { x: number; y: number; width: number }[] = [];
    ctx.font = `800 ${fontSize}px ${FONT}`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    const label = (city: MapCity, background: string, ink: string, force: boolean) => {
      const x = view.left + city.x * view.scale;
      const y = view.top + city.y * view.scale;
      const offscreen = x < 0 || x > view.width || y < 0 || y > view.height;
      if (offscreen || (!force && visibility(x, y) < 0.5)) {
        return false;
      }
      const width = ctx.measureText(city.name).width + 14;
      const spots = [
        { x: x - width / 2, y: y - height - 11 },
        { x: x - width / 2, y: y + 11 },
        { x: x + 13, y: y - height / 2 },
        { x: x - width - 13, y: y - height / 2 },
      ].map((spot) => ({
        x: Math.max(2, Math.min(view.width - width - 2, spot.x)),
        y: Math.max(2, Math.min(view.height - height - 2, spot.y)),
      }));
      const free = spots.find((spot) =>
        placed.every(
          (other) =>
            spot.x >= other.x + other.width + 3 ||
            spot.x + width + 3 <= other.x ||
            spot.y >= other.y + height + 3 ||
            spot.y + height + 3 <= other.y,
        ),
      );
      const spot = free ?? (force ? spots[0] : undefined);
      if (!spot) {
        return false;
      }
      placed.push({ ...spot, width });
      ctx.fillStyle = background;
      ctx.fillRect(spot.x, spot.y, width, height);
      ctx.fillStyle = ink;
      ctx.fillText(city.name, spot.x + 7, spot.y + height / 2 + 1);
      return true;
    };

    if (this.selected) {
      label(this.selected, YELLOW, INK, true);
    }
    if (this.hovered && this.hovered.id !== this.selected?.id) {
      label(this.hovered, "#FFFFFF", INK, true);
    }
    const others = this.dots.filter(
      (city) => city.id !== this.selected?.id && city.id !== this.hovered?.id,
    );
    let room = this.region.provinces ? LABELS_REGIONAL : LABELS_NATIONAL;
    const quiet: MapCity[] = [];
    for (const city of others) {
      const change = swappingTo(city.season, day);
      if (!change) {
        quiet.push(city);
      } else if (
        room > 0 &&
        label(city, change === "summer" ? SUMMER : WINTER, INK, false)
      ) {
        room -= 1;
      }
    }
    if (view.zoom > 1.45) {
      for (const city of quiet) {
        if (room > 0 && label(city, INK, "#FFFFFF", false)) {
          room -= 1;
        }
      }
    }
  }
}

/** Which tires a city is changing to within a few days of `day`, if any. */
export const swappingTo = (
  season: Season | null,
  day: number,
): "summer" | "winter" | null => {
  if (!season) {
    return null;
  }
  if (Math.abs(dayOffset(day, season.summer)) <= WEEK) {
    return "summer";
  }
  return Math.abs(dayOffset(day, season.winter)) <= WEEK ? "winter" : null;
};
