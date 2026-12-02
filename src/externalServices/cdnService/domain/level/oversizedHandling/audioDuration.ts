import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { parseFile } from 'music-metadata';

export type AudioProbe = {
  byteSize: number;
  sha256: string;
  durationMs: number | null;
  sampleRate: number | null;
  channels: number | null;
  codec: string | null;
};

type AudioHeader = Pick<AudioProbe, 'durationMs' | 'sampleRate' | 'channels' | 'codec'>;

const EMPTY_HEADER: AudioHeader = {
  durationMs: null,
  sampleRate: null,
  channels: null,
  codec: null,
};

function finiteInt(value: unknown, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const rounded = Math.round(value);
  if (rounded <= 0 || rounded > max) return null;
  return rounded;
}

async function hashFile(localAudioPath: string): Promise<{ byteSize: number; sha256: string }> {
  const info = await stat(localAudioPath);
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(localAudioPath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return { byteSize: info.size, sha256: hash.digest('hex') };
}

/**
 * Header facts for one audio file. Duration uses music-metadata's header parse
 * and does not decode the samples.
 */
export async function readAudioHeader(localAudioPath: string): Promise<AudioHeader> {
  const meta = await parseFile(localAudioPath, { duration: true });
  const format = meta.format;
  const seconds = format.duration;
  const durationMs = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
    ? Math.round(seconds * 1000)
    : null;
  const codecSource = format.codec || format.container;
  const codec = typeof codecSource === 'string' && codecSource.trim()
    ? codecSource.trim().slice(0, 32)
    : null;
  return {
    durationMs,
    sampleRate: finiteInt(format.sampleRate, 1_000_000),
    channels: finiteInt(format.numberOfChannels, 32),
    codec,
  };
}

/**
 * Read raw audio duration (ms) from a local file.
 * Uses header-based parsing; does not load the entire file into memory.
 */
export async function readAudioDurationMs(localAudioPath: string): Promise<number | null> {
  try {
    const header = await readAudioHeader(localAudioPath);
    return header.durationMs;
  } catch {
    return null;
  }
}

/** Hash the file and read its header. A header failure still returns the hash. */
export async function probeAudioFile(localAudioPath: string): Promise<AudioProbe> {
  const hashed = await hashFile(localAudioPath);
  try {
    const header = await readAudioHeader(localAudioPath);
    return { ...hashed, ...header };
  } catch {
    return { ...hashed, ...EMPTY_HEADER };
  }
}
