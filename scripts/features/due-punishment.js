import { DUE_PUNISHMENT_ACTIVITY_ID, DUE_PUNISHMENT_ID, MODULE_ID, isItem } from "../lib/identifier.js";
import { activeChainTargets, barbarianClass, isRaging } from "./executor.js";

const REQUEST_FLAG = "duePunishmentRequest";
const DAMAGE_TYPES = {
  bludgeoning: "Дробящий",
  piercing: "Колющий",
  acid: "Кислота"
};
const choosing = new Set();
const applying = new Set();

export function registerDuePunishment() {
  Hooks.on("dnd5e.preUseActivity", (activity) => {
    if (activity.id !== DUE_PUNISHMENT_ACTIVITY_ID || !isItem(activity.item, DUE_PUNISHMENT_ID)) return;
    // dnd5e passes a clone to preUseActivity. Spend the use on the embedded item.
    const item = activity.item.actor?.items.get(activity.item.id);
    if (item?.isOwner) void choosePunishment(item);
    return false;
  });
  Hooks.on("updateItem", (item, changes, _options, userId) => {
    if (game.users.activeGM?.id !== game.user.id || !isItem(item, DUE_PUNISHMENT_ID)) return;
    const requestId = foundry.utils.getProperty(changes, `flags.${MODULE_ID}.${REQUEST_FLAG}.id`);
    if (!requestId) return;
    const request = item.getFlag(MODULE_ID, REQUEST_FLAG);
    const user = game.users.get(userId);
    if (request?.id === requestId && user && item.actor?.testUserPermission(user, "OWNER")) {
      void applyPunishment(item, request, user);
    }
  });
  Hooks.on("combatTurnChange", (combat, prior, current) => {
    if (!combat.started || !current.combatantId || game.users.activeGM?.id !== game.user.id) return;
    if (current.round < prior.round || (current.round === prior.round && current.turn <= prior.turn)) return;
    const actor = combat.combatants.get(current.combatantId)?.actor;
    const spent = punishmentItems(actor).filter((item) => item.system.uses.spent > 0);
    if (spent.length) void setSpent(actor, spent, 0).catch(reportError);
  });
}

function punishmentItems(actor) {
  return (actor?.items ?? []).filter((item) => isItem(item, DUE_PUNISHMENT_ID));
}

function setSpent(actor, items, spent) {
  return actor.updateEmbeddedDocuments("Item", items.map(({ id }) => ({ _id: id, "system.uses.spent": spent })));
}

function rageDice(item) {
  const { actor } = item;
  const cls = barbarianClass(actor);
  const level = Number(cls?.system?.levels) || 0;
  if (level < 6) throw new Error("Особенность доступна варвару с 6-го уровня класса.");
  if (punishmentItems(actor).some((entry) => entry.system.uses.spent > 0)) {
    throw new Error("Заряд восстановится в начале следующего хода варвара.");
  }
  if (!isRaging(actor)) throw new Error("Для применения нужна активная ярость.");

  const scale = cls.scaleValues?.["rage-damage"];
  const bonus = Number(scale?.value ?? scale);
  if (Number.isInteger(bonus) && bonus > 0) return bonus;
  if (level >= 16) return 4;
  return level >= 9 ? 3 : 2;
}

async function eligibleTargets(actor) {
  const targets = await activeChainTargets(actor);
  if (!targets.length) throw new Error("Нет целей, удерживаемых золотыми цепями.");
  if (!game.users.activeGM && targets.some((target) => !target.isOwner)) {
    throw new Error("Для применения урона к этим целям нужен подключённый ведущий.");
  }
  return targets;
}

function chooseOption(title, label, name, options, ok) {
  const escape = foundry.utils.escapeHTML;
  const choices = options.map(([value, text]) => `<option value="${escape(value)}">${escape(text)}</option>`).join("");
  return foundry.applications.api.DialogV2.prompt({
    window: { title: `Due Punishment — ${title}` },
    content: `<label>${label} <select name="${name}">${choices}</select></label>`,
    ok: { label: ok, callback: (_event, button) => button.form.elements[name].value },
    rejectClose: false
  });
}

async function choosePunishment(item) {
  const { actor } = item;
  if (choosing.has(actor.uuid)) return;
  choosing.add(actor.uuid);
  try {
    rageDice(item);
    const targets = await eligibleTargets(actor);
    const type = await chooseOption("тип урона", "Тип урона", "damage", Object.entries(DAMAGE_TYPES), "Выбрать");
    if (!Object.hasOwn(DAMAGE_TYPES, type)) return;
    let confession = null;
    if (type === "piercing") {
      const options = [["", "Без проверки"], ...targets.map((target) => [target.uuid, target.name])];
      const selected = await chooseOption("Проницательность (Сила)", "Цель допроса", "target", options, "Применить");
      if (selected == null) return;
      confession = selected || null;
    }
    const request = { id: foundry.utils.randomID(), type, confession };
    const gm = game.users.activeGM;
    if (gm && gm.id !== game.user.id) {
      // The server identifies the user who updated the owned item in updateItem.
      await item.setFlag(MODULE_ID, REQUEST_FLAG, request);
    } else await applyPunishment(item, request, game.user);
  } catch (error) {
    reportError(error);
  } finally {
    choosing.delete(actor.uuid);
  }
}

async function applyPunishment(item, request, user) {
  const { actor } = item;
  const { type, confession } = request;
  if (!Object.hasOwn(DAMAGE_TYPES, type) || applying.has(actor.uuid)) return;
  applying.add(actor.uuid);
  try {
    const dice = rageDice(item);
    await eligibleTargets(actor);
    const roll = await new CONFIG.Dice.DamageRoll(`${dice}d6`, {}, { type }).evaluate();
    const targets = await eligibleTargets(actor);
    rageDice(item);
    // Spend before updating HP. A partial application must not be replayed.
    await setSpent(actor, punishmentItems(actor), 1);

    const damage = [{ value: roll.total, type }];
    const outcomes = await Promise.allSettled(targets.map((target) => target.applyDamage(damage)));
    const failed = outcomes.some((outcome) => outcome.status === "rejected");
    const flavor = `Due Punishment (${DAMAGE_TYPES[type]})`;
    await roll.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor });
    const witness = type === "piercing" && targets.find((target) => target.uuid === confession);
    if (witness) {
      const name = foundry.utils.escapeHTML(witness.name);
      await actor.rollSkill({ skill: "ins", ability: "str" }, { configure: false }, {
        data: { flavor: `Due Punishment — Проницательность (Сила), ${name}` }
      });
    }
    if (failed) throw new Error("Не удалось применить урон ко всем целям. Проверьте их ПЗ.");
  } catch (error) {
    await reportError(error, user);
  } finally {
    applying.delete(actor.uuid);
  }
}

async function reportError(error, user = game.user) {
  const message = `Due Punishment: ${error.message}`;
  if (user.id === game.user.id) ui.notifications?.warn(message);
  else {
    try {
      await ChatMessage.create({ content: foundry.utils.escapeHTML(message), whisper: [user.id] });
    } catch (notificationError) {
      console.error(`${MODULE_ID} | ${message}`, notificationError);
    }
  }
}
