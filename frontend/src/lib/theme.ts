/** Canvas colors. Keep in sync with the custom properties at the top of index.css. */
export const INK = "#14161A";
export const YELLOW = "#FFD23F";
export const SUMMER = "#FF7420";
export const WINTER = "#A9DDF3";

export const FONT = '"Anybody Variable", "Arial Black", sans-serif';

/** Below this width the layout switches to its phone version, as in index.css. */
export const PHONE_WIDTH = 900;

export const fitCanvas = (
  canvas: HTMLCanvasElement,
): { ctx: CanvasRenderingContext2D; width: number; height: number } | null => {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx || !width || !height) {
    return null;
  }
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { ctx, width, height };
};

export const lerp = (a: number, b: number, amount: number): number =>
  a + (b - a) * amount;

export const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));
