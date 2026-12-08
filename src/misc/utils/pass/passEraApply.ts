import { cloneJudgements, type IJudgements } from './CalcAcc.js';
import {
  ADOFAI_VERSION,
  canUseXPerfectMode,
  isAdofaiV2FromVersion,
  parseAdofaiVersion,
  type AdofaiVersion,
} from './adofaiVersion.js';
import { applyMidspinPerfectDecrement } from './midspinPerfectDecrement.js';
import { passMetaFlagsToDb } from './passMetaFlags.js';
import { MAX_JUDGEMENT_VALUE } from './SanitizeJudgements.js';

export function resolveSubmitAdofaiVersion(body: Record<string, unknown>): AdofaiVersion {
  if (body.adofaiVersion !== undefined && body.adofaiVersion !== null && body.adofaiVersion !== '') {
    return parseAdofaiVersion(body.adofaiVersion, ADOFAI_VERSION.V3_4_0);
  }
  const legacy = body.isAdofaiV2 === true || body.isAdofaiV2 === 'true';
  return legacy ? ADOFAI_VERSION.V2 : ADOFAI_VERSION.V3_4_0;
}

/**
 * X-Perfect has two results layouts. The full screen lists Perfect−, XPerfect
 * (`perfect`), and Perfect+. The intermediate screen lists one Perfect
 * (Perfect− + Perfect+) and XPerfect. That combined count is stored in
 * `perfectMinus` and `perfectPlus` is 0, because both sides score 1.0 and the
 * early/late split is unknown. `isXPerfectCombined` records that fact so
 * display and split-sensitive badges do not treat the total as Perfect− only.
 */
export function constrainXPerfect(
  judgements: IJudgements,
  adofaiVersion: number,
  isXPerfectMode: boolean,
  isXPerfectCombined = false,
): { judgements: IJudgements; isXPerfectMode: boolean; isXPerfectCombined: boolean } {
  const mode = canUseXPerfectMode(adofaiVersion) && !!isXPerfectMode;
  const combined = mode && !!isXPerfectCombined;
  const next = cloneJudgements(judgements);
  if (!mode) {
    next.perfectMinus = 0;
    next.perfectPlus = 0;
  } else if (combined) {
    next.perfectMinus = Math.min(next.perfectMinus + next.perfectPlus, MAX_JUDGEMENT_VALUE);
    next.perfectPlus = 0;
  }
  return { judgements: next, isXPerfectMode: mode, isXPerfectCombined: combined };
}

export function preparePassJudgementsForPersist(params: {
  judgements: IJudgements;
  adofaiVersion: number;
  isXPerfectMode: boolean;
  isXPerfectCombined?: boolean;
  passMetaFlags?: unknown;
  midspinCount: unknown;
}) {
  const constrained = constrainXPerfect(
    params.judgements,
    params.adofaiVersion,
    params.isXPerfectMode,
    params.isXPerfectCombined,
  );
  const decrement = applyMidspinPerfectDecrement({
    judgements: constrained.judgements,
    adofaiVersion: params.adofaiVersion,
    passMetaFlags: params.passMetaFlags,
    midspinCount: params.midspinCount,
  });
  return {
    judgements: decrement.judgements,
    isXPerfectMode: constrained.isXPerfectMode,
    isXPerfectCombined: constrained.isXPerfectCombined,
    isAdofaiV2: isAdofaiV2FromVersion(params.adofaiVersion),
    passMetaFlags: decrement.passMetaFlags,
    passMetaFlagsDb: passMetaFlagsToDb(decrement.passMetaFlags),
    decrement,
  };
}
