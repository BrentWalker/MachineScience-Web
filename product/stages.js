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
// Status: all four slots are PassThroughStage. The real Ducker, Tape, Vinyl
// and Crusher stages land here one at a time.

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

  // ProductSlots.cpp createStage()
  function createStage(index) {
    return new PassThroughStage();
  }

  root.MSStages = {
    SlotStage: SlotStage,
    PassThroughStage: PassThroughStage,
    createStage: createStage
  };
})(globalThis);
