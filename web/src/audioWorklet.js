// AudioWorkletProcessor code loaded via Blob URL for Web Audio ring-buffer playback.
const WORKLET_CODE = `
class TeslaPlayAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.cap = 48000 * 30;
    this.ringL = new Float32Array(this.cap);
    this.ringR = new Float32Array(this.cap);
    this.readIdx = 0;
    this.writeIdx = 0;
    this.buffered = 0;
    this.samplesPlayed = 0;
    this.tick = 0;
    this.dropped = 0;

    this.port.onmessage = (e) => {
      const msg = e.data;
      if (msg.type === 'flush') {
        this.readIdx = 0;
        this.writeIdx = 0;
        this.buffered = 0;
        this.samplesPlayed = 0;
        this.tick = 0;
        this.dropped = 0;
        this.port.postMessage({ type: 'clock', samplesPlayed: 0, buffered: 0 });
        return;
      }
      if (msg.type === 'push') {
        const left = msg.left;
        const right = msg.right;
        const len = left.length;
        for (let i = 0; i < len; i++) {
          if (this.buffered === this.cap) {
            this.readIdx = (this.readIdx + 1) % this.cap;
            this.buffered--;
            this.dropped++;
          }
          this.ringL[this.writeIdx] = left[i];
          this.ringR[this.writeIdx] = right[i];
          this.writeIdx = (this.writeIdx + 1) % this.cap;
          this.buffered++;
        }
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    if (!out || !out.length) return true;
    const outL = out[0];
    const outR = out[1] || out[0];
    const n = outL.length;

    const avail = Math.min(n, this.buffered);
    for (let i = 0; i < avail; i++) {
      outL[i] = this.ringL[this.readIdx];
      if (outR !== outL) outR[i] = this.ringR[this.readIdx];
      this.readIdx = (this.readIdx + 1) % this.cap;
    }
    for (let i = avail; i < n; i++) {
      outL[i] = 0;
      if (outR !== outL) outR[i] = 0;
    }
    this.buffered -= avail;
    this.samplesPlayed += avail;

    if (++this.tick >= 16) {
      this.tick = 0;
      this.port.postMessage({
        type: 'clock',
        samplesPlayed: this.samplesPlayed,
        buffered: this.buffered,
        dropped: this.dropped,
      });
    }
    return true;
  }
}
registerProcessor('teslaplay-audio', TeslaPlayAudioProcessor);
`;

export function createAudioWorkletUrl() {
  return URL.createObjectURL(new Blob([WORKLET_CODE], { type: 'application/javascript' }));
}
