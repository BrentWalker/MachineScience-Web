// Machine Science product layer: what each pad means.
//
// Mirrors src/product/ProductSlots.cpp in the JUCE repo. This file is loaded
// twice: by the page (labels, readouts) and inside the audio worklet
// (defaults), so the two can never drift. Same rule as SlotDefinition.h.
//
// Positions are 0..1 on both axes. X = 0 is the left edge, Y = 0 is the
// bottom edge ("0 point" in the reference PDF).

(function (root) {
  'use strict';

  function pct(v) { return Math.round(v * 100) + '%'; }

  // Ducker release: 20 ms .. 1 s, log taper.
  function releaseMs(x) { return 20 * Math.pow(50, x); }
  // Ducker depth: 0 .. -30 dB.
  function depthDb(y) { return -30 * y; }
  // Crusher sample rate: 44.1 kHz .. 1 kHz, log taper.
  function crushRateHz(x) { return 44100 * Math.pow(1000 / 44100, x); }
  // Crusher bit depth: 16 .. 2 bit.
  function crushBits(y) { return 16 - 14 * y; }

  function fmtMs(x) {
    var ms = releaseMs(x);
    return ms >= 1000 ? (ms / 1000).toFixed(2) + ' s' : Math.round(ms) + ' ms';
  }
  function fmtDb(y) {
    var db = depthDb(y);
    return (db <= -0.05 ? '-' : '') + Math.abs(db).toFixed(1) + ' dB';
  }
  function fmtHz(x) {
    var hz = crushRateHz(x);
    return hz >= 1000 ? (hz / 1000).toFixed(1) + ' kHz' : Math.round(hz) + ' Hz';
  }
  function fmtBits(y) { return Math.round(crushBits(y)) + ' bit'; }

  // SlotDefinition fields, same order as the C++ struct.
  var slots = [
    {
      key: 'ducker', name: 'Ducker', title: 'Ducker',
      xAxisName: 'release', yAxisName: 'depth',
      defaultX: 0.3, defaultY: 0.0,
      bipolarX: false, bipolarY: false,
      modeNames: ['ducker 1', 'ducker 2', 'ducker 3'], defaultMode: 0,
      formatX: fmtMs, formatY: fmtDb,
      colour: '#825B44'
    },
    {
      key: 'tape', name: 'Tape', title: 'Tape',
      xAxisName: 'wow', yAxisName: 'drive',
      defaultX: 0.0, defaultY: 0.0,
      bipolarX: false, bipolarY: false,
      modeNames: ['tape 1', 'tape 2', 'tape 3'], defaultMode: 0,
      formatX: pct, formatY: pct,
      colour: '#A27453'
    },
    {
      key: 'vinyl', name: 'Vinyl', title: 'Vinyl',
      xAxisName: 'wear', yAxisName: 'noise',
      defaultX: 0.0, defaultY: 0.0,
      bipolarX: false, bipolarY: false,
      modeNames: ['vinyl 1', 'vinyl 2', 'vinyl 3'], defaultMode: 0,
      formatX: pct, formatY: pct,
      colour: '#E77172'
    },
    {
      key: 'crusher', name: 'Crusher', title: 'Crusher',
      xAxisName: 'rate', yAxisName: 'bits',
      defaultX: 0.0, defaultY: 0.0,
      bipolarX: false, bipolarY: false,
      modeNames: ['crusher 1', 'crusher 2', 'crusher 3'], defaultMode: 0,
      formatX: fmtHz, formatY: fmtBits,
      colour: '#F29C93'
    }
  ];

  root.MSProduct = {
    name: 'Machine Science',
    subtitle: 'machine room bus',
    version: 'web 0.6.1',
    presets: [{ name: 'init', slots: null }],
    // ProductConfig.h
    SlotsReorderable: false,
    HasSidechain: true,
    slots: slots,
    // Axis mappings shared by stages and readouts.
    map: {
      releaseMs: releaseMs,
      depthDb: depthDb,
      crushRateHz: crushRateHz,
      crushBits: crushBits
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
