// Procedural dance BGM (WebAudio). Four-on-the-floor idol-pop loop whose
// audio clock is the dance engine's beat clock, so moves land on the drums.
const NOTE = n => 440 * Math.pow(2, (n - 69) / 12);

const PROGRESSIONS = {
  idol: [[5, "M7"], [7, "7"], [4, "m7"], [9, "m7"]],      // 王道進行 IV-V-iii-vi
  cute: [[0, "M7"], [9, "m7"], [5, "M7"], [7, "7"]],      // I-vi-IV-V
  energetic: [[5, "M"], [7, "M"], [9, "m"], [0, "M"]],
  cool: [[9, "m7"], [5, "M7"], [7, "M"], [4, "m7"]],      // vi-IV-V-iii
  chill: [[2, "m7"], [7, "7"], [0, "M7"], [9, "m7"]]      // ii-V-I-vi
};
const CHORD = { M: [0, 4, 7], m: [0, 3, 7], M7: [0, 4, 7, 11], m7: [0, 3, 7, 10], 7: [0, 4, 7, 10] };

export class DanceMusic {
  constructor() {
    this.ctx = null;
    this.playing = false;
    this.timer = null;
  }

  _ensure() {
    if (this.ctx) return this.ctx;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.42;
    const comp = this.ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    return this.ctx;
  }

  // Returns a promise once audio is scheduled; beat 0 = first downbeat.
  async start({ bpm = 128, style = "idol", key = 0, totalBeats = 32, volume = 0.42 } = {}) {
    this.stop();
    const ctx = this._ensure();
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    this.master.gain.cancelScheduledValues(ctx.currentTime);
    this.master.gain.setValueAtTime(volume, ctx.currentTime);
    this.bpm = bpm;
    this.style = PROGRESSIONS[style] ? style : "idol";
    this.key = key;
    this.totalBeats = totalBeats;
    this.spb = 60 / bpm;
    this.startTime = ctx.currentTime + 0.12;
    this.nextStep = 0; // 16th-note index
    this.playing = true;
    this.melodySeed = (key * 7 + bpm) % 97 + 1;
    this.timer = setInterval(() => this._schedule(), 25);
    this._schedule();
    return this.startTime;
  }

  stop(fadeSec = 0.4) {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.ctx && this.playing) {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setValueAtTime(this.master.gain.value, t);
      this.master.gain.linearRampToValueAtTime(0, t + fadeSec);
    }
    this.playing = false;
  }

  currentBeat() {
    if (!this.ctx || this.startTime === undefined) return NaN;
    const latency = (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0);
    return (this.ctx.currentTime - latency - this.startTime) / this.spb;
  }

  _schedule() {
    if (!this.playing) return;
    const ahead = this.ctx.currentTime + 0.15;
    const stepDur = this.spb / 4;
    const endStep = this.totalBeats * 4;
    while (this.startTime + this.nextStep * stepDur < ahead) {
      if (this.nextStep > endStep) { this.stop(1.2); return; }
      this._step(this.nextStep, this.startTime + this.nextStep * stepDur);
      this.nextStep++;
    }
  }

  _step(step, t) {
    const beat = Math.floor(step / 4);
    const sub = step % 4;
    const bar = Math.floor(beat / 4);
    const beatInBar = beat % 4;
    const intro = beat < 4;
    const ending = step === this.totalBeats * 4 - 4 || step === this.totalBeats * 4;
    const chill = this.style === "chill";
    const chord = PROGRESSIONS[this.style][bar % 4];
    const root = 36 + ((this.key + chord[0]) % 12);
    if (step >= this.totalBeats * 4) {
      if (sub === 0) { this._crash(t); this._chordStab(root + 24, chord[1], t, this.spb * 2.5, 0.16); this._kick(t); }
      return;
    }
    if (ending && sub === 0) this._crash(t);
    // Drums
    if (sub === 0 && (!chill || beatInBar % 2 === 0)) this._kick(t);
    if (!intro && sub === 0 && (chill ? beatInBar === 2 : beatInBar % 2 === 1)) this._clap(t);
    if (sub === 2) this._hat(t, 0.12, true);
    else if (!intro && !chill) this._hat(t, 0.045, false);
    if (beatInBar === 0 && sub === 0 && bar % 2 === 0) this._crash(t, 0.08);
    if (intro && beat === 3 && sub >= 2) this._clap(t, 0.5);
    // Bass: octave pumping on 8ths
    if (!intro && sub % 2 === 0) this._bass(NOTE(root + (sub === 2 ? 12 : 0)), t, this.spb * 0.45);
    // Chord stabs on the off-beat
    if (!intro && sub === 2) this._chordStab(root + 24, chord[1], t, this.spb * 0.35, 0.07);
    // Bell arpeggio (16ths) gives the denpa/idol sparkle
    if (!intro && !chill) {
      this.melodySeed = this.melodySeed * 16807 % 2147483647;
      const tones = CHORD[chord[1]];
      const idx = (step + (this.melodySeed % 3)) % tones.length;
      const octave = (Math.floor(step / tones.length) % 2) * 12;
      if (sub !== 3 || this.melodySeed % 2) this._bell(NOTE(root + 36 + tones[idx] + octave), t, 0.05);
    }
  }

  _env(gainNode, t, peak, decay) {
    gainNode.gain.setValueAtTime(0.0001, t);
    gainNode.gain.exponentialRampToValueAtTime(peak, t + 0.004);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, t + decay);
  }

  _kick(t) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.setValueAtTime(155, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    this._env(g, t, 0.95, 0.28);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.3);
  }

  _noiseHit(t, { type = "highpass", freq = 8000, q = 0.8, peak = 0.1, decay = 0.05 }) {
    const src = this.ctx.createBufferSource(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    src.buffer = this.noise;
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    this._env(g, t, peak, decay);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5); src.stop(t + decay + 0.02);
  }

  _hat(t, peak, open) { this._noiseHit(t, { freq: 7500, peak, decay: open ? 0.09 : 0.035 }); }
  _clap(t, scale = 1) {
    for (const d of [0, 0.012, 0.024]) this._noiseHit(t + d, { type: "bandpass", freq: 1500, q: 1.2, peak: 0.32 * scale, decay: 0.12 });
  }
  _crash(t, peak = 0.12) { this._noiseHit(t, { freq: 5000, q: 0.5, peak, decay: 1.1 }); }

  _bass(freq, t, dur) {
    const o = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
    o.type = "sawtooth"; o.frequency.value = freq;
    f.type = "lowpass"; f.frequency.setValueAtTime(900, t); f.frequency.exponentialRampToValueAtTime(220, t + dur);
    this._env(g, t, 0.22, dur);
    o.connect(f).connect(g).connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  }

  _chordStab(rootNote, quality, t, dur, peak) {
    for (const interval of CHORD[quality]) {
      for (const detune of [-7, 7]) {
        const o = this.ctx.createOscillator(), f = this.ctx.createBiquadFilter(), g = this.ctx.createGain();
        o.type = "sawtooth"; o.frequency.value = NOTE(rootNote + interval); o.detune.value = detune;
        f.type = "lowpass"; f.frequency.value = 2600;
        this._env(g, t, peak / CHORD[quality].length, dur);
        o.connect(f).connect(g).connect(this.master);
        o.start(t); o.stop(t + dur + 0.02);
      }
    }
  }

  _bell(freq, t, peak) {
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = "triangle"; o.frequency.value = freq;
    this._env(g, t, peak, 0.16);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.2);
  }
}
