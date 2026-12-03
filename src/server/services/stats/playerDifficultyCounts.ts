/** The profile counts WF passes; the public badge panel lists distinct visible levels. */
function countsSql(forBadgePanel: boolean) {
  return `
  SELECT l.diffId, d.type AS diffType, COUNT(*) AS cnt,
    COUNT(DISTINCT p.levelId) AS cntNoDupes,
    ${forBadgePanel
      ? 'COUNT(DISTINCT CASE WHEN p.isWorldsFirst = 1 THEN p.levelId END)'
      : 'SUM(CASE WHEN p.isWorldsFirst = 1 THEN 1 ELSE 0 END)'} AS cntWf,
    SUM(CASE WHEN p.isWorldsFirstPP = 1 THEN 1 ELSE 0 END) AS cntWfpp,
    SUM(CASE WHEN p.isWorldsFirst = 1 AND p.isWorldsFirstPP = 1 THEN 1 ELSE 0 END) AS cntWfAndPp
  FROM passes p
  INNER JOIN levels l ON l.id = p.levelId AND IFNULL(l.isDeleted, 0) = 0
    ${forBadgePanel ? 'AND IFNULL(l.isHidden, 0) = 0' : ''}
  INNER JOIN difficulties d ON d.id = l.diffId
  WHERE p.playerId = :playerId AND IFNULL(p.isDeleted, 0) = 0
    AND (:includeHidden = 1 OR IFNULL(p.isHidden, 0) = 0)
  GROUP BY l.diffId, d.type
`;
}

export const playerDifficultyCountsSql = countsSql(false);
export const publicBadgeDifficultyCountsSql = countsSql(true);
