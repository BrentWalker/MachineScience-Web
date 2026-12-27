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
// Status: all four stages are built (Ducker, Tape, Vinyl, Crusher).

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
    setHighPass(fs, f, q) {
      const w = 2 * Math.PI * Math.min(f, 0.49 * fs) / fs, c = Math.cos(w), al = Math.sin(w) / (2 * q);
      const a0 = 1 + al;
      this.b0 = (1 + c) / 2 / a0; this.b1 = -(1 + c) / a0; this.b2 = this.b0;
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

  // ---------------------------------------------------------------------
  // VinylStage  (slot 3)  ->  src/product/dsp/VinylStage.h/.cpp
  //
  // X = wear. The playback band narrows (low cut rises, high cut falls),
  //     the stereo image folds toward mono, and a little groove distortion
//     creeps in.
  // Y = surface noise. Crackle, the odd pop, and surface hiss, generated
  //     here and added before the wear filters so worn records sound worn
  //     all the way through.
  // At x = 0, y = 0 the stage is a bit-exact bypass. No latency.
  //
  // Modes (switching morphs the settings over ~60 ms, no clicks):
  //   0  vinyl 1  "LP"   33 rpm album. Gentle band limit, soft crackle.
  //   1  vinyl 2  "45"   7 inch single. Thinner, crisper crackle, more pops.
  //   2  vinyl 3  "78"   shellac. Narrow mid band, folds to mono, loud
  //                       surface roar and dense crackle.
  const VINYL_MODES = [
    //  hpHz  lpHz   mono  grit  crackle/s pops/s  hissDb
    [   50,   8500, 0.35, 0.15,   35,      0.4,    -54 ],
    [   90,   8000, 0.55, 0.25,   60,      1.0,    -48 ],
    [  220,   4500, 1.00, 0.40,  110,      2.0,    -36 ]
  ];

  class VinylStage extends SlotStage {
    constructor() {
      super();
      this.sr = 44100;
      this.x = 0; this.y = 0; this.cx = 0; this.cy = 0;
      this.mode = 0;
      this.m = VINYL_MODES[0].slice();
      this.hp1 = new Biquad(); this.hp2 = new Biquad();
      this.lp1 = new Biquad(); this.lp2 = new Biquad();
      this.prepare(44100, 128);
    }

    prepare(sampleRate, maxBlockSize) {
      this.sr = sampleRate;
      this.crackleDecay = Math.exp(-1 / (0.00015 * sampleRate));
      this.popDecay = Math.exp(-1 / (0.0015 * sampleRate));
      this.reset();
    }

    reset() {
      this.rng = 0x13579bd;
      this.cL = this.cR = 0;          // crackle impulse state
      this.chpL = this.chpR = 0;      // crackle high pass memory
      this.pop = 0; this.popLp = 0;   // pop state (mono, it is the groove)
      this.hissLpL = this.hissLpR = 0;
      this.hp1.reset(); this.hp2.reset(); this.lp1.reset(); this.lp2.reset();
      this.cx = this.x; this.cy = this.y;
    }

    setPosition(x, y) { this.x = x; this.y = y; }
    setMode(mode) { this.mode = mode; }

    rand() {
      let r = this.rng;
      r ^= r << 13; r ^= r >>> 17; r ^= r << 5;
      this.rng = r >>> 0;
      return this.rng / 4294967296;
    }

    process(left, right, n, sidechain) {
      const sr = this.sr, m = this.m, target = VINYL_MODES[this.mode];
      const k = 1 - Math.exp(-n / (0.060 * sr));
      for (let j = 0; j < m.length; j++) {
        m[j] += (target[j] - m[j]) * k;
        if (Math.abs(target[j] - m[j]) < 1e-9 * (1 + Math.abs(target[j]))) m[j] = target[j];
      }
      const [hpHz, lpHz, monoAmt, grit, crackleRate, popRate, hissDb] = m;

      const x0 = this.cx, x1 = this.x, y0 = this.cy, y1 = this.y;
      const wearOn = x0 > 1e-6 || x1 > 1e-6;
      const noiseOn = y0 > 1e-6 || y1 > 1e-6;
      if (!wearOn && !noiseOn) {
        this.cx = x1; this.cy = y1;
        return;
      }

      if (wearOn) {
        // Log glide from full band to the mode's band. 4th order each side.
        const w = Math.pow(x1, 0.8);
        const hp = 20 * Math.pow(hpHz / 20, w);
        const lp = 20000 * Math.pow(lpHz / 20000, w);
        this.hp1.setHighPass(sr, hp, 0.541); this.hp2.setHighPass(sr, hp, 1.307);
        this.lp1.setLowPass(sr, lp, 0.541); this.lp2.setLowPass(sr, lp, 1.307);
      }

      const hissGain = Math.pow(10, hissDb / 20);
      const hissLpK = 1 - Math.exp(-2 * Math.PI * 6000 / sr);
      const chpK = Math.exp(-2 * Math.PI * 800 / sr);
      const popLpK = 1 - Math.exp(-2 * Math.PI * 1200 / sr);

      for (let i = 0; i < n; i++) {
        const t = (i + 1) / n;
        const x = x0 + (x1 - x0) * t;
        const y = y0 + (y1 - y0) * t;
        let l = left[i], r = right ? right[i] : l;

        if (y > 0) {
          // Crackle: random impulses, mostly tiny, randomly panned.
          if (this.rand() < crackleRate * y / sr) {
            const a = 0.25 * Math.pow(this.rand(), 3) * (this.rand() < 0.5 ? -1 : 1);
            const pan = this.rand();
            this.cL += a * (1 - pan); this.cR += a * pan;
          }
          // Pops: rare, bigger, darker.
          if (this.rand() < popRate * y / sr) {
            this.pop += (0.08 + 0.14 * this.rand()) * (this.rand() < 0.5 ? -1 : 1);
          }
          // Crackle is high passed so it ticks instead of thumping.
          this.chpL += (this.cL - this.chpL) * (1 - chpK);
          this.chpR += (this.cR - this.chpR) * (1 - chpK);
          const cl = this.cL - this.chpL, cr = this.cR - this.chpR;
          this.cL *= this.crackleDecay; this.cR *= this.crackleDecay;
          this.popLp += (this.pop - this.popLp) * popLpK;
          this.pop *= this.popDecay;
          // Surface hiss: white noise softened at 6 kHz.
          this.hissLpL += ((this.rand() * 2 - 1) - this.hissLpL) * hissLpK;
          this.hissLpR += ((this.rand() * 2 - 1) - this.hissLpR) * hissLpK;
          const hg = hissGain * y;
          l += y * cl + this.popLp + hg * this.hissLpL;
          r += y * cr + this.popLp + hg * this.hissLpR;
        }

        if (wearOn) {
          // Stereo image folds toward mono with wear (fully mono on 78s).
          const mono = monoAmt * x;
          const mid = 0.5 * (l + r), side = 0.5 * (l - r) * (1 - mono);
          l = mid + side; r = mid - side;
          // Groove distortion: a touch of soft clipping, blended.
          const g = grit * x;
          l += g * (Math.tanh(1.5 * l) / 1.5 - l);
          r += g * (Math.tanh(1.5 * r) / 1.5 - r);
          l = this.lp2.tickL(this.lp1.tickL(this.hp2.tickL(this.hp1.tickL(l))));
          r = this.lp2.tickR(this.lp1.tickR(this.hp2.tickR(this.hp1.tickR(r))));
        }

        left[i] = Number.isFinite(l) ? l : 0;
        if (right) right[i] = Number.isFinite(r) ? r : 0;
      }
      this.cx = x1; this.cy = y1;
      if (!wearOn) { this.hp1.reset(); this.hp2.reset(); this.lp1.reset(); this.lp2.reset(); }
    }
  }

  // ---------------------------------------------------------------------
  // DuckerStage  (slot 1)  ->  src/product/dsp/DuckerStage.h/.cpp
  //
  // Sidechain ducker. The key (sidechain input) drives a 0..1 envelope;
  // gain = depthDb(y) * envelope, so y = 0 is an exact bypass and no key
  // means no ducking.
  //
  // X = release, 20 ms .. 1 s (how long the music takes to come back).
  // Y = depth, 0 .. -30 dB (how far the music drops on each hit).
  //
  // Modes (the switch glyphs draw these release shapes):
  //   0  ducker 1  "hold"    each hit drops the music and holds it down for
  //                          the first 35% of the release, then it eases
  //                          back up. The deepest, most obvious pump.
  //   1  ducker 2  "smooth"  sidechain compressor feel: the drop follows how
  //                          loud the key is, then recovers on an
  //                          exponential curve. Most natural.
  //   2  ducker 3  "snap"    each hit drops the music for the first 5% of
  //                          the release, then it snaps back fast and the
  //                          last bit trails in. Bouncy.
  //
  // Hits are detected from the key with a fast peak follower and a
  // threshold with hysteresis (arm above -24 dBFS, re-arm below -30 dBFS).
  // The final gain runs through a 1 ms smoother so a hit never clicks, and
  // mode changes reuse the same envelope so switching is seamless.
  class DuckerStage extends SlotStage {
    constructor() {
      super();
      this.sr = 44100;
      this.x = 0.3; this.y = 0;
      this.cy = 0;
      this.mode = 0;
      this.prepare(44100, 128);
    }

    prepare(sampleRate, maxBlockSize) {
      this.sr = sampleRate;
      this.followAtt = 1 - Math.exp(-1 / (0.0005 * sampleRate));
      this.followRel = 1 - Math.exp(-1 / (0.010 * sampleRate));
      this.smoothK = 1 - Math.exp(-1 / (0.001 * sampleRate));
      this.compAtt = 1 - Math.exp(-1 / (0.002 * sampleRate));
      this.reset();
    }

    reset() {
      this.keyEnv = 0;      // peak follower on the key
      this.armed = true;    // ready for the next hit
      this.env = 0;         // 0..1 duck amount
      this.phase = 1;       // 0..1 position through a triggered release
      this.gain = 1;        // smoothed linear gain
      this.cy = this.y;
    }

    setPosition(x, y) { this.x = x; this.y = y; }
    setMode(mode) {
      if (mode === this.mode) return;
      // Carry the current duck amount into the new shape.
      if (mode !== 1) this.phase = this.shapeInverse(mode, this.env);
      this.mode = mode;
    }

    // Triggered release shapes: phase 0..1 -> duck amount 1..0.
    shape(mode, p) {
      if (p >= 1) return 0;
      if (mode === 0) {
        if (p < 0.35) return 1;
        const t = (p - 0.35) / 0.65;           // ease in out back to 0
        return 1 - t * t * (3 - 2 * t);
      }
      if (p < 0.05) return 1;                   // snap: brief full drop,
      const t = 1 - (p - 0.05) / 0.95;          // then fast out, long tail
      return t * t * t;
    }
    shapeInverse(mode, e) {
      if (e <= 0) return 1;
      if (e >= 1) return 0;
      if (mode === 0) {
        // Solve 1 - smoothstep(t) = e by bisection (only on mode change).
        let lo = 0, hi = 1;
        for (let k = 0; k < 20; k++) {
          const mid = 0.5 * (lo + hi), v = 1 - mid * mid * (3 - 2 * mid);
          if (v > e) lo = mid; else hi = mid;
        }
        return 0.35 + 0.65 * 0.5 * (lo + hi);
      }
      return 0.05 + 0.95 * (1 - Math.cbrt(e));
    }

    process(left, right, n, sidechain) {
      const y0 = this.cy, y1 = this.y;
      const hasKey = sidechain && sidechain.left;
      // Nothing to do: no depth, and the gain has settled back at unity.
      if (y0 <= 1e-6 && y1 <= 1e-6 && this.gain === 1) {
        this.cy = y1;
        return;
      }

      const releaseSec = root.MSProduct.map.releaseMs(this.x) / 1000;
      const phaseInc = 1 / (releaseSec * this.sr);
      const compRel = 1 - Math.exp(-1 / (releaseSec / 3 * this.sr));
      const ARM = 0.0631, REARM = 0.0316;       // -24 dBFS, -30 dBFS
      const kL = hasKey ? sidechain.left : null;
      const kR = hasKey ? (sidechain.right || sidechain.left) : null;

      for (let i = 0; i < n; i++) {
        const y = y0 + (y1 - y0) * ((i + 1) / n);

        // Key follower.
        let k = 0;
        if (hasKey) { const a = Math.abs(kL[i]), b = Math.abs(kR[i]); k = a > b ? a : b; }
        this.keyEnv += (k - this.keyEnv) * (k > this.keyEnv ? this.followAtt : this.followRel);

        if (this.mode === 1) {
          // Smooth: duck follows key level (soft, saturating curve).
          const target = Math.min(1, this.keyEnv / 0.5);
          this.env += (target - this.env) * (target > this.env ? this.compAtt : compRel);
        } else {
          if (this.armed && this.keyEnv > ARM) { this.phase = 0; this.armed = false; }
          else if (!this.armed && this.keyEnv < REARM) this.armed = true;
          if (this.phase < 1) this.phase = Math.min(1, this.phase + phaseInc);
          this.env = this.shape(this.mode, this.phase);
        }

        const db = -30 * y * this.env;
        const target = db > -0.0001 ? 1 : Math.pow(10, db / 20);
        this.gain += (target - this.gain) * this.smoothK;
        if (Math.abs(this.gain - 1) < 1e-7 && target === 1) this.gain = 1;

        left[i] *= this.gain;
        if (right) right[i] *= this.gain;
      }
      this.cy = y1;
    }
  }

  // ProductSlots.cpp createStage()
  function createStage(index) {
    if (index === 0) return new DuckerStage();
    if (index === 1) return new TapeStage();
    if (index === 2) return new VinylStage();
    if (index === 3) return new CrusherStage();
    return new PassThroughStage();
  }

  root.MSStages = {
    SlotStage: SlotStage,
    PassThroughStage: PassThroughStage,
    DuckerStage: DuckerStage,
    CrusherStage: CrusherStage,
    TapeStage: TapeStage,
    VinylStage: VinylStage,
    createStage: createStage
  };
})(globalThis);
