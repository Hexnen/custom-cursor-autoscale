/* Custom Cursor Autoscale — single-file build.
 * Everything lives in this one module (no sub-imports) on purpose: Foundry appends
 * ?v=<version> only to manifest-listed scripts, so sub-imports could be served stale
 * by edge caches (e.g. Cloudflare tunnels). Bumping the version busts this file. */

const MODULE_ID = "custom-cursor-autoscale";
const PACK_ROOT = `modules/${MODULE_ID}/cursors`;

/* Each entry drives one pair of CSS variables: --cursor-<key> and --cursor-<key>-down.
 * `frac` is the default hotspot as a fraction of the image size, so it survives downscaling. */
const CURSORS = [
  { key: "default", frac: { x: 0, y: 0 } },
  { key: "pointer", frac: { x: 0.5, y: 0 } },
  { key: "grab", frac: { x: 0.5, y: 0.5 } },
  /* Held/pressed state (clenched fist). Blank path = reuse the grab image. */
  { key: "grabDown", frac: { x: 0.5, y: 0.5 }, file: "grab-down", optional: true }
];

/* Bundled packs (folders under cursors/). Selecting one acts as a preset: it fills the
 * path settings, which remain the single source of truth for what gets loaded. */
/* Only packs whose folder ships all four images belong here: a listed pack with no art would
 * overwrite every path with missing files. "knight-nano" stays out until its images exist. */
const PACKS = ["knight-gpt", "invincible", "invincible-brutal"];
const DEFAULT_PACK = "knight-gpt";

function packPath(pack, key) {
  const file = CURSORS.find(c => c.key === key)?.file ?? key;
  return `${PACK_ROOT}/${pack}/${file}.png`;
}

function defaultHotspots() {
  return Object.fromEntries(CURSORS.map(c => [c.key, { ...c.frac }]));
}

/* ---------------------------------------------------------------------------
 * Single sync points (cleanup C6): the writer role (S2) and the settings read (S9) of
 * dev-shared/sync-primitives.md live only here, so the later moinen-sync migration swaps
 * these two functions instead of every call site. Semantics unchanged. */

/* Exactly one client performs shared world-setting writes; with several GMs online every
 * GM would otherwise run the same writes (and re-trigger onChange) in parallel. */
function isPrimaryGM() {
  const active = game.users.activeGM;
  return active ? active.isSelf : game.user.isGM;
}

/* Every read of this module's settings (throws before registration, like game.settings.get). */
function getSetting(key) {
  return game.settings.get(MODULE_ID, key);
}

/* Pack writes (preset fill on a pack switch, self-heal at ready) are ONE operation run through
 * one queue on this page: each op waits for the previous one, reads the settings fresh when it
 * runs, and stops as soon as the selected pack is no longer the one it is filling. Without this
 * a quick A -> B switch, or the ready self-heal racing the pack onChange it triggers, could
 * interleave two sequences of path writes and leave paths from two different packs. */
let packQueue = Promise.resolve();

function queuePackOp(fn) {
  const p = packQueue.then(fn, fn);
  packQueue = p.catch(err => console.error(`${MODULE_ID} | pack update failed`, err));
  return packQueue;
}

/* Write a setting only when it differs from the stored value (a repeated op is a no-op). */
async function setIfDiffers(key, value) {
  const equals = foundry.utils.equals ?? foundry.utils.objectsEqual; // v14 renamed it; v13 has only the old name
  if (equals({ v: getSetting(key) }, { v: value })) return;
  await game.settings.set(MODULE_ID, key, value);
}

/* Fill the path settings from a bundled pack (and, on a real switch, reset hotspots and
 * transforms). Aborts as soon as the selected pack is no longer `pack`. */
async function fillFromPack(pack, { reset = false } = {}) {
  const stillSelected = () => getSetting("pack") === pack;
  for (const c of CURSORS) {
    if (!stillSelected()) return;
    await setIfDiffers(c.key, packPath(pack, c.key));
  }
  if (!reset || !stillSelected()) return;
  await setIfDiffers("hotspots", defaultHotspots());
  if (!stillSelected()) return;
  await setIfDiffers("transforms", {});
}

/* Self-heal at ready (primary GM). Runs as one queued op. */
async function selfHealPaths() {
  let pack = getSetting("pack");
  /* A pack that is no longer offered (e.g. the empty "knight-nano" saved by an older
   * version): switch to the default pack; its onChange fills the paths (queued after us). */
  if (pack !== "custom" && !PACKS.includes(pack)) {
    pack = DEFAULT_PACK;
    await game.settings.set(MODULE_ID, "pack", pack);
  }
  /* A path left pointing into a bundled folder that is not a shipped pack gets the pack's image. */
  for (const c of CURSORS) {
    const m = String(getSetting(c.key) ?? "").match(new RegExp(`^${PACK_ROOT}/([^/]+)/`));
    if (m && !PACKS.includes(m[1])) {
      const now = getSetting("pack");
      await game.settings.set(MODULE_ID, c.key, packPath(PACKS.includes(now) ? now : DEFAULT_PACK, c.key));
    }
  }
  pack = getSetting("pack");
  if (PACKS.includes(pack)) {
    for (const c of CURSORS) {
      if (getSetting("pack") !== pack) return;
      /* An optional cursor left blank means "reuse the base image" — don't refill it. */
      if (c.optional) continue;
      if (!getSetting(c.key)) {
        await game.settings.set(MODULE_ID, c.key, packPath(pack, c.key));
      }
    }
  }
}

function resolveCursorPath(key) {
  return getSetting(key);
}

function getHotspot(key) {
  const stored = getSetting("hotspots")?.[key];
  const fallback = CURSORS.find(c => c.key === key).frac;
  return {
    x: Math.clamp(stored?.x ?? fallback.x, 0, 1),
    y: Math.clamp(stored?.y ?? fallback.y, 0, 1)
  };
}

const IDENTITY_TF = { rot: 0, flipX: false, flipY: false };

function getTransform(key) {
  const stored = getSetting("transforms")?.[key];
  return { ...IDENTITY_TF, ...(stored ?? {}) };
}

function isIdentity(tf) {
  return !tf.rot && !tf.flipX && !tf.flipY;
}

/* key -> { up, down } CSS cursor value strings, rebuilt whenever settings change. */
const built = {};

/* True while the <html> cursor is armed with grab-down (pointerdown → pointerup). */
let rootArmed = false;

/* The settings sheet submits every field one by one, and the pack's onChange rewrites the path
 * settings in between: path fields still showing the old pack wrote it back over the new one. So
 * picking a pack puts its paths into those fields right away, and the sheet submits what will be
 * stored. Going back undoes only the values put there (a path typed since then stays). */
function syncPackPaths(root) {
  const input = key => root.querySelector(`[name="${MODULE_ID}.${key}"]`);
  const select = input("pack");
  if (!select) return;
  const rendered = select.value;
  const previewed = new Map(); // key -> { before, put }
  select.addEventListener("change", () => {
    const pack = select.value;
    for (const { key } of CURSORS) {
      const field = input(key);
      if (!field) continue;
      const prior = previewed.get(key);
      if (pack !== rendered && PACKS.includes(pack)) {
        const before = prior && field.value === prior.put ? prior.before : field.value;
        field.value = packPath(pack, key);
        previewed.set(key, { before, put: field.value });
      } else if (prior) {
        if (field.value === prior.put) field.value = prior.before;
        previewed.delete(key);
      }
    }
  });
}

Hooks.on("renderSettingsConfig", (app, element) => syncPackPaths(element));

/* ---------------------------------------------------------------------------
 * Settings */

Hooks.once("init", () => {
  const fields = foundry.data.fields;
  const onChange = foundry.utils.debounce(rebuild, 100);

  game.settings.register(MODULE_ID, "pack", {
    name: "CCAS.Settings.Pack.Name",
    hint: "CCAS.Settings.Pack.Hint",
    scope: "world",
    config: true,
    type: new fields.StringField({
      initial: "knight-gpt",
      choices: {
        "knight-gpt": "CCAS.Pack.KnightGpt",
        invincible: "CCAS.Pack.Invincible",
        "invincible-brutal": "CCAS.Pack.InvincibleBrutal",
        custom: "CCAS.Pack.Custom"
      }
    }),
    /* Selecting a bundled pack copies its paths into the path settings and resets
     * hotspots to the pack defaults; rotations/flips made for the previous art are
     * cleared with them (hotspot and transform belong together). Only the GM writes,
     * to avoid write races. */
    onChange: async pack => {
      /* An open hotspot editor holds working copies made for the previous art; a later
       * Save would write them over the reset below. Close it (on every client). */
      if (PACKS.includes(pack)) closeEditorForPackSwitch();
      if (PACKS.includes(pack) && isPrimaryGM()) await queuePackOp(() => fillFromPack(pack, { reset: true }));
      onChange();
    }
  });

  game.settings.register(MODULE_ID, "maxSize", {
    name: "CCAS.Settings.MaxSize.Name",
    hint: "CCAS.Settings.MaxSize.Hint",
    scope: "world",
    config: true,
    type: new fields.NumberField({ integer: true, min: 16, max: 128, initial: 32 }),
    onChange
  });

  for (const c of CURSORS) {
    game.settings.register(MODULE_ID, c.key, {
      name: `CCAS.Settings.${c.key}.Name`,
      hint: `CCAS.Settings.${c.key}.Hint`,
      scope: "world",
      config: true,
      type: new fields.FilePathField({
        categories: ["IMAGE"],
        initial: packPath("knight-gpt", c.key),
        blank: true
      }),
      onChange
    });
  }

  game.settings.register(MODULE_ID, "hotspots", {
    scope: "world",
    config: false,
    type: new fields.ObjectField({ initial: defaultHotspots() }),
    onChange
  });

  /* Per-cursor image transform: rotation in degrees plus horizontal/vertical flips. */
  game.settings.register(MODULE_ID, "transforms", {
    scope: "world",
    config: false,
    type: new fields.ObjectField({ initial: {} }),
    onChange
  });

  game.settings.registerMenu(MODULE_ID, "hotspotEditor", {
    name: "CCAS.Menu.Hotspots.Name",
    label: "CCAS.Menu.Hotspots.Label",
    hint: "CCAS.Menu.Hotspots.Hint",
    icon: "fa-solid fa-crosshairs",
    type: HotspotEditor,
    restricted: true
  });
});

/* ---------------------------------------------------------------------------
 * Cursor building & application */

Hooks.once("ready", async () => {
  /* Self-heal: a bundled pack is selected but some path settings are blank (e.g. saved
   * by an older version of this module) — fill them from the pack. */
  if (isPrimaryGM()) await queuePackOp(selfHealPaths);

  /* Foundry writes cursors as --cursor-* CSS variables in Game#configureCursors, wiping
   * them on every theme/UI change. Data URLs cannot go through CONFIG.cursors (they fail
   * ImageHelper.hasImageExtension), so we re-apply our variables after every wipe. */
  if (typeof game.configureCursors === "function") {
    const original = game.configureCursors.bind(game);
    game.configureCursors = () => {
      original();
      applyVars();
    };
  }

  document.addEventListener("pointerover", onPointerOver, true);
  document.addEventListener("pointerout", onPointerOut, true);
  /* Dice So Nice grabs dice via document.documentElement.setPointerCapture(); during
   * pointer capture the browser shows the CAPTURING element's cursor, and <html> has
   * none (auto → system arrow). Priming <html> already on pointerdown removes the
   * few-frame flicker before gotpointercapture lands: the cursor of <html> is invisible
   * until something actually captures to it, so the priming itself has no side effect. */
  const root = document.documentElement;
  const armRootCursor = () => {
    rootArmed = true;
    root.style.cursor = "var(--cursor-grab-down)";
  };
  const disarmRootCursor = () => {
    rootArmed = false;
    root.style.cursor = built.default ? "var(--cursor-default)" : "";
  };
  /* These listeners sit on WINDOW capture, not document: on a successful die grab
   * Dice So Nice calls stopPropagation() in its own window-capture pointerdown
   * handler, so document-level listeners never see the event. Ours are registered
   * earlier (at ready, DSN registers when dice are shown), so they run first. */
  window.addEventListener("pointerdown", armRootCursor, true);
  window.addEventListener("pointerup", disarmRootCursor, true);
  window.addEventListener("pointercancel", disarmRootCursor, true);
  root.addEventListener("gotpointercapture", armRootCursor);
  root.addEventListener("lostpointercapture", disarmRootCursor);

  /* DSN raycasts the die under the pointer on every move (inputHandler.hoveredDie),
   * but confirms an actual grab only after an async physics-worker roundtrip — hence
   * the delayed cursor change. When the click happens over a hovered die, show the
   * grab cursor immediately instead of waiting for the confirmation. */
  for (const type of ["pointerdown", "pointerup", "pointercancel"]) {
    window.addEventListener(type, onDieAffordance, true);
  }
  /* Browser zoom / moving the window to another display changes devicePixelRatio;
   * rebuild so the DPR clamp stays correct. Zoom also fires "resize". */
  window.addEventListener("resize", foundry.utils.debounce(rebuild, 300));
  rebuild();
});

/* Generation counter: rebuilds overlap (resize + setting change), and each awaits image
 * loads, so an older rebuild could otherwise finish last and commit stale cursors. */
let rebuildGen = 0;

/* Failed paths last reported to the GM, so resize rebuilds do not repeat the same warning. */
let lastFailWarning = "";

async function rebuild() {
  const gen = ++rebuildGen;
  const maxSize = effectiveMaxSize();
  const next = {};
  const failed = [];
  for (const c of CURSORS) {
    const path = resolveCursorPath(c.key);
    if (!path) continue;
    try {
      next[c.key] = await buildCursorValue(c.key, path, maxSize, getHotspot(c.key), getTransform(c.key));
    } catch (err) {
      console.error(`${MODULE_ID} | Failed to load cursor image "${path}"`, err);
      failed.push(path);
    }
    if (gen !== rebuildGen) return;
  }
  for (const c of CURSORS) {
    if (next[c.key]) built[c.key] = next[c.key];
    else delete built[c.key];
  }
  if (typeof game.configureCursors === "function") game.configureCursors();
  else applyVars();
  syncDetachedWindows();
  reportFailedImages(failed);
}

/* A missing, renamed or unreadable image silently falls back to the system cursor on every
 * client. Tell the GM (only the GM: players cannot fix it) once per distinct set of paths. */
function reportFailedImages(failed) {
  const key = failed.join("|");
  if (key === lastFailWarning) return;
  lastFailWarning = key;
  if (!failed.length || !game.user?.isGM) return;
  ui.notifications?.warn(game.i18n.format("CCAS.Warn.ImageFailed", { paths: failed.join(", ") }));
}

/* v14 detached (popped-out) windows get <html> attributes copied only in Game#configureUI,
 * so a rebuild alone (setting change, resize) would leave them on the old cursors. Copy just
 * the --cursor-* variables, not the whole style (that could carry an armed grab cursor). */
function syncDetachedWindows() {
  const windows = foundry.applications.detached?.windows;
  if (!windows?.size) return;
  const src = document.documentElement.style;
  for (const entry of windows.values()) {
    const dst = entry?.window?.document?.documentElement?.style;
    if (!dst) continue;
    for (const name of ["default", "default-down", "pointer", "pointer-down", "grab", "grab-down"]) {
      const value = src.getPropertyValue(`--cursor-${name}`);
      if (value) dst.setProperty(`--cursor-${name}`, value);
      else dst.removeProperty(`--cursor-${name}`);
    }
  }
}

function effectiveMaxSize() {
  /* Two Chromium safeguards silently swap large custom cursors for system ones:
   * - physical size (CSS px × devicePixelRatio) above 128 px is never rendered;
   * - anti-spoofing: cursors larger than 32×32 CSS px are HIDDEN whenever their
   *   rectangle would stick out past the window edge — which is exactly where
   *   Foundry puts the hotbar, player list and FPS meter (bottom of the screen).
   * So on Chromium the effective ceiling is 32 px; Firefox may go larger. */
  const isChromium = !!window.chrome;
  const dprLimit = Math.max(16, Math.floor(128 / (window.devicePixelRatio || 1)));
  const edgeSafe = isChromium ? 32 : dprLimit;
  return Math.min(getSetting("maxSize") || 32, edgeSafe, dprLimit);
}

function applyVars() {
  const root = document.documentElement.style;
  /* grab-down prefers its own image (open hand vs clenched fist); the other
   * "-down" states reuse their base image. */
  const vars = {
    "default": built.default?.up,
    "default-down": built.default?.down,
    "pointer": built.pointer?.up,
    "pointer-down": built.pointer?.down,
    "grab": built.grab?.up,
    "grab-down": (built.grabDown ?? built.grab)?.down
  };
  for (const [name, value] of Object.entries(vars)) {
    if (value) root.setProperty(`--cursor-${name}`, value);
  }
  /* <html> must never expose a bare `auto`: during pointer-capture handoffs (PIXI board
   * capture → DSN's documentElement capture) Chromium can flash the capture target's
   * cursor for a frame, and html's default `auto` renders as the system arrow. */
  if (built.default && !rootArmed) root.cursor = "var(--cursor-default)";
}

async function buildCursorValue(key, path, maxSize, frac, tf = IDENTITY_TF) {
  const src = routeOf(path);
  const img = await loadImage(src);
  let url = src;
  let w = img.width;
  let h = img.height;
  /* Rotated/mirrored or oversized art is redrawn and re-encoded; small untouched art is used as is. */
  if (!isIdentity(tf) || Math.max(w, h) > maxSize) ({ url, w, h } = await renderCursorImage(img, tf, maxSize));
  const x = Math.round(frac.x * (w - 1));
  const y = Math.round(frac.y * (h - 1));
  const upKeyword = key === "grabDown" ? "grabbing" : key;
  const downKeyword = key === "grab" || key === "grabDown" ? "grabbing" : key;
  return {
    up: `url("${url}") ${x} ${y}, ${upKeyword}`,
    down: `url("${url}") ${x} ${y}, ${downKeyword}`
  };
}

/* The redrawn (rotated/mirrored, downscaled) cursor canvas. */
function drawCursorCanvas(img, tf, maxSize) {
  const cur = isIdentity(tf) ? img : transformImage(img, tf);
  return Math.max(cur.width, cur.height) > maxSize ? downscale(cur, maxSize) : cur;
}

/* Rotate (any angle, canvas grows to the rotated bounding box) and mirror the image. */
function transformImage(img, tf) {
  const rad = (tf.rot ?? 0) * Math.PI / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const w = Math.max(1, Math.round(img.width * cos + img.height * sin));
  const h = Math.max(1, Math.round(img.width * sin + img.height * cos));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(w / 2, h / 2);
  ctx.rotate(rad);
  ctx.scale(tf.flipX ? -1 : 1, tf.flipY ? -1 : 1);
  ctx.drawImage(img, -img.width / 2, -img.height / 2);
  return canvas;
}

/* Paths from the file picker can be absolute URLs (S3 buckets, The Forge asset library) or
 * data: URLs; getRoute() would turn those into a broken "/https:/…" path under the server. */
function routeOf(path) {
  return /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(path) ? path : foundry.utils.getRoute(path);
}

async function loadImage(src) {
  /* Cross-origin art must be loaded with CORS, or the canvas used for transforms and
   * downscaling is tainted and encoding it throws. A host without CORS headers rejects
   * that request, so retry plainly: a small untransformed image still works as a CSS
   * cursor (no canvas involved); otherwise the canvas step fails and is reported. */
  let crossOrigin = false;
  try {
    const url = new URL(src, window.location.href);
    crossOrigin = url.protocol.startsWith("http") && url.origin !== window.location.origin;
  } catch {}
  if (crossOrigin) {
    try {
      return await loadImageOnce(src, "anonymous");
    } catch {}
  }
  return loadImageOnce(src, null);
}

function loadImageOnce(src, crossOrigin) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Could not load ${src}`));
    img.src = src;
  });
}

/* Stepped halving before the final resize keeps small cursors crisp when the
 * source is much larger (e.g. 1024px art scaled to 32px). */
function downscale(img, maxSize) {
  const scale = maxSize / Math.max(img.width, img.height);
  const tw = Math.max(1, Math.round(img.width * scale));
  const th = Math.max(1, Math.round(img.height * scale));
  let cur = img;
  let cw = img.width;
  let ch = img.height;
  while (cw >= tw * 4 && ch >= th * 4) {
    cur = drawTo(cur, Math.floor(cw / 2), Math.floor(ch / 2));
    cw = cur.width;
    ch = cur.height;
  }
  return drawTo(cur, tw, th);
}

function drawTo(source, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

/* ---------------------------------------------------------------------------
 * PNG encoding off the main thread. In Chromium/Electron the canvases above are GPU-backed, and
 * toDataURL() and toBlob() alike read the pixels back SYNCHRONOUSLY on the main thread; at world
 * load that readback queues behind every shader link other modules have started (141-172 ms per
 * cursor, dev-shared/stall-audit-2026-12-03.md). So the main thread only records the drawing
 * (unchanged, so the pixels are the same on GPU and software canvases alike) and hands a snapshot
 * (createImageBitmap, no readback) to a worker, which copies it 1:1, reads it back and encodes it.
 * The worker encodes from getImageData() itself: OffscreenCanvas.convertToBlob() un-premultiplies
 * with a different rounding than toDataURL() (off by one in a few semi-transparent pixels), while
 * getImageData() matches it exactly. Results stay data: URLs (no object URLs to revoke; detached
 * windows copy them as text). */

/* RGBA pixels -> PNG blob: 8-bit RGBA, filter 0, zlib via CompressionStream, and the same chunk
 * set Chromium writes (IHDR, IDAT, IEND). Runs in the worker (copied into ENCODER_SRC). */
async function encodePNG(rgba, width, height) {
  const row = width * 4;
  const raw = new Uint8Array((row + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * row, (y + 1) * row), y * (row + 1) + 1);
  const zlib = new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate")));
  const idat = new Uint8Array(await zlib.arrayBuffer());
  const crc32 = bytes => {
    let crc = -1;
    for (const byte of bytes) {
      let c = (crc ^ byte) & 0xff;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crc = (crc >>> 8) ^ c;
    }
    return (crc ^ -1) >>> 0;
  };
  const chunk = (type, data) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit, RGBA, deflate, filter set 0, no interlace
  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  return new Blob([signature, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array())], { type: "image/png" });
}

const ENCODER_SRC = `"use strict";
${encodePNG}
onmessage = async ({ data: { id, bitmap } }) => {
  try {
    const { width, height } = bitmap;
    const ctx = new OffscreenCanvas(width, height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    postMessage({ id, blob: await encodePNG(ctx.getImageData(0, 0, width, height).data, width, height) });
  } catch (err) {
    postMessage({ id, error: String(err?.message ?? err) });
  } finally {
    bitmap.close();
  }
};`;

/* The worker starts on the first job and stops after this long without one. */
const ENCODER_IDLE_MS = 15000;

/* worker: the running worker or null; jobs: id -> resolve; broken: the worker cannot run here. */
const encoder = { worker: null, jobs: new Map(), nextId: 0, idleTimer: 0, broken: false };

/* Redraw (transform + downscale) and encode `img`; resolves { url: data URL, w, h }. */
async function renderCursorImage(img, tf, maxSize) {
  const canvas = drawCursorCanvas(img, tf, maxSize);
  const blob = (await encodeOffThread(canvas)) ?? (await encodeHere(canvas));
  return { url: await blobToDataURL(blob), w: canvas.width, h: canvas.height };
}

/* Resolves the PNG blob, or null when no worker is available (the caller then encodes here).
 * A failed job rejects, as encoding on the main thread would. */
async function encodeOffThread(canvas) {
  if (!encoderSupported()) return null;
  /* A tainted canvas (cross-origin art without CORS) fails either in the worker (getImageData) or,
   * if it cannot even be snapshotted or sent, in encodeHere: rejected and reported, as before. */
  let bitmap;
  try {
    bitmap = await createImageBitmap(canvas);
  } catch {
    return null;
  }
  const worker = encoderWorker();
  if (!worker) {
    bitmap.close();
    return null;
  }
  clearTimeout(encoder.idleTimer);
  const id = ++encoder.nextId;
  const result = new Promise(resolve => encoder.jobs.set(id, resolve));
  try {
    worker.postMessage({ id, bitmap }, [bitmap]);
  } catch {
    encoder.jobs.delete(id);
    bitmap.close();
    return null;
  }
  const data = await result;
  if (data?.error) throw new Error(data.error);
  return data?.blob ?? null;
}

function encoderSupported() {
  return !encoder.broken && typeof Worker === "function" && typeof createImageBitmap === "function"
    && typeof OffscreenCanvas === "function" && typeof CompressionStream === "function";
}

function encoderWorker() {
  if (encoder.worker) return encoder.worker;
  /* The script URL is revoked once the worker has answered or failed (it has loaded by then). */
  const url = URL.createObjectURL(new Blob([ENCODER_SRC], { type: "text/javascript" }));
  let revoke = () => {
    URL.revokeObjectURL(url);
    revoke = () => {};
  };
  let worker;
  try {
    worker = new Worker(url);
  } catch {
    revoke();
    encoder.broken = true;
    return null;
  }
  worker.onmessage = ({ data }) => {
    revoke();
    const resolve = encoder.jobs.get(data.id);
    encoder.jobs.delete(data.id);
    resolve?.(data);
    if (!encoder.jobs.size) encoder.idleTimer = setTimeout(stopEncoder, ENCODER_IDLE_MS);
  };
  /* The worker could not start or run (blocked by a content policy, no OffscreenCanvas 2D):
   * pending and later jobs fall back to the main thread. */
  worker.onerror = event => {
    event.preventDefault?.();
    revoke();
    encoder.broken = true;
    stopEncoder();
  };
  encoder.worker = worker;
  return worker;
}

/* Terminate the worker; jobs still pending resolve null and fall back to the main thread. */
function stopEncoder() {
  clearTimeout(encoder.idleTimer);
  encoder.worker?.terminate();
  encoder.worker = null;
  for (const resolve of encoder.jobs.values()) resolve(null);
  encoder.jobs.clear();
}

/* Main-thread fallback (blocks on the GPU readback, like the pre-worker code did). */
function encodeHere(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error("PNG encode failed"))), "image/png");
  });
}

function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/* ---------------------------------------------------------------------------
 * Hover remapper. Many stylesheets (systems, modules, the browser's own UA sheet)
 * set bare keywords like `cursor: pointer` that beat the inherited --cursor-*
 * variables. On hover we remap such elements to the matching variable and restore
 * their inline style on pointerout. `auto` gets remapped to the default cursor only
 * for non-selectable elements, so text keeps its I-beam. */

const KEYWORD_VARS = { default: "default", pointer: "pointer", grab: "grab", grabbing: "grab-down" };
const inlineBackup = new WeakMap();

function onPointerOver(event) {
  const el = event.composedPath()[0] ?? event.target;
  if (!(el instanceof HTMLElement) || el === canvas?.app?.view) return;
  const style = getComputedStyle(el);
  let keyword = style.cursor;
  if (keyword === "auto" && style.userSelect === "none") keyword = "default";
  const varName = KEYWORD_VARS[keyword];
  if (!varName) return;
  /* "grabbing" maps to --cursor-grab-down, which applyVars fills from grabDown or grab. */
  if (!(keyword === "grabbing" ? built.grabDown ?? built.grab : built[keyword])) return;
  if (!inlineBackup.has(el)) inlineBackup.set(el, el.style.cursor);
  el.style.cursor = `var(--cursor-${varName})`;
}

function onPointerOut(event) {
  const el = event.composedPath()[0] ?? event.target;
  if (!(el instanceof HTMLElement) || !inlineBackup.has(el)) return;
  el.style.cursor = inlineBackup.get(el);
  inlineBackup.delete(el);
}

/* --- grab affordance over Dice So Nice dice -------------------------------
 * The stamp is an attribute + a stylesheet rule with !important (see module.css):
 * inline writes lose to it, so PIXI re-setting the board's inline cursor during
 * the press cannot undo the stamp. No property patching involved. */
function onDieAffordance(event) {
  /* The stamp shows --cursor-grab-down, which exists when either grabDown or grab is built. */
  if (!(built.grabDown ?? built.grab)) return;
  if (event.type === "pointerdown") {
    if (!game.dice3d?.box?.inputHandler?.hoveredDie) return;
    const el = event.composedPath()[0];
    if (!(el instanceof HTMLElement) || el === document.documentElement) return;
    el.setAttribute("data-ccas-grab", "");
  } else {
    for (const el of document.querySelectorAll("[data-ccas-grab]")) el.removeAttribute("data-ccas-grab");
  }
}

/* ---------------------------------------------------------------------------
 * Diagnostics: press Ctrl+Alt+D (or run ccasDebug() in the console) to toggle a
 * badge that follows the mouse and reports which cursor the hovered element
 * resolves to. (A chat command won't do: the v13+ parser rejects unknown
 * /commands before any hook can intercept them.) While it is on, Ctrl+Alt+H copies
 * the full cursor history to the clipboard. */

let debugEl = null;

Hooks.once("init", () => {
  game.keybindings.register(MODULE_ID, "debug", {
    name: "CCAS.Keybind.Debug.Name",
    hint: "CCAS.Keybind.Debug.Hint",
    editable: [{ key: "KeyD", modifiers: ["Control", "Alt"] }],
    onDown: () => {
      toggleCursorDebug();
      return true;
    }
  });
  game.keybindings.register(MODULE_ID, "copyHistory", {
    name: "CCAS.Keybind.CopyHistory.Name",
    hint: "CCAS.Keybind.CopyHistory.Hint",
    editable: [{ key: "KeyH", modifiers: ["Control", "Alt"] }],
    onDown: () => {
      if (!debugEl) return false;
      copyDebugHistory();
      return true;
    }
  });
});

window.ccasDebug = () => toggleCursorDebug();

function toggleCursorDebug() {
  if (debugEl) {
    debugEl.remove();
    debugEl = null;
    document.removeEventListener("pointermove", onDebugMove, true);
    cancelAnimationFrame(debugRaf);
    return;
  }
  debugEl = document.createElement("div");
  Object.assign(debugEl.style, {
    position: "fixed", zIndex: 99999, pointerEvents: "none", padding: "2px 6px",
    font: "12px monospace", color: "#fff", borderRadius: "4px", whiteSpace: "nowrap"
  });
  document.body.append(debugEl);
  debugFull.length = 0;
  debugHistory.length = 0;
  debugLast = null;
  document.addEventListener("pointermove", onDebugMove, true);
  debugRaf = requestAnimationFrame(debugSample);
  const v = game.modules.get(MODULE_ID)?.version;
  ui.notifications.info(`${MODULE_ID} v${v} | debug on (dpr ${window.devicePixelRatio})`);
}

const debugHistory = [];
const debugFull = [];
let debugLast = null;
let debugPos = { x: 0, y: 0 };
let debugRaf = 0;
let debugCaptured = false;

/* True only while something actually holds pointer capture on <html> (the DSN case). */
/* Capture events bubble (a window header or resize handle captures too): only <html> itself counts. */
document.documentElement.addEventListener("gotpointercapture", e => { if (e.target === document.documentElement) debugCaptured = true; });
document.documentElement.addEventListener("lostpointercapture", e => { if (e.target === document.documentElement) debugCaptured = false; });

/* Sample every frame via elementFromPoint: catches cursor changes caused by hit-test
 * churn (pointer-events toggles, elements appearing under a stationary pointer) that
 * pointermove-driven sampling misses. */
function debugSample() {
  if (!debugEl) return;
  const root = document.documentElement;
  let el = document.elementFromPoint(debugPos.x, debugPos.y);
  let effective;
  if (debugCaptured) {
    effective = `CAPTURE ${root.style.cursor || getComputedStyle(root).cursor}`;
    el = root;
  } else if (el) {
    effective = getComputedStyle(el).cursor;
  }
  if (el && effective) recordDebug(effective, el);
  debugRaf = requestAnimationFrame(debugSample);
}

function recordDebug(effective, el) {
  const ours = effective.includes(`url("data:`) || effective.startsWith("CAPTURE var(");
  const short = effective.startsWith("CAPTURE") ? "CHWYT" :
    ours ? `MODUŁ(${effective.split(", ").pop()})` : effective.slice(0, 25);
  const elTag = el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") +
    (el.classList?.length ? `.${el.classList[0]}` : "");
  const entry = `${short} @ ${elTag}`;
  if (entry === debugLast) return;
  debugLast = entry;
  debugHistory.push(`${Math.round(performance.now()) % 100000}ms ${short}`);
  if (debugHistory.length > 8) debugHistory.shift();
  debugFull.push(`${Math.round(performance.now())}ms ${short} @ ${elTag} [raw: ${effective.replace(/url\("data:[^"]+"\)\s*/g, "IMG ").slice(0, 60)}]`);
  console.debug(`${MODULE_ID} | cursor -> ${short} @ ${elTag}`);
  updateDebugBadge(short, elTag, ours);
}

function updateDebugBadge(short, elTag, ours) {
  if (!debugEl) return;
  /* textContent, not innerHTML: element ids/classes come from page content. */
  const line = document.createElement("span");
  line.style.opacity = ".75";
  line.textContent = debugHistory.join(" · ");
  debugEl.replaceChildren(`${elTag} → ${short}`, document.createElement("br"), line);
  debugEl.style.background = ours ? "#075c2ccc" : "#8a1f1fcc";
}

/* With the badge active, Ctrl+Alt+H (the rebindable "copyHistory" keybinding) copies the
 * full cursor history to the clipboard (and logs it), so it can be pasted instead of
 * retyped. It used to be a raw bare "c" listener, which also fired core's characterSheet. */
function copyDebugHistory() {
  const text = debugFull.join("\n") || "(pusta historia)";
  console.log(`${MODULE_ID} | cursor history:\n${text}`);
  /* game.clipboard falls back to execCommand("copy") where navigator.clipboard is missing
   * (plain-http LAN hosts are not a secure context), so the copy no longer fails silently. */
  const copy = game.clipboard?.copyPlainText
    ? game.clipboard.copyPlainText(text)
    : navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"));
  copy
    .then(() => ui.notifications.info(`${MODULE_ID} | historia kursora skopiowana do schowka (${debugFull.length} wpisów)`))
    .catch(() => ui.notifications.warn(`${MODULE_ID} | nie udało się skopiować — historia jest w konsoli`));
}

function onDebugMove(event) {
  if (!debugEl) return;
  debugPos = { x: event.clientX, y: event.clientY };
  debugEl.style.left = `${event.clientX + 18}px`;
  debugEl.style.top = `${event.clientY + 18}px`;
}

/* ---------------------------------------------------------------------------
 * Hotspot editor */

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

function closeEditorForPackSwitch() {
  const editor = foundry.applications.instances.get("ccas-hotspot-editor");
  if (!editor?.rendered) return;
  editor.close();
  ui.notifications.info(game.i18n.localize("CCAS.Editor.PackChanged"));
}

/* Stored per-cursor object with the editor's entries for `keys` written over it (P5). */
function mergeEdited(stored, working, keys) {
  const out = { ...(stored ?? {}) };
  for (const key of keys) if (working?.[key]) out[key] = { ...working[key] };
  return out;
}

/* Visual hotspot editor: click anywhere on a cursor image to place its active point. */
class HotspotEditor extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "ccas-hotspot-editor",
    tag: "div",
    classes: ["ccas-hotspot-editor"],
    window: {
      title: "CCAS.Editor.Title",
      icon: "fa-solid fa-crosshairs",
      contentClasses: ["standard-form"]
    },
    position: { width: 920, height: "auto" },
    actions: {
      reset: HotspotEditor.#onReset,
      save: HotspotEditor.#onSave,
      transform: HotspotEditor.#onTransform
    }
  };

  static PARTS = {
    main: { template: `modules/${MODULE_ID}/templates/hotspot-editor.hbs` }
  };

  /* Working copies; persisted only on Save. */
  #hotspots;
  #transforms;
  #pack; // pack the working copies were made for
  #touched = new Set(); // cursors this editor changed: Save writes only these (P5, see mergeEdited)
  #stageToken = {};
  #previewToken = {};

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    this.#pack ??= getSetting("pack");
    this.#hotspots ??= Object.fromEntries(CURSORS.map(c => [c.key, getHotspot(c.key)]));
    this.#transforms ??= Object.fromEntries(CURSORS.map(c => [c.key, getTransform(c.key)]));
    context.cursors = CURSORS.map(c => {
      const path = resolveCursorPath(c.key);
      const frac = this.#hotspots[c.key];
      return {
        key: c.key,
        label: game.i18n.localize(`CCAS.Cursor.${c.key}`),
        src: path ? routeOf(path) : null,
        left: frac.x * 100,
        top: frac.y * 100,
        coords: this.#coordsText(frac),
        rot: this.#transforms[c.key].rot,
        angle: this.#angleText(this.#transforms[c.key])
      };
    });
    return context;
  }

  _onRender(context, options) {
    super._onRender(context, options);
    for (const stage of this.element.querySelectorAll(".ccas-stage")) {
      stage.addEventListener("pointerdown", event => this.#onPick(event, stage));
    }
    for (const panel of this.element.querySelectorAll(".ccas-panel")) {
      /* The image is letterboxed inside the square stage (small or non-square art, rotated
       * bounding boxes), so the marker must be re-placed whenever the image (re)loads. */
      const stageImg = panel.querySelector(".ccas-stage img");
      const place = () => {
        const frac = this.#hotspots[panel.dataset.key];
        if (frac) this.#placeMarker(panel, frac);
      };
      stageImg?.addEventListener("load", place);
      if (stageImg?.complete) place();
      panel.querySelector(".ccas-rot")?.addEventListener("change", event => {
        const tf = this.#transforms[panel.dataset.key];
        tf.rot = ((Math.round(Number(event.target.value) || 0) % 360) + 360) % 360;
        this.#touched.add(panel.dataset.key);
        this.#updateStage(panel);
        this.#updatePreview(panel);
      });
      this.#updateStage(panel);
      this.#updatePreview(panel);
    }
  }

  /* Re-render the stage image with the working transform applied, so clicks and the
   * hotspot marker always refer to the image exactly as it will be used. */
  async #updateStage(panel) {
    const key = panel.dataset.key;
    const path = resolveCursorPath(key);
    const imgEl = panel.querySelector(".ccas-stage img");
    if (!path || !imgEl) return;
    const tf = this.#transforms[key];
    /* Rapid rotate/flip clicks start overlapping loads; only the newest may paint. */
    const token = (this.#stageToken[key] ?? 0) + 1;
    this.#stageToken[key] = token;
    try {
      const img = await loadImage(routeOf(path));
      if (this.#stageToken[key] !== token) return;
      const src = isIdentity(tf) ? img.src : (await renderCursorImage(img, tf, Infinity)).url;
      if (this.#stageToken[key] !== token) return;
      imgEl.src = src;
      const label = panel.querySelector(".ccas-angle");
      if (label) label.textContent = this.#angleText(tf);
      const input = panel.querySelector(".ccas-rot");
      if (input) input.value = tf.rot;
    } catch (err) {
      console.error(`${MODULE_ID} | Stage preview failed for "${path}"`, err);
    }
  }

  #angleText(tf) {
    return `${tf.flipX ? "↔" : ""}${tf.flipY ? "↕" : ""}` || "—";
  }

  #onPick(event, stage) {
    const img = stage.querySelector("img");
    const rect = img.getBoundingClientRect();
    /* Image not laid out (still loading / failed): a pick would store NaN fractions. */
    if (!rect.width || !rect.height) return;
    const frac = {
      x: Math.clamp((event.clientX - rect.left) / rect.width, 0, 1),
      y: Math.clamp((event.clientY - rect.top) / rect.height, 0, 1)
    };
    const panel = stage.closest(".ccas-panel");
    this.#hotspots[panel.dataset.key] = frac;
    this.#touched.add(panel.dataset.key);
    this.#refreshPanel(panel, frac);
  }

  #refreshPanel(panel, frac) {
    this.#placeMarker(panel, frac);
    panel.querySelector(".ccas-coords").textContent = this.#coordsText(frac);
    this.#updatePreview(panel);
  }

  /* Picks are measured on the image's own box, which is centred (and possibly smaller
   * than / not as wide as) the square stage, so place the marker on that box too. The
   * stage is the marker's containing block and the image's offsetParent. */
  #placeMarker(panel, frac) {
    const marker = panel.querySelector(".ccas-marker");
    const img = panel.querySelector(".ccas-stage img");
    if (!marker) return;
    if (img?.offsetWidth && img.offsetHeight) {
      marker.style.left = `${img.offsetLeft + frac.x * img.offsetWidth}px`;
      marker.style.top = `${img.offsetTop + frac.y * img.offsetHeight}px`;
    } else {
      marker.style.left = `${frac.x * 100}%`;
      marker.style.top = `${frac.y * 100}%`;
    }
  }

  #coordsText(frac) {
    return `x: ${Math.round(frac.x * 100)}%  y: ${Math.round(frac.y * 100)}%`;
  }

  /* Apply the real downscaled cursor to the test strip so the hotspot can be felt live. */
  async #updatePreview(panel) {
    const key = panel.dataset.key;
    const path = resolveCursorPath(key);
    const preview = panel.querySelector(".ccas-preview");
    if (!path || !preview) return;
    try {
      /* Same clamp as the live cursors, so the preview matches what players will see. */
      const token = (this.#previewToken[key] ?? 0) + 1;
      this.#previewToken[key] = token;
      const value = await buildCursorValue(key, path, effectiveMaxSize(), this.#hotspots[key], this.#transforms[key]);
      if (this.#previewToken[key] !== token) return;
      preview.style.cursor = value.up;
    } catch (err) {
      console.error(`${MODULE_ID} | Preview failed for "${path}"`, err);
    }
  }

  static #onTransform(event, target) {
    const panel = target.closest(".ccas-panel");
    const key = panel.dataset.key;
    const tf = this.#transforms[key];
    this.#touched.add(key);
    const op = target.dataset.op;
    if (op === "flipx") tf.flipX = !tf.flipX;
    else if (op === "flipy") tf.flipY = !tf.flipY;
    else tf.rot = ((tf.rot + Number(op)) % 360 + 360) % 360;
    this.#updateStage(panel);
    this.#updatePreview(panel);
  }

  static #onReset(event, target) {
    const panel = target.closest(".ccas-panel");
    const key = panel.dataset.key;
    this.#hotspots[key] = { ...CURSORS.find(c => c.key === key).frac };
    this.#transforms[key] = { ...IDENTITY_TF };
    this.#touched.add(key);
    this.#refreshPanel(panel, this.#hotspots[key]);
    this.#updateStage(panel);
  }

  static async #onSave() {
    const pack = getSetting("pack"); // a switch to a bundled pack reset hotspots/transforms: never write the old copies over it
    if (pack !== this.#pack && PACKS.includes(pack)) {
      ui.notifications.info(game.i18n.localize("CCAS.Editor.PackChanged"));
      return this.close();
    }
    /* Only the cursors edited here, onto the stored values read now: the working copies of the
     * untouched cursors date from when the editor opened and would undo a newer save (another GM,
     * or this GM's editor in a second tab). */
    const keys = [...this.#touched];
    if (keys.length) {
      await game.settings.set(MODULE_ID, "hotspots", mergeEdited(getSetting("hotspots"), this.#hotspots, keys));
      await game.settings.set(MODULE_ID, "transforms", mergeEdited(getSetting("transforms"), this.#transforms, keys));
    }
    this.close();
  }
}

/* For dev/encoder.test.mjs only (Foundry ignores a module's exports). */
export { drawCursorCanvas, renderCursorImage, encoder, stopEncoder, ENCODER_IDLE_MS, mergeEdited, HotspotEditor };
