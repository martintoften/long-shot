// Border render benchmark. Not a spec: run it by hand against a dev server (the test seam is dev only).
//
//   node e2e/bench-borders.mts --url http://localhost:5173 [--gpu | --swiftshader] [--dpr 1] [--size 1440x900]
//                              [--frames 60] [--shots dir] [--json out.json] [--no-borders] [--headed] [--online]
//
// For each view it sets the camera through window.__maptap, waits for the border files and the detail tiles, then
// records frames. Every WebGL draw is counted by wrapping the context: the border lines are the only instanced draws
// on the globe (LineSegments2, one instance per segment and pass), so "segments" and "draws" below are the borders'
// alone, and do not depend on the hardware. Frame time is measured two ways: the interval between animation frames
// (capped by vsync on a GPU), and the time of each frame's work with a 1 px readPixels after it, which waits for the
// GPU to finish that frame, so it is the real cost of a frame even when it is under the vsync interval.
// --gpu launches the installed Chrome with Metal through ANGLE; --swiftshader (default) the e2e's software WebGL.
// The WebGL renderer string is printed, so a run on SwiftShader cannot pass for a GPU run.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { MAGENTA_TILE } from "./globe-helpers.ts";

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
const gpu = process.argv.includes("--gpu");
const url = arg("url", "http://localhost:5173")!;
const dpr = Number(arg("dpr", "1"));
const [width, height] = arg("size", "1440x900")!.split("x").map(Number) as [number, number];
const frames = Number(arg("frames", gpu ? "120" : "12"));
const shots = arg("shots");
const jsonOut = arg("json");

export const VIEWS = [
  { name: "europe-0.9", lat: 50, lng: 10, altitude: 0.9 },
  { name: "europe-0.5", lat: 50, lng: 10, altitude: 0.5 },
  { name: "europe-0.25", lat: 47, lng: 8.5, altitude: 0.25 },
  { name: "us-midwest-0.5", lat: 41, lng: -93, altitude: 0.5 },
  { name: "oslo-0.06", lat: 59.91, lng: 10.75, altitude: 0.06 },
];

const browser = await chromium.launch(
  gpu
    ? { channel: "chrome", headless: !process.argv.includes("--headed"), args: ["--use-angle=metal", "--enable-gpu-rasterization", "--ignore-gpu-blocklist", "--enable-gpu"] }
    : { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] },
);
const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: dpr });
// --no-borders answers the border files with 404, for the frame time of the globe without them.
if (process.argv.includes("--no-borders")) await page.route(/\/borders\/[\w-]+\.bin$/, (route) => route.fulfill({ status: 404 }));
// Offline but for the tile host, which answers with one small tile, so runs do not depend on the network.
// --online lets the real imagery through, for screenshots to look at.
const online = process.argv.includes("--online");
await page.route(/^https?:\/\/(?!localhost[:/])/, (route) =>
  online && route.request().url().startsWith("https://gibs.earthdata.nasa.gov/")
    ? route.continue()
    : route.request().url().startsWith("https://gibs.earthdata.nasa.gov/")
    ? route.fulfill({ body: MAGENTA_TILE, contentType: "image/jpeg", headers: { "access-control-allow-origin": "*" } })
    : route.abort(),
);

await page.addInitScript(() => {
  type Frame = { work: number; draws: number; instancedDraws: number; instances: number; triangles: number };
  const bench = {
    gl: null as WebGL2RenderingContext | null,
    sync: false,
    current: { work: 0, draws: 0, instancedDraws: 0, instances: 0, triangles: 0 } as Frame,
    frames: [] as (Frame & { t: number })[],
    recording: false,
  };
  (window as unknown as { __bench: typeof bench }).__bench = bench;
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attrs?: unknown) {
    const ctx = getContext.call(this, type as "webgl2", attrs as WebGLContextAttributes) as WebGL2RenderingContext | null;
    // Every WebGL context is counted; the globe's is the one whose canvas is in the page when a frame draws.
    if (ctx && (type === "webgl2" || type === "webgl") && !(ctx as unknown as { __counted?: boolean }).__counted) {
      (ctx as unknown as { __counted?: boolean }).__counted = true;
      const canvas = this;
      const mark = () => {
        if (canvas.isConnected) bench.gl = ctx;
      };
      const tris = (mode: number, count: number) => (mode === ctx.TRIANGLES ? count / 3 : 0);
      const de = ctx.drawElements.bind(ctx);
      ctx.drawElements = (mode, count, type, offset) => {
        bench.current.draws++;
        bench.current.triangles += tris(mode, count);
        mark();
        de(mode, count, type, offset);
      };
      const da = ctx.drawArrays.bind(ctx);
      ctx.drawArrays = (mode, first, count) => {
        bench.current.draws++;
        bench.current.triangles += tris(mode, count);
        mark();
        da(mode, first, count);
      };
      const dei = ctx.drawElementsInstanced.bind(ctx);
      ctx.drawElementsInstanced = (mode, count, type, offset, n) => {
        bench.current.draws++;
        bench.current.instancedDraws++;
        bench.current.instances += n;
        bench.current.triangles += tris(mode, count) * n;
        mark();
        dei(mode, count, type, offset, n);
      };
      const dai = ctx.drawArraysInstanced.bind(ctx);
      ctx.drawArraysInstanced = (mode, first, count, n) => {
        bench.current.draws++;
        bench.current.instancedDraws++;
        bench.current.instances += n;
        bench.current.triangles += tris(mode, count) * n;
        mark();
        dai(mode, first, count, n);
      };
    }
    return ctx;
  } as typeof HTMLCanvasElement.prototype.getContext;
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) =>
    raf((t) => {
      const start = performance.now();
      bench.current = { work: 0, draws: 0, instancedDraws: 0, instances: 0, triangles: 0 };
      cb(t);
      if (bench.sync && bench.gl && bench.current.draws) bench.gl.readPixels(0, 0, 1, 1, bench.gl.RGBA, bench.gl.UNSIGNED_BYTE, new Uint8Array(4));
      bench.current.work = performance.now() - start;
      if (bench.recording && bench.current.draws) bench.frames.push({ ...bench.current, t });
    });
});

page.on("crash", () => console.error("page crashed"));
page.on("console", (m) => m.type() === "error" && console.error("console:", m.text()));
await page.goto(`${url}/#/sandbox`);
await page.waitForFunction(() => window.__maptap?.ready === true, null, { timeout: 120_000 });
await page.addStyleTag({ content: ".sandbox-readout, .sandbox-actions { display: none !important; }" });

const renderer = await page.evaluate(() => {
  const gl = (window as unknown as { __bench: { gl: WebGL2RenderingContext } }).__bench.gl;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return info ? `${gl.getParameter(info.UNMASKED_VENDOR_WEBGL)} / ${gl.getParameter(info.UNMASKED_RENDERER_WEBGL)}` : String(gl.getParameter(gl.RENDERER));
});
const software = /swiftshader|software|llvmpipe/i.test(renderer);
console.log(`renderer: ${renderer} (${software ? "SOFTWARE" : "hardware"}), ${width}x${height} @${dpr}x, ${frames} frames per view`);

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : NaN;
};
const results = [];
for (const view of VIEWS) {
  await page.evaluate((v) => window.__maptap!.setView(v), view);
  await page.waitForTimeout(300);
  // Every level that this altitude loads is loaded, and the tiles are in.
  await page.waitForFunction(
    () => {
      const s = window.__maptap!.borders().levels;
      const t = window.__maptap!.tiles();
      return Object.values(s).every((l) => l.state !== "loading") && t.pending === 0 && t.inFlight === 0;
    },
    null,
    { timeout: 120_000, polling: 200 },
  );
  await page.waitForTimeout(gpu ? 500 : 2000);
  const measured = await page.evaluate(async (n) => {
    type B = { sync: boolean; recording: boolean; frames: { t: number; work: number; draws: number; instancedDraws: number; instances: number; triangles: number }[] };
    const bench = (window as unknown as { __bench: B }).__bench;
    const record = async (sync: boolean) => {
      bench.sync = sync;
      bench.frames = [];
      bench.recording = true;
      await new Promise<void>((done) => {
        const check = () => (bench.frames.length >= n ? done() : setTimeout(check, 20));
        check();
      });
      bench.recording = false;
      bench.sync = false;
      return bench.frames.slice(0, n);
    };
    const free = await record(false);
    const synced = await record(true);
    return { free, synced };
  }, frames);
  const intervals = measured.free.slice(1).map((f, i) => f.t - measured.free[i]!.t);
  const last = measured.synced.at(-1)!;
  const levels = await page.evaluate(() => window.__maptap!.borders().levels);
  const row = {
    view: view.name,
    frameIntervalMs: +median(intervals).toFixed(2),
    frameWorkMs: +median(measured.synced.map((f) => f.work)).toFixed(2),
    borderSegmentsDrawn: last.instances / 2,
    borderDraws: last.instancedDraws,
    allDraws: last.draws,
    triangles: last.triangles,
    opacity: Object.fromEntries(Object.entries(levels).map(([k, l]) => [k, +l.opacity.toFixed(2)])),
  };
  results.push(row);
  console.log(JSON.stringify(row));
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/${view.name}-${width}x${height}.png` });
  }
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ renderer, software, width, height, dpr, frames, results }, null, 2));
await browser.close();
