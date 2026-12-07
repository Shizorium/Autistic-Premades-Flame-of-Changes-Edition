import { MODULE_ID } from "../../lib/identifier.js";
import { spellPointsRemaining } from "../../auriandria/spellpoints.js";
import { characterLevel } from "./data.js";
import { FLAME_NAME, FLAME_STRIKE, flameDie, flameGrant, flameLimit, isFlameSpell } from "./flame-data.js";
import { FLAME_ATTACKS, flameActive, flameResource } from "./flame-grants.js";
import { flameTurnStart, tryIgnite } from "./flame-combat.js";
import { currentTurn } from "./will.js";

const TURN_FLAG = "blackHundredFlameAttackTurn";
const BONUS_FLAG = "blackHundredFlameBonusTurn";
const HIT_FLAG = "blackHundredFlameHit";
const PROCESSED_FLAG = "blackHundredFlameHitProcessed";
const DAMAGE_TYPES = { fire: "Огонь", force: "Силовое поле" };
const rolling = new Set(), incoming = new Map();

export function registerFlameAttacks(report) {
  Hooks.on("dnd5e.preUseActivity", (activity, usage) => {
    const actor = activity.actor;
    if (!actor) return;
    if (isFlameSpell(activity.item)) return prepareFlameSpell(activity, usage);
    const granted = flameGrant(activity.item) === FLAME_STRIKE;
    if (!granted && (!isUnarmedAttack(activity) || !flameActive(actor))) return;
    if (actor.isOwner) void strike(activity).catch(report);
    return false;
  });
  Hooks.on("createChatMessage", (message, _options, userId) => {
    const hit = message.getFlag(MODULE_ID, HIT_FLAG);
    const gm = game.users.activeGM;
    if (!hit || (gm?.id ?? userId) !== game.user.id) return;
    const task = (incoming.get(hit.source) ?? Promise.resolve()).catch(() => {})
      .then(() => finishHit(message, hit, userId));
    incoming.set(hit.source, task);
    void task.catch(report).finally(() => {
      if (incoming.get(hit.source) === task) incoming.delete(hit.source);
    });
  });
  Hooks.on("combatTurnChange", (...args) => { void flameTurnStart(...args).catch(report); });
}

function prepareFlameSpell(activity, usage) {
  if (!flameActive(activity.actor)) {
    ui.notifications.warn(`${FLAME_NAME}: наденьте маску с символом и включите Spell Points.`);
    return false;
  }
  if (flameGrant(activity.item) === "fire-bolt") {
    const turn = currentTurn(activity.actor);
    if (turn && !turn.own) {
      ui.notifications.warn("Огненный Снаряд маски заменяет одну атаку в свой ход.");
      return false;
    }
      return;
  }
  if (!activity.consumption?.spellSlot) return;
  if (usage.consume === false) {
    ui.notifications.warn("Заклинания Символа Пламени требуют расхода Spell Points.");
    return false;
  }
  usage.consume ??= {};
  usage.consume.spellSlot = false;
  usage.consume.spellPoints = true;
}

function isUnarmedAttack(activity) {
  return activity.type === "attack" && (activity.attack?.type.classification === "unarmed"
    || activity.item.system.identifier === "unarmed-strike");
}

function attackOption(actor, activity) {
  if (Object.hasOwn(FLAME_ATTACKS, activity.id)) {
    const option = FLAME_ATTACKS[activity.id];
    return { ...option, symbolBonus: option.bonus };
  }
  const { str, dex } = actor.system.abilities;
  const ability = activity.ability === "dex" || (activity.ability !== "str" && dex.mod > str.mod) ? "dex" : "str";
  return { ability, bonus: activity.activation.type === "bonus" };
}

function validateStrike(actor, option) {
  if (!flameActive(actor)) {
    ui.notifications.warn("Для пламенного удара нужна надетая маска с символом и счётчик Spell Points.");
    return false;
  }
  const turn = currentTurn(actor);
  if (option.symbolBonus && (!turn?.own || actor.getFlag(MODULE_ID, TURN_FLAG) !== turn.key
    || actor.getFlag(MODULE_ID, BONUS_FLAG) === turn.key)) {
    ui.notifications.warn("Бонусный удар доступен один раз в свой ход после безоружной атаки действием Атака.");
    return false;
  }
  return turn;
}

async function strike(activity) {
  const { actor } = activity;
  if (rolling.has(actor.uuid)) return;
  rolling.add(actor.uuid);
  try {
    const option = attackOption(actor, activity);
    const turn = validateStrike(actor, option);
    if (turn === false) return;
    const weapon = actor.items.find((item) => flameGrant(item) === FLAME_STRIKE);
    const attackId = Object.keys(FLAME_ATTACKS).find((id) => FLAME_ATTACKS[id].ability === option.ability
      && FLAME_ATTACKS[id].bonus === option.bonus);
    const attack = weapon?.system.activities.get(attackId);
    if (!attack) throw new Error("Не найдено действие пламенного удара. Заново выберите символ на маске.");
    const [target] = game.user.targets;
    const targetToken = target?.document;
    const defense = Number(targetToken?.actor?.system.attributes?.ac?.value);
    if (game.user.targets.size !== 1 || !Number.isFinite(defense)) throw new Error("Выберите одну цель с КД.");
    if (!game.users.activeGM && !targetToken.actor.isOwner) throw new Error("Для нанесения урона этой цели нужен подключённый ведущий.");

    const [attackRoll] = await attack.rollAttack({ target: defense }) ?? [];
    if (!Number.isFinite(attackRoll?.total)) return;
    const current = validateStrike(actor, option);
    if (current === false) return;
    if (current?.key !== turn?.key) throw new Error("Во время выбора начался другой ход.");
    if (turn?.own && option.symbolBonus) await actor.setFlag(MODULE_ID, BONUS_FLAG, turn.key);
    if (turn?.own && !option.bonus && ["action", ""].includes(activity.activation.type)) {
      await actor.setFlag(MODULE_ID, TURN_FLAG, turn.key);
    }
    if (!hits(attackRoll, defense)) return;

    const boost = await chooseBoost(actor);
    if (!boost || !flameActive(actor)) return;
    const config = { isCritical: Boolean(attackRoll.isCritical) };
    if (boost.cost) config.rolls = [{ parts: [String(boost.cost / 2)], data: {},
      options: { type: boost.type, types: [boost.type], properties: [], isCritical: false } }];
    const damage = await attack.rollDamage(config, { configure: false }, { create: false });
    if (!damage?.length) return;
    await ChatMessage.create({
      speaker: ChatMessage.getSpeaker({ actor }), flavor: `${FLAME_NAME} — урон удара`,
      style: CONST.CHAT_MESSAGE_STYLES.ROLL, rolls: damage,
      flags: { dnd5e: { activity: { type: "attack" } }, [MODULE_ID]: { [HIT_FLAG]: {
        source: actor.uuid, item: weapon.id, target: targetToken.uuid, ...boost,
        attack: { total: attackRoll.total, isCritical: Boolean(attackRoll.isCritical), isFumble: Boolean(attackRoll.isFumble) }
      } } }
    });
  } finally {
    rolling.delete(actor.uuid);
  }
}

function hits(attack, defense) {
  return Number.isFinite(attack?.total) && Number.isFinite(defense) && !attack.isFumble
    && (attack.isCritical || attack.total >= defense);
}

function chooseBoost(actor) {
  const maximum = Math.min(flameLimit(characterLevel(actor)), spellPointsRemaining(flameResource(actor)));
  if (maximum < 2) return { cost: 0, type: "fire" };
  const options = Array.from({ length: Math.floor(maximum / 2) }, (_, index) => {
    const points = (index + 1) * 2;
    return `<option value="${points}">${points} оч. (+${points / 2} урона)</option>`;
  }).join("");
  const types = Object.entries(DAMAGE_TYPES).map(([id, name]) => `<option value="${id}">${name}</option>`).join("");
  return foundry.applications.api.DialogV2.prompt({
    window: { title: "Символ Пламени — усиление удара" },
    content: `<p><label>Очки <select name="cost"><option value="0">Без усиления</option>${options}</select></label></p>
      <p><label>Тип дополнительного урона <select name="damageType">${types}</select></label></p>`,
    ok: { label: "Нанести урон", callback: (_event, button) => ({
      cost: Number(button.form.elements.cost.value), type: button.form.elements.damageType.value
    }) },
    rejectClose: false
  });
}

function damageByType(rolls) {
  const damage = new Map();
  for (const roll of rolls) {
    const type = roll.options.type;
    if (!Object.hasOwn(CONFIG.DND5E.damageTypes, type) || !Number.isFinite(roll.total)) continue;
    const properties = new Set(roll.options.properties ?? []);
    const key = `${type}:${[...properties].sort().join(",")}`;
    const part = damage.get(key) ?? { value: 0, type, properties };
    part.value += Math.max(0, roll.total);
    damage.set(key, part);
  }
  return [...damage.values()];
}

async function finishHit(message, hit, userId) {
  if (message.getFlag(MODULE_ID, PROCESSED_FLAG)) return;
  const [actor, targetToken] = await Promise.all([fromUuid(hit.source), fromUuid(hit.target)]);
  const user = game.users.get(userId);
  if (!user || actor?.documentName !== "Actor" || !actor.testUserPermission(user, "OWNER")
    || flameGrant(actor.items.get(hit.item)) !== FLAME_STRIKE || !flameActive(actor)) return;
  const target = targetToken?.actor;
  if (!target?.isOwner || !hits(hit.attack, Number(target.system.attributes?.ac?.value))) return;
  const parts = damageByType(message.rolls);
  if (!parts.length) return;
  const { cost, type } = hit;
  const level = characterLevel(actor);
  const resource = flameResource(actor);
  const limit = flameLimit(level);
  if (!Object.hasOwn(DAMAGE_TYPES, type) || !Number.isSafeInteger(cost) || cost < 0 || cost % 2 !== 0 || cost > limit) return;
  if (cost > spellPointsRemaining(resource)) throw new Error("Недостаточно очков заклинаний для выбранного усиления.");
  const previous = Number(resource.system.uses.spent) || 0;
  await message.setFlag(MODULE_ID, PROCESSED_FLAG, true);
  if (cost) await resource.update({ "system.uses.spent": previous + cost });
  try {
    await target.applyDamage(parts, { originatingMessage: message });
  } catch (error) {
    if (cost && Number(resource.system.uses.spent) === previous + cost) await resource.update({ "system.uses.spent": previous });
    throw error;
  }
  if (level >= 14 && cost === limit) await tryIgnite(target, actor, flameDie(level));
}
