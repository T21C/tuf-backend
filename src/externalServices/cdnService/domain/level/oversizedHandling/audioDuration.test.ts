import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { probeAudioFile } from './audioDuration.js';

function wavSilence(sampleRate: number, seconds: number): Buffer {
  const samples = sampleRate * seconds;
  const dataSize = samples;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate, 28);
  buffer.writeUInt16LE(1, 32);
  buffer.writeUInt16LE(8, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

test('probeAudioFile reads header duration and hashes the file', async () => {
  const wav = wavSilence(8000, 1);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'audio-probe-'));
  const filePath = path.join(dir, 'silence.wav');
  try {
    await fs.writeFile(filePath, wav);
    const probe = await probeAudioFile(filePath);
    assert.equal(probe.byteSize, wav.length);
    assert.equal(probe.sha256, createHash('sha256').update(wav).digest('hex'));
    assert.equal(probe.durationMs, 1000);
    assert.equal(probe.sampleRate, 8000);
    assert.equal(probe.channels, 1);
    assert.ok(probe.codec);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
