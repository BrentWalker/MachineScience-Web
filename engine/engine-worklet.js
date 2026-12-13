// Shared skeleton DSP: a straight port of the Beatsmith template's
// src/core/engine/MainDSPEngine.cpp, JUCEEQProcessor (shelves) and
// JUCEClipperProcessor. Nothing here is Machine Science specific; the product
// lives in product/slots.js and product/stages.js, which are loaded into this
// worklet scope first.
//
// Chain (PAR-0004):
//   input trim -> slots (in order) -> tone tilt -> M/S stereo ->
//   dry/wet -> clipper (0 dBFS) -> output trim

'use strict';

const NumSlots = 4;
const ModesPerSlot = 3;

// ParameterConstants.h
const ParameterDefaults = {
  GainMinDb: -60,
  GainMaxDb: 12,
  TonePivotHz: 700,
  ToneMaxTiltDb: 6,
  StereoCompensation: 0.125,
  SlotOrderFadeMs: 10
};

// MainDSPEngine.h: one-pole block-rate smoother. JUCE blocks are usually
// 256-512 frames and worklet blocks are 128, so we scale the coefficient to
// keep the same smoothing time per second.
const PARAM_SMOOTH_COEFF_PER_512 = 0.05;

function sanitizeDenormal(v) { return Math.abs(v) < 1e-30 ? 0 : v; }
function dbToGain(db) { return db <= -59.5 ? 0 : Math.pow(10, db / 20); }

// --- JUCEEQProcessor shelf (RBJ cookbook, Q form). Coefficients recomputed
// at block rate from the smoothed gain.
class ShelfEQ {
  constructor(type) { this.type = type; this.gainDb = 0; this.q = 0.707; this.freq = 700; }
  prepare(fs) { this.fs = fs; this.reset(); this.compute(); }
  reset() { this.z1L = this.z2L = this.z1R = this.z2R = 0; }
  setGain(db) { if (db !== this.gainDb) { this.gainDb = db; this.compute(); } }
  compute() {
    const A = Math.pow(10, this.gainDb / 40);
    const w = 2 * Math.PI * this.freq / this.fs;
    const s = Math.sin(w), c = Math.cos(w);
    const alpha = s / (2 * this.q);
    const beta = 2 * Math.sqrt(A) * alpha;
    let b0, b1, b2, a0, a1, a2;
    if (this.type === 'low') {
      b0 = A * ((A + 1) - (A - 1) * c + beta);
      b1 = 2 * A * ((A - 1) - (A + 1) * c);
      b2 = A * ((A + 1) - (A - 1) * c - beta);
      a0 = (A + 1) + (A - 1) * c + beta;
      a1 = -2 * ((A - 1) + (A + 1) * c);
      a2 = (A + 1) + (A - 1) * c - beta;
    } else {
      b0 = A * ((A + 1) + (A - 1) * c + beta);
      b1 = -2 * A * ((A - 1) + (A + 1) * c);
      b2 = A * ((A + 1) + (A - 1) * c - beta);
      a0 = (A + 1) - (A - 1) * c + beta;
      a1 = 2 * ((A - 1) - (A + 1) * c);
      a2 = (A + 1) - (A - 1) * c - beta;
    }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0;
    this.a1 = a1 / a0; this.a2 = a2 / a0;
  }
  processChannel(buf, n, ch) {
    let z1 = ch ? this.z1R : this.z1L, z2 = ch ? this.z2R : this.z2L;
    const b0 = this.b0, b1 = this.b1, b2 = this.b2, a1 = this.a1, a2 = this.a2;
    for (let i = 0; i < n; i++) {
      const x = buf[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      buf[i] = y;
    }
    if (ch) { this.z1R = sanitizeDenormal(z1); this.z2R = sanitizeDenormal(z2); }
    else { this.z1L = sanitizeDenormal(z1); this.z2L = sanitizeDenormal(z2); }
  }
  process(L, R, n) { this.processChannel(L, n, 0); if (R) this.processChannel(R, n, 1); }
}

// --- JUCEClipperProcessor (PAR-0017). 0 dBFS ceiling, knee 6 dB (soft) to
// 0 dB (hard).
class Clipper {
  constructor() { this.hardness = 0; this.updateKnee(); }
  setHardness(h) {
    h = Math.min(100, Math.max(0, h));
    if (h !== this.hardness) { this.hardness = h; this.updateKnee(); }
  }
  updateKnee() {
    const t = this.hardness * 0.01;
    const kneeDb = 6 * (1 - t);
    this.kneeLo = Math.pow(10, -kneeDb / 20);
    this.kneeHi = 2 - this.kneeLo;
    this.kneeWidth = this.kneeHi - this.kneeLo;
  }
  clipSample(x) {
    const ax = Math.abs(x);
    if (ax < this.kneeLo) return x;
    if (ax >= this.kneeHi) return x < 0 ? -1 : 1;
    const u = (ax - this.kneeLo) / this.kneeWidth;
    const y = this.kneeLo + this.kneeWidth * (u - 0.5 * u * u);
    return x < 0 ? -y : y;
  }
  process(buf, n) {
    for (let i = 0; i < n; i++) {
      const x = buf[i];
      buf[i] = Number.isFinite(x) ? this.clipSample(x) : 0;
    }
  }
}

// --- MainDSPEngine
class MainDSPEngine {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    const P = globalThis.MSProduct;
    this.defs = P.slots;
    this.params = {
      inputGain: 0, outputGain: 0, dryWetMix: 100, tone: 0, stereo: 100,
      limiterHardness: 0, slotOrder: 0,
      slots: this.defs.map(d => ({ x: d.defaultX, y: d.defaultY, xOn: 1, yOn: 1, mode: d.defaultMode }))
    };
    this.smooth = 1 - Math.pow(1 - PARAM_SMOOTH_COEFF_PER_512, 128 / 512);
    this.maxBlock = 8192;
    this.dryL = new Float32Array(this.maxBlock);
    this.dryR = new Float32Array(this.maxBlock);
    this.wetL = new Float32Array(this.maxBlock);
    this.wetR = new Float32Array(this.maxBlock);
    this.scL = new Float32Array(this.maxBlock);
    this.scR = new Float32Array(this.maxBlock);

    this.stages = [];
    this.rt = [];
    let maxLatency = 0;
    for (let s = 0; s < NumSlots; s++) {
      const st = globalThis.MSStages.createStage(s);
      st.prepare(sampleRate, this.maxBlock);
      this.stages.push(st);
      maxLatency += Math.max(0, st.getMaxLatencyFrames());
      const p = this.params.slots[s];
      this.rt.push({ sx: p.x, sy: p.y, sentX: -1, sentY: -1, lastMode: -1 });
    }
    this.dryDelayL = new Float32Array(maxLatency + 1);
    this.dryDelayR = new Float32Array(maxLatency + 1);
    this.dryDelayWrite = 0;

    this.toneLow = new ShelfEQ('low');
    this.toneHigh = new ShelfEQ('high');
    this.toneLow.prepare(sampleRate);
    this.toneHigh.prepare(sampleRate);
    this.clipper = new Clipper();
    this.smoothedTone = 0;
    this.smoothedStereo = 100;
    this.updateSlotParameters();
  }

  setParameter(id, value) {
    if (id in this.params && id !== 'slots') this.params[id] = value;
  }
  setSlotParameter(slot, key, value) {
    const p = this.params.slots[slot];
    if (p && key in p) p[key] = value;
  }

  updateSlotParameters() {
    const EPS = 1e-5;
    const k = this.smooth;
    for (let s = 0; s < NumSlots; s++) {
      const def = this.defs[s], p = this.params.slots[s], rt = this.rt[s];
      const tx = p.xOn > 0.5 ? p.x : def.defaultX;
      const ty = p.yOn > 0.5 ? p.y : def.defaultY;
      rt.sx += (tx - rt.sx) * k;
      rt.sy += (ty - rt.sy) * k;
      if (Math.abs(rt.sx - tx) <= EPS && Math.abs(rt.sy - ty) <= EPS) { rt.sx = tx; rt.sy = ty; }
      if (rt.sx !== rt.sentX || rt.sy !== rt.sentY) {
        rt.sentX = rt.sx; rt.sentY = rt.sy;
        this.stages[s].setPosition(rt.sx, rt.sy);
      }
      const mode = Math.min(ModesPerSlot - 1, Math.max(0, Math.round(p.mode)));
      if (mode !== rt.lastMode) { rt.lastMode = mode; this.stages[s].setMode(mode); }
    }
    this.smoothedTone += (this.params.tone - this.smoothedTone) * k;
    if (Math.abs(this.smoothedTone - this.params.tone) <= EPS) this.smoothedTone = this.params.tone;
    const tilt = Math.min(1, Math.max(-1, this.smoothedTone / 100));
    this.toneLow.setGain(-tilt * ParameterDefaults.ToneMaxTiltDb);
    this.toneHigh.setGain(tilt * ParameterDefaults.ToneMaxTiltDb);
    this.smoothedStereo += (this.params.stereo - this.smoothedStereo) * k;
    if (Math.abs(this.smoothedStereo - this.params.stereo) <= EPS) this.smoothedStereo = this.params.stereo;
    this.clipper.setHardness(this.params.limiterHardness);
  }

  getLatencyFrames() {
    let f = 0;
    for (const st of this.stages) f += st.getLatencyFrames();
    return f;
  }

  // inL/inR: input, scL/scR: sidechain key or null, outL/outR: output.
  process(inL, inR, scInL, scInR, outL, outR, n) {
    this.updateSlotParameters();
    const p = this.params;
    const inGain = dbToGain(p.inputGain);
    const dryL = this.dryL, dryR = this.dryR, wetL = this.wetL, wetR = this.wetR;
    for (let i = 0; i < n; i++) {
      let l = inL[i], r = inR[i];
      if (!Number.isFinite(l)) l = 0;
      if (!Number.isFinite(r)) r = 0;
      l *= inGain; r *= inGain;
      dryL[i] = wetL[i] = l;
      dryR[i] = wetR[i] = r;
    }

    const key = { left: null, right: null, isConnected() { return this.left !== null; } };
    if (scInL) {
      const srcR = scInR || scInL;
      for (let i = 0; i < n; i++) {
        const l = scInL[i], r = srcR[i];
        this.scL[i] = Number.isFinite(l) ? l : 0;
        this.scR[i] = Number.isFinite(r) ? r : 0;
      }
      key.left = this.scL; key.right = this.scR;
    }

    // Slots, left to right (SlotsReorderable = false).
    for (let s = 0; s < NumSlots; s++) this.stages[s].process(wetL, wetR, n, key);

    // Tone (PAR-0018): bit-exact bypass at centre.
    if (Math.abs(this.smoothedTone) > 1e-4) {
      this.toneLow.process(wetL, wetR, n);
      this.toneHigh.process(wetL, wetR, n);
    }

    // Stereo (PAR-0019): M/S width, mid never scaled except by the small
    // constant-power correction.
    if (Math.abs(this.smoothedStereo - 100) > 1e-4) {
      const w = this.smoothedStereo * 0.01;
      const g = Math.pow(2 / (1 + w * w), ParameterDefaults.StereoCompensation * 0.5);
      for (let i = 0; i < n; i++) {
        const mid = (wetL[i] + wetR[i]) * 0.5;
        const side = (wetL[i] - wetR[i]) * 0.5 * w;
        wetL[i] = g * (mid + side);
        wetR[i] = g * (mid - side);
      }
    }

    // Dry path latency compensation.
    const lat = this.getLatencyFrames();
    if (lat > 0 && this.dryDelayL.length > 1) {
      const size = this.dryDelayL.length;
      const L = Math.min(lat, size - 1);
      for (let i = 0; i < n; i++) {
        const readIdx = (this.dryDelayWrite - L + size) % size;
        this.dryDelayL[this.dryDelayWrite] = dryL[i];
        dryL[i] = this.dryDelayL[readIdx];
        this.dryDelayR[this.dryDelayWrite] = dryR[i];
        dryR[i] = this.dryDelayR[readIdx];
        this.dryDelayWrite = (this.dryDelayWrite + 1) % size;
      }
    }

    const mix = p.dryWetMix / 100;
    for (let i = 0; i < n; i++) {
      wetL[i] = sanitizeDenormal(dryL[i] * (1 - mix) + wetL[i] * mix);
      wetR[i] = sanitizeDenormal(dryR[i] * (1 - mix) + wetR[i] * mix);
    }

    this.clipper.process(wetL, n);
    this.clipper.process(wetR, n);

    const outGain = dbToGain(p.outputGain);
    for (let i = 0; i < n; i++) {
      outL[i] = sanitizeDenormal(wetL[i] * outGain);
      outR[i] = sanitizeDenormal(wetR[i] * outGain);
    }
  }
}

// --- Worklet host: the browser stand-in for PluginProcessor.
class MachineScienceProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.engine = new MainDSPEngine(sampleRate);
    this.meterFrames = 0;
    this.peakIn = 0; this.peakOut = 0; this.peakKey = 0;
    this.silent = new Float32Array(128);
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'param') this.engine.setParameter(m.id, m.value);
      else if (m.type === 'slot') this.engine.setSlotParameter(m.slot, m.key, m.value);
      else if (m.type === 'state') {
        for (const k in m.state) if (k !== 'slots') this.engine.setParameter(k, m.state[k]);
        (m.state.slots || []).forEach((sp, i) => { for (const k in sp) this.engine.setSlotParameter(i, k, sp[k]); });
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    const outL = out[0], outR = out[1] || out[0];
    const n = outL.length;
    if (this.silent.length < n) this.silent = new Float32Array(n);
    const main = inputs[0];
    const inL = main && main[0] ? main[0] : this.silent;
    const inR = main && main[1] ? main[1] : inL;
    const sc = inputs[1];
    const scL = sc && sc[0] ? sc[0] : null;
    const scR = sc && sc[1] ? sc[1] : scL;

    this.engine.process(inL, inR, scL, scR, outL, outR, n);

    for (let i = 0; i < n; i++) {
      const a = Math.max(Math.abs(inL[i]), Math.abs(inR[i]));
      if (a > this.peakIn) this.peakIn = a;
      const b = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
      if (b > this.peakOut) this.peakOut = b;
      if (scL) { const c = Math.abs(scL[i]); if (c > this.peakKey) this.peakKey = c; }
    }
    this.meterFrames += n;
    if (this.meterFrames >= sampleRate / 30) {
      this.port.postMessage({ type: 'meter', inPeak: this.peakIn, outPeak: this.peakOut, keyPeak: this.peakKey });
      this.meterFrames = 0; this.peakIn = 0; this.peakOut = 0; this.peakKey = 0;
    }
    return true;
  }
}

registerProcessor('machine-science', MachineScienceProcessor);
