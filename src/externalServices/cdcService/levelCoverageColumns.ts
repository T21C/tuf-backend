const columns = new Set(['diffId', 'levelLengthInMs', 'isHidden', 'isDeleted']);
export type SparseLevelColumns = { before: string[]; after: string[] };

/** ZongJi gives omitted columns and SQL NULL the same value. Its wire bitmaps distinguish them. */
export function sparseLevelColumns(event: {
  tableId: number; tableMap: Record<number, { tableName: string; columnSchemas: { COLUMN_NAME: string }[] }>;
  columns_present_bitmap?: Uint8Array; columns_present_bitmap2?: Uint8Array;
}, hasAfter: boolean): SparseLevelColumns | undefined {
  const table = event.tableMap[event.tableId];
  if (table?.tableName !== 'levels' || !event.columns_present_bitmap) return;
  const present = (bitmap?: Uint8Array) => table.columnSchemas
    .filter(({ COLUMN_NAME }, i) => columns.has(COLUMN_NAME) && bitmap && (bitmap[i >> 3] & (1 << (i % 8))))
    .map(({ COLUMN_NAME }) => COLUMN_NAME);
  const before = present(event.columns_present_bitmap);
  const after = present(event.columns_present_bitmap2);
  if (before.length === columns.size && (!hasAfter || after.length === columns.size)) return;
  return { before, after };
}
