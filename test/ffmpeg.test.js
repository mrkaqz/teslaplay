// Runs the real ffmpeg conversion and checks that picture and sound cover the same stretch of
// the source. Skipped where ffmpeg isn't installed; the CI build has it.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildFfmpegArgs } from '../server/stream.js';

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
      return { first, seconds: Math.max(...times) - first };
    };
    const video = track('video');
    const audio = track('audio');
    console.log(`${name}: video ${video.seconds.toFixed(2)}s from ${video.first.toFixed(3)}, audio ${audio.seconds.toFixed(2)}s from ${audio.first.toFixed(3)}`);
    return { video, audio };
  }

  for (const start of [0, 12.3, 18]) {
    it(`keeps sound and picture together when starting at ${start}s`, () => {
      // For comparison in the build log: the same conversion without the seek correction.
      if (start) measure(buildFfmpegArgs([source], start).filter((a) => a !== '-noaccurate_seek'), `uncorrected-${start}.mp4`);
      const { video, audio } = measure(buildFfmpegArgs([source], start), `start-${start}.mp4`);
      // Both run to the end of the source, so equal lengths mean they began at the same moment.
      expect(Math.abs(video.seconds - audio.seconds)).toBeLessThan(0.25);
      expect(Math.abs(video.first - audio.first)).toBeLessThan(0.25);
    }, 60_000);
  }
});
