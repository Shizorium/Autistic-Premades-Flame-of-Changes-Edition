import { MODULE_ID } from "../../lib/identifier.js";

export const FLAME_SYMBOL = "flame";
export const FLAME_GRANT = "blackHundredFlameGrant";
export const FLAME_BURN = "blackHundredFlameBurn";
export const FLAME_STRIKE = "strike";
export const FLAME_NAME = "Высший Символ Пламени";

export const FLAME_SPELLS = [
  { key: "fire-bolt", id: "phbsplFireBolt00", name: "Огненный Снаряд", level: 3 },
  { key: "searing-smite", id: "phbsplSearingSmi", name: "Палящая Кара", level: 3 },
  { key: "flame-blade", id: "phbsplFlameBlade", name: "Горящий Клинок", level: 3 },
  { key: "heat-metal", id: "phbsplHeatMetal0", name: "Нагрев Металла", level: 6 },
  { key: "fireball", id: "phbsplFireball00", name: "Огненный Шар", level: 6 }
];

export function flameGrant(item) {
  return item?.flags?.[MODULE_ID]?.[FLAME_GRANT];
}

export function isFlameSpell(item) {
  return item?.type === "spell" && FLAME_SPELLS.some(({ key }) => key === flameGrant(item));
}

export function flameDie(level) {
  if (level >= 18) return 10;
  return level >= 10 ? 8 : 6;
}

export const flameLimit = (level) => level >= 6 ? level * 2 : 0;

export function flameDescription(level) {
  if (level < 3) return "Доступен с 3-го уровня. Требуется Spell Points.";
  const die = flameDie(level);
  const spells = FLAME_SPELLS.filter((spell) => spell.key !== "fire-bolt" && spell.level <= level).map(({ name }) => name);
  spells.unshift("Вспышка Чаропламени (добавляется вручную)");
  const text = [`Безоружный удар: 1d${die} + модификатор Силы или Ловкости урона огнём. После безоружной атаки действием Атака можно сделать ещё один безоружный удар бонусным действием. Огненный Снаряд можно применить вместо одной атаки. Заклинания: ${spells.join(", ")}. Заклинательная характеристика — Интеллект. Требуется Spell Points.`];
  if (level >= 6) text.push("При попадании можно потратить до уровня × 2 очков. Каждые 2 очка дают +1 урона огнём или силовым полем.");
  if (level >= 14) text.push(`При полном вложении цель проходит спасбросок Ловкости против Сл заклинаний. При провале она горит и получает 1d${die} урона огнём в начале каждого своего хода до тушения.`);
  if (level >= 18) text.push("В начале своего хода каждое другое существо в 10 футах проходит спасбросок Телосложения против Сл заклинаний. Урон огнём 2d10 при провале, половина при успехе.");
  return text.join(" ");
}

export const FLAME_RULES_HEADING = `<h3>${FLAME_NAME}</h3>`;
export function withFlameRules(html) {
  if (html.includes(FLAME_RULES_HEADING)) return html;
  const sections = [3, 6, 10, 14, 18].map((level) => `<p><strong>${level} уровень:</strong> ${flameDescription(level)}</p>`);
  return html.replace("Автоматизация:</strong> свойства символов работают до 10-го уровня включительно.",
    "Автоматизация:</strong> Меч, Щит и Воля автоматизированы до 10-го уровня включительно.")
    + FLAME_RULES_HEADING + sections.join("");
}
