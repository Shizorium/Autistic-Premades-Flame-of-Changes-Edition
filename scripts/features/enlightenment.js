import { ENLIGHTENMENT_ACTIVITY_ID, ENLIGHTENMENT_ID, MODULE_ID, isItem } from "../lib/identifier.js";
import { barbarianClass } from "./executor.js";

const EFFECT_ID = "apfceEnlightEff1";
const FLOOR_CHANGE = `${MODULE_ID}.${ENLIGHTENMENT_ID}`;
const MINIMUM_BONUS = 5;
const EXPERTISE = 2;
const FLOOR_ADJUSTMENT = "@enlightenmentAdjustment";
const choosing = new Set();
const baseBonuses = new WeakMap();

export function registerEnlightenment() {
  Hooks.on("dnd5e.preUseActivity", (activity) => {
    if (activity.id !== ENLIGHTENMENT_ACTIVITY_ID || !isItem(activity.item, ENLIGHTENMENT_ID)) return;
    const item = activity.item.actor?.items.get(activity.item.id);
    if (item?.isOwner) void chooseSkill(item);
    return false;
  });
  Hooks.on("applyActiveEffect", applySkillFloor);
  Hooks.on("dnd5e.postBuildSkillRollConfig", adjustForAlternateAbility);
}

function currentEffect(actor) {
  const effect = actor.effects.get(EFFECT_ID);
  return effect?.getFlag(MODULE_ID, ENLIGHTENMENT_ID) ? effect : null;
}

function availableSkills(actor) {
  return Object.entries(CONFIG.DND5E.skills).filter(([id]) => {
    const skill = actor.system.skills?.[id];
    return skill && Number(skill.effectValue ?? skill.value) < 1;
  });
}

async function chooseSkill(item) {
  const actor = item.actor;
  if (choosing.has(actor.uuid)) return;
  choosing.add(actor.uuid);
  try {
    if (!barbarianClass(actor)) throw new Error("Особенность доступна варвару.");
    const skills = availableSkills(actor);
    if (!skills.length) throw new Error("Нет навыков без владения.");

    const escape = foundry.utils.escapeHTML;
    const current = currentEffect(actor);
    const currentSkill = current?.active && current.getFlag(MODULE_ID, ENLIGHTENMENT_ID);
    const currentLabel = CONFIG.DND5E.skills[currentSkill]?.label;
    const options = skills.sort((a, b) => a[1].label.localeCompare(b[1].label))
      .map(([id, { label }]) => `<option value="${escape(id)}">${escape(label)}</option>`).join("");
    const selected = await foundry.applications.api.DialogV2.prompt({
      window: { title: "Enlightenment" },
      content: `${currentLabel ? `<p>Текущий навык: ${escape(currentLabel)}</p>` : ""}
        <label>Навык без владения <select name="skill">${options}</select></label>`,
      ok: { label: "Усилить навык", callback: (_event, button) => button.form.elements.skill.value },
      rejectClose: false
    });
    if (selected == null || !actor.items.has(item.id)) return;
    if (!availableSkills(actor).some(([id]) => id === selected)) throw new Error("Навык больше недоступен для усиления.");
    await replaceSkillEffect(item, selected);
  } catch (error) {
    ui.notifications?.warn(`Enlightenment: ${error.message}`);
  } finally {
    choosing.delete(actor.uuid);
  }
}

async function replaceSkillEffect(item, skill) {
  const { actor } = item;
  const { CUSTOM, UPGRADE } = CONST.ACTIVE_EFFECT_MODES;
  const key = `system.skills.${skill}`;
  const data = {
    name: `Enlightenment — ${CONFIG.DND5E.skills[skill].label}`,
    img: item.img,
    origin: item.uuid,
    disabled: false,
    changes: [
      { key: `${key}.value`, mode: UPGRADE, value: String(EXPERTISE), priority: 90 },
      { key: `${key}.bonuses.check`, mode: CUSTOM, value: FLOOR_CHANGE, priority: 100 }
    ],
    flags: { [MODULE_ID]: { [ENLIGHTENMENT_ID]: skill } }
  };
  const effect = currentEffect(actor);
  if (effect) await effect.update(data);
  else await actor.createEmbeddedDocuments("ActiveEffect", [{ _id: EFFECT_ID, ...data }], { keepId: true });
}

function applySkillFloor(actor, change, current, _delta, changes) {
  if (change.value !== FLOOR_CHANGE) return;
  const skill = currentEffect(actor)?.getFlag(MODULE_ID, ENLIGHTENMENT_ID);
  const ability = actor.system.skills?.[skill]?.ability;
  if (!ability || change.key !== `system.skills.${skill}.bonuses.check`) return;

  const rollData = actor.getRollData({ deterministic: true });
  const floor = floorFormula(actor, ability, current, rollData);
  // Leave the original bonus in the skill formula, including any bonus dice.
  changes[change.key] = current ? `(${current}) + ${floor}` : floor;
  baseBonuses.set(actor, { skill, formula: current });
}

function floorFormula(actor, ability, baseBonus, rollData) {
  const bonuses = actor.system.bonuses?.abilities;
  const fixed = [baseBonus, actor.system.abilities[ability]?.bonuses?.check, bonuses?.check, bonuses?.skill]
    .filter((formula) => isFixedBonus(formula, rollData));
  const terms = [`@abilities.${ability}.mod`, `${EXPERTISE} * @attributes.prof`, ...fixed.map((formula) => `(${formula})`)];
  return `max(0, ${MINIMUM_BONUS} - (${terms.join(" + ")}))`;
}

function isFixedBonus(formula, rollData) {
  if (!formula) return false;
  try { return new Roll(String(formula), rollData).isDeterministic; }
  catch { return false; }
}

function adjustForAlternateAbility(process, roll) {
  const hasAdjustment = roll.parts.includes(FLOOR_ADJUSTMENT);
  if (hasAdjustment) roll.data.enlightenmentAdjustment = 0;
  const actor = process.subject;
  const base = baseBonuses.get(actor);
  if (!base || base.skill !== process.skill) return;
  const effect = currentEffect(actor);
  if (!effect?.active || effect.getFlag(MODULE_ID, ENLIGHTENMENT_ID) !== base.skill) return;
  const baseAbility = actor.system.skills[base.skill].ability;
  const usedAbility = roll.data.abilityId;
  if (!actor.system.abilities[usedAbility] || baseAbility === usedAbility) return;

  // The sheet formula uses the default ability. Correct its floor when the roll uses another ability.
  const data = actor.getRollData({ deterministic: true });
  const standardFloor = new Roll(floorFormula(actor, baseAbility, base.formula, data), data).evaluateSync().total;
  const alternateFloor = new Roll(floorFormula(actor, usedAbility, base.formula, data), data).evaluateSync().total;
  const adjustment = alternateFloor - standardFloor;
  if (!adjustment) return;
  if (!hasAdjustment) roll.parts.push(FLOOR_ADJUSTMENT);
  roll.data.enlightenmentAdjustment = adjustment;
}
