import {parseCurationFamilyTier} from './curationTypeFamilies.js';

const LETTER_ORDER: Record<string, number> = {C: 0, O: 1, V: 2};

export function curationReferenceTab(name: string | null | undefined): 'charting' | 'vfx' | null {
  const parsed = parseCurationFamilyTier(name);
  if (!parsed) return null;
  if (parsed.letter === 'C' || parsed.letter === 'O') return 'charting';
  if (parsed.letter === 'V') return 'vfx';
  return null;
}

export function isCurationReferenceTypeName(name: string | null | undefined): boolean {
  return curationReferenceTab(name) !== null;
}

export function compareCurationReferenceTypes(
  a: {name?: string | null; id?: number},
  b: {name?: string | null; id?: number},
): number {
  const pa = parseCurationFamilyTier(a?.name);
  const pb = parseCurationFamilyTier(b?.name);
  if (!pa && !pb) return (a?.id ?? 0) - (b?.id ?? 0);
  if (!pa) return 1;
  if (!pb) return -1;
  const letterDiff = (LETTER_ORDER[pa.letter] ?? 9) - (LETTER_ORDER[pb.letter] ?? 9);
  if (letterDiff !== 0) return letterDiff;
  if (pa.tier !== pb.tier) return pa.tier - pb.tier;
  return (a?.id ?? 0) - (b?.id ?? 0);
}
