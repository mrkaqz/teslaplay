// WebCodecs VideoDecoder + AudioDecoder + Web Audio + <canvas> playback engine.
import { createFile, DataStream, Endianness } from 'mp4box';
import { createAudioWorkletUrl } from './audioWorklet.js';

export function supportsWebCodecs(win = globalThis) {
  return Boolean(
    win &&
    typeof win.VideoDecoder === 'function' &&
    typeof win.AudioDecoder === 'function' &&
    (typeof win.AudioContext === 'function' || typeof win.webkitAudioContext === 'function')
  );
}

// Inserts a decoded frame keeping the queue ordered by presentation timestamp.
export function insertFrameSorted(queue, frame) {
  if (!queue.length || frame.timestamp >= queue[queue.length - 1].timestamp) {
    queue.push(frame);
    return;
  }
  let i = queue.length - 1;
  while (i > 0 && queue[i - 1].timestamp > frame.timestamp) i--;
  queue.splice(i, 0, frame);
}

// Selects the newest frame at or before clockUs, closing superseded older frames.
export function pickVideoFrame(queue, clockUs) {
  let idx = -1;
  for (let i = 0; i < queue.length; i++) {
    if (queue[i].timestamp <= clockUs) idx = i;
    else break;
  }
  if (idx < 0) return null;
  for (let i = 0; i < idx; i++) queue[i]?.close?.();
  const frame = queue[idx];
  queue.splice(0, idx + 1);
  return frame;
}

function extractAvcDescription(trackBox) {
  const entry = trackBox?.mdia?.minf?.stbl?.stsd?.entries?.[0];
  const avcC = entry?.avcC;
  if (!avcC) return undefined;
  const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN);
  avcC.write(stream);
  return new Uint8Array(stream.buffer, 8);
}

// Decode only a few frames ahead: hardware decoders stall when many frames are held open.
export const wantsDecode = (decodedFrames, decoderQueue) => decodedFrames + decoderQueue < 12;

// How much of the stream is handed to the decoder at a time.
const FEED_BYTES = 32 * 1024;

// Whether to stop downloading for now: enough is loaded ahead (bufferSec, chosen in Settings).
// A fragment from ffmpeg holds all of its video before its audio, so this must never depend on
// the video backlog while audio is still short.
export function shouldHoldDownload({ hasAudio, audioAheadSec, pendingVideo, bufferSec = 60 }) {
  if (hasAudio) return audioAheadSec >= bufferSec || (pendingVideo >= bufferSec * 90 && audioAheadSec >= 1);
  return pendingVideo >= bufferSec * 30;
}

// Sound is decoded only this far ahead; the rest of the buffer waits as small packets.
const DECODE_AHEAD_SEC = 5;
// After the buffer runs out, wait until this much is loaded before playing on, so a weak
// signal gives one pause instead of constant stutter.
const REFILL_SEC = 3;

// Where a new connection joins what is buffered: the last keyframe not yet decoded. It and
// everything after it is fetched again, so the decoder carries straight on.
export function spliceAt(pendingVideo) {
  for (let i = pendingVideo.length - 1; i >= 0; i--) {
    if (pendingVideo[i].type === 'key') return { index: i, us: pendingVideo[i].timestamp };
  }
  return null;
}

// A sample's place on the player's timeline. Each connection's samples count from its own first
// one, which is at startSec in the video; the timeline counts from timelineStartSec.
export const toTimeline = ({ rawUs, baseUs, startSec, timelineStartSec }) =>
  Math.max(0, Math.round((startSec - timelineStartSec) * 1e6) + rawUs - baseUs);

// Whether a sound packet from a new connection carries on after the sound already received
// (endUs), rather than repeating it. The output plays packets back to back, so this is the
// only place where the join has to be right.
export const continuesAudio = ({ ptsUs, durUs, endUs }) => ptsUs + durUs / 2 > endUs;

export function outputDelaySec(ctx) {
  const sec = (ctx?.outputLatency || 0) + (ctx?.baseLatency || 0);
  return sec > 0 && sec < 1 ? sec : 0;
}

// The stream stopped well before the end of the video (a dropped connection, for example).
export const endedEarly = ({ duration, startSec, receivedSec }) => duration > 0 && startSec + receivedSec < duration - 8;

const STALL_SEC = 6;
// A connection that sends nothing this long while more is wanted has dropped, even with no error.
const SILENT_MS = 8000;
const SILENT = Symbol('silent');
const MAX_RESUMES = 5;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createCanvasPlayer({
  videoId,
  canvas,
  startAt = 0,
  duration = 0, // seconds, 0 if unknown
  onTime,
  onState,
  onEnded,
  onError,
  onLog,
  getSyncMs = () => 0, // the viewer's own correction: positive holds the picture back
  bufferSec = 60, // how far ahead to load
  onBuffer, // (seconds into the video loaded so far)
}) {
  const ctx = canvas.getContext('2d', { alpha: false });
  const AudioCtx = window.AudioContext || window.webkitAudioContext;

  let destroyed = false;
  let audioCtx = null;
  let worklet = null;
  let analyser = null;
  let levelTimer = null;
  let drawnUs = 0; // timestamp of the picture on screen
  let watchdog = null;
  let still = { at: -1, sec: 0 };
  let resumes = 0;
  let resumedAt = 0;
  let receivedBytes = 0;
  let suspendedSec = 0;
  let workletUrl = null;
  let abortCtl = null;
  let rafId = null;

  let videoDecoder = null;
  let audioDecoder = null;
  let mp4 = null;
  let videoInfo = null; // codec and size, which a new connection must match

  let pendingAudio = []; // encoded sound waiting for the decoder
  let audioEndUs = 0; // end of the sound received so far, on the timeline
  let rebuffering = false; // the buffer ran out: waiting for REFILL_SEC before playing on
  let rebufferSince = 0;
  let allReceived = false;
  let connId = 0;
  let reconnecting = false;
  let reconnectTimer = null;
  let totalBytes = 0;
  let decodedFrames = 0;
  let lastBufferReport = 0;

  const frameQueue = [];
  let pendingVideo = []; // encoded chunks waiting for the decoder
  let stallTimer = null;
  let startOffsetSec = Math.max(0, startAt || 0);
  let samplesPlayed = 0;
  let pushedAudioSamples = 0;
  let queuedAudioSec = 0; // sent to the decoder, decoded or not
  let droppedAudioSamples = 0;
  let lastSyncLog = 0;
  let bufferedAudioSamples = 0;
  let sampleRate = 48000;
  let hasAudio = false;
  let audioStarted = false;
  let playing = true;
  let streamEnded = false;
  let endedFired = false;
  let wallClockStartMs = 0;
  let wallClockElapsedSec = 0;
  let lastReportedSec = -1;
  let generation = 0;

  function clearFrames() {
    while (frameQueue.length) frameQueue.shift()?.close?.();
  }

  // Moves a few encoded chunks into the decoder as decoded frames get used up.
  function pumpVideo() {
    if (!videoDecoder || videoDecoder.state !== 'configured') return;
    let n = 0;
    while (n < pendingVideo.length && wantsDecode(frameQueue.length, videoDecoder.decodeQueueSize)) {
      videoDecoder.decode(pendingVideo[n++]);
    }
    if (n) pendingVideo.splice(0, n);
  }

  // Keeps a few seconds of sound decoded; the rest stays as packets until needed.
  function pumpAudio() {
    if (!audioDecoder || audioDecoder.state !== 'configured' || rebuffering) return;
    let ahead = (pushedAudioSamples - samplesPlayed - droppedAudioSamples) / sampleRate + audioDecoder.decodeQueueSize * 0.02;
    let n = 0;
    while (n < pendingAudio.length && ahead < DECODE_AHEAD_SEC) {
      ahead += (pendingAudio[n].duration || 20_000) / 1e6;
      audioDecoder.decode(pendingAudio[n++]);
    }
    if (n) pendingAudio.splice(0, n);
  }

  const loadedAheadSec = () => (hasAudio ? queuedAudioSec - currentClockSec() : (pendingVideo.at(-1)?.timestamp || 0) / 1e6 - currentClockSec());

  // When the loaded sound runs out, wait for REFILL_SEC more instead of stuttering along.
  function checkBuffer() {
    if (!hasAudio || !audioStarted || endedFired) return;
    if (!rebuffering) {
      const decoded = bufferedAudioSamples / sampleRate; // what the output still holds
      if (allReceived || pendingAudio.length || decoded > 0.25 || audioDecoder?.decodeQueueSize) return;
      rebuffering = true;
      rebufferSince = performance.now();
      onState?.('loading');
      onLog?.(`buffer ran out, waiting for ${REFILL_SEC}s to load: ${describe()}`);
    } else if (allReceived || loadedAheadSec() >= REFILL_SEC) {
      rebuffering = false;
      onLog?.(`buffer refilled after ${((performance.now() - rebufferSince) / 1000).toFixed(1)}s, playing on`);
      pumpAudio();
      if (playing) onState?.(audioCtx?.state === 'running' ? 'playing' : 'needTap');
      else onState?.('paused');
    }
  }

  function currentClockSec() {
    if (hasAudio) return samplesPlayed / sampleRate;
    if (!playing) return wallClockElapsedSec;
    return wallClockElapsedSec + (performance.now() - wallClockStartMs) / 1000;
  }

  function currentTime() {
    return startOffsetSec + currentClockSec();
  }

  async function initAudio() {
    if (audioCtx) return;
    audioCtx = new AudioCtx({ sampleRate: 48000, latencyHint: 'playback' });
    sampleRate = audioCtx.sampleRate || 48000;
    workletUrl = createAudioWorkletUrl();
    await audioCtx.audioWorklet.addModule(workletUrl);
    if (destroyed) return;
    worklet = new AudioWorkletNode(audioCtx, 'teslaplay-audio', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    worklet.port.onmessage = (e) => {
      if (e.data?.type === 'clock') {
        samplesPlayed = e.data.samplesPlayed;
        bufferedAudioSamples = e.data.buffered;
        droppedAudioSamples = e.data.dropped || 0;
      }
    };
    analyser = audioCtx.createAnalyser(); // only used to report the sound level in the debug log
    worklet.connect(analyser);
    analyser.connect(audioCtx.destination);
    await audioCtx.suspend();
  }

  function drawLoop() {
    if (destroyed) return;
    rafId = requestAnimationFrame(drawLoop);

    const clockSec = currentClockSec();
    const absTime = startOffsetSec + clockSec;
    if (Math.abs(absTime - lastReportedSec) >= 0.25) {
      lastReportedSec = absTime;
      onTime?.(absTime);
    }

    // Sound leaves the speakers a little after the audio clock counts it, so the picture waits too.
    const delaySec = hasAudio ? outputDelaySec(audioCtx) + getSyncMs() / 1000 : 0;
    const frame = pickVideoFrame(frameQueue, Math.round(Math.max(0, clockSec - delaySec) * 1_000_000));
    if (frame) {
      drawnUs = frame.timestamp;
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth || 1280;
        canvas.height = frame.displayHeight || 720;
      }
      ctx.drawImage(frame, 0, 0, canvas.width, canvas.height);
      frame.close();
    }
    pumpVideo();
    pumpAudio();
    checkBuffer();
    if (onBuffer && performance.now() - lastBufferReport > 1000) {
      lastBufferReport = performance.now();
      onBuffer(startOffsetSec + currentClockSec() + Math.max(0, loadedAheadSec()));
    }

    if (audioStarted && playing && performance.now() - lastSyncLog > 30_000) {
      lastSyncLog = performance.now();
      onLog?.(`sync: at ${currentClockSec().toFixed(0)}s picture ${Math.round((currentClockSec() - drawnUs / 1e6) * 1000)}ms behind the audio clock, `
        + `output delay ${Math.round(outputDelaySec(audioCtx) * 1000)}ms, correction ${getSyncMs()}ms, `
        + `audio dropped ${(droppedAudioSamples / sampleRate).toFixed(1)}s`);
    }

    // With sound, the end of the sound is the end: the picture runs slightly behind it, so the
    // last few frames are never due and must not be waited for.
    const played = hasAudio
      ? !pendingAudio.length && pushedAudioSamples - samplesPlayed - droppedAudioSamples <= 1024
      : frameQueue.length === 0;
    if (streamEnded && !endedFired && played && (!videoDecoder || videoDecoder.decodeQueueSize === 0)) {
      endedFired = true;
      playing = false;
      onState?.('ended');
      onEnded?.();
    }
  }

  function closeDecoders() {
    try { if (videoDecoder && videoDecoder.state !== 'closed') videoDecoder.close(); } catch { /* ignore */ }
    try { if (audioDecoder && audioDecoder.state !== 'closed') audioDecoder.close(); } catch { /* ignore */ }
    videoDecoder = null;
    audioDecoder = null;
    mp4 = null;
  }

  // Listens to what goes to the speakers for a few seconds, to tell silence in the
  // stream apart from sound that the computer or browser isn't letting through.
  function reportSoundLevel() {
    clearInterval(levelTimer);
    if (!hasAudio) { onLog?.('sound check: the stream has no audio track'); return; }
    const buf = new Float32Array(analyser.fftSize);
    let peak = 0;
    let ticks = 0;
    levelTimer = setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      if (++ticks < 25) return;
      clearInterval(levelTimer);
      onLog?.(`sound check: peak level ${peak.toFixed(3)}, decoded ${(pushedAudioSamples / sampleRate).toFixed(1)}s, `
        + `played ${(samplesPlayed / sampleRate).toFixed(1)}s, picture ${Math.round((samplesPlayed / sampleRate - drawnUs / 1e6) * 1000)}ms behind the audio clock, `
        + `output delay ${Math.round(outputDelaySec(audioCtx) * 1000)}ms, output ${audioCtx.state} at ${audioCtx.sampleRate}Hz`);
    }, 200);
  }

  async function maybeStartPlayback() {
    if (destroyed || audioStarted || !playing) return;
    audioStarted = true;
    clearTimeout(stallTimer);
    onLog?.('playback started');
    reportSoundLevel();
    wallClockStartMs = performance.now();
    if (audioCtx && audioCtx.state === 'suspended') {
      try {
        // Without a tap, resume() may never settle, so don't wait on it for long.
        await Promise.race([audioCtx.resume(), sleep(1500)]);
        onState?.(audioCtx.state === 'running' ? 'playing' : 'needTap');
      } catch {
        onState?.('needTap');
      }
    } else {
      onState?.('playing');
    }
  }

  const describe = () => `at ${currentTime().toFixed(1)}s, ${receivedBytes} bytes on this connection, audio received ${queuedAudioSec.toFixed(1)}s, `
    + `played ${(samplesPlayed / sampleRate).toFixed(1)}s, dropped ${(droppedAudioSamples / sampleRate).toFixed(1)}s, `
    + `video ${frameQueue.length} ready ${pendingVideo.length} waiting, decoders ${videoDecoder?.state}/${audioDecoder?.state}, output ${audioCtx?.state}`;

  // Starts the stream again from the current position after it broke off.
  function resume(reason) {
    if (destroyed) return;
    clearTimeout(reconnectTimer);
    reconnecting = false;
    if (currentTime() - resumedAt > 20) resumes = 0; // it played fine for a while in between
    onLog?.(`${reason}: ${describe()}`);
    if (resumes >= MAX_RESUMES) {
      generation++;
      abortCtl?.abort();
      onError?.(new Error('การเล่นหยุดกลางคัน ดูรายละเอียดที่ ตั้งค่า > Debug log'));
      return;
    }
    resumes++;
    resumedAt = currentTime();
    startStream(resumedAt);
  }

  // The connection dropped. While there is plenty loaded, play on from it and join a new
  // connection onto the end of it; otherwise start again from where playback is.
  function breakOff(reason, gen) {
    if (destroyed || gen !== generation) return;
    const at = videoInfo && audioStarted ? spliceAt(pendingVideo) : null;
    const ahead = loadedAheadSec();
    if (!at || ahead < 2) { resume(reason); return; }
    pendingVideo.splice(at.index); // fetched again from this keyframe
    allReceived = false;
    reconnecting = true;
    onLog?.(`${reason}: reconnecting without stopping, ${ahead.toFixed(0)}s loaded ahead: ${describe()}`);
    readConnection(gen, { kUs: at.us });
  }

  // A reconnect that couldn't get through: try again while what is loaded lasts.
  function retryReconnect(gen, kUs, attempt, why) {
    const delayMs = Math.min(8000, 1000 * 2 ** (attempt - 1));
    if (loadedAheadSec() < delayMs / 1000 + 1) { resume(`could not reconnect (${why})`); return; }
    onLog?.(`reconnect ${attempt} failed (${why}), trying again in ${delayMs / 1000}s`);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      if (!destroyed && gen === generation) readConnection(gen, { kUs, attempt: attempt + 1 });
    }, delayMs);
  }

  // Once a second: if playback should be moving and isn't, start the stream again.
  function checkStall() {
    if (destroyed || !playing || !audioStarted || endedFired) { still = { at: -1, sec: 0 }; return; }
    if (hasAudio && audioCtx.state !== 'running') {
      // Give it a moment: right after starting, resume() may not have finished.
      if (++suspendedSec === 3) {
        onLog?.(`sound output is ${audioCtx.state}: ${describe()}`);
        onState?.('needTap');
      }
      return;
    }
    suspendedSec = 0;
    pumpAudio(); // timers keep running in the background, where drawing stops
    if (rebuffering) {
      // Waiting for the buffer: stuck only if nothing arrives either.
      if (reconnecting || totalBytes !== still.bytes) { still = { at: -1, sec: 0, bytes: totalBytes }; return; }
      if (++still.sec >= STALL_SEC * 2) {
        still = { at: -1, sec: 0 };
        resume('nothing arrived while waiting for the buffer');
      }
      return;
    }
    const clock = currentClockSec();
    if (streamEnded || Math.abs(clock - still.at) > 0.05) { still = { at: clock, sec: 0 }; return; }
    if (++still.sec >= STALL_SEC) {
      still = { at: -1, sec: 0 };
      resume('playback stalled');
    }
  }

  async function startStream(seekSec) {
    const myGen = ++generation;
    startOffsetSec = Math.max(0, seekSec);
    samplesPlayed = 0;
    pushedAudioSamples = 0;
    queuedAudioSec = 0;
    droppedAudioSamples = 0;
    lastSyncLog = performance.now() - 20_000; // first report 10s in
    drawnUs = 0;
    bufferedAudioSamples = 0;
    receivedBytes = 0;
    suspendedSec = 0;
    still = { at: -1, sec: 0 };
    wallClockElapsedSec = 0;
    wallClockStartMs = performance.now();
    hasAudio = false;
    audioStarted = false;
    streamEnded = false;
    endedFired = false;
    lastReportedSec = -1;

    abortCtl?.abort();
    closeDecoders();
    clearFrames();
    pendingVideo = [];
    clearTimeout(stallTimer);
    clearInterval(levelTimer);
    worklet?.port.postMessage({ type: 'flush' });
    pendingAudio = [];
    audioEndUs = 0;
    rebuffering = false;
    allReceived = false;
    reconnecting = false;
    clearTimeout(reconnectTimer);
    videoInfo = null;
    decodedFrames = 0;
    totalBytes = 0;
    if (audioCtx && audioCtx.state === 'running') {
      await audioCtx.suspend().catch(() => {});
    }

    onState?.('loading');
    await initAudio();
    if (destroyed || myGen !== generation) return;

    stallTimer = setTimeout(() => {
      if (destroyed || myGen !== generation || audioStarted) return;
      onLog?.(`not started after 15s: ${receivedBytes} bytes, ${decodedFrames} frames decoded, ${frameQueue.length} ready, `
        + `${pendingVideo.length} waiting, audio ${hasAudio ? (pushedAudioSamples / sampleRate).toFixed(2) + 's' : 'none'}, `
        + `video decoder ${videoDecoder?.state}, audio decoder ${audioDecoder?.state}, audio output ${audioCtx?.state}`);
    }, 15_000);

    videoDecoder = new VideoDecoder({
      output: (frame) => {
        if (destroyed || myGen !== generation) { frame.close(); return; }
        decodedFrames++;
        insertFrameSorted(frameQueue, frame);
        if (!audioStarted && frameQueue.length >= 2 && (!hasAudio || pushedAudioSamples >= sampleRate * 0.15)) {
          maybeStartPlayback();
        }
      },
      error: (err) => {
        if (!destroyed && myGen === generation) onError?.(err);
      },
    });

    audioDecoder = new AudioDecoder({
      output: (audioData) => {
        if (destroyed || myGen !== generation) { audioData.close(); return; }
        const n = audioData.numberOfFrames;
        const left = new Float32Array(n);
        const right = new Float32Array(n);
        audioData.copyTo(left, { planeIndex: 0, format: 'f32-planar' });
        if (audioData.numberOfChannels > 1) {
          audioData.copyTo(right, { planeIndex: 1, format: 'f32-planar' });
        } else {
          right.set(left);
        }
        audioData.close();
        pushedAudioSamples += n;
        worklet?.port.postMessage({ type: 'push', left, right }, [left.buffer, right.buffer]);
        if (!audioStarted && frameQueue.length >= 1 && pushedAudioSamples >= sampleRate * 0.15) {
          maybeStartPlayback();
        }
      },
      error: (err) => {
        if (!destroyed && myGen === generation) onError?.(err);
      },
    });

    await readConnection(myGen);
  }

  // One HTTP connection to the server's stream. The first starts at startOffsetSec; a reconnect
  // (kUs set) starts at that keyframe and its samples are joined onto what is already loaded.
  async function readConnection(gen, { kUs = null, attempt = 1 } = {}) {
    const myConn = ++connId;
    const live = () => !destroyed && gen === generation && myConn === connId;
    const splicing = kUs !== null;
    abortCtl?.abort();
    abortCtl = new AbortController();
    const fromSec = splicing ? startOffsetSec + kUs / 1e6 : startOffsetSec;
    let connStartSec = fromSec;
    let seenVideoKey = false;
    let videoTimescale = 1;
    let audioTimescale = 1;
    let baseUs = null;
    receivedBytes = 0;

    const file = createFile();
    mp4 = file;
    file.onError = (_mod, msg) => {
      if (live()) onError?.(new Error(msg || 'MP4 parse error'));
    };
    file.onReady = (info) => {
      if (!live()) return;
      const vTrack = info.tracks.find((t) => t.video);
      const aTrack = info.tracks.find((t) => t.audio);
      if (!vTrack) {
        onError?.(new Error('No video track in stream'));
        return;
      }
      videoTimescale = vTrack.timescale || 90000;
      if (aTrack) audioTimescale = aTrack.timescale || 48000;
      const shape = { codec: vTrack.codec, width: vTrack.video.width, height: vTrack.video.height, audio: !!aTrack };
      if (splicing) {
        if (Object.keys(shape).some((k) => shape[k] !== videoInfo[k])) {
          resume(`stream changed on reconnect (${shape.codec} ${shape.width}x${shape.height})`);
          return;
        }
      } else {
        videoInfo = shape;
        const description = extractAvcDescription(file.getTrackById(vTrack.id));
        videoDecoder.configure({
          codec: vTrack.codec,
          codedWidth: vTrack.video.width,
          codedHeight: vTrack.video.height,
          ...(description ? { description } : {}),
          optimizeForLatency: false,
        });
        if (aTrack) {
          hasAudio = true;
          audioDecoder.configure({
            codec: 'opus',
            sampleRate: 48000,
            numberOfChannels: aTrack.audio?.channel_count || 2,
          });
        }
        onLog?.(`stream: ${vTrack.codec} ${vTrack.video.width}x${vTrack.video.height}, audio ${aTrack ? aTrack.codec : 'none'}, loading up to ${bufferSec}s ahead`);
      }
      file.setExtractionOptions(vTrack.id, 'video', { nbSamples: 8 });
      if (aTrack) file.setExtractionOptions(aTrack.id, 'audio', { nbSamples: 16 });
      file.start();
    };

    file.onSamples = (id, kind, samples) => {
      if (!live()) return;
      const ts = kind === 'video' ? videoTimescale : audioTimescale;
      for (const s of samples) {
        const rawUs = Math.round((s.cts * 1_000_000) / ts);
        if (baseUs === null) baseUs = rawUs;
        const ptsUs = toTimeline({ rawUs, baseUs, startSec: connStartSec, timelineStartSec: startOffsetSec });
        const durUs = Math.max(0, Math.round((s.duration * 1_000_000) / ts));
        if (kind === 'video') {
          if (!seenVideoKey) {
            // A reconnect may start a little early; join at the keyframe the buffer ends with.
            if (!s.is_sync || (splicing && ptsUs < kUs - 50_000)) continue;
            seenVideoKey = true;
          }
          pendingVideo.push(new EncodedVideoChunk({
            type: s.is_sync ? 'key' : 'delta',
            timestamp: ptsUs,
            duration: durUs,
            data: s.data,
          }));
        } else {
          if (!continuesAudio({ ptsUs, durUs, endUs: audioEndUs })) continue;
          // An Opus packet holds at most 0.12s; a longer "duration" is a gap, not sound we hold.
          audioEndUs = ptsUs + Math.min(durUs, 120_000);
          queuedAudioSec = audioEndUs / 1e6;
          pendingAudio.push(new EncodedAudioChunk({
            type: 'key',
            timestamp: ptsUs,
            duration: durUs,
            data: s.data,
          }));
        }
      }
      file.releaseUsedSamples(id, samples[samples.length - 1].number);
      pumpAudio();
      pumpVideo();
    };

    let streaming = false; // true once the server has started sending
    try {
      const res = await fetch(`/api/stream/${videoId}?start=${fromSec}`, {
        credentials: 'same-origin',
        signal: abortCtl.signal,
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      if (!live()) return;
      streaming = true;
      // The stream begins at the keyframe before the requested point.
      const from = res.headers.get('x-start-sec');
      if (splicing) {
        if (from === null) { resume('reconnected, but the server did not say where it starts'); return; }
        connStartSec = Number(from);
        reconnecting = false;
        onLog?.(`reconnected at ${connStartSec.toFixed(1)}s (try ${attempt}), ${rebuffering ? 'after waiting for the buffer' : 'playback never stopped'}, `
          + `${loadedAheadSec().toFixed(0)}s still loaded ahead`);
      } else if (from !== null) {
        startOffsetSec = connStartSec = Number(from);
      }
      const reader = res.body.getReader();
      let offset = 0;
      let unread = null; // the rest of the last network chunk
      let sliceStart = performance.now();

      while (live()) {
        pumpVideo();
        pumpAudio();
        if (shouldHoldDownload({ hasAudio, audioAheadSec: loadedAheadSec(), pendingVideo: pendingVideo.length, bufferSec })) {
          await sleep(100);
          continue;
        }
        if (!unread?.byteLength) {
          let quiet;
          const got = await Promise.race([reader.read(), new Promise((r) => { quiet = setTimeout(r, SILENT_MS, SILENT); })]);
          clearTimeout(quiet);
          if (got === SILENT) throw new Error(`nothing arrived for ${SILENT_MS / 1000}s`);
          const { done, value } = got;
          if (done) break;
          unread = value;
          continue;
        }
        // In small pieces, so parsing never holds up drawing for long.
        const buf = unread.slice(0, FEED_BYTES).buffer;
        unread = unread.subarray(FEED_BYTES);
        buf.fileStart = offset;
        offset += buf.byteLength;
        receivedBytes = offset;
        totalBytes += buf.byteLength;
        file.appendBuffer(buf);
        // Filling a long buffer from a fast connection must not hold up drawing: let the page
        // breathe every few milliseconds, and once well ahead, load at a gentler pace.
        if (loadedAheadSec() > 10) await sleep(15);
        else if (performance.now() - sliceStart > 8) await sleep(0);
        sliceStart = performance.now();
      }

      if (!live()) return;
      file.flush();
      if (hasAudio && endedEarly({ duration, startSec: startOffsetSec, receivedSec: queuedAudioSec })) {
        breakOff('stream ended early', gen);
        return;
      }
      allReceived = true;
      while ((pendingVideo.length || pendingAudio.length) && live()) {
        pumpVideo();
        pumpAudio();
        await sleep(40);
      }
      if (!live()) return;
      await Promise.all([
        videoDecoder.state === 'configured' ? videoDecoder.flush() : Promise.resolve(),
        audioDecoder.state === 'configured' && hasAudio ? audioDecoder.flush() : Promise.resolve(),
      ]);
      if (!live()) return;
      if (!audioStarted) await maybeStartPlayback();
      streamEnded = true;
    } catch (err) {
      if (err?.name === 'AbortError' || !live()) return;
      if (splicing && !streaming) retryReconnect(gen, kUs, attempt, err.message);
      else if (streaming) breakOff(`stream broke off (${err.message})`, gen);
      else onError?.(err);
    }
  }

  rafId = requestAnimationFrame(drawLoop);
  watchdog = setInterval(checkStall, 1000);
  startStream(startOffsetSec);

  return {
    async play() {
      if (destroyed) return;
      playing = true;
      wallClockStartMs = performance.now();
      if (audioCtx?.state === 'suspended') {
        await audioCtx.resume().catch(() => {});
      }
      if (rebuffering) onState?.('loading');
      else onState?.(audioCtx?.state === 'running' || !hasAudio ? 'playing' : 'needTap');
    },
    async pause() {
      if (destroyed) return;
      if (playing) wallClockElapsedSec += (performance.now() - wallClockStartMs) / 1000;
      playing = false;
      if (audioCtx?.state === 'running') {
        await audioCtx.suspend().catch(() => {});
      }
      onState?.('paused');
    },
    async seek(sec) {
      if (destroyed) return;
      playing = true;
      await startStream(sec);
    },
    currentTime,
    destroy() {
      destroyed = true;
      clearInterval(watchdog);
      clearTimeout(stallTimer);
      clearTimeout(reconnectTimer);
      clearInterval(levelTimer);
      pendingVideo = [];
      pendingAudio = [];
      if (rafId != null) cancelAnimationFrame(rafId);
      abortCtl?.abort();
      closeDecoders();
      clearFrames();
      if (worklet) {
        try { worklet.disconnect(); } catch { /* ignore */ }
      }
      if (audioCtx) {
        audioCtx.close().catch(() => {});
      }
      if (workletUrl) URL.revokeObjectURL(workletUrl);
    },
  };
}
