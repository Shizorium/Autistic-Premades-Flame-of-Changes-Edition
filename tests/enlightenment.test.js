import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { registerEnlightenment } from "../scripts/features/enlightenment.js";
import { ENLIGHTENMENT_ACTIVITY_ID, ENLIGHTENMENT_ID, ENLIGHTENMENT_ITEM_ID, MODULE_ID, PACK_ENTRIES } from "../scripts/lib/identifier.js";

const feature = JSON.parse(await readFile(new URL("../pack-src/features/enlightenment.json", import.meta.url), "utf8"));
const packEntry = PACK_ENTRIES.find((entry) => entry.itemId === ENLIGHTENMENT_ITEM_ID);
assert.equal(feature._id, ENLIGHTENMENT_ITEM_ID);
assert.equal(feature.system.identifier, ENLIGHTENMENT_ID);
assert.equal(packEntry?.folderName, "Arbiter of Light");
assert.equal(feature.system.activities[ENLIGHTENMENT_ACTIVITY_ID].activation.condition, "Free action");
assert.deepEqual(feature.system.activities[ENLIGHTENMENT_ACTIVITY_ID].consumption.targets, []);
assert.equal(feature.system.uses, undefined);

const hooks = new Map();
const dialogs = [];
const warnings = [];
let answer;
globalThis.Hooks = { on: (name, callback) => hooks.set(name, callback) };
globalThis.CONST = { ACTIVE_EFFECT_MODES: { CUSTOM: 0, UPGRADE: 4 } };
globalThis.CONFIG = { DND5E: { skills: {
  ath: { label: "Athletics" }, ins: { label: "Insight" }, ste: { label: "Stealth" }, arc: { label: "Arcana" }
} } };
globalThis.ui = { notifications: { warn: (warning) => warnings.push(warning) } };
globalThis.foundry = {
  utils: { escapeHTML: (value) => String(value).replaceAll("<", "&lt;") },
  applications: { api: { DialogV2: { async prompt(config) {
    dialogs.push(config);
    return typeof answer === "function" ? answer() : answer;
  } } } }
};
globalThis.Roll = class {
  constructor(formula, data) {
    this.formula = formula;
    this.data = data;
    this.isDeterministic = !/\d+d\d+/.test(formula);
  }
  evaluateSync() {
    const expression = this.formula.replace(/@([\w.]+)/g, (_match, path) =>
      path.split(".").reduce((object, key) => object?.[key], this.data) ?? 0);
    assert.match(expression, /^[\d\s+*.,()max-]+$/);
    return { total: runInNewContext(expression, { max: Math.max }) };
  }
};

const baseSkills = {
  ath: { value: 1, ability: "str", bonuses: { check: "" } },
  ins: { value: 0, ability: "wis", bonuses: { check: "1" } },
  ste: { value: 0, ability: "dex", bonuses: { check: "" } },
  arc: { value: 0.5, ability: "int", bonuses: { check: "1d4" } }
};
const unrelated = { id: "other-effect", getFlag: () => undefined };
const actor = {
  uuid: "Actor.barbarian", items: new Map(), itemTypes: { class: [{ system: { identifier: "barbarian", levels: 1 } }] },
  effects: new Map([[unrelated.id, unrelated]]),
  system: {
    skills: structuredClone(baseSkills), attributes: { prof: 2 }, bonuses: { abilities: { skill: "-2" } },
    abilities: { str: { mod: 5 }, wis: { mod: -1 }, dex: { mod: 4 }, int: { mod: 0 } }
  },
  getRollData() { return this.system; },
  async createEmbeddedDocuments(type, [data], options) {
    assert.equal(type, "ActiveEffect");
    assert.equal(options.keepId, true);
    assert.equal(data._id.length, 16);
    assert.equal(this.effects.has(data._id), false);
    const effect = {
      id: data._id, data, get active() { return !this.data.disabled; },
      getFlag(scope, key) { return this.data.flags?.[scope]?.[key]; },
      async update(next) { this.data = { ...this.data, ...next }; prepareSkills(); }
    };
    this.effects.set(effect.id, effect);
    prepareSkills();
  }
};
const item = { id: "feature", uuid: `${actor.uuid}.Item.feature`, actor, isOwner: true, system: feature.system, img: feature.img };
actor.items.set(item.id, item);
const effect = () => [...actor.effects.values()].find((entry) => entry !== unrelated);

function prepareSkills() {
  actor.system.skills = structuredClone(baseSkills);
  if (!effect()?.active) return;
  for (const change of effect().data.changes) {
    const [, , id, field] = change.key.split(".");
    const skill = actor.system.skills[id];
    if (field === "value") {
      skill.value = skill.effectValue = Math.max(skill.value, Number(change.value));
    } else {
      const changes = {};
      hooks.get("applyActiveEffect")(actor, change, skill.bonuses.check, change.value, changes);
      skill.bonuses.check = changes[change.key];
    }
  }
}

function baseModifier(id) {
  const { ability, value, bonuses } = actor.system.skills[id];
  const { attributes, abilities, bonuses: global } = actor.system;
  const formula = [bonuses.check, global.abilities.skill].filter(Boolean).map((part) => `(${part})`).join(" + ");
  const extra = new Roll(formula, actor.system).evaluateSync().total;
  return abilities[ability].mod + value * attributes.prof + extra;
}

registerEnlightenment();
const use = async (choice) => {
  answer = choice;
  assert.equal(hooks.get("dnd5e.preUseActivity")({ id: ENLIGHTENMENT_ACTIVITY_ID, item: { ...item } }), false);
  await new Promise((resolve) => setImmediate(resolve));
};

await use(null);
assert.equal(effect(), undefined);
assert.doesNotMatch(dialogs.at(-1).content, /Athletics/);
assert.match(dialogs.at(-1).content, /Insight/);
assert.match(dialogs.at(-1).content, /Arcana/);

await use("ins");
const firstEffect = effect();
assert.match(firstEffect.data.name, /Insight/);
assert.equal(firstEffect.data.origin, item.uuid);
assert.equal(actor.system.skills.ins.value, 2);
assert.equal(baseSkills.ins.value, 0);
assert.equal(baseModifier("ins"), 5); // -1 ability + 4 proficiency + 1 skill - 2 global + 3 floor

const roll = { data: { abilityId: "str" }, parts: [] };
for (let i = 0; i < 2; i++) hooks.get("dnd5e.postBuildSkillRollConfig")({ subject: actor, skill: "ins" }, roll);
assert.deepEqual(roll.parts, ["@enlightenmentAdjustment"]);
assert.equal(roll.data.enlightenmentAdjustment, -3); // Using Strength already clears the floor.
roll.data.abilityId = "wis";
hooks.get("dnd5e.postBuildSkillRollConfig")({ subject: actor, skill: "ins" }, roll);
assert.equal(roll.data.enlightenmentAdjustment, 0);

actor.system.attributes.prof = 3;
actor.system.abilities.wis.mod = 4;
prepareSkills();
assert.equal(baseModifier("ins"), 9);
await use(null);
assert.equal(effect(), firstEffect);
assert.match(dialogs.at(-1).content, /Текущий навык: Insight/);
assert.doesNotMatch(dialogs.at(-1).content, /<option value="ins">/);

await use(() => {
  baseSkills.ste.value = 1;
  prepareSkills();
  return "ste";
});
assert.match(warnings.at(-1), /больше недоступен/);
assert.match(firstEffect.data.name, /Insight/);
baseSkills.ste.value = 0;
prepareSkills();

await use("ste");
assert.equal(effect(), firstEffect);
assert.equal(actor.effects.size, 2);
assert.equal(actor.effects.get(unrelated.id), unrelated);
assert.match(firstEffect.data.name, /Stealth/);
assert.equal(actor.system.skills.ins.value, 0);
assert.equal(actor.system.skills.ins.bonuses.check, "1");
assert.equal(baseModifier("ste"), 8);

await use("arc");
assert.match(actor.system.skills.arc.bonuses.check, /^\(1d4\) \+ max\(/);
assert.doesNotMatch(actor.system.skills.arc.bonuses.check.split("max(")[1], /1d4/);
effect().data.disabled = true;
prepareSkills();
assert.equal(actor.system.skills.arc.value, 0.5);
assert.equal(actor.system.skills.arc.bonuses.check, "1d4");
console.log("Enlightenment checks passed");
