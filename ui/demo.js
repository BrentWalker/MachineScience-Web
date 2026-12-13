// Built-in audio for testing without loading anything: a two bar beat at
// 90 BPM (kick, snare, hats, bass, chord pad) plus a kick-only track that
// feeds the Ducker's sidechain key. Both are rendered offline so they loop
// sample-locked.

(function (root) {
  'use strict';

  const BPM = 90;
  const BARS = 2;

  function beatSeconds() { return 60 / BPM; }
  function loopSeconds() { return beatSeconds() * 4 * BARS; }

  function noiseBuffer(ctx, seconds) {
    const b = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
    const d = b.getChannelData(0);
    let seed = 12345;
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      d[i] = seed / 0x3fffffff - 1;
    }
    return b;
  }

  function kick(ctx, out, t, level) {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + 0.003);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    o.connect(g).connect(out);
    o.start(t); o.stop(t + 0.5);
  }

  function snare(ctx, out, t, noise) {
    const n = ctx.createBufferSource(); n.buffer = noise;
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.45, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    n.connect(f).connect(g).connect(out);
    n.start(t); n.stop(t + 0.25);
    const o = ctx.createOscillator(); o.frequency.value = 190;
    const g2 = ctx.createGain();
    g2.gain.setValueAtTime(0.3, t);
    g2.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(g2).connect(out); o.start(t); o.stop(t + 0.12);
  }

  function hat(ctx, out, t, noise, level) {
    const n = ctx.createBufferSource(); n.buffer = noise;
    const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
    const g = ctx.createGain();
    g.gain.setValueAtTime(level, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    n.connect(f).connect(g).connect(out);
    n.start(t); n.stop(t + 0.06);
  }

  function pad(ctx, out, t, dur, freqs) {
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.07, t + 0.05);
    g.gain.setValueAtTime(0.07, t + dur - 0.05);
    g.gain.linearRampToValueAtTime(0, t + dur);
    f.connect(g).connect(out);
    freqs.forEach(function (fr, i) {
      [-6, 6].forEach(function (det, j) {
        const o = ctx.createOscillator(); o.type = 'sawtooth';
        o.frequency.value = fr; o.detune.value = det;
        const p = ctx.createStereoPanner(); p.pan.value = j ? 0.5 : -0.5;
        o.connect(p).connect(f); o.start(t); o.stop(t + dur);
      });
    });
  }

  function bass(ctx, out, t, dur, freq) {
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.32, t + 0.01);
    g.gain.setValueAtTime(0.32, t + dur - 0.04);
    g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g).connect(out); o.start(t); o.stop(t + dur);
  }

  function kickTimes() {
    // Classic boom bap: 1, the "and" of 2, 3. Per bar.
    const b = beatSeconds();
    const times = [];
    for (let bar = 0; bar < BARS; bar++) {
      const o = bar * 4 * b;
      times.push(o, o + 1.5 * b, o + 2 * b, o + 2.75 * b);
    }
    return times;
  }

  async function render(sampleRate) {
    const len = Math.ceil(loopSeconds() * sampleRate);
    const ctx = new OfflineAudioContext(2, len, sampleRate);
    const noise = noiseBuffer(ctx, 0.3);
    const bus = ctx.createGain(); bus.gain.value = 0.8; bus.connect(ctx.destination);
    const b = beatSeconds();
    kickTimes().forEach(function (t) { kick(ctx, bus, t, 0.9); });
    for (let bar = 0; bar < BARS; bar++) {
      const o = bar * 4 * b;
      snare(ctx, bus, o + b, noise);
      snare(ctx, bus, o + 3 * b, noise);
      for (let i = 0; i < 8; i++) hat(ctx, bus, o + i * b / 2, noise, i % 2 ? 0.08 : 0.14);
      // Cm9 then Abmaj7
      const chord = bar === 0 ? [130.8, 155.6, 196.0, 233.1, 293.7] : [103.8, 130.8, 155.6, 196.0, 261.6];
      pad(ctx, bus, o, 4 * b, chord);
      bass(ctx, bus, o, 1.5 * b, bar === 0 ? 65.4 : 51.9);
      bass(ctx, bus, o + 2 * b, 1.8 * b, bar === 0 ? 65.4 : 51.9);
    }
    const mix = await ctx.startRendering();
    const key = await renderKick(sampleRate, kickTimes());
    return { mix: mix, key: key };
  }

  async function renderKick(sampleRate, times, seconds) {
    const len = Math.ceil((seconds || loopSeconds()) * sampleRate);
    const ctx = new OfflineAudioContext(1, len, sampleRate);
    times.forEach(function (t) { kick(ctx, ctx.destination, t, 0.9); });
    return ctx.startRendering();
  }

  // Four on the floor at 90 BPM, used as the key for a loaded file or mic.
  function renderFourOnFloor(sampleRate) {
    const b = beatSeconds();
    const times = [];
    for (let i = 0; i < 4 * BARS; i++) times.push(i * b);
    return renderKick(sampleRate, times);
  }

  root.MSDemo = { render: render, renderFourOnFloor: renderFourOnFloor, BPM: BPM };
})(window);
