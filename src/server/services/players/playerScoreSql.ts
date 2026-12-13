/**
 * Ranked, general, and total score SQL. Kept free of DB/env imports so contract
 * tests can load it in isolation.
 *
 * Ranked: live visible passes with isDuplicate = false, best per level.
 * General: every live visible pass, no isDuplicate filter.
 * Total: best pass per level from every live visible pass, no isDuplicate filter.
 *
 * Optional binds:
 *   :playerIds         — list of player IDs (player-scoped query only)
 *   :cutoff            — NULL, or vidUploadTime upper bound
 *   :excludedLevelIds  — list of level IDs to exclude, or NULL
 *   :excludedPassIds   — list of pass IDs to exclude, or NULL
 *   :cdnPrefix / :cdnPrefixAlias — domestic CDN URL prefixes
 */

function sqlDlLinkIsDomesticCdn(columnSql: string): string {
  return `(${columnSql} IS NOT NULL AND ${columnSql} != '' AND ${columnSql} != 'removed' AND (${columnSql} LIKE CONCAT(:cdnPrefix, '%') OR ${columnSql} LIKE CONCAT(:cdnPrefixAlias, '%')))`;
}

/** Live/visible pass filters, without `isDuplicate`. */
export const GENERAL_SCORE_PASS_JOINS = `
    FROM passes p
    INNER JOIN levels l ON p.levelId = l.id
    INNER JOIN difficulties d ON l.diffId = d.id
`;

export const GENERAL_SCORE_PASS_WHERE = `
      p.isDeleted = false
      AND l.isDeleted = false
      AND p.isHidden = false
`;

/** Ranked snapshot keeps only non-duplicate live passes. */
export const RANKED_PASS_DUPLICATE_FILTER = 'IFNULL(isDuplicate, 0) = 0';

function eligiblePassesCte(restrictToPlayerIds: boolean): string {
  const playerFilter = restrictToPlayerIds
    ? `
      AND p.playerId IN (:playerIds)`
    : '';
  return `EligiblePasses AS (
    SELECT
      p.id,
      p.playerId,
      p.levelId,
      p.scoreV2,
      p.accuracy,
      p.isWorldsFirst,
      p.isWorldsFirstPP,
      p.is12K,
      p.isDuplicate,
      l.diffId,
      COALESCE(NULLIF(l.baseScore, 0), d.baseScore, 0) AS baseScore,
      COALESCE(NULLIF(l.ppBaseScore, 0), NULLIF(l.baseScore, 0), d.baseScore, 0) AS ppBaseScore,
      d.sortOrder,
      d.type,
      d.name,
      CASE
        WHEN IFNULL(l.isExternallyAvailable, 0) = 1 THEN 'Available (Flag)'
        WHEN ${sqlDlLinkIsDomesticCdn('l.dlLink')} THEN 'Available (CDN)'
        ELSE 'Not Available'
      END COLLATE utf8mb4_0900_ai_ci AS availability_status
    ${GENERAL_SCORE_PASS_JOINS}
    WHERE ${GENERAL_SCORE_PASS_WHERE}${playerFilter}
      AND (:cutoff IS NULL OR p.vidUploadTime <= :cutoff)
      AND (:excludedLevelIds IS NULL OR p.levelId NOT IN (:excludedLevelIds))
      AND (:excludedPassIds IS NULL OR p.id NOT IN (:excludedPassIds))
  )`;
}

const PLAYER_SCORE_AGGREGATE_CTES = `
  PassesSnapshot AS (
    SELECT * FROM EligiblePasses WHERE ${RANKED_PASS_DUPLICATE_FILTER}
  ),
  PassesData AS (
    SELECT
      p.playerId,
      p.levelId,
      p.availability_status,
      MAX(p.isWorldsFirst) as isWorldsFirst,
      MAX(p.isWorldsFirstPP) as isWorldsFirstPP,
      MAX(p.is12K) as is12K,
      MAX(p.accuracy) as accuracy,
      MAX(p.scoreV2) as scoreV2
    FROM PassesSnapshot p
    GROUP BY p.playerId, p.levelId
  ),
  GeneralPassesData AS (
    SELECT
      p.playerId,
      p.levelId,
      SUM(p.scoreV2) as levelScore
    FROM EligiblePasses p
    GROUP BY p.playerId, p.levelId
  ),
  UniqueLevelPasses AS (
    SELECT
      p.playerId,
      p.levelId,
      MAX(p.scoreV2) as scoreV2
    FROM EligiblePasses p
    GROUP BY p.playerId, p.levelId
  ),
  RankedScores AS (
    SELECT
      p.playerId,
      p.scoreV2,
      ROW_NUMBER() OVER (PARTITION BY p.playerId ORDER BY p.scoreV2 DESC) as rank_num
    FROM PassesData p
    WHERE p.availability_status != 'Not Available'
  ),
  RankedScoreCalc AS (
    SELECT
      rs.playerId,
      SUM(rs.scoreV2 * POW(0.9, rs.rank_num - 1)) as rankedScore
    FROM RankedScores rs
    WHERE rs.rank_num <= 20
    GROUP BY rs.playerId
  ),
  GeneralScoreCalc AS (
    SELECT
      p.playerId,
      SUM(p.levelScore) as generalScore
    FROM GeneralPassesData p
    GROUP BY p.playerId
  ),
  TotalScoreV2Calc AS (
    SELECT
      p.playerId,
      SUM(p.scoreV2) as totalScoreV2
    FROM UniqueLevelPasses p
    GROUP BY p.playerId
  ),
  PPScoreCalc AS (
    SELECT
      p.playerId,
      SUM(p.scoreV2) as ppScore
    FROM PassesData p
    WHERE p.accuracy = 1.0
    GROUP BY p.playerId
  ),
  WFScoreCalc AS (
    SELECT
      p.playerId,
      SUM(ps.baseScore) as wfScore
    FROM PassesData p
    JOIN PassesSnapshot ps ON p.playerId = ps.playerId AND p.levelId = ps.levelId
    WHERE p.isWorldsFirst = true
    GROUP BY p.playerId
  ),
  WFPPScoreCalc AS (
    SELECT
      p.playerId,
      SUM(ps.ppBaseScore) as wfPPScore
    FROM PassesData p
    JOIN PassesSnapshot ps ON p.playerId = ps.playerId AND p.levelId = ps.levelId
    WHERE p.isWorldsFirstPP = true
    GROUP BY p.playerId
  ),
  Score12KCalc AS (
    SELECT
      ranked.playerId,
      SUM(ranked.scoreV2 * POW(0.9, ranked.rank_num - 1)) as score12K
    FROM (
      SELECT
        p.playerId,
        p.scoreV2,
        ROW_NUMBER() OVER (PARTITION BY p.playerId ORDER BY p.scoreV2 DESC) as rank_num
      FROM PassesData p
      WHERE p.is12K = true
    ) ranked
    WHERE ranked.rank_num <= 20
    GROUP BY ranked.playerId
  ),
  AverageXaccCalc AS (
    SELECT
      ranked.playerId,
      AVG(ranked.accuracy) as averageXacc
    FROM (
      SELECT
        p.playerId,
        p.accuracy,
        ROW_NUMBER() OVER (PARTITION BY p.playerId ORDER BY p.scoreV2 DESC) as rank_num
      FROM PassesData p
    ) ranked
    WHERE ranked.rank_num <= 20
    GROUP BY ranked.playerId
  ),
  UniversalPassCountCalc AS (
    SELECT
      p.playerId,
      COUNT(DISTINCT p.levelId) as universalPassCount
    FROM PassesData p
    JOIN PassesSnapshot ps ON p.playerId = ps.playerId AND p.levelId = ps.levelId
    WHERE ps.name LIKE 'U%'
    AND ps.type = 'PGU'
    GROUP BY p.playerId
  ),
  WorldsFirstCountCalc AS (
    SELECT
      p.playerId,
      COUNT(*) as worldsFirstCount
    FROM PassesData p
    WHERE p.isWorldsFirst = true
    GROUP BY p.playerId
  ),
  WorldsFirstPPCountCalc AS (
    SELECT
      p.playerId,
      COUNT(*) as worldsFirstPPCount
    FROM PassesData p
    WHERE p.isWorldsFirstPP = true
    GROUP BY p.playerId
  ),
  TopDiffId AS (
    SELECT playerId, diffId
    FROM (
      SELECT
        p.playerId,
        ps.diffId,
        ROW_NUMBER() OVER (
          PARTITION BY p.playerId
          ORDER BY ps.sortOrder DESC, ps.diffId DESC
        ) AS rn
      FROM PassesData p
      JOIN PassesSnapshot ps
        ON p.playerId = ps.playerId
       AND p.levelId = ps.levelId
      WHERE ps.type = 'PGU'
    ) ranked
    WHERE rn = 1
  ),
  TopDiff12kId AS (
    SELECT playerId, diffId
    FROM (
      SELECT
        p.playerId,
        ps.diffId,
        ROW_NUMBER() OVER (
          PARTITION BY p.playerId
          ORDER BY ps.sortOrder DESC, ps.diffId DESC
        ) AS rn
      FROM PassesData p
      JOIN PassesSnapshot ps
        ON p.playerId = ps.playerId
       AND p.levelId = ps.levelId
      WHERE ps.type = 'PGU'
        AND p.is12K = true
    ) ranked
    WHERE rn = 1
  ),
  TotalPassesCalc AS (
    SELECT
      p.playerId,
      COUNT(*) as totalPasses
    FROM UniqueLevelPasses p
    GROUP BY p.playerId
  ),
  StatsRows AS (
    SELECT
      p.playerId as id,
      COALESCE(rs.rankedScore, 0) as rankedScore,
      COALESCE(gs.generalScore, 0) as generalScore,
      COALESCE(tsv2.totalScoreV2, 0) as totalScoreV2,
      COALESCE(ps.ppScore, 0) as ppScore,
      COALESCE(wfs.wfScore, 0) as wfScore,
      COALESCE(wfpp.wfPPScore, 0) as wfPPScore,
      COALESCE(s12k.score12K, 0) as score12K,
      COALESCE(axc.averageXacc, 0) as averageXacc,
      COALESCE(upc.universalPassCount, 0) as universalPassCount,
      COALESCE(wfc.worldsFirstCount, 0) as worldsFirstCount,
      COALESCE(wfppc.worldsFirstPPCount, 0) as worldsFirstPPCount,
      COALESCE(tdi.diffId, 0) as topDiffId,
      COALESCE(td12k.diffId, 0) as top12kDiffId,
      COALESCE(tpc.totalPasses, 0) as totalPasses,
      NOW() as lastUpdated,
      NOW() as createdAt,
      NOW() as updatedAt
    FROM (
      SELECT playerId FROM PassesData
      UNION
      SELECT playerId FROM GeneralPassesData
    ) p
    LEFT JOIN RankedScoreCalc rs ON rs.playerId = p.playerId
    LEFT JOIN GeneralScoreCalc gs ON gs.playerId = p.playerId
    LEFT JOIN TotalScoreV2Calc tsv2 ON tsv2.playerId = p.playerId
    LEFT JOIN PPScoreCalc ps ON ps.playerId = p.playerId
    LEFT JOIN WFScoreCalc wfs ON wfs.playerId = p.playerId
    LEFT JOIN WFPPScoreCalc wfpp ON wfpp.playerId = p.playerId
    LEFT JOIN Score12KCalc s12k ON s12k.playerId = p.playerId
    LEFT JOIN AverageXaccCalc axc ON axc.playerId = p.playerId
    LEFT JOIN UniversalPassCountCalc upc ON upc.playerId = p.playerId
    LEFT JOIN WorldsFirstCountCalc wfc ON wfc.playerId = p.playerId
    LEFT JOIN WorldsFirstPPCountCalc wfppc ON wfppc.playerId = p.playerId
    LEFT JOIN TopDiffId tdi ON tdi.playerId = p.playerId
    LEFT JOIN TopDiff12kId td12k ON td12k.playerId = p.playerId
    LEFT JOIN TotalPassesCalc tpc ON tpc.playerId = p.playerId
  )
`;

export function buildPlayerScoreSql(restrictToPlayerIds: boolean): string {
  return `
  WITH
  ${eligiblePassesCte(restrictToPlayerIds)},
${PLAYER_SCORE_AGGREGATE_CTES}
  SELECT
    id,
    rankedScore,
    generalScore,
    totalScoreV2,
    ppScore,
    wfScore,
    wfPPScore,
    score12K,
    averageXacc,
    universalPassCount,
    worldsFirstCount,
    worldsFirstPPCount,
    topDiffId,
    top12kDiffId,
    totalPasses,
    lastUpdated,
    createdAt,
    updatedAt
  FROM StatsRows
`;
}

export const playerStatsQuery = buildPlayerScoreSql(true);

export const historicalPlayerStatsAtCutoffSql = `
  WITH
  ${eligiblePassesCte(false)},
${PLAYER_SCORE_AGGREGATE_CTES},
  Eligible AS (
    SELECT
      s.id,
      s.rankedScore,
      s.generalScore,
      s.totalPasses
    FROM StatsRows s
    INNER JOIN players pl ON pl.id = s.id AND pl.isBanned = false
    WHERE s.totalPasses > 0 OR s.generalScore > 0
  )
  SELECT
    e.id AS playerId,
    e.rankedScore,
    e.generalScore,
    RANK() OVER (ORDER BY e.rankedScore DESC) AS rankedScoreRank,
    RANK() OVER (ORDER BY e.generalScore DESC) AS generalScoreRank
  FROM Eligible e
`;
