import { MODULE_ID, PACK_ENTRIES, PACK_NAME } from "../../lib/identifier.js";
import { spellPointsItem } from "../../auriandria/spellpoints.js";
import { activeSymbols, characterLevel, isMask, MASK_IMAGE } from "./data.js";
import { FLAME_GRANT, FLAME_SPELLS, FLAME_STRIKE, FLAME_SYMBOL, flameDie, flameGrant, isFlameSpell, withFlameRules } from "./flame-data.js";

export const FLAME_ATTACKS = {
  apfceFlameStr001: { ability: "str", bonus: false },
  apfceFlameDex001: { ability: "dex", bonus: false },
  apfceFlameStrB01: { ability: "str", bonus: true },
  apfceFlameDexB01: { ability: "dex", bonus: true }
};

export function flameResource(actor) {
  if (!game.modules?.get("dnd5e-spellpoints")?.active) return null;
  return spellPointsItem(actor) ?? null;
}

export function flameActive(actor) {
  return characterLevel(actor) >= 3 && activeSymbols(actor).includes(FLAME_SYMBOL) && Boolean(flameResource(actor));
}

function attackData(id, { ability, bonus }) {
  const label = ability === "str" ? "Сила" : "Ловкость";
  return {
    _id: id, type: "attack", name: bonus ? `Бонусный удар (${label})` : `Удар (${label})`,
    activation: { type: bonus ? "bonus" : "action", value: 1,
      condition: bonus ? "После безоружной атаки действием Атака в этом ходу" : "Одна атака действия Атака" },
    consumption: { spellSlot: false, targets: [] },
    attack: { ability, type: { value: "melee", classification: "unarmed" } },
    damage: { includeBase: true, parts: [] },
    target: { affects: { type: "creatureOrObject", count: "1" } }
  };
}

function strikeData(level) {
  return {
    name: "Пламенный безоружный удар", img: MASK_IMAGE, type: "weapon",
    system: {
      identifier: "black-hundred-flame-strike", type: { value: "natural" }, equipped: true, proficient: 1, quantity: 1,
      description: { value: "<p>Атака Высшего Символа Пламени. Для удара укажите одну цель.</p>" },
      range: { reach: 5, units: "ft" },
      damage: { base: { number: 1, denomination: flameDie(level), bonus: "@mod", types: ["fire"] } },
      activities: Object.fromEntries(Object.entries(FLAME_ATTACKS).map(([id, attack]) => [id, attackData(id, attack)]))
    },
    flags: { [MODULE_ID]: { [FLAME_GRANT]: FLAME_STRIKE } }
  };
}

async function spellData({ id, key, name }) {
  const uuid = `Compendium.dnd5e.spells24.Item.${id}`;
  const source = await fromUuid(uuid);
  if (!source || source.type !== "spell") throw new Error(`В компендиуме D&D 5e нет заклинания «${name}».`);
  const data = source.toObject();
  for (const field of ["_id", "_stats", "folder", "ownership"]) delete data[field];
  data.name = `${name} · Символ Пламени`;
  data.flags ??= {};
  data.flags[MODULE_ID] = { [FLAME_GRANT]: key };
  data.system.ability = "int";
  data.system.prepared = 2;
  data.system.method = "spell";
  const replacesAttack = key === "fire-bolt";
  if (replacesAttack) {
    data.system.activation = { type: "special", condition: "Вместо одной атаки действия Атака" };
  }
  for (const activity of Object.values(data.system.activities)) {
    if (activity.type === "attack") activity.attack.ability = "int";
    if (replacesAttack) activity.activation = { ...activity.activation, ...data.system.activation, override: true };
  }
  return data;
}

export async function syncFlameGrants(actor, symbols) {
  const level = characterLevel(actor);
  const isActive = symbols.includes(FLAME_SYMBOL) && Boolean(flameResource(actor));
  const spells = isActive ? FLAME_SPELLS.filter((spell) => spell.level <= level) : [];
  const desired = new Set(isActive ? [FLAME_STRIKE, ...spells.map(({ key }) => key)] : []);
  const existing = new Map(), remove = [];
  for (const item of actor.items) {
    const key = flameGrant(item);
    if (key !== FLAME_STRIKE && !isFlameSpell(item)) continue;
    if (!desired.has(key) || existing.has(key)) remove.push(item.id);
    else existing.set(key, item);
  }
  const add = await Promise.all(spells.filter(({ key }) => !existing.has(key)).map(spellData));
  const strike = existing.get(FLAME_STRIKE);
  if (isActive && !strike) add.unshift(strikeData(level));
  if (add.length) await actor.createEmbeddedDocuments("Item", add);
  if (strike && Number(strike.system.damage.base.denomination) !== flameDie(level)) {
    await strike.update({ "system.damage.base.denomination": flameDie(level) });
  }
  if (remove.length) await actor.deleteEmbeddedDocuments("Item", remove);
}

export async function refreshMaskPackRules() {
  if (!game.user.isGM || game.users.activeGM?.id !== game.user.id) return;
  const pack = game.packs?.get(`${MODULE_ID}.${PACK_NAME}`);
  if (!pack) return;
  const entry = PACK_ENTRIES.find(({ json }) => json.endsWith("/black-hundred-mask.json"));
  const mask = await pack.getDocument(entry.itemId);
  if (!isMask(mask)) return;
  const html = mask.system.description.value;
  const updated = withFlameRules(html);
  if (updated === html) return;
  const locked = pack.locked;
  if (locked) await pack.configure({ locked: false });
  try { await mask.update({ "system.description.value": updated }); }
  finally { if (locked) await pack.configure({ locked: true }); }
}
