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

test('Time Machine stays empty when one creator uploaded one file twice', () => {
  const timeMachine: DurationObservation[] = [
    { durationMs: 277211, sha256: 'time', creatorIds: [3168] },
    { durationMs: 277211, sha256: 'time', creatorIds: [3168] },
  ];
  assert.deepEqual(agreeSongDuration(timeMachine), { durationMs: null, spreadMs: null });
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
