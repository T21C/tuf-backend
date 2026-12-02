import assert from 'node:assert/strict';
import test from 'node:test';
import { agreeSongDuration, type DurationObservation } from './songDurationAgreement.js';

function copies(
  count: number,
  durationMs: number,
  sha256: string,
  creatorStart: number,
): DurationObservation[] {
  return Array.from({ length: count }, (_, index) => ({
    durationMs,
    sha256,
    creatorIds: [creatorStart + index],
  }));
}

test('Invitation to the Other, 777, and Dream By Coma publish one tight group', () => {
  const invitation = [
    ...copies(14, 204281, 'invite-a', 1),
    ...copies(1, 204281, 'invite-b', 15),
    ...copies(1, 203558, 'invite-c', 16),
  ];
  assert.deepEqual(agreeSongDuration(invitation), { durationMs: 204281, spreadMs: 723 });

  const seven = [
    ...copies(8, 126000, 'seven-a', 1),
    ...copies(2, 126096, 'seven-b', 9),
    ...copies(1, 126317, 'seven-c', 11),
  ];
  assert.deepEqual(agreeSongDuration(seven), { durationMs: 126000, spreadMs: 317 });

  const dream = [
    ...copies(3, 155385, 'dream-a', 1),
    ...copies(2, 155385, 'dream-b', 4),
    ...copies(3, 155609, 'dream-c', 6),
    ...copies(1, 155655, 'dream-d', 9),
  ];
  assert.deepEqual(agreeSongDuration(dream), { durationMs: 155385, spreadMs: 270 });
});

test('one measured file publishes, including a creator uploading it twice', () => {
  const onlyChart: DurationObservation[] = [
    { durationMs: 180000, sha256: 'only', creatorIds: [4] },
  ];
  assert.deepEqual(agreeSongDuration(onlyChart), { durationMs: 180000, spreadMs: 0 });

  const timeMachine: DurationObservation[] = [
    { durationMs: 277211, sha256: 'time', creatorIds: [3168] },
    { durationMs: 277211, sha256: 'time', creatorIds: [3168] },
  ];
  assert.deepEqual(agreeSongDuration(timeMachine), { durationMs: 277211, spreadMs: 0 });

  const sameFileTwoCharters: DurationObservation[] = [
    { durationMs: 277211, sha256: 'time', creatorIds: [1] },
    { durationMs: 277211, sha256: 'time', creatorIds: [2] },
  ];
  assert.deepEqual(agreeSongDuration(sameFileTwoCharters), { durationMs: 277211, spreadMs: 0 });
});

test('Crystallized publishes nothing when two full masters both have support', () => {
  const crystallized = [
    ...copies(14, 269524, 'crystal-a', 1),
    ...copies(1, 269524, 'crystal-b', 15),
    ...copies(7, 269655, 'crystal-c', 16),
    { durationMs: 277304, sha256: 'crystal-long-a', creatorIds: [30] },
    { durationMs: 277304, sha256: 'crystal-long-a', creatorIds: [30] },
    { durationMs: 277072, sha256: 'crystal-long-b', creatorIds: [31] },
    { durationMs: 277304, sha256: 'crystal-long-c', creatorIds: [32] },
    { durationMs: 134316, sha256: 'crystal-cut-a', creatorIds: [40] },
    { durationMs: 131724, sha256: 'crystal-cut-b', creatorIds: [41] },
  ];
  assert.deepEqual(agreeSongDuration(crystallized), { durationMs: null, spreadMs: null });
});

test('1KARUGA publishes the full file and ignores one-hash cuts', () => {
  const full = [
    ...copies(2, 346688, 'karu-a', 1),
    ...copies(8, 346737, 'karu-b', 3),
    ...copies(8, 346941, 'karu-c', 11),
    ...copies(1, 346941, 'karu-d', 19),
    ...copies(2, 347609, 'karu-e', 20),
  ];
  const cut = [
    { durationMs: 205716, sha256: 'karu-cut', creatorIds: [101, 102, 103, 104, 105] },
    { durationMs: 205716, sha256: 'karu-cut', creatorIds: [101, 102, 103, 104, 105] },
    { durationMs: 131720, sha256: 'karu-short', creatorIds: [200] },
  ];
  assert.deepEqual(agreeSongDuration([...full, ...cut]), { durationMs: 346941, spreadMs: 921 });
});

test('a clear cut loses and two close single charts publish nothing', () => {
  const cut = [
    { durationMs: 300000, sha256: 'full', creatorIds: [1] },
    { durationMs: 100000, sha256: 'edit', creatorIds: [2] },
  ];
  assert.deepEqual(agreeSongDuration(cut), { durationMs: 300000, spreadMs: 0 });

  const close = [
    { durationMs: 160931, sha256: 'a', creatorIds: [1] },
    { durationMs: 157483, sha256: 'b', creatorIds: [2] },
  ];
  assert.deepEqual(agreeSongDuration(close), { durationMs: null, spreadMs: null });
});

test('a charter majority on one file beats a much longer singleton', () => {
  const popular = copies(5, 146000, 'short', 1);
  const longer = [{ durationMs: 418000, sha256: 'long', creatorIds: [99] }];
  assert.deepEqual(agreeSongDuration([...popular, ...longer]), { durationMs: 146000, spreadMs: 0 });
});

test('two one-hash camps in the ambiguous band publish nothing', () => {
  const camps = [
    ...copies(3, 269000, 'a', 1),
    ...copies(3, 277000, 'b', 10),
  ];
  assert.deepEqual(agreeSongDuration(camps), { durationMs: null, spreadMs: null });
});

test('a strong group is not replaced by a nearby one-hash camp', () => {
  const strong = [
    ...copies(2, 200000, 'a', 1),
    ...copies(2, 200000, 'b', 3),
  ];
  const camp = copies(6, 205000, 'c', 20);
  assert.deepEqual(agreeSongDuration([...strong, ...camp]), { durationMs: 200000, spreadMs: 0 });
});

test('a doubled export with fewer copies does not replace the original', () => {
  const original = [
    ...copies(2, 100000, 'orig-a', 1),
    ...copies(2, 100000, 'orig-b', 3),
  ];
  const doubled = [
    ...copies(1, 200000, 'loop-a', 10),
    ...copies(1, 200000, 'loop-b', 11),
  ];
  assert.deepEqual(agreeSongDuration([...original, ...doubled]), { durationMs: 100000, spreadMs: 0 });
});
