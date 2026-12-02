import { Op, type WhereOptions } from 'sequelize';
import { parseDurationSearchConstraint } from '@/misc/utils/data/searchHelpers.js';

export type DurationSearchTerm = {
  value: string;
  isNot: boolean;
};

type DurationSearchGroup = {
  terms: Array<{ field: string; value: string; isNot: boolean }>;
};

export type SongDurationSearch =
  | { status: 'none' }
  | { status: 'impossible' }
  | { status: 'where'; where: WhereOptions };

const RANGE_OPS = {
  gt: Op.gt,
  gte: Op.gte,
  lt: Op.lt,
  lte: Op.lte,
} as const;

type RangeOp = keyof typeof RANGE_OPS;

function inverted(op: RangeOp): RangeOp {
  switch (op) {
    case 'gt': return 'lte';
    case 'gte': return 'lt';
    case 'lt': return 'gte';
    case 'lte': return 'gt';
    default: return op;
  }
}

function whereForTerm(term: DurationSearchTerm): WhereOptions | null {
  const parsed = parseDurationSearchConstraint(term.value);
  if (!parsed) return null;
  if (parsed.kind === 'term') {
    return { durationMs: { [term.isNot ? Op.ne : Op.eq]: parsed.n } };
  }
  const range: Record<symbol, number> = {};
  for (const [key, value] of Object.entries(parsed.bounds)) {
    if (typeof value !== 'number') continue;
    const op = key as RangeOp;
    range[RANGE_OPS[term.isNot ? inverted(op) : op]] = value;
  }
  return { durationMs: range };
}

export function songDurationTerms(groups: DurationSearchGroup[]): DurationSearchTerm[] {
  const terms: DurationSearchTerm[] = [];
  for (const group of groups) {
    for (const term of group.terms) {
      if (term.field === 'time') terms.push({ value: term.value, isNot: term.isNot });
    }
  }
  return terms;
}

/**
 * `time:` on the song list uses the same duration syntax as level chart length.
 * Every term is combined with AND. An unparseable term matches nothing.
 * Songs with no stored length never match.
 */
export function songDurationSearchWhere(terms: DurationSearchTerm[]): SongDurationSearch {
  if (terms.length === 0) return { status: 'none' };
  const parts: WhereOptions[] = [];
  for (const term of terms) {
    const where = whereForTerm(term);
    if (!where) return { status: 'impossible' };
    parts.push(where);
  }
  if (parts.length === 1) return { status: 'where', where: parts[0]! };
  return { status: 'where', where: { [Op.and]: parts } };
}
