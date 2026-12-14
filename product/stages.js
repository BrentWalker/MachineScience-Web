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
// Status: Crusher is built. Ducker, Tape and Vinyl are still PassThroughStage.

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

  // ProductSlots.cpp createStage()
  function createStage(index) {
    if (index === 3) return new CrusherStage();
    return new PassThroughStage();
  }

  root.MSStages = {
    SlotStage: SlotStage,
    PassThroughStage: PassThroughStage,
    CrusherStage: CrusherStage,
    createStage: createStage
  };
})(globalThis);
