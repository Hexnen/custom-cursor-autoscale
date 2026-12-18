// Hotspot editor Save writes only the cursors it edited (bughunt6 CUR-B6-1, pattern P5).
// The editor holds working copies of ALL cursors from when it opened; saving them whole undid a newer
// save of another cursor (a second GM, or the same GM's editor in a second tab).
//   node modules/custom-cursor-autoscale/dev/editor-save.test.mjs
import assert from "node:assert/strict";

const store = new Map();
const noop = () => {};
const el = () => ({ addEventListener: noop, style: { setProperty: noop, removeProperty: noop, getPropertyValue: () => "" } });
globalThis.window = { addEventListener: noop, location: { href: "http://x/game", origin: "http://x" } };
globalThis.document = { documentElement: el(), addEventListener: noop };
globalThis.Hooks = { once: noop, on: noop };
Math.clamp ??= (v, a, b) => Math.min(b, Math.max(a, v));
class ApplicationV2 { async _prepareContext() { return {}; } close() { this.closed = true; } }
globalThis.foundry = {
  applications: { api: { ApplicationV2, HandlebarsApplicationMixin: (C) => C }, instances: new Map() },
  utils: { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b), objectsEqual: () => { throw new Error("deprecated in v14"); }, getRoute: (p) => `/${p}` }
};
globalThis.game = {
  settings: {
    get: (m, k) => structuredClone(store.get(k)),
    set: async (m, k, v) => { store.set(k, structuredClone(v)); return v; }
  },
  i18n: { localize: (k) => k },
  users: { activeGM: null },
  user: { isGM: true }
};
globalThis.ui = { notifications: { info: noop } };

const { HotspotEditor, mergeEdited } = await import("../scripts/module.mjs");

const reset = () => {
  store.clear();
  store.set("pack", "knight-gpt");
  for (const k of ["default", "pointer", "grab", "grabDown"]) store.set(k, `modules/custom-cursor-autoscale/cursors/knight-gpt/${k}.png`);
  store.set("hotspots", { default: { x: 0, y: 0 }, pointer: { x: 0.5, y: 0 }, grab: { x: 0.5, y: 0.5 }, grabDown: { x: 0.5, y: 0.5 } });
  store.set("transforms", {});
};
const panel = (key) => ({ dataset: { key }, querySelector: () => null });
const target = (key, op) => ({ dataset: { op }, closest: () => panel(key) });
const { save, transform } = HotspotEditor.DEFAULT_OPTIONS.actions;

// 1. Editor A opens; meanwhile another tab saves a new pointer hotspot + rotation; A flips "default" and saves.
reset();
const a = new HotspotEditor();
await a._prepareContext({});
store.set("hotspots", { ...store.get("hotspots"), pointer: { x: 0.9, y: 0.8 } });
store.set("transforms", { pointer: { rot: 90, flipX: false, flipY: false } });
transform.call(a, null, target("default", "flipx"));
await save.call(a);
assert.deepEqual(store.get("hotspots").pointer, { x: 0.9, y: 0.8 }, "the other tab's pointer hotspot survives");
assert.deepEqual(store.get("transforms").pointer, { rot: 90, flipX: false, flipY: false }, "the other tab's pointer rotation survives");
assert.equal(store.get("transforms").default.flipX, true, "A's own edit is saved");
assert.ok(a.closed, "editor closes after Save");
console.log("ok   save keeps another tab's newer cursor edits");

// 2. Save with no edit writes nothing.
reset();
const b = new HotspotEditor();
await b._prepareContext({});
store.set("hotspots", { ...store.get("hotspots"), grab: { x: 0.1, y: 0.1 } });
await save.call(b);
assert.deepEqual(store.get("hotspots").grab, { x: 0.1, y: 0.1 });
console.log("ok   save without edits writes nothing");

// 3. mergeEdited is a pure copy.
const stored = { a: { x: 1 } };
const out = mergeEdited(stored, { a: { x: 2 }, b: { x: 3 } }, ["b"]);
assert.deepEqual(out, { a: { x: 1 }, b: { x: 3 } });
assert.deepEqual(stored, { a: { x: 1 } });
console.log("ok   mergeEdited");
console.log("editor-save: all passed");
