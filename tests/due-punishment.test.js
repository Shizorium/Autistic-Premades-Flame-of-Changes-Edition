import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerDuePunishment } from "../scripts/features/due-punishment.js";
import { DUE_PUNISHMENT_ACTIVITY_ID, DUE_PUNISHMENT_ID, DUE_PUNISHMENT_ITEM_ID, MODULE_ID, PACK_ENTRIES } from "../scripts/lib/identifier.js";

const feature = JSON.parse(await readFile(new URL("../pack-src/features/due-punishment.json", import.meta.url), "utf8"));
const packEntry = PACK_ENTRIES.find((entry) => entry.itemId === feature._id);
assert.equal(feature._id, DUE_PUNISHMENT_ITEM_ID);
assert.equal(feature.system.identifier, DUE_PUNISHMENT_ID);
assert.equal(packEntry?.folderName, "Arbiter of Light");
assert.equal(feature.system.uses.max, "1");
assert.equal(feature.system.uses.spent, 0);
assert.deepEqual(feature.system.uses.recovery, []);
assert.equal(feature.system.activities[DUE_PUNISHMENT_ACTIVITY_ID].type, "utility");

class Collection extends Map {
  [Symbol.iterator]() { return this.values(); }
  filter(predicate) { return [...this].filter(predicate); }
}

const gm = { id: "gm", isGM: true };
const player = { id: "player" };
const stranger = { id: "stranger" };
const users = new Collection([gm, player, stranger].map((user) => [user.id, user]));
users.activeGM = gm;
globalThis.game = { users, user: gm };

const hooks = new Map();
const warnings = [];
const messages = [];
const rolls = [];
const skills = [];
const prompts = [];
const choices = [];
const targets = new Map();
globalThis.Hooks = { on: (hook, listener) => hooks.set(hook, listener) };
globalThis.ui = { notifications: { warn: (warning) => warnings.push(warning) } };
globalThis.ChatMessage = { getSpeaker: ({ actor }) => actor.uuid, create: (message) => messages.push(message) };
globalThis.fromUuid = async (uuid) => targets.get(uuid);
globalThis.foundry = {
  utils: {
    getProperty: (value, path) => path.split(".").reduce((object, key) => object?.[key], value),
    escapeHTML: (value) => String(value).replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
    randomID: () => "mock-id"
  },
  applications: { api: { DialogV2: { async prompt(config) {
    prompts.push(config);
    const choice = choices.shift();
    return typeof choice === "function" ? choice() : choice;
  } } } }
};
globalThis.CONFIG = { Dice: { DamageRoll: class {
  constructor(formula, _data, { type }) { Object.assign(this, { formula, type, total: 11 }); }
  async evaluate() { rolls.push(this); return this; }
  async toMessage(message) { messages.push(message); }
} } };

const barbarian = { system: { identifier: "barbarian", levels: 6 }, scaleValues: { "rage-damage": { value: 2 } } };
const actor = {
  uuid: "Actor.barbarian",
  items: new Collection(),
  itemTypes: { class: [barbarian] },
  effects: [{ name: "Rage", disabled: false }],
  system: { details: { level: 20 } },
  getFlag: () => [...targets.keys(), "Actor.first", "Actor.deleted"],
  testUserPermission: (user) => user.id === player.id || user.isGM,
  async updateEmbeddedDocuments(type, updates) {
    assert.equal(type, "Item");
    for (const update of updates) this.items.get(update._id).system.uses.spent = update["system.uses.spent"];
  },
  async rollSkill(config, dialog, message) { skills.push({ config, dialog, message }); }
};
let request;
const item = {
  id: feature._id, actor, isOwner: true, system: { ...feature.system, uses: { ...feature.system.uses } },
  getFlag: () => request,
  async setFlag(_scope, _flag, value) { request = value; }
};
actor.items.set(item.id, item);

function addTarget(id, { source = actor.uuid, disabled = false, suppressed = false, grappled = true } = {}) {
  const uuid = `Actor.${id}`;
  const flags = { chainGrapple: true, grappler: source };
  const target = {
    uuid, name: `<${id}>`, isOwner: true, damages: [],
    effects: [{ disabled, isSuppressed: suppressed, getFlag: (_scope, key) => flags[key], statuses: new Set(grappled ? ["grappled"] : []) }],
    async applyDamage(damage) { this.damages.push({ ...damage[0], user: game.user.id }); }
  };
  targets.set(uuid, target);
  return target;
}

const first = addTarget("first");
const second = addTarget("second");
const excluded = [addTarget("other", { source: "Actor.other" }), addTarget("disabled", { disabled: true }),
  addTarget("suppressed", { suppressed: true }), addTarget("freed", { grappled: false })];

registerDuePunishment();
const flush = () => new Promise((resolve) => setImmediate(resolve));
const use = async (...answers) => {
  choices.push(...answers);
  // Match dnd5e's temporary clone, even if its counter does not match the live embedded item.
  assert.equal(hooks.get("dnd5e.preUseActivity")({ id: DUE_PUNISHMENT_ACTIVITY_ID, item: featureClone() }), false);
  await flush();
};
function featureClone() { return { ...item, system: { ...item.system, uses: { spent: 0 } } }; }

const combat = { started: true, combatants: new Collection([["barbarian", { actor }], ["other", { actor: {} }]]) };
const turn = (combatantId, round, index) => ({ combatantId, round, turn: index });
const ownTurn = turn("barbarian", 1, 0);
const otherTurn = turn("other", 1, 1);
const nextOwnTurn = turn("barbarian", 2, 0);
function advance(prior, current) { hooks.get("combatTurnChange")(combat, prior, current); }

barbarian.system.levels = 5;
await use();
assert.match(warnings.at(-1), /6-го уровня класса/);
assert.equal(prompts.length, 0);
barbarian.system.levels = 6;
await use(null);
await use("piercing", null);
assert.equal(item.system.uses.spent, 0);
assert.equal(rolls.length, 0);

const available = [first, second];
await use(() => {
  for (const target of available) target.effects[0].disabled = true;
  return "acid";
});
assert.equal(item.system.uses.spent, 0);
assert.equal(rolls.length, 0);
for (const target of available) target.effects[0].disabled = false;

await use("piercing", second.uuid);
assert.equal(item.system.uses.spent, 1);
assert.deepEqual(rolls.map(({ formula, type }) => [formula, type]), [["2d6", "piercing"]]);
for (const target of available) assert.deepEqual(target.damages, [{ value: 11, type: "piercing", user: gm.id }]);
assert.equal(excluded.every((target) => target.damages.length === 0), true);
assert.equal(skills.length, 1);
assert.deepEqual(skills[0].config, { skill: "ins", ability: "str" });
assert.match(skills[0].message.data.flavor, /&lt;second>/);

advance(ownTurn, otherTurn);
advance(otherTurn, ownTurn);
await use();
assert.equal(item.system.uses.spent, 1);
assert.equal(rolls.length, 1);
advance(otherTurn, nextOwnTurn);
assert.equal(item.system.uses.spent, 0);

// For foreign-owned targets, the active GM processes the server-authorized update.
game.user = player;
first.isOwner = false;
barbarian.system.levels = 9;
barbarian.scaleValues = {};
await use("acid");
assert.equal(request.type, "acid");
assert.equal(item.system.uses.spent, 0);
game.user = gm;
const diff = { flags: { [MODULE_ID]: { duePunishmentRequest: { id: request.id } } } };
hooks.get("updateItem")(item, diff, {}, stranger.id);
await flush();
assert.equal(item.system.uses.spent, 0);
hooks.get("updateItem")(item, diff, {}, player.id);
hooks.get("updateItem")(item, diff, {}, player.id);
await flush();
assert.equal(item.system.uses.spent, 1);
assert.equal(rolls.length, 2);
assert.equal(rolls[1].formula, "3d6");
assert.deepEqual(first.damages[1], { value: 11, type: "acid", user: gm.id });
assert.equal(skills.length, 1);

combat.started = false;
advance(nextOwnTurn, turn("barbarian", 3, 0));
assert.equal(item.system.uses.spent, 1);
console.log("Due Punishment checks passed");
