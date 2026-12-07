import { MODULE_ID } from "./lib/identifier.js";
import { ensureFeaturePack } from "./lib/pack.js";
import { registerResolve } from "./features/resolve.js";
import { registerExecutor } from "./features/executor.js";
import { registerDuePunishment } from "./features/due-punishment.js";
import { registerEnlightenment } from "./features/enlightenment.js";
import { initExhaustion, refreshExhaustion, setExhaustion } from "./exhaustion/index.js";
import { readyAuriandria, registerAuriandria, useTransformation } from "./auriandria/index.js";
import { readyBlackHundredMask, registerBlackHundredMask, useBlackHundredMask } from "./items/black-hundred-mask/index.js";

Hooks.once("init", () => {
  initExhaustion();
  registerEnlightenment();
  game.modules.get(MODULE_ID).api = { setExhaustion, useTransformation, useBlackHundredMask };
  console.log(`${MODULE_ID} | Initialized`);
});

Hooks.once("ready", async () => {
  registerResolve();
  registerExecutor();
  registerDuePunishment();
  registerAuriandria();
  registerBlackHundredMask();
  await ensureFeaturePack();
  await refreshExhaustion();
  await readyAuriandria();
  await readyBlackHundredMask();
});
