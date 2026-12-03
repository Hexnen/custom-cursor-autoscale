// Cursor encode worker test (headless Chromium on the real GPU, no Foundry needed):
//   node modules/custom-cursor-autoscale/dev/encoder.test.mjs [--soft]
// 1. worker output == the main-thread pipeline's toDataURL() (the pre-worker behaviour), pixel for pixel (decoded RGBA, the
//    PNG bytes differ: the worker has its own encoder), for every bundled pack image x transforms x sizes;  2. no main-thread long task while 4 cursors are encoded under a GPU shader-link queue
//    (the world-load situation);  3. the main-thread fallback gives the same bytes;  4. the worker stops when idle, restarts
//    on demand, and every object URL it made is revoked.
// --soft: software GL/2D (SwiftShader) instead of ANGLE D3D11.
import http from "node:http";
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHeadless, closeBrowser, CHS } from "../../moinen-maps/dev/lib/browser.mjs";
import { connectBrowser, Page, newContext, sleep } from "../../../dev-shared/harness/lib/cdp.mjs";

// data:image/png -> { w, h, px } (8-bit RGBA, non-interlaced only: what Chromium and the worker write)
function decodePNG(url) {
  const buf = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  let i = 8, w, h, idat = [];
  while (i < buf.length) {
    const n = buf.readUInt32BE(i), type = buf.toString("latin1", i + 4, i + 8), data = buf.subarray(i + 8, i + 8 + n);
    if (type === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); if (data[8] !== 8 || data[9] !== 6 || data[12] !== 0) throw new Error("not RGBA8"); }
    if (type === "IDAT") idat.push(data);
    i += 12 + n;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), row = w * 4, px = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)], src = raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1)), out = px.subarray(y * row, (y + 1) * row), up = y ? px.subarray((y - 1) * row, y * row) : null;
    for (let x = 0; x < row; x++) {
      const a = x >= 4 ? out[x - 4] : 0, b = up ? up[x] : 0, c = up && x >= 4 ? up[x - 4] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      out[x] = (src[x] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
    }
  }
  return { w, h, px };
}
const samePixels = (u, v) => { const a = decodePNG(u), b = decodePNG(v); return a.w === b.w && a.h === b.h && a.px.equals(b.px); };

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".png": "image/png", ".html": "text/html", ".mjs": "text/javascript" };
const srv = http.createServer((q, s) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split("?")[0]));
  if (!f.startsWith(ROOT)) { s.writeHead(403); s.end(); return; }
  fs.readFile(f, (e, d) => { if (e) { s.writeHead(404); s.end(); return; } s.writeHead(200, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream" }); s.end(d); });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${srv.address().port}`;
const packs = fs.readdirSync(path.join(ROOT, "cursors"));
const files = packs.flatMap((p) => fs.readdirSync(path.join(ROOT, "cursors", p)).filter((f) => f.endsWith(".png")).map((f) => `/cursors/${p}/${f}`));

const gpu = process.argv.includes("--soft") ? [] : ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"];
let failed = 0;
const check = (ok, msg) => { console.log(`${ok ? "ok  " : "FAIL"} ${msg}`); if (!ok) failed++; };

// a fresh browser (cold GPU process) with the test page and its helpers: image loading, the pre-worker reference encode, a GPU
// shader-link queue like the one other modules start at world load
async function openPage() {
  const { b: br, port } = await startHeadless({ kind: "ccas-encoder-test", exe: CHS, args: ["--window-size=800,600", ...gpu, "about:blank"] });
  const b = await connectBrowser(port);
  const pg = await new Page(b, await newContext(b), "t").open(`${origin}/dev/encoder-test.html`);
  for (let i = 0; i < 50 && !(await pg.ev("return !!window.M").catch(() => false)); i++) await sleep(200);
  await pg.ev(`
    window.load = (src) => new Promise((r, j) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => j(new Error(src)); i.src = src; });
    window.reference = (img, tf, size) => M.drawCursorCanvas(img, tf, size).toDataURL("image/png");
    // the part after t of every long task (a task that began earlier, e.g. with queueLinks, counts only from t on)
    const tasks = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) tasks.push(e); }).observe({ type: "longtask" });
    window.longsSince = (t) => tasks.map((e) => Math.round(e.startTime + e.duration - Math.max(e.startTime, t))).filter((d) => d > 0);
    let salt = 0;
    window.queueLinks = () => {
      const gl = document.createElement("canvas").getContext("webgl2"); gl.getExtension("KHR_parallel_shader_compile");
      const vs = "#version 300 es\\nin vec2 p; void main(){gl_Position=vec4(p,0,1);}";
      salt++;
      for (let k = 0; k < 60; k++) {
        let body = ""; for (let i = 0; i < 200; i++) body += "v = sin(v*" + i + "." + k + salt + "+cos(v.yzwx*" + (k + 1) + ".0))+u" + (i % 8) + "; ";
        const fs = "#version 300 es\\nprecision highp float; out vec4 o; " + [0,1,2,3,4,5,6,7].map((i) => "uniform vec4 u" + i + ";").join("") + " void main(){ vec4 v=gl_FragCoord; " + body + " o=v; }";
        const p = gl.createProgram();
        for (const [t, s] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const sh = gl.createShader(t); gl.shaderSource(sh, s); gl.compileShader(sh); gl.attachShader(p, sh); }
        gl.linkProgram(p);
      }
      gl.flush();
      return gl;
    };
    return 1;`);
  return { pg, close: () => closeBrowser(br, { port }) };
}
const FOUR = `const imgs = await Promise.all(["default", "pointer", "grab", "grab-down"].map((k) => load("/cursors/knight-gpt/" + k + ".png")));`;
const IDENT = `{ rot: 0, flipX: false, flipY: false }`;

// control, own cold browser: the pre-worker main-thread encode under the link queue (shows the setup reproduces the stall)
const control = await openPage();
try {
  const c = await control.pg.ev(`${FOUR}
    const gl = queueLinks(); const t0 = performance.now();
    for (const img of imgs) reference(img, ${IDENT}, 32);
    const ms = performance.now() - t0;
    await new Promise((r) => setTimeout(r, 300)); gl.getExtension("WEBGL_lose_context").loseContext();
    return { ms: Math.round(ms), longs: longsSince(t0) };`, 120000);
  console.log(`     control (main-thread toDataURL, cold GPU, link queue): ${c.ms} ms, long tasks [${c.longs}]${c.longs.some((d) => d > 50) ? "" : "  (WARN: the setup did not reproduce the stall here)"}`);
} finally { await control.close(); }

const { pg, close } = await openPage();
try {
  // 2. first (cold worker, cold GPU): 4 cursors at world-load conditions, no long task on the main thread
  const cold = await pg.ev(`
    ${FOUR}
    const gl = queueLinks();
    const t0 = performance.now();
    for (const img of imgs) await M.renderCursorImage(img, ${IDENT}, 32);
    const ms = performance.now() - t0;
    await new Promise((r) => setTimeout(r, 300));
    gl.getExtension("WEBGL_lose_context").loseContext();
    return { ms: Math.round(ms), workerLongs: longsSince(t0) };`, 120000);
  console.log(`     worker (cold GPU, link queue): ${cold.ms} ms wall, long tasks [${cold.workerLongs}]`);
  check(!cold.workerLongs.some((d) => d > 50), "no main-thread long task over 50 ms while the worker encodes under a link queue");

  // 1. byte-identical to the pre-worker pipeline
  const TFS = [{ rot: 0, flipX: false, flipY: false }, { rot: 30, flipX: false, flipY: false }, { rot: 90, flipX: false, flipY: true }, { rot: 0, flipX: true, flipY: false }];
  const same = await pg.ev(`
    const out = [];
    for (const f of ${JSON.stringify(files)}) {
      const img = await load(f);
      for (const tf of ${JSON.stringify(TFS)}) for (const size of [32, 24, Infinity]) {
        const identity = !tf.rot && !tf.flipX && !tf.flipY;
        if (identity && Math.max(img.width, img.height) <= size) continue;   // used as is, never encoded
        const r = await M.renderCursorImage(img, tf, size);
        const ref = reference(img, tf, size);
        out.push({ id: f + " " + JSON.stringify(tf) + " " + size, url: r.url, ref, w: r.w, h: r.h });
      }
    }
    return out;`, 300000);
  const bad = same.filter((c) => !samePixels(c.url, c.ref) || decodePNG(c.ref).w !== c.w || decodePNG(c.ref).h !== c.h);
  check(same.length > 0 && !bad.length, `worker cursor pixels == main-thread toDataURL pixels for ${same.length} cases (${files.length} images x transforms x sizes)${bad.length ? ": " + bad.slice(0, 5).map((c) => c.id).join("; ") : ""}`);

  // 3. fallback (no worker) gives the same bytes
  const fb = await pg.ev(`
    M.stopEncoder(); M.encoder.broken = true;
    const img = await load("/cursors/knight-gpt/pointer.png"); const tf = { rot: 45, flipX: true, flipY: false };
    const r = await M.renderCursorImage(img, tf, 32);
    const used = !!M.encoder.worker;
    M.encoder.broken = false;
    return { url: r.url, ref: reference(img, tf, 32), used, w: r.w, h: r.h };`);
  check(fb.url === fb.ref && !fb.used, `main-thread fallback: same bytes, no worker started (${fb.w}x${fb.h})`);

  // 4. lifecycle: idle stop, restart, object URLs balanced
  const life = await pg.ev(`
    const img = await load("/cursors/invincible/default.png");
    await M.renderCursorImage(img, { rot: 0, flipX: false, flipY: false }, 32);
    const alive = !!M.encoder.worker;
    await new Promise((r) => setTimeout(r, M.ENCODER_IDLE_MS + 500));
    const stopped = !M.encoder.worker;
    const again = await M.renderCursorImage(img, { rot: 0, flipX: false, flipY: false }, 32);
    const restarted = !!M.encoder.worker && again.url.startsWith("data:image/png;base64,");
    M.stopEncoder();
    return { alive, stopped, restarted, ...urlCount, pending: M.encoder.jobs.size };`, 60000);
  check(life.alive && life.stopped && life.restarted, "worker stops after ENCODER_IDLE_MS idle and restarts on demand");
  check(life.created > 0 && life.created === life.revoked && life.pending === 0, `object URLs created ${life.created} = revoked ${life.revoked}, no pending jobs`);
} finally {
  await close();
  srv.close();
}
console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
