import { evaluateBadge, type EvalResult, type OwnerInput } from '../engine/evaluate.js';
import { loadBadgeCatalog } from '../catalog/load.js';
import {
  catalogDifficultyCoverage,
  identityModesForDifficultyBadges,
  prepareOwnerDifficultyCounts,
} from '../engine/difficultyCoverage.js';
import { computeRollups, planValueSource, unionDemands } from '../engine/planExpr.js';
import { needsWorld } from '../engine/interest.js';
import type { BadgeDraft } from '../engine/params.js';

export function ownerMatchesManual(result: EvalResult): boolean {
  return result.tier > 0;
}

export async function evaluateOwnerManuals(
  audience: 'player' | 'creator',
  ownerId: number,
  defs: BadgeDraft[],
): Promise<Map<number, EvalResult>> {
  const out = new Map<number, EvalResult>();
  const manuals = defs.filter((def) => def.grant === 'manualLock' && def.id);
  if (!manuals.length) return out;
  const needWorld = manuals.some((def) => needsWorld(def));
  const catalog = await loadBadgeCatalog({
    playerIds: audience === 'player' ? [ownerId] : (needWorld ? undefined : [0]),
    needWorld,
  });
  const modes = identityModesForDifficultyBadges(manuals);
  for (const mode of new Set(modes)) {
    catalogDifficultyCoverage(catalog.charts, catalog.links, mode);
  }
  const passes = audience === 'player'
    ? catalog.passes.filter((pass) => pass.playerId === ownerId)
    : [];
  const userId = audience === 'creator'
    ? catalog.creatorUsers[ownerId] ?? null
    : catalog.playerUsers[ownerId] ?? null;
  const difficultyCounts = prepareOwnerDifficultyCounts(
    catalog.charts,
    catalog.links,
    passes,
    modes,
  );
  const rollups = computeRollups(
    {
      passes,
      charts: catalog.charts,
      links: catalog.links,
      ownerId,
      difficultyCounts,
    },
    unionDemands(manuals.map((def) => (
      def.reducer === 'value' ? planValueSource(def.params.expression || '', def.identity) : null
    ))),
  );
  const inputBase: Omit<OwnerInput, 'frozenIds' | 'since'> = {
    ownerId,
    userId,
    passes,
    charts: catalog.charts,
    links: catalog.links,
    sets: catalog.sets,
    packLevels: catalog.packLevels,
    reviews: [],
    ratings: userId ? catalog.ratingsByUser[userId] ?? [] : [],
    world: catalog.world,
    difficultyCounts,
    rollups,
  };
  for (const def of manuals) {
    if (!def.id) continue;
    out.set(def.id, evaluateBadge(def, { ...inputBase, frozenIds: null, since: def.publishedAt }));
  }
  return out;
}
