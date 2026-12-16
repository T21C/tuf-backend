'use strict';

/**
 * Initial fill of curation_references from TUF Level Curation - Reference.csv.
 * Song titles were resolved to live levels that already have the matching C/O/V type.
 */

/** @type {Array<[string, string, number]>} [curationTypeName, typeLabel, levelId] */
const SEED = [
  // C0
  ["C0", "Balancing issues", 3042],
  ["C0", "Balancing issues", 50],
  ["C0", "Balancing issues", 151],
  ["C0", "Balancing issues", 512],
  ["C0", "Balancing issues", 359],
  ["C0", "Balancing issues", 3776],
  ["C0", "Balancing issues", 84],
  ["C0", "Basic patterns / Play method", 443],
  ["C0", "Basic patterns / Play method", 3093],
  ["C0", "Basic patterns / Play method", 3082],
  // C1
  ["C1", "Planetary", 967],
  ["C1", "Galactic", 793],
  ["C1", "Universal", 1221],
  ["C1", "Planetary", 2971],
  ["C1", "Galactic", 564],
  ["C1", "Universal", 11],
  ["C1", "Planetary", 2924],
  ["C1", "Galactic", 5333],
  ["C1", "Universal", 14],
  ["C1", "Planetary", 7099],
  ["C1", "Universal", 1],
  ["C1", "Planetary", 1137],
  ["C1", "Galactic", 853],
  ["C1", "Universal", 5],
  ["C1", "Planetary", 2925],
  ["C1", "Galactic", 1828],
  ["C1", "Universal", 4748],
  ["C1", "Planetary", 6530],
  ["C1", "Galactic", 321],
  ["C1", "Universal", 60],
  ["C1", "Planetary", 3037],
  ["C1", "Galactic", 3630],
  ["C1", "Universal", 169],
  ["C1", "Planetary", 3013],
  ["C1", "Galactic", 855],
  ["C1", "Universal", 10],
  ["C1", "Planetary", 5665],
  ["C1", "Galactic", 1167],
  ["C1", "Universal", 449],
  // C2
  ["C2", "Planetary", 2993],
  ["C2", "Galactic", 256],
  ["C2", "Universal", 7805],
  ["C2", "Planetary", 7466],
  ["C2", "Galactic", 12512],
  ["C2", "Universal", 4797],
  ["C2", "Planetary", 852],
  ["C2", "Galactic", 5565],
  ["C2", "Universal", 10002],
  ["C2", "Planetary", 11512],
  ["C2", "Galactic", 6158],
  ["C2", "Universal", 7032],
  ["C2", "Planetary", 10607],
  ["C2", "Galactic", 3764],
  ["C2", "Universal", 87],
  ["C2", "Planetary", 12550],
  ["C2", "Galactic", 12377],
  ["C2", "Universal", 5353],
  ["C2", "Planetary", 7298],
  ["C2", "Galactic", 11818],
  ["C2", "Universal", 11383],
  ["C2", "Planetary", 5667],
  ["C2", "Galactic", 10418],
  ["C2", "Universal", 3531],
  ["C2", "Planetary", 6517],
  ["C2", "Galactic", 10720],
  ["C2", "Universal", 8054],
  ["C2", "Planetary", 5657],
  ["C2", "Galactic", 262],
  ["C2", "Universal", 2856],
  ["C2", "Galactic", 11919],
  ["C2", "Universal", 5721],
  ["C2", "Universal", 32],
  ["C2", "Universal", 5017],
  ["C2", "Universal", 6206],
  ["C2", "Universal", 1637],
  ["C2", "Universal", 11003],
  ["C2", "Universal", 3763],
  ["C2", "Universal", 3774],
  // C3
  ["C3", "", 11753],
  ["C3", "", 10708],
  ["C3", "", 5376],
  ["C3", "", 3606],
  ["C3", "", 12380],
  ["C3", "", 6968],
  // O1
  ["O1", "", 7256],
  ["O1", "", 9565],
  ["O1", "", 11927],
  ["O1", "", 15892],
  ["O1", "", 8208],
  // O2
  ["O2", "", 11823],
  ["O2", "", 5155],
  ["O2", "", 15219],
  ["O2", "", 8966],
  // O3
  ["O3", "", 11885],
  ["O3", "", 6286],
  ["O3", "", 10463],
  ["O3", "", 16146],
  // V0
  ["V0", "No vfx", 11143],
  ["V0", "3:49", 6492],
  ["V0", "eye strain", 10452],
  ["V0", "background.png", 3082],
  ["V0", "background.png", 3042],
  ["V0", "background.png", 10187],
  // V1
  ["V1", "", 10708],
  ["V1", "", 33],
  ["V1", "", 6505],
  ["V1", "", 16],
  ["V1", "", 8051],
  ["V1", "", 6496],
  ["V1", "", 111],
  // V2
  ["V2", "", 67],
  ["V2", "", 12377],
  ["V2", "", 10671],
  ["V2", "", 9995],
  ["V2", "", 421],
  ["V2", "", 975],
  ["V2", "", 974],
  ["V2", "", 2247],
  ["V2", "", 3514],
  ["V2", "", 3744],
  // V3
  ["V3", "", 3765],
  ["V3", "", 8018],
  ["V3", "", 10004],
  ["V3", "", 15502],
  ["V3", "", 16944],
];

async function invalidateCurationReferencesCache() {
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) return;
  try {
    const {createClient} = require('redis');
    const client = createClient({url: redisUrl});
    client.on('error', () => {});
    await client.connect();
    const tagKey = 'cache:tags:curation-references:all';
    const keys = await client.sMembers(tagKey);
    if (keys.length) {
      await Promise.all(keys.map((key) => client.del(key)));
    }
    await client.del(tagKey);
    await client.quit();
  } catch (error) {
    console.warn('[curation-references seed] cache invalidation skipped:', error?.message || error);
  }
}

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      const tables = await queryInterface.showAllTables();
      const names = tables.map((t) => (typeof t === 'string' ? t : t.tableName || t.name));
      if (!names.includes('curation_references') || !names.includes('curation_types')) {
        await transaction.commit();
        return;
      }

      const [types] = await queryInterface.sequelize.query(
        'SELECT id, name FROM curation_types',
        {transaction},
      );
      const typeIdByName = Object.fromEntries(types.map((row) => [row.name, Number(row.id)]));

      const wantedIds = [...new Set(SEED.map((row) => row[2]))];
      const [levels] = wantedIds.length
        ? await queryInterface.sequelize.query(
            'SELECT id FROM levels WHERE isDeleted = 0 AND id IN (:ids)',
            {replacements: {ids: wantedIds}, transaction},
          )
        : [[]];
      const existingLevelIds = new Set(levels.map((row) => Number(row.id)));

      const now = new Date();
      const rows = [];
      const seenPairs = new Set();
      for (const [typeName, typeLabel, levelId] of SEED) {
        const curationTypeId = typeIdByName[typeName];
        if (!curationTypeId || !existingLevelIds.has(levelId)) continue;
        const pairKey = `${curationTypeId}:${levelId}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        rows.push({
          curationTypeId,
          levelId,
          type: typeLabel || null,
          createdAt: now,
          updatedAt: now,
        });
      }

      if (rows.length) {
        await queryInterface.bulkInsert('curation_references', rows, {
          transaction,
          ignoreDuplicates: true,
        });
      }

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }

    await invalidateCurationReferencesCache();
  },

  async down(queryInterface) {
    const transaction = await queryInterface.sequelize.transaction();
    try {
      const tables = await queryInterface.showAllTables();
      const names = tables.map((t) => (typeof t === 'string' ? t : t.tableName || t.name));
      if (!names.includes('curation_references') || !names.includes('curation_types')) {
        await transaction.commit();
        return;
      }

      const [types] = await queryInterface.sequelize.query(
        'SELECT id, name FROM curation_types',
        {transaction},
      );
      const typeIdByName = Object.fromEntries(types.map((row) => [row.name, Number(row.id)]));

      const pairs = [];
      for (const [typeName, , levelId] of SEED) {
        const curationTypeId = typeIdByName[typeName];
        if (curationTypeId) {
          pairs.push([curationTypeId, levelId]);
        }
      }
      if (pairs.length) {
        await queryInterface.sequelize.query(
          `DELETE FROM curation_references
           WHERE (curationTypeId, levelId) IN (${pairs.map(() => '(?, ?)').join(', ')})`,
          {replacements: pairs.flat(), transaction},
        );
      }

      await transaction.commit();
    } catch (error) {
      await transaction.rollback();
      throw error;
    }
  },
};
