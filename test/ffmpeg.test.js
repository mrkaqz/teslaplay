// Runs the real ffmpeg conversion and checks that picture and sound cover the same stretch of
// the source. Skipped where ffmpeg isn't installed; the CI build has it.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFfmpegArgs, findKeyframe, seekPoint } from '../server/stream.js';

const hasFfmpeg = !spawnSync('ffmpeg', ['-version']).error;

describe.skipIf(!hasFfmpeg)('ffmpeg output', () => {
  let dir;
  let source;

  // Like a downloaded file: 30s of H.264 with a keyframe every 5s and B-frames, plus Opus audio.
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'tp-ffmpeg-'));
    source = join(dir, 'source.mkv');
    execFileSync('ffmpeg', ['-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=30',
      '-c:v', 'libx264', '-g', '150', '-keyint_min', '150', '-sc_threshold', '0', '-bf', '2', '-pix_fmt', 'yuv420p',
      '-c:a', 'libopus', source]);
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function measure(args, name) {
    const out = join(dir, name);
    writeFileSync(out, execFileSync('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 }));
    const packets = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-of', 'json', '-show_entries', 'packet=codec_type,pts_time', out], { maxBuffer: 64 * 1024 * 1024 })).packets;
    const track = (type) => {
      // From timestamps: ffprobe gives no packet duration for Opus here.
      const times = packets.filter((p) => p.codec_type === type).map((p) => Number(p.pts_time));
      const first = Math.min(...times);
      const sorted = times.sort((a, b) => a - b);
      // A hole in the sound (one packet "lasting" seconds) stalls the player.
      const gap = Math.max(...sorted.slice(1).map((t, i) => t - sorted[i]));
      return { first, seconds: Math.max(...times) - first, gap };
    };
    const video = track('video');
    const audio = track('audio');
    console.log(`${name}: video ${video.seconds.toFixed(2)}s from ${video.first.toFixed(3)}, audio ${audio.seconds.toFixed(2)}s from ${audio.first.toFixed(3)}`);
    return { video, audio };
  }

  it('finds the keyframe a seek starts from', async () => {
    expect(await findKeyframe(source, 12.3)).toBeCloseTo(10, 1);
    // Not exactly 15: ffmpeg versions differ by some milliseconds in the timestamps they write.
    expect(await findKeyframe(source, 15.2)).toBeCloseTo(15, 1);
    expect(await findKeyframe('no-such-file', 12.3)).toBe(12.3);
  }, 60_000);

  // The player is told the stream begins at the keyframe, so it must begin exactly there.
  for (const start of [5.01, 12.3, 29]) {
    it(`starts at the announced keyframe when asked for ${start}s`, async () => {
      const keyframe = await findKeyframe(source, start);
      const { video } = measure(buildFfmpegArgs([source], seekPoint(keyframe)), `key-${start}.mp4`);
      expect(Math.abs(video.seconds - (30 - keyframe))).toBeLessThan(0.25);
    }, 60_000);
  }

  for (const start of [0, 12.3, 18]) {
    it(`keeps sound and picture together when starting at ${start}s`, () => {
      const { video, audio } = measure(buildFfmpegArgs([source], start), `start-${start}.mp4`);
      // Both run to the end of the source, so equal lengths mean they began at the same moment.
      expect(Math.abs(video.seconds - audio.seconds)).toBeLessThan(0.25);
      expect(Math.abs(video.first - audio.first)).toBeLessThan(0.25);
      expect(audio.gap).toBeLessThan(0.15);
    }, 60_000);
  }
});
