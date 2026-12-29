<img src="./jellyfish.gif" alt="ASCII Jellyfish" width="100%" />

# ASCII Jellyfish Abyss

An animated deep-sea scene drawn with ASCII glyphs on WebGL2 or Canvas 2D: drifting
bioluminescent jellyfish and falling marine snow on near-black water.

- Zero dependencies, zero build step. One ES module.
- Calm by design: capped at about 30 fps, device pixel ratio capped at 1.5.
- Light on the CPU: the whole scene is one instanced WebGL2 draw call, and a timer sleeps
  between frames. Without a GPU (no WebGL2, SwiftShader, llvmpipe) it draws the same
  picture with Canvas 2D, which is far cheaper there.
- No mouse or pointer tracking.
- Pauses when the tab is hidden (Page Visibility API) or the canvas is scrolled out of view.
- Draws a single still frame when the user prefers reduced motion, with no animation loop.
- Skips jellyfish and snow that are outside the canvas, caps jellyfish and snow counts,
  and pre-renders glyph tiles and glow sprites so frames allocate almost nothing.

## Quick start

Open the demo:

```sh
git clone https://github.com/AchilleasDrakou/ascii-jellyfish.git
cd ascii-jellyfish
python3 -m http.server 8000
```

Then visit http://localhost:8000. Browsers block ES modules loaded over `file://`,
so serve the folder over HTTP rather than double-clicking `index.html`.

## Embed in any page

```html
<div style="position: relative; height: 100vh">
  <canvas id="abyss" aria-hidden="true"
          style="position: absolute; inset: 0; width: 100%; height: 100%"></canvas>
</div>

<script type="module">
  import { mountJellyfish } from "./jellyfish.js";

  const scene = mountJellyfish(document.getElementById("abyss"));
  // Later, to tear it down: scene.destroy();
</script>
```

`mountJellyfish(canvas)` sizes the canvas to its parent element, keeps it in sync on
resize, and returns `{ engine, destroy }`. Pass `{ observe: element }` to size against a
different element.

For manual control, use the engine directly:

```js
import { JellyfishAbyss, DEFAULT_PALETTE } from "./jellyfish.js";

const abyss = new JellyfishAbyss(canvas, { palette: DEFAULT_PALETTE });
abyss.resize(window.innerWidth, window.innerHeight);
abyss.start(); // or abyss.still() for one static frame
```

## Options

| Option    | Default           | Description                                                        |
| --------- | ----------------- | ------------------------------------------------------------------ |
| `palette` | `DEFAULT_PALETTE` | Water colours, snow colour and opacity, bell colours, glow.        |
| `seed`    | `0x5eadbeef`      | Seed for the deterministic scene layout.                           |
| `grid`    | `true`            | Draw the faint 10 px background grid.                              |
| `maxSnow` | `420`             | Upper bound on marine snow particles.                              |
| `observe` | parent element    | (`mountJellyfish` only) Element whose size the canvas follows.     |

A palette looks like this:

```js
{
  waterTop: [6, 8, 13],
  waterBottom: [3, 5, 10],
  snow: [130, 150, 180],
  snowAlpha: 0.24,
  bells: [[112, 194, 220], [161, 150, 229], [101, 210, 210]],
  glow: 1,
}
```

## Exports

- `mountJellyfish(canvas, options?)`
- `JellyfishAbyss` (also exported as `Abyss`)
- `DEFAULT_PALETTE`
- `mulberry32`, `bellGlyph`, `MAX_DPR`, `MAX_JELLIES`, `MAX_SNOW`

## Files

- `jellyfish.js`: the engine and `mountJellyfish`.
- `index.html`: full-viewport demo.
- `LICENSE`: MIT.

## License

[MIT](./LICENSE) © 2026 Achilleas Drakou
