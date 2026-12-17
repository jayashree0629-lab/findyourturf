"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { startupSeedsEnabled } = require("../utils/startupSeeds");

test("turf and add-on seeds run only when STARTUP_SEEDS=on", () => {
  assert.equal(startupSeedsEnabled({}), false);
  assert.equal(startupSeedsEnabled({ STARTUP_SEEDS: "" }), false);
  assert.equal(startupSeedsEnabled({ STARTUP_SEEDS: "off" }), false);
  assert.equal(startupSeedsEnabled({ STARTUP_SEEDS: "true" }), false);
  assert.equal(startupSeedsEnabled({ STARTUP_SEEDS: "on" }), true);
  assert.equal(startupSeedsEnabled({ STARTUP_SEEDS: " ON " }), true);
});

test("server.js calls the turf and add-on seeds only behind the switch", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /startupSeedsEnabled\(\)/);
  const lines = src.split(/\r?\n/);
  const at = (needle) => lines.findIndex((l) => l.includes(needle));
  const guard = at("startupSeedsEnabled()");
  const turfs = at("await seedTurfs()");
  const addons = at("await seedAddons()");
  assert.ok(guard > -1 && turfs > guard && addons > turfs, "seeds must come after the switch check");
  assert.ok(turfs - guard <= 3 && addons - guard <= 4, "seed calls must sit directly inside the switch");
});
