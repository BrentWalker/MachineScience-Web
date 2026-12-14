// Machine Science slot stages.
//
// Mirrors src/core/interfaces/SlotStage.h and src/product/dsp/ in the JUCE
// repo. Each stage here is written so it can be translated method for method
// into a C++ SlotStage:
//
//   prepare(sampleRate, maxBlockSize)  only place a stage may allocate
//   reset()
//   setPosition(x, y)                  smoothed 0..1 pad position
//   setMode(mode)                      0..2, must switch without a click
//   process(left, right, n, sidechain) in place, right is null on mono
//   getLatencyFrames() / getMaxLatencyFrames() / getTailSeconds()
//
// sidechain = { left, right } Float32Arrays, or { left: null } when no key.
//
// Status: Crusher and Tape are built. Ducker and Vinyl are still PassThroughStage.

(function (root) {
  'use strict';

  class SlotStage {
    prepare(sampleRate, maxBlockSize) {}
    reset() {}
    setPosition(x, y) {}
    setMode(mode) {}
    process(left, right, numFrames, sidechain) {}
    getLatencyFrames() { return 0; }
    getMaxLatencyFrames() { return this.getLatencyFrames(); }
    getTailSeconds() { return 0; }
  }

  // src/product/dsp/PassThroughStage.h
  class PassThroughStage extends SlotStage {}

  // ---------------------------------------------------------------------
  // CrusherStage  (slot 4)  ->  src/product/dsp/CrusherStage.h/.cpp
  //
  // X = sample rate, 44.1 kHz (left) down to 1 kHz (right), log taper.
  // Y = bit depth, 16 bit (bottom) down to 2 bit (top). Fractional bits are
  //     allowed, so the step size glides instead of jumping.
  // At x = 0, y = 0 the stage is a bit-exact bypass.
  //
  // Modes:
  //   0  crusher 1  "sampler"  sample and hold, rounded quantizer, then a
  //                            reconstruction low pass at 0.45 x hold rate.
  //                            Warm, SP style.
  //   1  crusher 2  "raw"      sample and hold, quantizer truncates toward
  //                            zero (quiet tails gate out), no filter.
  //                            Brightest and most aliased.
  //   2  crusher 3  "broken"   mu-law companded quantizer (8 bit console
  //                            grit) plus a jittered sample clock that wobbles
  //                            more as the rate drops.
  //
  // Mode changes crossfade old and new output over 10 ms (no clicks).
  // Within a block, rate and step size ramp per sample (no zipper noise).
  class CrusherStage extends SlotStage {
    constructor() {
      super();
      this.sr = 44100;
      this.mode = 0;
      this.prevMode = 0;
      this.fadeLen = 441;
      this.fadePos = 0;
      // Targets (set from setPosition) and per-sample current values.
      this.tInc = 1; this.tStep = 0; this.tX = 0;
      this.inc = 1; this.step = 0; this.xAmt = 0;
      this.bypass = true;
      this.reset();
    }

    prepare(sampleRate, maxBlockSize) {
      this.sr = sampleRate;
      this.fadeLen = Math.max(1, Math.round(sampleRate * 0.010));
      this.reset();
    }

    reset() {
      this.phase = 1;               // forces a fresh grab on the first sample
      this.holdL = 0; this.holdR = 0;
      this.lpL = 0; this.lpR = 0;   // reconstruction filter (mode 0)
      this.rng = 0x1234567;
      this.fadePos = 0;
      this.inc = this.tInc; this.step = this.tStep; this.xAmt = this.tX;
    }

    setPosition(x, y) {
      const map = root.MSProduct.map;
      const rate = map.crushRateHz(x);
      const bits = map.crushBits(y);
      // x = 0 means no rate reduction at any host rate (44.1k hold on a
      // 48k host would otherwise alias at the pad's resting position).
      this.tInc = x <= 1e-6 ? 1 : Math.min(1, rate / this.sr);
      // step = 0 means "do not quantize" (exact bypass of the bit stage).
      this.tStep = y <= 1e-6 ? 0 : 1 / Math.pow(2, bits - 1);
      this.tX = x;
      this.bypass = x <= 1e-6 && y <= 1e-6;
    }

    setMode(mode) {
      if (mode === this.mode) return;
      this.prevMode = this.mode;
      this.mode = mode;
      this.fadePos = this.fadeLen;
      // Start the incoming mode's filter from the current signal so it
      // does not wake up with stale state.
      if (mode === 0) { this.lpL = this.holdL; this.lpR = this.holdR; }
    }

    nextRandom() {
      // xorshift32, allocation free, deterministic.
      let r = this.rng;
      r ^= r << 13; r ^= r >>> 17; r ^= r << 5;
      this.rng = r >>> 0;
      return this.rng / 4294967296;
    }

    quantize(v, step, mode) {
      if (step <= 0) return v;
      if (mode === 1) return Math.trunc(v / step) * step;
      if (mode === 2) {
        const MU = 255, LN = Math.log(1 + MU);
        const a = Math.min(1, Math.abs(v));
        let c = Math.log(1 + MU * a) / LN;
        c = Math.min(1, Math.round(c / step) * step);
        const e = (Math.pow(1 + MU, c) - 1) / MU;
        return v < 0 ? -e : e;
      }
      return Math.round(v / step) * step;
    }

    // One mode's post processing on the held, quantized sample.
    post(v, ch, mode, lpCoeff) {
      if (mode === 0) {
        if (lpCoeff >= 1) return v;
        if (ch) { this.lpR += (v - this.lpR) * lpCoeff; return this.lpR; }
        this.lpL += (v - this.lpL) * lpCoeff; return this.lpL;
      }
      return v;
    }

    process(left, right, n, sidechain) {
      if (this.bypass && this.fadePos === 0 &&
          this.inc >= 1 && this.step === 0) {
        // Keep filter states tracking so leaving bypass is seamless.
        if (n > 0) {
          this.lpL = left[n - 1];
          this.lpR = right ? right[n - 1] : left[n - 1];
        }
        return;
      }

      const dInc = (this.tInc - this.inc) / n;
      const dStep = (this.tStep - this.step) / n;
      const dX = (this.tX - this.xAmt) / n;
      // Snap step to exactly 0 at the end of a ramp toward bypass.
      for (let i = 0; i < n; i++) {
        this.inc += dInc;
        this.step += dStep;
        this.xAmt += dX;
        if (i === n - 1) { this.inc = this.tInc; this.step = this.tStep; this.xAmt = this.tX; }

        const inL = left[i];
        const inR = right ? right[i] : inL;

        // Sample clock. Mode 2 jitters it, more as the rate drops.
        let inc = this.inc;
        if (this.mode === 2 || (this.fadePos > 0 && this.prevMode === 2)) {
          const j = 0.6 * this.xAmt;
          inc *= 1 + j * (this.nextRandom() - 0.5);
        }
        this.phase += inc;
        if (this.phase >= 1) {
          this.phase -= Math.floor(this.phase);
          this.holdL = inL;
          this.holdR = inR;
        }

        const holdRateHz = this.inc * this.sr;
        const lpCoeff = this.inc >= 1 ? 1 :
          1 - Math.exp(-2 * Math.PI * Math.min(0.45 * holdRateHz, 0.45 * this.sr) / this.sr);

        let oL = this.post(this.quantize(this.holdL, this.step, this.mode), 0, this.mode, lpCoeff);
        let oR = this.post(this.quantize(this.holdR, this.step, this.mode), 1, this.mode, lpCoeff);

        if (this.fadePos > 0) {
          const pL = this.post(this.quantize(this.holdL, this.step, this.prevMode), 0, this.prevMode, lpCoeff);
          const pR = this.post(this.quantize(this.holdR, this.step, this.prevMode), 1, this.prevMode, lpCoeff);
          const t = this.fadePos / this.fadeLen;   // 1 -> 0
          oL = oL * (1 - t) + pL * t;
          oR = oR * (1 - t) + pR * t;
          this.fadePos--;
        }

        left[i] = Number.isFinite(oL) ? oL : 0;
        if (right) right[i] = Number.isFinite(oR) ? oR : 0;
      }
    }
  }

  // ---------------------------------------------------------------------
  // Small DSP helpers shared by stages. Each maps to a tiny C++ struct.

  // RBJ biquad, transposed direct form II, stereo. Coefficients are set at
  // block rate.
  class Biquad {
    constructor() { this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.reset(); }
    reset() { this.z1L = this.z2L = this.z1R = this.z2R = 0; }
    setLowPass(fs, f, q) {
      const w = 2 * Math.PI * Math.min(f, 0.49 * fs) / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q);
      const a0 = 1 + al;
      this.b0 = (1 - c) / 2 / a0; this.b1 = (1 - c) / a0; this.b2 = this.b0;
      this.a1 = -2 * c / a0; this.a2 = (1 - al) / a0;
    }
    setPeak(fs, f, q, db) {
      const A = Math.pow(10, db / 40), w = 2 * Math.PI * f / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q);
      const a0 = 1 + al / A;
      this.b0 = (1 + al * A) / a0; this.b1 = -2 * c / a0; this.b2 = (1 - al * A) / a0;
      this.a1 = -2 * c / a0; this.a2 = (1 - al / A) / a0;
    }
    tickL(x) {
      const y = this.b0 * x + this.z1L;
      this.z1L = this.b1 * x - this.a1 * y + this.z2L;
      this.z2L = this.b2 * x - this.a2 * y;
      return y;
    }
    tickR(x) {
      const y = this.b0 * x + this.z1R;
      this.z1R = this.b1 * x - this.a1 * y + this.z2R;
      this.z2R = this.b2 * x - this.a2 * y;
      return y;
    }
  }

  // 4-point Hermite read from a circular buffer. delay in samples (>= 1).
  function hermiteRead(buf, mask, writeIdx, delay) {
    const d = Math.floor(delay), f = delay - d;
    const i0 = (writeIdx - d) & mask;
    const xm1 = buf[(i0 + 1) & mask], x0 = buf[i0], x1 = buf[(i0 - 1) & mask], x2 = buf[(i0 - 2) & mask];
    if (f === 0) return x0;
    const c1 = 0.5 * (x1 - xm1);
    const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
    const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    return ((c3 * f + c2) * f + c1) * f + x0;
  }

  // ---------------------------------------------------------------------
  // TapeStage  (slot 2)  ->  src/product/dsp/TapeStage.h/.cpp
  //
  // X = wow & flutter. A modulated delay line: slow wow (with a random
  //     drift so it never loops) plus fast flutter.
  // Y = drive. Tape saturation, head bump in the lows, and high end loss
  //     that grows with drive.
  // At x = 0, y = 0 the stage is transparent apart from its fixed latency
  // (10 ms), which it reports so the engine delays the dry path to match.
  //
  // Chain: wow/flutter delay -> saturation -> head bump -> HF loss.
  //
  // Modes (switching morphs the settings over ~60 ms, no clicks):
  //   0  tape 1  "reel"      studio reel to reel. Gentle wow, light
  //                          flutter, soft saturation, low bump, open top.
  //   1  tape 2  "cassette"  more flutter, harder saturation, darker top.
  //   2  tape 3  "worn"      stretched tape. Deep drifting wow, heavy
  //                          saturation, dull top end.
  const TAPE_MODES = [
    //  wowHz wowDev  flHz flDev   drift  driveDb  bumpHz bumpDb  hfCut
    [  0.50, 0.004,   7.0, 0.0012, 0.25,   12,      60,    2.5,  12000 ],
    [  0.80, 0.006,  11.0, 0.0025, 0.35,   18,      90,    2.0,   7000 ],
    [  0.35, 0.014,   9.0, 0.0030, 0.80,   22,     110,    3.0,   4500 ]
  ];

  class TapeStage extends SlotStage {
    constructor() {
      super();
      this.sr = 44100;
      this.x = 0; this.y = 0;          // targets
      this.cx = 0; this.cy = 0;        // per-sample ramped values
      this.mode = 0;
      this.m = TAPE_MODES[0].slice(); // morphing mode settings
      this.bump = new Biquad();
      this.hf = new Biquad();
      this.prepare(44100, 128);
    }

    prepare(sampleRate, maxBlockSize) {
      this.sr = sampleRate;
      this.baseDelay = Math.round(0.010 * sampleRate);
      let size = 1;
      while (size < this.baseDelay * 2 + 8) size <<= 1;
      this.bufL = new Float32Array(size);
      this.bufR = new Float32Array(size);
      this.mask = size - 1;
      this.reset();
    }

    reset() {
      this.bufL.fill(0); this.bufR.fill(0);
      this.w = 0;
      this.wowPh = 0; this.flPh = 0;
      this.drift = 0; this.driftTarget = 0; this.driftCount = 0;
      this.rng = 0x2468ace;
      this.bump.reset(); this.hf.reset();
      this.cx = this.x; this.cy = this.y;
    }

    getLatencyFrames() { return this.baseDelay; }
    getTailSeconds() { return 0.02; }

    setPosition(x, y) { this.x = x; this.y = y; }
    setMode(mode) { this.mode = mode; }

    nextRandom() {
      let r = this.rng;
      r ^= r << 13; r ^= r >>> 17; r ^= r << 5;
      this.rng = r >>> 0;
      return this.rng / 4294967296 * 2 - 1;
    }

    process(left, right, n, sidechain) {
      const sr = this.sr, m = this.m, target = TAPE_MODES[this.mode];
      // Morph mode settings (block rate, ~60 ms).
      const k = 1 - Math.exp(-n / (0.060 * sr));
      for (let j = 0; j < m.length; j++) {
        m[j] += (target[j] - m[j]) * k;
        if (Math.abs(target[j] - m[j]) < 1e-9 * (1 + Math.abs(target[j]))) m[j] = target[j];
      }
      const [wowHz, wowDev, flHz, flDev, driftAmt, driveDb, bumpHz, bumpDb, hfCut] = m;

      const y0 = this.cy, y1 = this.y, x0 = this.cx, x1 = this.x;
      const eqOn = y0 > 1e-6 || y1 > 1e-6;
      if (eqOn) {
        const yb = y1;
        this.bump.setPeak(sr, bumpHz, 0.9, bumpDb * yb);
        this.hf.setLowPass(sr, 20000 + (hfCut - 20000) * Math.pow(yb, 0.7), 0.707);
      }

      // Depth in samples for the requested pitch deviation:
      // dev = 2 pi f A / sr  ->  A = dev sr / (2 pi f)
      // Ramped per sample from last block's values so a mode morph never
      // steps the delay time (which would click).
      const wowA1 = wowDev * sr / (2 * Math.PI * wowHz);
      const flA1 = flDev * sr / (2 * Math.PI * flHz);
      const wowA0 = this.wowA === undefined ? wowA1 : this.wowA;
      const flA0 = this.flA === undefined ? flA1 : this.flA;
      const wowInc = wowHz / sr, flInc = flHz / sr;
      const maxSwing = this.baseDelay - 3;

      for (let i = 0; i < n; i++) {
        const t = (i + 1) / n;
        const x = x0 + (x1 - x0) * t;
        const y = y0 + (y1 - y0) * t;
        const wowA = wowA0 + (wowA1 - wowA0) * t;
        const flA = flA0 + (flA1 - flA0) * t;

        // Random drift: new target every ~0.25 s, slewed smoothly.
        if (--this.driftCount <= 0) {
          this.driftTarget = this.nextRandom();
          this.driftCount = Math.round(0.25 * sr);
        }
        this.drift += (this.driftTarget - this.drift) * (4 / sr);

        this.wowPh += wowInc; if (this.wowPh >= 1) this.wowPh -= 1;
        this.flPh += flInc; if (this.flPh >= 1) this.flPh -= 1;
        let mod = x * (wowA * (Math.sin(2 * Math.PI * this.wowPh) + driftAmt * this.drift) +
                       flA * Math.sin(2 * Math.PI * this.flPh));
        if (mod > maxSwing) mod = maxSwing; else if (mod < -maxSwing) mod = -maxSwing;

        const inL = left[i], inR = right ? right[i] : inL;
        this.bufL[this.w] = inL;
        this.bufR[this.w] = inR;
        const d = this.baseDelay + mod;
        let l = hermiteRead(this.bufL, this.mask, this.w, d);
        let r = hermiteRead(this.bufR, this.mask, this.w, d);
        this.w = (this.w + 1) & this.mask;

        if (y > 0) {
          // Saturation: tanh with pre gain, level compensated, blended in
          // over the first third of the travel so y = 0 is exact.
          const g = Math.pow(10, (driveDb * y) / 20);
          // Level match: a 0.6 peak (about -4.4 dBFS) comes out at 0.6.
          const comp = 0.6 / Math.tanh(g * 0.6);
          const mix = Math.min(1, y * 3);
          l += mix * (Math.tanh(g * l) * comp - l);
          r += mix * (Math.tanh(g * r) * comp - r);
        }
        if (eqOn) {
          l = this.hf.tickL(this.bump.tickL(l));
          r = this.hf.tickR(this.bump.tickR(r));
        }

        left[i] = Number.isFinite(l) ? l : 0;
        if (right) right[i] = Number.isFinite(r) ? r : 0;
      }
      this.cx = x1; this.cy = y1;
      this.wowA = wowA1; this.flA = flA1;
      if (!eqOn) { this.bump.reset(); this.hf.reset(); }
    }
  }

  // ProductSlots.cpp createStage()
  function createStage(index) {
    if (index === 1) return new TapeStage();
    if (index === 3) return new CrusherStage();
    return new PassThroughStage();
  }

  root.MSStages = {
    SlotStage: SlotStage,
    PassThroughStage: PassThroughStage,
    CrusherStage: CrusherStage,
    TapeStage: TapeStage,
    createStage: createStage
  };
})(globalThis);
