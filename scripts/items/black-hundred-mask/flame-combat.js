import { MODULE_ID } from "../../lib/identifier.js";
import { tokenDistanceFeet } from "../../auriandria/battlefield.js";
import { characterLevel } from "./data.js";
import { FLAME_BURN, FLAME_NAME } from "./flame-data.js";
import { flameActive } from "./flame-grants.js";

const AURA_TURN = "blackHundredFlameAuraTurn";
const processingTurns = new Set();

export function flameDC(actor) {
  const { int } = actor.system.abilities;
  return Number(int?.dc) || 8 + (Number(int?.mod) || 0) + (Number(actor.system.attributes?.prof) || 0);
}

function rollSave(target, ability, dc, name) {
  return target.rollSavingThrow({ ability, target: dc }, { configure: false }, {
    data: { flavor: `${FLAME_NAME} — ${name}, Сл ${dc}` }
  });
}

export async function tryIgnite(target, source, die) {
  if (typeof target.rollSavingThrow !== "function" || !target.system.attributes?.hp
    || target.system.traits?.ci?.value?.has("burning")) return;
  const dc = flameDC(source);
  const [save] = await rollSave(target, "dex", dc, "Горение") ?? [];
  if (!Number.isFinite(save?.total) || save.total >= dc) return;
  const existing = burnEffect(target);
  if (existing) {
    if (die > existing.getFlag(MODULE_ID, FLAME_BURN).die) {
      await existing.update({ [`flags.${MODULE_ID}.${FLAME_BURN}.die`]: die });
    }
    return;
  }
  const status = await ActiveEffect.implementation.fromStatusEffect("burning");
  const data = status.toObject();
  delete data._id;
  data.name = "Горение — Высший Символ Пламени";
  data.origin = source.uuid;
  data.duration = {};
  data.description = "<p>Огонь наносит урон в начале хода. Чтобы потушить его действием, упадите ничком и перекатитесь, затем снимите этот эффект. При обливании, погружении или перекрытии воздуха снимите эффект.</p>";
  data.flags ??= {};
  data.flags[MODULE_ID] = { [FLAME_BURN]: { die } };
  await target.createEmbeddedDocuments("ActiveEffect", [data]);
}

function burnEffect(actor) {
  return actor.effects.find((effect) => !effect.disabled && !effect.isSuppressed && effect.getFlag(MODULE_ID, FLAME_BURN));
}

function fireRoll(formula) {
  return new CONFIG.Dice.DamageRoll(formula, {}, { type: "fire" }).evaluate();
}

async function burnAtTurnStart(actor, key) {
  const effect = burnEffect(actor);
  const burn = effect?.getFlag(MODULE_ID, FLAME_BURN);
  if (!burn || burn.turn === key) return;
  const roll = await fireRoll(`1d${burn.die}`);
  await effect.update({ [`flags.${MODULE_ID}.${FLAME_BURN}.turn`]: key });
  await actor.applyDamage([{ value: roll.total, type: "fire" }]);
  await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: "Горение — Высший Символ Пламени" });
}

export function flameAuraTargets(source) {
  const targets = new Map();
  for (const token of source?.parent?.tokens ?? []) {
    const actor = token.actor;
    if (!actor || token.id === source.id || actor.uuid === source.actor?.uuid || actor.type === "group"
      || actor.type === "vehicle" || !actor.system.attributes?.hp || typeof actor.rollSavingThrow !== "function"
      || tokenDistanceFeet(source, token) > 10 + 1e-6) continue;
    targets.set(actor.uuid, actor);
  }
  return [...targets.values()];
}

async function auraAtTurnStart(actor, token, key) {
  if (characterLevel(actor) < 18 || !flameActive(actor) || !token?.parent?.grid
    || actor.getFlag(MODULE_ID, AURA_TURN) === key) return;
  await actor.setFlag(MODULE_ID, AURA_TURN, key);
  const targets = flameAuraTargets(token);
  if (!targets.length) return;
  const dc = flameDC(actor);
  const roll = await fireRoll("2d10");
  await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: `${FLAME_NAME} — аура` });
  for (const target of targets) {
    const [save] = await rollSave(target, "con", dc, "аура") ?? [];
    if (!Number.isFinite(save?.total)) continue;
    const value = save.total >= dc ? Math.floor(roll.total / 2) : roll.total;
    await target.applyDamage([{ value, type: "fire" }]);
  }
}

export async function flameTurnStart(combat, prior, current) {
  if (!combat.started || !current.combatantId || game.users.activeGM?.id !== game.user.id) return;
  if (current.round < prior.round || (current.round === prior.round && current.turn <= prior.turn)) return;
  const combatant = combat.combatants.get(current.combatantId);
  const actor = combatant?.actor;
  if (!actor) return;
  const key = `${combat.uuid ?? combat.id}:${current.round}:${current.turn}`;
  if (processingTurns.has(key)) return;
  processingTurns.add(key);
  try {
    await burnAtTurnStart(actor, key);
    await auraAtTurnStart(actor, combatant.token, key);
  } finally {
    processingTurns.delete(key);
  }
}
