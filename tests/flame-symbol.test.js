import assert from "node:assert/strict";
import { MODULE_ID } from "../scripts/lib/identifier.js";
import { consumeAuriandriaSpellPoints } from "../scripts/auriandria/spellpoints.js";
import { applySymbols, registerBlackHundredMask, syncMask } from "../scripts/items/black-hundred-mask/index.js";
import { selectionContent } from "../scripts/items/black-hundred-mask/dialog.js";
import { FLAME_BURN, FLAME_SPELLS, FLAME_STRIKE, flameDie, flameGrant, flameLimit } from "../scripts/items/black-hundred-mask/flame-data.js";
import { flameAuraTargets, flameTurnStart } from "../scripts/items/black-hundred-mask/flame-combat.js";
import { FLAME_ATTACKS } from "../scripts/items/black-hundred-mask/flame-grants.js";

const callbacks = new Map(), references = new Map(), messages = [], warnings = [];
let promptChoice, attackResult, promptCount = 0, index = 0;
class Collection extends Map {
  [Symbol.iterator]() { return this.values(); }
  find(test) { return [...this].find(test); }
}
function assign(object, path, value) {
  const keys = path.split(".");
  const parent = keys.slice(0, -1).reduce((target, key) => (target[key] ??= {}), object);
  const last = keys.at(-1);
  if (last.startsWith("-=")) delete parent[last.slice(2)];
  else parent[last] = value;
}
class Document {
  constructor(data) { Object.assign(this, data); this.id = data._id ?? `doc${++index}`; }
  getFlag(scope, key) { return this.flags?.[scope]?.[key]; }
  async setFlag(scope, key, value) { return this.update({ [`flags.${scope}.${key}`]: value }); }
  async update(changes) { for (const [path, value] of Object.entries(changes)) assign(this, path, value); return this; }
}
class Actor extends Document {
  constructor(level) {
    super({ isOwner: true, documentName: "Actor", type: "character", name: `Персонаж ${index}` });
    this.uuid = `Actor.${this.id}`;
    this.items = new Collection();
    this.effects = new Collection();
    this.saves = []; this.damage = []; this.saveTotal = 1;
    this.cls = { system: { levels: level } };
    this.itemTypes = { class: [this.cls] };
    this.system = { attributes: { ac: { value: 12 }, hp: { value: 100 }, prof: 4 }, abilities: { str: { mod: 5 }, dex: { mod: 2 }, int: { dc: 16 } }, spells: {} };
    references.set(this.uuid, this);
  }
  testUserPermission(user) { return user.id === "gm" || user.id === "owner"; }
  async rollSavingThrow(config) { this.saves.push(config); return [{ total: this.saveTotal }]; }
  async applyDamage(parts) { this.damage.push(parts.map(({ value, type }) => ({ value, type }))); }
  async createEmbeddedDocuments(type, entries) {
    const docs = entries.map((entry) => new Document(entry));
    const collection = type === "Item" ? this.items : this.effects;
    for (const doc of docs) {
      doc.actor = this;
      if (flameGrant(doc) === FLAME_STRIKE) {
        doc.system.activities = new Collection(Object.entries(doc.system.activities).map(([id, activity]) => [id, {
          ...activity, id, item: doc, actor: this,
          async rollAttack() { return attackResult ? [attackResult] : null; },
          async rollDamage(config) {
            return [{ total: 9, options: { type: "fire" } }, ...((config.rolls ?? []).map(({ parts, options }) => ({ total: Number(parts[0]), options })))];
          }
        }]));
      }
      collection.set(doc.id, doc);
    }
    return docs;
  }
  async deleteEmbeddedDocuments(type, ids) {
    for (const id of ids) (type === "Item" ? this.items : this.effects).delete(id);
  }
}

const gm = { id: "gm", isGM: true, targets: new Set() }, player = { id: "owner", targets: new Set() };
const users = new Collection([[gm.id, gm], [player.id, player]]);
users.activeGM = gm;
globalThis.game = { user: gm, users, modules: new Map([["dnd5e-spellpoints", { active: true }]]), settings: { get: () => ({}) }, combats: [] };
globalThis.CONST = { ACTIVE_EFFECT_MODES: { ADD: 2 }, CHAT_MESSAGE_STYLES: { ROLL: 5 } };
globalThis.CONFIG = { DND5E: { damageTypes: { fire: {}, force: {} } }, Dice: { DamageRoll: class {
  constructor(formula) { this.total = formula === "2d10" ? 13 : 7; }
  async evaluate() { return this; }
  async toMessage(data) { messages.push(data); }
} } };
globalThis.Hooks = { on(name, callback) { callbacks.set(name, [...(callbacks.get(name) ?? []), callback]); } };
function fireHook(name, ...args) {
  for (const callback of callbacks.get(name) ?? []) if (callback(...args) === false) return false;
}
globalThis.ui = { notifications: { error: (warning) => warnings.push(warning), warn: (warning) => warnings.push(warning) } };
globalThis.foundry = { utils: { escapeHTML: (value) => String(value) }, applications: { api: { DialogV2: {
  async prompt() { promptCount++; return promptChoice; }
} } } };
globalThis.ActiveEffect = { implementation: { async fromStatusEffect(id) { return { toObject: () => ({ statuses: [id] }) }; } } };
globalThis.fromUuid = async (id) => references.get(id);
globalThis.ChatMessage = {
  getSpeaker: ({ actor }) => ({ actor: actor.id }),
  async create(data) {
    const message = new Document(data);
    messages.push(message);
    fireHook("createChatMessage", message, {}, game.user.id);
    return message;
  }
};
for (const spell of FLAME_SPELLS) references.set(`Compendium.dnd5e.spells24.Item.${spell.id}`, {
  type: "spell", toObject: () => ({ type: "spell", system: { identifier: spell.key, activities: {}, level: spell.level === 3 ? 1 : 2 } })
});

registerBlackHundredMask();
const owner = new Actor(2);
const [mask, points, ownFireball] = await owner.createEmbeddedDocuments("Item", [
  { type: "equipment", system: { identifier: "black-hundred-mask", equipped: true } },
  { type: "feat", system: { identifier: "spell-points", uses: { spent: 0, max: 100 } } },
  { type: "spell", system: { identifier: "fireball" } }
]);
assert.match(selectionContent(owner, mask), /data-symbol="flame" data-locked disabled/);
await assert.rejects(applySymbols(mask, ["flame"]), /доступного количества/);
owner.cls.system.levels = 3;
await applySymbols(mask, ["flame"]);
assert.deepEqual([...owner.items].map(flameGrant).filter(Boolean).sort(), ["fire-bolt", "flame-blade", "searing-smite", "strike"]);
const weapon = owner.items.find((item) => flameGrant(item) === FLAME_STRIKE);
assert.deepEqual([...weapon.system.activities].map(({ attack }) => attack.ability), ["str", "dex", "str", "dex"]);
for (const id of Object.keys(FLAME_ATTACKS)) assert.equal(id.length, 16);
assert.equal(weapon.system.damage.base.denomination, 6);
owner.cls.system.levels = 6;
await syncMask(owner);
assert.equal([...owner.items].filter((item) => flameGrant(item)).length, 6);
assert.equal(owner.items.find((item) => flameGrant(item) === "fireball").system.ability, "int");
for (const level of [10, 14, 18]) {
  owner.cls.system.levels = level;
  await syncMask(owner);
  assert.equal(weapon.system.damage.base.denomination, flameDie(level));
}

const spell = owner.items.find((item) => flameGrant(item) === "fireball");
const activity = { actor: owner, item: spell, isSpell: true, consumption: { spellSlot: true } };
const usage = { consume: { spellSlot: true } }, updates = {};
fireHook("dnd5e.preUseActivity", activity, usage);
assert.deepEqual(usage.consume, { spellSlot: false, spellPoints: true });
consumeAuriandriaSpellPoints(activity, usage, { data: { flags: { dnd5e: { use: { spellLevel: 3 } } } } }, updates);
assert.deepEqual(updates.item, [{ _id: points.id, "system.uses.spent": 5 }]);
assert.equal(consumeAuriandriaSpellPoints(activity, { consume: {} }, {}, {}), false);

const target = new Actor(1), ally = new Actor(1), far = new Actor(1);
const scene = { grid: { size: 100, units: "ft", measurePath: ([a, b]) => ({ distance: Math.hypot(a.x - b.x, a.y - b.y) / 20 }) }, tokens: [] };
function addToken(actor, x) {
  const token = { id: `token${++index}`, uuid: `Scene.test.Token.token${index}`, actor, parent: scene, width: 1, height: 1, x, y: 0 };
  references.set(token.uuid, token);
  scene.tokens.push(token);
  return token;
}
const sourceToken = addToken(owner, 0), targetToken = addToken(target, 100);
const allyToken = addToken(ally, 200);
addToken(target, 200); addToken(far, 250);
assert.deepEqual(flameAuraTargets(sourceToken), [target, ally]);
gm.targets.add({ document: targetToken });
const combatants = new Collection([["owner", { actor: owner, token: sourceToken }], ["target", { actor: target, token: targetToken }], ["ally", { actor: ally, token: allyToken }]]);
const combat = { id: "combat", started: true, combatants, combatant: combatants.get("owner"), round: 1, turn: 0 };
game.combats = [combat]; game.combat = combat;
const flush = () => new Promise(resolve => setImmediate(resolve));
const main = weapon.system.activities.get("apfceFlameStr001"), bonus = weapon.system.activities.get("apfceFlameDexB01");
const use = async (attack) => { assert.equal(fireHook("dnd5e.preUseActivity", attack, {}), false); await flush(); };

await use(bonus);
assert.match(warnings.at(-1), /после безоружной атаки/);
attackResult = { total: 9 };
await use(main);
assert.equal(promptCount, 0);
assert.equal(points.system.uses.spent, 0);
attackResult = { total: 22 };
await use(bonus);
assert.equal(promptCount, 1);
assert.equal(points.system.uses.spent, 0);
await use(bonus);
assert.equal(promptCount, 1);

promptChoice = { cost: flameLimit(18), type: "force" };
await use(main);
assert.equal(points.system.uses.spent, 36);
assert.deepEqual(target.damage, [[{ value: 9, type: "fire" }, { value: 18, type: "force" }]]);
assert.deepEqual(target.saves, [{ ability: "dex", target: 16 }]);
const burning = [...target.effects].find((effect) => effect.getFlag(MODULE_ID, FLAME_BURN));
assert.equal(burning.getFlag(MODULE_ID, FLAME_BURN).die, 10);
assert.deepEqual(burning.statuses, ["burning"]);
const hitMessage = messages.find(message => message.getFlag?.(MODULE_ID, "blackHundredFlameHit"));
fireHook("createChatMessage", hitMessage, {}, gm.id);
await flush();
assert.equal(points.system.uses.spent, 36);
assert.equal(target.damage.length, 1);

const situation = (combatantId, round, turn) => ({ combatantId, round, turn });
const firstTurn = situation("owner", 1, 0), secondTurn = situation("target", 1, 1), nextRound = situation("owner", 2, 0);
await flameTurnStart(combat, firstTurn, secondTurn);
await flameTurnStart(combat, firstTurn, secondTurn);
assert.deepEqual(target.damage[1], [{ value: 7, type: "fire" }]);
assert.equal(target.damage.length, 2);
ally.saveTotal = 16;
await flameTurnStart(combat, secondTurn, nextRound);
await flameTurnStart(combat, secondTurn, nextRound);
assert.deepEqual(target.damage[2], [{ value: 13, type: "fire" }]);
assert.deepEqual(ally.damage, [[{ value: 6, type: "fire" }]]);
assert.equal(far.damage.length, 0);

owner.cls.system.levels = 14;
await syncMask(owner);
await target.deleteEmbeddedDocuments("ActiveEffect", [burning.id]);
player.targets.add({ document: targetToken });
promptChoice = { cost: 28, type: "fire" };
game.user = player;
await use(main);
assert.equal(points.system.uses.spent, 36);
const playerHit = messages.at(-1);
game.user = gm;
fireHook("createChatMessage", playerHit, {}, player.id);
await flush();
assert.equal(points.system.uses.spent, 64);
assert.deepEqual(target.damage.at(-1), [{ value: 23, type: "fire" }]);
assert.equal([...target.effects].find((effect) => effect.getFlag(MODULE_ID, FLAME_BURN)).getFlag(MODULE_ID, FLAME_BURN).die, 8);

await flameTurnStart(combat, secondTurn, situation("owner", 3, 0));
assert.equal(ally.damage.length, 1);

mask.system.equipped = false;
await syncMask(owner);
assert.equal([...owner.items].some(flameGrant), false);
assert.equal(owner.items.get(ownFireball.id), ownFireball);
assert.equal(target.effects.size, 1);
console.log("Flame symbol checks passed");
