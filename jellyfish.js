// ASCII jellyfish abyss: an animated deep-sea scene on Canvas 2D.
// Drifting bioluminescent jellyfish drawn from glyphs, plus falling marine snow.
// Zero dependencies, no build step. MIT License.
//
// Calm and cheap by design: ~30 fps, device pixel ratio capped, glyph tiles
// pre-rendered once per pixel ratio, paused while the tab or canvas is hidden,
// and a single still frame when the user prefers reduced motion.
// No pointer or mouse tracking.

const CELL = 10;
const FONT = "500 9px ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace";
const FRAME_MS = 1000 / 30;
export const MAX_DPR = 1.5;

const BELL_RAMP = " .':;xto%XS8$#@";
const SHADES = 32;
const SNOW_GLYPHS = ".·*";

/** Upper bounds so very large screens never explode the per-frame work. */
export const MAX_JELLIES = 7;
export const MAX_SNOW = 420;

/** RGB triples, so alpha can be applied per glyph without reparsing colours. */
/** @typedef {readonly [number, number, number]} Rgb */

/**
 * @typedef {object} Palette
 * @property {Rgb} waterTop     Top of the water column.
 * @property {Rgb} waterBottom  Bottom of the water column.
 * @property {Rgb} snow         Marine snow colour.
 * @property {number} snowAlpha Marine snow opacity.
 * @property {ReadonlyArray<Rgb>} bells Jellyfish colours, cycled per jellyfish.
 * @property {number} glow      Overall glow strength of the jellyfish.
 */

/** Near-black water with a few cold, softly glowing jellyfish. */
export const DEFAULT_PALETTE = Object.freeze({
  waterTop: [6, 8, 13],
  waterBottom: [3, 5, 10],
  snow: [130, 150, 180],
  snowAlpha: 0.24,
  bells: [
    [112, 194, 220],
    [161, 150, 229],
    [101, 210, 210],
  ],
  glow: 1,
});

/** Small deterministic PRNG so a scene looks the same for a given seed. */
export function mulberry32(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Bell glyph for an intensity in [0, 1]. */
export function bellGlyph(intensity) {
  const clamped = Math.min(1, Math.max(0, intensity));
  return BELL_RAMP[Math.round(clamped * (BELL_RAMP.length - 1))] ?? " ";
}

function rgba([r, g, b], alpha) {
  return "rgba(" + r + "," + g + "," + b + "," + alpha.toFixed(3) + ")";
}

// Rasterize once per pixel ratio. Each strip runs from faint punctuation to an icy core.
function makeTiles(palette, size) {
  const tiles = document.createElement("canvas");
  tiles.width = size * SHADES;
  tiles.height = size * palette.bells.length;
  const ctx = tiles.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is unavailable");
  ctx.scale(size / CELL, size / CELL);
  ctx.font = FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const [row, color] of palette.bells.entries()) {
    for (let i = 1; i < SHADES; i++) {
      const light = i / (SHADES - 1);
      const x = i * CELL;
      const y = row * CELL;
      ctx.fillStyle = rgba(color, light * light * 0.32);
      ctx.fillRect(x + 1, y + 1, CELL - 1, CELL - 1);
      const ice = light ** 3;
      const [r, g, b] = color;
      ctx.fillStyle = rgba(
        [r + (240 - r) * ice, g + (255 - g) * ice, b + (255 - b) * ice],
        Math.min(1, light * 1.3),
      );
      ctx.fillText(bellGlyph(light), x + CELL / 2 + 0.5, y + CELL / 2 + 1);
    }
  }
  return tiles;
}

// Halo sprites: one pre-rendered radial glow per bell colour, drawn scaled each frame.
// This replaces building a fresh CanvasGradient for every jellyfish on every frame.
// The sprite is baked at the maximum halo alpha; per-frame strength is applied with
// globalAlpha (gain never exceeds ~1.13 * glow, so the sprite is baked with headroom).
const HALO_SPRITE = 128;
function makeHalos(palette) {
  return palette.bells.map((color) => {
    const c = document.createElement("canvas");
    c.width = HALO_SPRITE;
    c.height = HALO_SPRITE;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is unavailable");
    const half = HALO_SPRITE / 2;
    const g = ctx.createRadialGradient(half, half, 0, half, half, half);
    g.addColorStop(0, rgba(color, 1));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, HALO_SPRITE, HALO_SPRITE);
    return c;
  });
}

export class JellyfishAbyss {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ palette?: Palette, seed?: number, grid?: boolean, maxSnow?: number }} [options]
   */
  constructor(canvas, options = {}) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D is unavailable");
    this.canvas = canvas;
    this.ctx = ctx;
    this.palette = options.palette ?? DEFAULT_PALETTE;
    this.grid = options.grid ?? true;
    this.maxSnow = options.maxSnow ?? MAX_SNOW;
    this.cols = 0;
    this.rows = 0;
    this.dpr = 1;
    this.tiles = null;
    this.halos = makeHalos(this.palette);
    this.jellies = [];
    this.flakes = [];
    this.time = 0;
    this.frame = 0;
    this.last = 0;
    this.running = false;
    // Per-jellyfish draw state, kept on the instance so the tile painter needs no closure.
    this.tileGain = 1;
    this.tileRow = 0;
    this.tileSize = CELL;
    this.paintBackground();
    this.random = mulberry32(options.seed ?? 0x5eadbeef);
  }

  paintBackground() {
    const gridLines = this.grid
      ? "linear-gradient(to right, #9bbcea09 1px, transparent 1px)," +
        "linear-gradient(to bottom, #9bbcea09 1px, transparent 1px),"
      : "";
    this.canvas.style.backgroundImage =
      gridLines +
      "linear-gradient(" + rgba(this.palette.waterTop, 1) + ", " + rgba(this.palette.waterBottom, 1) + ")";
    this.canvas.style.backgroundSize = this.grid
      ? CELL + "px " + CELL + "px, " + CELL + "px " + CELL + "px, cover"
      : "cover";
  }

  /** Match the canvas to its CSS size; reseeds the scene only when the grid changes a lot. */
  resize(width, height) {
    if (!(width > 0) || !(height > 0)) return;
    const size = Math.round(CELL * Math.min(MAX_DPR, window.devicePixelRatio || 1));
    if (!this.tiles || size !== this.tiles.width / SHADES) {
      this.tiles = makeTiles(this.palette, size);
    }
    this.dpr = size / CELL;
    this.canvas.width = Math.max(1, Math.round(width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(height * this.dpr));
    const cols = Math.max(8, Math.floor(width / CELL));
    const rows = Math.max(6, Math.floor(height / CELL));
    const reseed = Math.abs(cols - this.cols) > 12 || Math.abs(rows - this.rows) > 8;
    this.cols = cols;
    this.rows = rows;
    if (reseed || this.jellies.length === 0) this.seed();
    if (!this.running) this.draw();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      this.frame = requestAnimationFrame(loop);
      const elapsed = now - this.last;
      // A few ms of slack so a 60 Hz display lands on every other frame, a steady 30 fps.
      if (elapsed < FRAME_MS - 4) return;
      // Clamp long gaps (tab switches) so the scene never jumps.
      this.step(Math.min(elapsed, 100) / 1000);
      this.last = now;
      this.draw();
    };
    this.frame = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  get isRunning() {
    return this.running;
  }

  /** One still frame, for reduced motion. Cancels any running loop. */
  still() {
    this.stop();
    this.draw();
  }

  /** Release the loop and cached tiles. */
  destroy() {
    this.stop();
    this.tiles = null;
    this.halos = [];
    this.jellies = [];
    this.flakes = [];
  }

  seed() {
    const r = this.random;
    const positions = [
      [0.06, 0.23, 0.83],
      [0.95, 0.4, 0.69],
      [0.69, 0.79, 1],
      [0.44, 0.09, 0.58],
      [0.29, 0.96, 0.74],
      [0.85, 0.16, 0.53],
      [0.12, 0.66, 0.64],
    ];
    const count = Math.min(MAX_JELLIES, Math.max(3, Math.round((this.cols * this.rows) / 2500)));
    const scale = Math.min(13, Math.max(8, this.cols / 10));
    this.jellies = positions.slice(0, count).map(([x, y, depth], i) => ({
      x: x * this.cols,
      y: y * this.rows,
      vx: (i % 2 ? -1 : 1) * 0.32 * depth,
      vy: -0.5 * depth,
      radius: scale * depth,
      phase: r() * Math.PI * 2,
      speed: 0.55 + r() * 0.5,
      tentacles: Math.round(12 * depth),
      length: scale * depth * 2.25,
      color: i % this.palette.bells.length,
      depth,
    }));
    this.jellies.sort((a, b) => a.depth - b.depth);
    const flakes = Math.min(this.maxSnow, Math.round((this.cols * this.rows) / 60));
    this.flakes = Array.from({ length: flakes }, () => ({
      x: r() * this.cols,
      y: r() * this.rows,
      vy: 0.4 + r() * 1.1,
      drift: r() * Math.PI * 2,
      glyph: SNOW_GLYPHS[Math.floor(r() * SNOW_GLYPHS.length)] ?? ".",
      depth: 0.3 + r() * 0.7,
    }));
  }

  step(dt) {
    this.time += dt;
    const t = this.time;
    for (const j of this.jellies) {
      // A pulse pushes the bell up; between pulses it drifts.
      const pulse = Math.max(0, Math.sin(t * j.speed * 2 + j.phase));
      const ax = Math.sin(t * 0.21 + j.phase) * 0.19;
      const ay = -(0.12 + pulse * 0.55) * j.depth;
      j.vx = (j.vx + ax * dt) * 0.985;
      j.vy = (j.vy + ay * dt) * 0.985;
      j.x += j.vx * dt * 1.6;
      j.y += j.vy * dt * 1.6;
      // Wrap around the water column so the scene never empties.
      const margin = j.radius + j.length;
      if (j.y < -margin) j.y = this.rows + j.radius;
      if (j.y > this.rows + margin) j.y = -j.radius;
      if (j.x < -j.radius * 2) j.x = this.cols + j.radius;
      if (j.x > this.cols + j.radius * 2) j.x = -j.radius;
    }
    for (const f of this.flakes) {
      f.y += f.vy * f.depth * dt;
      f.x += Math.sin(t * 0.6 + f.drift) * 0.25 * dt;
      if (f.y > this.rows) {
        f.y = -1;
        f.x = this.random() * this.cols;
      }
    }
  }

  draw() {
    const { ctx, palette } = this;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width / this.dpr, this.canvas.height / this.dpr);
    ctx.font = FONT;
    ctx.fillStyle = rgba(palette.snow, palette.snowAlpha);
    for (const f of this.flakes) {
      const x = Math.round(f.x);
      const y = Math.round(f.y);
      // Skip snow that sits outside the visible grid.
      if (x < 0 || x >= this.cols || y < 0 || y >= this.rows) continue;
      ctx.globalAlpha = f.depth;
      ctx.fillText(f.glyph, x * CELL, y * CELL);
    }

    ctx.globalAlpha = 1;
    for (const j of this.jellies) this.drawJelly(j);
    ctx.globalAlpha = 1;
  }

  // Paints one pre-rendered glyph tile. Uses instance fields instead of a per-call closure.
  tile(x, y, light) {
    const shade = Math.min(SHADES - 1, Math.round(light * this.tileGain * (SHADES - 1)));
    if (shade < 2 || x < 0 || x > this.cols || y < 0 || y > this.rows) return;
    const size = this.tileSize;
    this.ctx.drawImage(
      this.tiles,
      shade * size,
      this.tileRow * size,
      size,
      size,
      x * CELL,
      y * CELL,
      CELL,
      CELL,
    );
  }

  drawJelly(j) {
    const { ctx, palette, tiles } = this;
    if (!tiles) return;
    // Skip jellyfish whose whole body (bell, halo and tentacles) is outside the canvas.
    const reach = j.radius * 2 + 2;
    if (
      j.x + reach < 0 ||
      j.x - reach > this.cols ||
      j.y + j.length + 2 < 0 ||
      j.y - j.radius * 1.5 - 2 > this.rows
    ) {
      return;
    }
    const time = this.time * j.speed * 2 + j.phase;
    const pulse = 0.5 + 0.5 * Math.sin(time);
    const width = j.radius * (1.08 - 0.2 * pulse);
    const height = j.radius * (0.68 + 0.17 * pulse);
    const gain = palette.glow * j.depth * (0.91 + 0.22 * pulse);
    this.tileSize = this.dpr * CELL;
    this.tileGain = gain;
    this.tileRow = j.color;
    const tilt = 0.26 * Math.sin(j.phase + this.time * 0.32) + 0.25 * j.vx;

    const cx = j.x * CELL;
    const cy = (j.y - height * 0.3) * CELL;
    const radius = width * CELL * 1.45;
    const halo = this.halos[j.color];
    if (halo && radius > 0) {
      ctx.globalAlpha = Math.min(1, 0.16 * gain);
      ctx.drawImage(halo, cx - radius, cy - radius, radius * 2, radius * 2);
      ctx.globalAlpha = 1;
    }

    // Share each strand between neighbouring cells so the waves move through the grid smoothly.
    for (let k = 0; k < j.tentacles; k++) {
      const offset = ((k + 0.5) / j.tentacles - 0.5) * 1.85;
      const length = j.length * (0.78 + 0.21 * Math.sin(k * 4.3) - 0.18 * Math.abs(offset));
      const base = j.y + tilt * offset * width;
      for (let y = Math.ceil(base); y < base + length; y++) {
        if (y < 0 || y > this.rows) continue;
        const lag = (y - base) / length;
        const wave = Math.sin(time - lag * 6 + k * 1.7);
        const x =
          j.x +
          offset * width +
          (0.03 + lag * 0.35) * j.radius * wave -
          (j.vx * 7 + tilt * length) * lag;
        const light = (1 - lag) ** 0.56 * (0.81 + 0.21 * Math.cos(k * 2 + lag * 9 - time));
        const left = Math.floor(x);
        this.tile(left, y, light * (1 - (x - left)));
        this.tile(left + 1, y, light * (x - left));
      }
    }

    // Sample a domed shell with radial ribs, a bright inner bell and a scalloped rim.
    for (let y = Math.floor(j.y - height * 1.2); y <= j.y + Math.abs(tilt) * width + 1; y++) {
      if (y < 0 || y > this.rows) continue;
      for (let x = Math.floor(j.x - width); x <= j.x + width; x++) {
        const u = (x - j.x) / width;
        const v = (j.y - y + tilt * (x - j.x)) / height;
        const shell = Math.sqrt(u * u + v * v);
        const ribs = Math.cos(17 * u + 2 * v + j.phase);
        const rim = v + 0.06 * ribs;
        if (shell > 1.04 || rim < -0.09) continue;
        const core = Math.max(0, 1 - 1.6 * Math.abs(u) - 1.8 * Math.abs(v - 0.32));
        const edge = Math.max(0, 1 - 9 * Math.abs(shell - 0.91));
        const light =
          0.5 + 0.12 * ribs + 0.84 * core + 0.36 * edge + 0.27 * Math.max(0, 1 - 7 * Math.abs(rim));
        this.tile(x, y, light * Math.min(1, (1.04 - shell) * 10, (rim + 0.09) * 10));
      }
    }
  }
}

/** Backwards-friendly alias. */
export { JellyfishAbyss as Abyss };

/**
 * Mount the animation on a canvas and manage its lifecycle.
 *
 * Sizes the canvas to its parent element (or itself), handles resizes, pauses while the
 * tab is hidden or the canvas is scrolled out of view, and draws one still frame when
 * the user prefers reduced motion. Adds no pointer or mouse listeners.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {{ palette?: Palette, seed?: number, grid?: boolean, maxSnow?: number, observe?: Element }} [options]
 * @returns {{ engine: JellyfishAbyss, destroy: () => void }}
 */
export function mountJellyfish(canvas, options = {}) {
  const engine = new JellyfishAbyss(canvas, options);
  const host = options.observe ?? canvas.parentElement ?? canvas;
  let visible = true;

  const measure = () => {
    const rect = host.getBoundingClientRect();
    engine.resize(rect.width, rect.height);
  };

  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const sync = () => {
    if (document.hidden || !visible) engine.stop();
    else if (motion.matches) engine.still();
    else engine.start();
  };

  let resizeObserver = null;
  const onWindowResize = () => measure();
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => measure());
    resizeObserver.observe(host);
  } else {
    window.addEventListener("resize", onWindowResize);
  }

  let intersectionObserver = null;
  if (typeof IntersectionObserver === "function") {
    intersectionObserver = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (!entry) return;
      visible = entry.isIntersecting;
      sync();
    });
    intersectionObserver.observe(canvas);
  }

  document.addEventListener("visibilitychange", sync);
  motion.addEventListener("change", sync);
  measure();
  sync();

  return {
    engine,
    destroy() {
      engine.destroy();
      resizeObserver?.disconnect();
      intersectionObserver?.disconnect();
      window.removeEventListener("resize", onWindowResize);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
    },
  };
}
