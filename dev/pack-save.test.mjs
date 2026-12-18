// Settings sheet: a new pack saved together with another change must keep the new pack's paths.
// SettingsConfig sends every field in turn; the pack onChange rewrites the paths in between, so the
// sheet's stale path fields wrote the old pack back once any later field needed a server round trip.
//   node modules/custom-cursor-autoscale/dev/pack-save.test.mjs
import assert from "node:assert/strict";

const ID = "custom-cursor-autoscale";
const noop = () => {};
const el = () => ({ addEventListener: noop, style: { setProperty: noop, removeProperty: noop, getPropertyValue: () => "" } });
globalThis.window = { addEventListener: noop, location: { href: "http://x/game", origin: "http://x" } };
globalThis.document = { documentElement: el(), addEventListener: noop };
const hooks = new Map();
const add = (name, fn) => hooks.set(name, [...(hooks.get(name) ?? []), fn]);
globalThis.Hooks = { once: add, on: add };
Math.clamp ??= (v, a, b) => Math.min(b, Math.max(a, v));
class Field { constructor(o) { this.o = o; } }
class ApplicationV2 {}
globalThis.foundry = {
  applications: { api: { ApplicationV2, HandlebarsApplicationMixin: (C) => C }, instances: new Map() },
  data: { fields: { StringField: Field, NumberField: Field, FilePathField: Field, ObjectField: Field } },
  utils: { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b), objectsEqual: () => { throw new Error("deprecated in v14"); }, debounce: () => noop, getRoute: (p) => p }
};

// World settings as Foundry writes them: an unchanged value sends nothing; a change is applied (and
// onChange called) only when the server answers, in the order the requests were sent.
const config = new Map();
const store = new Map();
let server = Promise.resolve();
const settings = {
  register: (m, k, c) => { config.set(k, c); store.set(k, c.type.o.initial); },
  registerMenu: noop,
  get: (m, k) => structuredClone(store.get(k)),
  set: async (m, k, v) => {
    if (JSON.stringify(store.get(k)) === JSON.stringify(v)) return;
    const done = server.then(() => new Promise(setImmediate)).then(() => {
      store.set(k, structuredClone(v));
      config.get(k).onChange?.(v);
    });
    server = done;
    await done;
  }
};
globalThis.game = { settings, keybindings: { register: noop }, i18n: { localize: (k) => k }, users: { activeGM: null }, user: { isGM: true } };

await import("../scripts/module.mjs");
for (const fn of hooks.get("init")) fn();

const KEYS = ["pack", "maxSize", "default", "pointer", "grab", "grabDown"]; // registration = submit order
const path = (pack, key) => `modules/${ID}/cursors/${pack}/${key === "grabDown" ? "grab-down" : key}.png`;

function sheet() {
  const inputs = new Map(KEYS.map((key) => {
    const listeners = [];
    return [`${ID}.${key}`, {
      value: settings.get(ID, key),
      addEventListener: (type, fn) => listeners.push(fn),
      change(v) { this.value = v; for (const fn of listeners) fn({ currentTarget: this, target: this }); }
    }];
  }));
  const root = { querySelector: (sel) => inputs.get(sel.match(/\[name="([^"]+)"\]/)[1]) ?? null };
  for (const fn of hooks.get("renderSettingsConfig") ?? []) fn({}, root);
  const input = (key) => inputs.get(`${ID}.${key}`);
  return {
    input,
    // SettingsConfig.#onSubmit
    async submit() {
      for (const key of KEYS) await settings.set(ID, key, input(key).value);
      for (let i = 0; i < 20; i++) await new Promise(setImmediate);
    }
  };
}
const stored = () => Object.fromEntries(["default", "pointer", "grab", "grabDown"].map((k) => [k, store.get(k)]));
const allOf = (pack) => Object.fromEntries(["default", "pointer", "grab", "grabDown"].map((k) => [k, path(pack, k)]));

// 1. Pack and max size in one Save.
let s = sheet();
s.input("pack").change("invincible");
s.input("maxSize").change(48);
await s.submit();
assert.deepEqual(stored(), allOf("invincible"), "the new pack's paths survive");
assert.equal(store.get("maxSize"), 48);
console.log("ok   pack + max size in one save");

// 2. A path typed by hand survives a change of mind back to "custom".
s = sheet();
s.input("pack").change("knight-gpt");
s.input("default").value = "worlds/w/mine.png";
s.input("pack").change("custom");
assert.equal(s.input("default").value, "worlds/w/mine.png", "typed path kept");
assert.equal(s.input("pointer").value, path("invincible", "pointer"), "untouched fields go back");
await s.submit();
assert.equal(store.get("default"), "worlds/w/mine.png");
assert.equal(store.get("pointer"), path("invincible", "pointer"));
console.log("ok   previewed pack paths are undone, typed ones kept");
console.log("pack-save: all passed");
