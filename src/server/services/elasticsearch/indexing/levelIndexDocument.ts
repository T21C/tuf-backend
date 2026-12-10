import Level from '@/models/levels/Level.js';
import Curation from '@/models/curations/Curation.js';
import { convertToPUA } from '@/misc/utils/data/searchHelpers.js';
import { getSongDisplayName } from '@/misc/utils/data/levelHelpers.js';
import { formatCreatorDisplay, sortLevelCredits } from '@/misc/utils/Utility.js';
import { sortCurationsByTypeOrder } from '@/misc/utils/data/curationOrdering.js';
import { projectLevelTagsForIndex } from '@/server/services/elasticsearch/indexing/levelTagIndexProjection.js';
import { curationFieldsForLevelIndex } from '@/misc/utils/data/curationFlow.js';
import { isCurationTypeHiddenOnLevel } from '@/misc/utils/data/curationVisibility.js';

function arr<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function pua(value: unknown): string {
  return convertToPUA(value == null ? '' : String(value));
}

function puaOrNull(value: unknown): string | null {
  if (value == null) return null;
  return pua(value);
}

function typeIdsFromCurationTypes(
  types: readonly unknown[] | null | undefined
): number[] {
  const ids = (types || [])
    .filter((type) => !isCurationTypeHiddenOnLevel(type))
    .map((type) => (type as {id?: number}).id)
    .filter((id): id is number => id != null);
  return [...new Set(ids)].sort((a, b) => a - b);
}

function projectIndexedCurations(raw: Curation[]): Array<Record<string, unknown> & {typeIds: number[]}> {
  const sorted = sortCurationsByTypeOrder(raw);
  const projected: Array<Record<string, unknown> & {typeIds: number[]}> = [];
  for (const curation of sorted) {
    const cPlain = plainRow(curation as unknown as object) as Record<string, unknown> & {
      types?: unknown;
    };
    const types = cPlain.types;
    const loaded = Array.isArray(types);
    const typeIds = typeIdsFromCurationTypes(loaded ? types : []);
    if (loaded && typeIds.length === 0) continue;
    delete cPlain.types;
    projected.push({...cPlain, typeIds});
  }
  return projected;
}

/** Plain row for ES: never spread Sequelize models (they carry include/parent cycles). */
function plainRow<T extends object>(row: T): Record<string, unknown> {
  const m = row as unknown as { get?: (opts: { plain: true }) => unknown };
  if (typeof m.get === 'function') {
    return m.get({ plain: true }) as Record<string, unknown>;
  }
  return { ...(row as Record<string, unknown>) };
}

function intFromLevelData(level: Level, json: any, key: 'uniqueClears'): number {
  const getter = level as unknown as { getDataValue?: (k: string) => unknown };
  const fromData = getter.getDataValue?.(key);
  if (typeof fromData === 'number' && Number.isFinite(fromData)) {
    return Math.max(0, Math.floor(fromData));
  }
  const fromJson = json[key];
  if (typeof fromJson === 'number' && Number.isFinite(fromJson)) {
    return Math.max(0, Math.floor(fromJson));
  }
  return 0;
}

export function buildLevelIndexDocument(level: Level): any {
  // toJSON() recursively serializes nested associations; plain snapshots can still hold
  // Sequelize instances when relations were injected via setDataValue (bulk index).
  const l = level.toJSON() as any;

  const songObject = l.songObject ?? null;
  const teamObject = l.teamObject ?? null;
  const legacySongForIndex = songObject
    ? getSongDisplayName({ songObject, suffix: l.suffix ?? null })
    : l.song;

  const artists = arr<any>(songObject?.credits).map((credit) => {
    const cr = plainRow(credit as object) as any;
    const a = cr?.artist;
    return {
      id: a?.id ?? null,
      name: pua(a?.name),
      avatarUrl: a?.avatarUrl ?? null,
      verificationState: a?.verificationState ?? null,
      tufVerified: a?.tufVerified === true,
      role: cr?.role ?? null,
      aliases: arr<any>(a?.aliases).map((al) => ({ alias: pua((plainRow(al as object) as any).alias ?? al) })),
    };
  });

  const team = pua(teamObject?.name);
  const sortedLevelCredits = sortLevelCredits(arr<any>(l.levelCredits));
  const creator = pua(
    formatCreatorDisplay({
      ...l,
      team,
      levelCredits: sortedLevelCredits,
    } as any),
  );

  const bpm =
    typeof l.bpm === 'number' && Number.isFinite(l.bpm) ? l.bpm : null;
  const tilecount =
    typeof l.tilecount === 'number' && Number.isFinite(l.tilecount)
      ? Math.floor(l.tilecount)
      : null;
  const levelLengthInMs =
    typeof l.levelLengthInMs === 'number' && Number.isFinite(l.levelLengthInMs)
      ? l.levelLengthInMs
      : null;
  const autoTileCount =
    typeof l.autoTileCount === 'number' && Number.isFinite(l.autoTileCount)
      ? Math.floor(l.autoTileCount)
      : null;
  const midspinCount =
    typeof l.midspinCount === 'number' && Number.isFinite(l.midspinCount)
      ? Math.floor(l.midspinCount)
      : null;

  const {
    bpm: _bpmCol,
    tilecount: _tileCol,
    levelLengthInMs: _levelLengthCol,
    autoTileCount: _autoTileCountCol,
    midspinCount: _midspinCountCol,
    ...levelRest
  } = l as any;

  return {
    ...levelRest,
    ...curationFieldsForLevelIndex(l),
    bpm,
    tilecount,
    levelLengthInMs,
    autoTileCount,
    midspinCount,
    song: pua(legacySongForIndex),
    artist: pua(l.artist),
    songId: l.songId || null,
    songPassDedupDisabled: Boolean(l.songPassDedupDisabled),
    suffix: puaOrNull(l.suffix),
    songObject: songObject
      ? {
          id: songObject.id ?? null,
          name: pua(songObject.name),
          verificationState: songObject.verificationState ?? null,
          tufVerified: songObject.tufVerified === true,
          aliases: arr<any>(songObject.aliases).map((al) => ({
            alias: pua((plainRow(al as object) as any).alias ?? al),
          })),
        }
      : null,
    artists: artists.length ? artists : null,
    team,
    videoLink: puaOrNull(l.videoLink),
    dlLink: puaOrNull(l.dlLink),
    legacyDllink: puaOrNull(l.legacyDllink),
    workshopLink: puaOrNull(l.workshopLink),
    publicComments: pua(l.publicComments ?? ''),
    description: puaOrNull(l.description),
    notes: pua(l.notes ?? ''),
    aliases: arr<any>(l.aliases).map((a) => {
      const row = plainRow(a as object);
      return {
        ...row,
        originalValue:
          row.originalValue != null ? pua(row.originalValue) : row.originalValue,
        alias: pua((row as any).alias),
      };
    }),
    creator,
    levelCredits: sortedLevelCredits.map((credit) => {
      const row = plainRow(credit as object) as any;
      const c = row?.creator;
      return {
        ...row,
        creator: c
          ? {
              ...plainRow(c as object),
              name: pua(c.name),
              creatorAliases: arr<any>(c.creatorAliases).map((al) => ({
                ...plainRow(al as object),
                name: pua((al as any)?.name ?? al),
              })),
            }
          : null,
      };
    }),
    rating: (() => {
      const r0 = arr<any>(l.ratings)[0];
      return r0 ? plainRow(r0 as object) : {};
    })(),
    teamObject: teamObject
      ? {
          ...plainRow(teamObject as object),
          name: pua(teamObject.name),
          aliases: arr<any>(teamObject.teamAliases).map((al) => ({
            ...plainRow(al as object),
            name: pua((al as any)?.name ?? al),
          })),
        }
      : null,
    ...(() => {
      const indexedCurations = projectIndexedCurations(arr<Curation>(l.curations));
      return {
        curations: indexedCurations,
        curation: indexedCurations[0] ?? null,
        isCurated: indexedCurations.some((curation) => curation.typeIds.length > 0),
      };
    })(),
    tags: projectLevelTagsForIndex(l.tags),
    uniqueClears: intFromLevelData(level, l, 'uniqueClears'),
  };
}
