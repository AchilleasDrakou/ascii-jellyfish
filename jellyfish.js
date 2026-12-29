// ASCII jellyfish abyss: an animated deep-sea scene on WebGL2, with a Canvas 2D fallback.
// Drifting bioluminescent jellyfish drawn from glyphs, plus falling marine snow.
// Zero dependencies, no build step. MIT License.
//
// Calm and cheap by design: ~30 fps with a timer between frames, one instanced draw call
// per frame, device pixel ratio capped, glyph tiles pre-rendered once per pixel ratio,
// paused while the tab or canvas is hidden, and a single still frame when the user
// prefers reduced motion.
// No pointer or mouse tracking.

const CELL = 10;
const FONT = "500 9px ui-monospace, 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace";
const FRAME_MS = 1000 / 30;
export const MAX_DPR = 1.5;

const BELL_RAMP = " .':;xto%XS8$#@";
const SHADES = 32;
const SNOW_GLYPHS = ".·*";
const SNOW_BASELINE = CELL - 2;
const HALO_SPRITE = 128;
// Floats per quad: destination x, y, w, h, atlas u0, v0, u1, v1, then alpha (negative picks the halo atlas).
const QUAD_STRIDE = 9;
const INITIAL_QUAD_CAPACITY = 4096;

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

const VERT_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec4 aRect;
layout(location = 1) in vec4 aUv;
layout(location = 2) in float aMeta;
uniform vec2 uViewport;
out vec2 vUv;
out float vMeta;
void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vec2 pos = aRect.xy + corner * aRect.zw;
  vec2 clip = (pos / uViewport) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vUv = mix(aUv.xy, aUv.zw, corner);
  vMeta = aMeta;
}`;

const FRAG_SHADER = `#version 300 es
precision highp float;
uniform sampler2D uTiles;
uniform sampler2D uHalos;
in vec2 vUv;
in float vMeta;
out vec4 outColor;
void main() {
  outColor = vMeta < 0.0 ? texture(uHalos, vUv) * (-vMeta) : texture(uTiles, vUv) * vMeta;
}`;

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

// Rasterize once per pixel ratio. Each bell strip runs from faint punctuation to an icy core;
// the last row holds the snow glyphs at full strength, dimmed per flake when drawn.
function makeTiles(palette, size) {
  const tiles = document.createElement("canvas");
  tiles.width = size * SHADES;
  tiles.height = size * (palette.bells.length + 1);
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
  // A whole number of device pixels, so snow lands exactly where fillText at the cell would put it.
  const baseline = Math.round((SNOW_BASELINE * size) / CELL) * (CELL / size);
  ctx.textAlign = "start";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = rgba(palette.snow, 1);
  for (let i = 0; i < SNOW_GLYPHS.length; i++) {
    ctx.fillText(SNOW_GLYPHS[i], i * CELL, palette.bells.length * CELL + baseline);
  }
  return tiles;
}

// One pre-rendered radial glow per bell colour, side by side, drawn scaled each frame.
function makeHaloStrip(palette) {
  const c = document.createElement("canvas");
  c.width = HALO_SPRITE * palette.bells.length;
  c.height = HALO_SPRITE;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is unavailable");
  const half = HALO_SPRITE / 2;
  for (const [i, color] of palette.bells.entries()) {
    const cx = i * HALO_SPRITE + half;
    const g = ctx.createRadialGradient(cx, half, 0, cx, half, half);
    g.addColorStop(0, rgba(color, 1));
    g.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(i * HALO_SPRITE, 0, HALO_SPRITE, HALO_SPRITE);
  }
  return c;
}

// One canvas per glyph: drawing a whole small image costs less than cutting it out of the atlas.
function sliceTiles(tiles, size) {
  return Array.from({ length: tiles.height / size }, (_, row) =>
    Array.from({ length: SHADES }, (_, col) => {
      const cell = document.createElement("canvas");
      cell.width = size;
      cell.height = size;
      cell.getContext("2d").drawImage(tiles, -col * size, -row * size);
      return cell;
    }),
  );
}

// The same water and grid as the CSS background, for a canvas that hides it.
function makeBackdrop(palette, grid, width, height, size) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d");
  const water = ctx.createLinearGradient(0, 0, 0, height);
  water.addColorStop(0, rgba(palette.waterTop, 1));
  water.addColorStop(1, rgba(palette.waterBottom, 1));
  ctx.fillStyle = water;
  ctx.fillRect(0, 0, width, height);
  if (grid) {
    // One alpha step above the CSS grid, which browsers round up more than canvas fills.
    ctx.fillStyle = "#9bbcea0a";
    for (let y = 0; y < height; y += size) ctx.fillRect(0, y, width, 1);
    for (let x = 0; x < width; x += size) ctx.fillRect(x, 0, 1, height);
  }
  return c;
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createTexture(gl, filter) {
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function uploadTexture(gl, unit, tex, source) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
}

const GL_OPTIONS = {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  depth: false,
  stencil: false,
  powerPreference: "low-power",
  failIfMajorPerformanceCaveat: true,
};

// Software WebGL costs several times more CPU than Canvas 2D, and browsers may offer it despite
// failIfMajorPerformanceCaveat. Checked on a throwaway canvas: one that has given out a WebGL
// context can no longer fall back to 2D.
function hasHardwareWebGL() {
  const gl = document.createElement("canvas").getContext("webgl2", GL_OPTIONS);
  if (!gl) return false;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return !/swiftshader|llvmpipe|softpipe|software|basic render/i.test(name ?? "");
}

// Returns null when the canvas has no WebGL2, so the caller can use Canvas 2D. Once a context exists
// the canvas can never give out a 2D one, so later failures return a dormant `lost` state
// instead, which webglcontextrestored may revive.
function createWebGLRenderer(canvas, palette) {
  const gl = canvas.getContext("webgl2", GL_OPTIONS);
  if (!gl) return null;
  if (typeof gl.isContextLost === "function" && gl.isContextLost()) {
    return { gl, lost: true };
  }
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SHADER);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SHADER);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return { gl, lost: true };
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return { gl, lost: true };
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return { gl, lost: true };
  }

  const vao = gl.createVertexArray();
  const vbo = gl.createBuffer();
  const tileTex = createTexture(gl, gl.NEAREST);
  const haloTex = createTexture(gl, gl.LINEAR);
  if (!vao || !vbo || !tileTex || !haloTex) {
    if (vao) gl.deleteVertexArray(vao);
    if (vbo) gl.deleteBuffer(vbo);
    if (tileTex) gl.deleteTexture(tileTex);
    if (haloTex) gl.deleteTexture(haloTex);
    gl.deleteProgram(program);
    return { gl, lost: true };
  }

  const stride = QUAD_STRIDE * 4;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, INITIAL_QUAD_CAPACITY * stride, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride, 0);
  gl.vertexAttribDivisor(0, 1);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 16);
  gl.vertexAttribDivisor(1, 1);
  gl.enableVertexAttribArray(2);
  gl.vertexAttribPointer(2, 1, gl.FLOAT, false, stride, 32);
  gl.vertexAttribDivisor(2, 1);

  gl.useProgram(program);
  gl.uniform1i(gl.getUniformLocation(program, "uTiles"), 0);
  gl.uniform1i(gl.getUniformLocation(program, "uHalos"), 1);
  const uViewport = gl.getUniformLocation(program, "uViewport");

  uploadTexture(gl, 1, haloTex, makeHaloStrip(palette));

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  return {
    gl,
    program,
    vao,
    vbo,
    tileTex,
    haloTex,
    uViewport,
    quads: new Float32Array(INITIAL_QUAD_CAPACITY * QUAD_STRIDE),
    capacity: INITIAL_QUAD_CAPACITY,
    gpuCapacity: INITIAL_QUAD_CAPACITY,
    count: 0,
    lost: false,
  };
}

export class JellyfishAbyss {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ palette?: Palette, seed?: number, grid?: boolean, maxSnow?: number }} [options]
   */
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.palette = options.palette ?? DEFAULT_PALETTE;
    this.grid = options.grid ?? true;
    this.maxSnow = options.maxSnow ?? MAX_SNOW;
    // A canvas keeps its first context type, so a remount must accept the one it already has.
    // At 1x an opaque canvas can draw the water and grid itself, which spares a software compositor
    // from blending two full layers. At other scales only CSS draws the grid lines exactly.
    const alpha = (window.devicePixelRatio || 1) !== 1;
    this.ctx = hasHardwareWebGL() ? null : canvas.getContext("2d", { alpha });
    this.glState = this.ctx ? null : createWebGLRenderer(canvas, this.palette);
    if (!this.glState) this.ctx ??= canvas.getContext("2d");
    if (!this.glState && !this.ctx) throw new Error("Canvas 2D is unavailable");
    this.opaque = this.ctx?.getContextAttributes().alpha === false;
    this.cells = null;
    this.backdrop = null;
    this.halos = this.glState ? null : makeHaloStrip(this.palette);
    this.cols = 0;
    this.rows = 0;
    this.dpr = 1;
    this.tiles = null;
    this.jellies = [];
    this.flakes = [];
    this.time = 0;
    this.frame = 0;
    this.timer = 0;
    this.last = 0;
    this.running = false;
    this.tileGain = 1;
    this.tileRow = 0;
    this.tileSize = CELL;
    this.snowOffset = SNOW_BASELINE;
    this.tileInvCols = 1 / SHADES;
    this.tileInvRows = 1 / (this.palette.bells.length + 1);
    this.tileRowV0 = 0;
    this.tileRowV1 = this.tileInvRows;
    this.onContextLost = null;
    this.onContextRestored = null;
    if (this.glState && typeof canvas.addEventListener === "function") {
      this.onContextLost = (e) => {
        e.preventDefault();
        if (this.glState) this.glState.lost = true;
      };
      this.onContextRestored = () => {
        const next = createWebGLRenderer(this.canvas, this.palette);
        if (!next || next.lost) return;
        this.glState = next;
        if (this.tiles) uploadTexture(next.gl, 0, next.tileTex, this.tiles);
        next.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
        next.gl.uniform2f(next.uViewport, this.canvas.width, this.canvas.height);
        this.draw();
      };
      canvas.addEventListener("webglcontextlost", this.onContextLost);
      canvas.addEventListener("webglcontextrestored", this.onContextRestored);
    }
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
      if (this.ctx) this.cells = sliceTiles(this.tiles, size);
      this.backdrop = null;
      if (this.glState && !this.glState.lost) {
        uploadTexture(this.glState.gl, 0, this.glState.tileTex, this.tiles);
      }
    }
    this.dpr = size / CELL;
    this.tileSize = size;
    this.snowOffset = Math.round(SNOW_BASELINE * this.dpr);
    const nextW = Math.max(1, Math.round(width * this.dpr));
    const nextH = Math.max(1, Math.round(height * this.dpr));
    const resized = this.canvas.width !== nextW || this.canvas.height !== nextH;
    if (resized) {
      this.canvas.width = nextW;
      this.canvas.height = nextH;
    }
    if (this.opaque && (resized || !this.backdrop)) {
      this.backdrop = makeBackdrop(this.palette, this.grid, nextW, nextH, size);
    }
    if (this.glState && !this.glState.lost) {
      const { gl, uViewport } = this.glState;
      gl.viewport(0, 0, nextW, nextH);
      gl.uniform2f(uViewport, nextW, nextH);
    }
    const cols = Math.max(8, Math.floor(width / CELL));
    const rows = Math.max(6, Math.floor(height / CELL));
    const reseed = Math.abs(cols - this.cols) > 12 || Math.abs(rows - this.rows) > 8;
    this.cols = cols;
    this.rows = rows;
    if (reseed || this.jellies.length === 0) this.seed();
    if (resized || !this.running) this.draw();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    const loop = (now) => {
      this.frame = 0;
      if (!this.running) return;
      const started = performance.now();
      const elapsed = now - this.last;
      // A few ms of slack so a 60 Hz display lands on every other frame, a steady 30 fps.
      if (elapsed < FRAME_MS - 4) {
        this.frame = requestAnimationFrame(loop);
        return;
      }
      // Clamp long gaps (tab switches) so the scene never jumps.
      this.step(Math.min(elapsed, 100) / 1000);
      this.last = now;
      this.draw();
      // Sleep through the display frames we would skip, waking early enough to catch the right one.
      this.timer = setTimeout(() => {
        this.timer = 0;
        this.frame = requestAnimationFrame(loop);
      }, FRAME_MS - 12 - (performance.now() - started));
    };
    this.frame = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
    this.timer = 0;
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

  /** Release the loop, listeners, GPU objects and cached tiles. */
  destroy() {
    this.stop();
    if (this.onContextLost && typeof this.canvas.removeEventListener === "function") {
      this.canvas.removeEventListener("webglcontextlost", this.onContextLost);
      this.canvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    }
    if (this.glState && !this.glState.lost) {
      const { gl, tileTex, haloTex, vbo, vao, program } = this.glState;
      gl.deleteTexture(tileTex);
      gl.deleteTexture(haloTex);
      gl.deleteBuffer(vbo);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
    }
    this.glState = null;
    this.tiles = null;
    this.cells = null;
    this.backdrop = null;
    this.halos = null;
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
      glyph: Math.floor(r() * SNOW_GLYPHS.length),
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

  pushQuad(dx, dy, dw, dh, u0, v0, u1, v1, meta) {
    const state = this.glState;
    if (state.count >= state.capacity) {
      const nextCap = state.capacity * 2;
      const next = new Float32Array(nextCap * QUAD_STRIDE);
      next.set(state.quads);
      state.quads = next;
      state.capacity = nextCap;
    }
    const o = state.count * QUAD_STRIDE;
    const q = state.quads;
    q[o] = dx;
    q[o + 1] = dy;
    q[o + 2] = dw;
    q[o + 3] = dh;
    q[o + 4] = u0;
    q[o + 5] = v0;
    q[o + 6] = u1;
    q[o + 7] = v1;
    q[o + 8] = meta;
    state.count++;
  }

  draw() {
    if (!this.tiles) return;
    if (this.glState) {
      this.drawWebGL();
      return;
    }
    const { ctx, palette } = this;
    const size = this.tileSize;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (this.backdrop) ctx.drawImage(this.backdrop, 0, 0);
    else ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    const snow = this.cells[palette.bells.length];
    const snowOffset = this.snowOffset;
    for (const f of this.flakes) {
      const x = Math.round(f.x);
      const y = Math.round(f.y);
      if (x < 0 || x >= this.cols || y < 0 || y >= this.rows) continue;
      ctx.globalAlpha = f.depth * palette.snowAlpha;
      ctx.drawImage(snow[f.glyph], x * size, y * size - snowOffset);
    }
    ctx.globalAlpha = 1;
    for (const j of this.jellies) this.drawJelly(j);
  }

  drawWebGL() {
    const state = this.glState;
    if (!state || state.lost) return;
    state.count = 0;
    const size = this.tileSize;
    const invCols = this.tileInvCols;
    const snowV0 = this.palette.bells.length * this.tileInvRows;
    const { snowAlpha } = this.palette;
    const snowOffset = this.snowOffset;
    for (const f of this.flakes) {
      const x = Math.round(f.x);
      const y = Math.round(f.y);
      if (x < 0 || x >= this.cols || y < 0 || y >= this.rows) continue;
      const u0 = f.glyph * invCols;
      this.pushQuad(x * size, y * size - snowOffset, size, size, u0, snowV0, u0 + invCols, 1, f.depth * snowAlpha);
    }
    for (const j of this.jellies) this.drawJelly(j);

    const { gl } = state;
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (state.count === 0) return;
    if (state.capacity > state.gpuCapacity) {
      gl.bufferData(gl.ARRAY_BUFFER, state.quads, gl.DYNAMIC_DRAW);
      state.gpuCapacity = state.capacity;
    } else {
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, state.quads, 0, state.count * QUAD_STRIDE);
    }
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, state.count);
  }

  // Paints one pre-rendered glyph tile. Uses instance fields instead of a per-call closure.
  tile(x, y, light) {
    const shade = Math.min(SHADES - 1, Math.round(light * this.tileGain * (SHADES - 1)));
    if (shade < 2 || x < 0 || x > this.cols || y < 0 || y > this.rows) return;
    const size = this.tileSize;
    if (this.glState) {
      const u0 = shade * this.tileInvCols;
      this.pushQuad(x * size, y * size, size, size, u0, this.tileRowV0, u0 + this.tileInvCols, this.tileRowV1, 1);
      return;
    }
    this.ctx.drawImage(this.cells[this.tileRow][shade], x * size, y * size);
  }

  drawJelly(j) {
    const { palette, tiles } = this;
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
    const size = this.tileSize;
    this.tileGain = gain;
    this.tileRow = j.color;
    this.tileRowV0 = j.color * this.tileInvRows;
    this.tileRowV1 = (j.color + 1) * this.tileInvRows;
    const tilt = 0.26 * Math.sin(j.phase + this.time * 0.32) + 0.25 * j.vx;

    const cx = j.x * size;
    const cy = (j.y - height * 0.3) * size;
    const radius = width * size * 1.45;
    if (radius > 0) {
      const alpha = Math.min(1, 0.16 * gain);
      if (this.glState) {
        const bellCount = palette.bells.length;
        const u0 = j.color / bellCount;
        const u1 = (j.color + 1) / bellCount;
        this.pushQuad(cx - radius, cy - radius, radius * 2, radius * 2, u0, 0, u1, 1, -alpha);
      } else if (this.halos) {
        this.ctx.globalAlpha = alpha;
        this.ctx.drawImage(
          this.halos,
          j.color * HALO_SPRITE,
          0,
          HALO_SPRITE,
          HALO_SPRITE,
          cx - radius,
          cy - radius,
          radius * 2,
          radius * 2,
        );
        this.ctx.globalAlpha = 1;
      }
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
    const invWidth = 1 / width;
    const invHeight = 1 / height;
    const yMin = Math.max(0, Math.floor(j.y - height * 1.2));
    const yMax = Math.min(this.rows, Math.floor(j.y + Math.abs(tilt) * width + 1));
    const xMin = Math.max(0, Math.floor(j.x - width));
    const xMax = Math.min(this.cols, Math.floor(j.x + width));
    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) {
        const dx = x - j.x;
        const u = dx * invWidth;
        const v = (j.y - y + tilt * dx) * invHeight;
        const shellSq = u * u + v * v;
        if (shellSq > 1.0816) continue;
        const ribs = Math.cos(17 * u + 2 * v + j.phase);
        const rim = v + 0.06 * ribs;
        if (rim < -0.09) continue;
        const shell = Math.sqrt(shellSq);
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
