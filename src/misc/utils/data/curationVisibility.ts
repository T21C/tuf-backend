export const CURATION_BLOCKED_BY_CREATOR_MESSAGE = 'Curation blocked by creator';

export class CurationBlockedByCreatorError extends Error {
  readonly status = 403;
  readonly code = 'curation_blocked';

  constructor() {
    super(CURATION_BLOCKED_BY_CREATOR_MESSAGE);
    this.name = 'CurationBlockedByCreatorError';
  }
}

function isTruthyFlag(value: unknown): boolean {
  return value === true || value === 1 || value === '1';
}

function throughRecord(type: unknown): Record<string, unknown> | null {
  if (!type || typeof type !== 'object') return null;
  const row = type as Record<string, unknown>;
  const direct =
    row.CurationCurationType ??
    row.curationCurationType ??
    row.curation_curation_types ??
    null;
  if (direct && typeof direct === 'object') {
    const through = direct as {dataValues?: Record<string, unknown>};
    return through.dataValues ?? (direct as Record<string, unknown>);
  }
  const getter = row.get;
  if (typeof getter === 'function') {
    const got = getter.call(type, 'CurationCurationType');
    if (got && typeof got === 'object') {
      const through = got as {dataValues?: Record<string, unknown>};
      return through.dataValues ?? (got as Record<string, unknown>);
    }
  }
  return null;
}

/** True when the creator hid this assigned curation type on the level. */
export function isCurationTypeHiddenOnLevel(type: unknown): boolean {
  const through = throughRecord(type);
  if (!through) return false;
  return isTruthyFlag(through.hiddenOnLevel);
}

export function visibleCurationTypes<T>(types: readonly T[] | null | undefined): T[] {
  if (!types?.length) return [];
  return types.filter((type) => !isCurationTypeHiddenOnLevel(type));
}

/**
 * Drop curations with no publicly visible types, and leave only those types on the rest.
 * Mutates the kept rows so serializers do not emit hidden types.
 */
export function publicCurationsForDisplay<T extends {types?: readonly unknown[] | null}>(
  curations: readonly T[],
): T[] {
  const visible: T[] = [];
  for (const curation of curations) {
    const source = Array.isArray(curation.types) ? curation.types : [];
    const types = visibleCurationTypes(source);
    if (types.length === 0) continue;
    (curation as {types?: unknown}).types = types;
    (curation as {setDataValue?: (key: string, value: unknown) => void}).setDataValue?.('types', types);
    visible.push(curation);
  }
  return visible;
}

export function isCurationBlockedByCreator(
  level: {curationBlockedByCreator?: unknown} | null | undefined,
): boolean {
  return isTruthyFlag(level?.curationBlockedByCreator);
}

/**
 * Refuse turning the curation queue on while the creator has blocked it.
 * Leaving it on, or turning it off, is allowed.
 */
export function assertCurationQueueCanTurnOn(
  level: {toCuration?: unknown; curationBlockedByCreator?: unknown},
  nextToCuration: boolean,
): void {
  const currentlyOn = isTruthyFlag(level.toCuration);
  if (nextToCuration && !currentlyOn && isCurationBlockedByCreator(level)) {
    throw new CurationBlockedByCreatorError();
  }
}
