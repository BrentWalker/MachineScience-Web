# Machine Science web build: porting notes for the JUCE repo

The browser version is built to drop back into the Beatsmith template that
`MachineScience` was stamped from. The shell in the JUCE repo already works,
so the port is the **product layer only**.

| Web file | JUCE file | Notes |
|---|---|---|
| `product/slots.js` | `src/product/ProductSlots.cpp` (`kSlots`) | Names, axis names, defaults, mode names, readout formatters. Axis mappings live in `MSProduct.map`. |
| `product/stages.js` | `src/product/dsp/*.h/.cpp` + `createStage()` | Each class has the exact `SlotStage` methods. Translate one to one. |
| `product/slots.js` `HasSidechain: true` | `src/product/ProductConfig.h` | Ducker needs the sidechain bus, so flip `HasSidechain` to `true`. |
| `ui/icons.js` | `src/product/gui/` (`SlotIcon`, `drawModeGlyph`, `slotColour`) | Apparatus drawings and mode glyphs. |
| `engine/engine-worklet.js` | `src/core/engine/MainDSPEngine.cpp`, `JUCEEQProcessor`, `JUCEClipperProcessor` | Shared skeleton, ported from the template for listening only. **Do not port back**, the C++ is canonical. |

## Rules the web stages follow

- Allocation only in `prepare()`. `process()` is allocation free.
- `setPosition(x, y)` gets the smoothed 0..1 pad position. At the slot's defaults the stage is neutral.
- `setMode()` switches without a click.
- `process(left, right, n, sidechain)` works in place. `sidechain.left` is `null` with no key.
- No NaN or Inf for any input, position or mode.

## Known differences from the JUCE shell

- Worklet blocks are 128 frames. The block-rate smoother coefficient is scaled so smoothing time per second matches a 512-frame JUCE block.
- Input and output trims use the shipped range, -60 to +12 dB with the unity detent at 0 dB (not the stale -36 to +12 in the PDF).

## Shared helpers

`Biquad` (RBJ, TDF II) and `hermiteRead` (4 point Hermite delay read) in `product/stages.js` are small enough to become one header in `src/product/dsp/`.

## Status

| Slot | Stage | State |
|---|---|---|
| 1 Ducker | `DuckerStage` | built in web, ready to port. Needs `HasSidechain = true`. No latency. |
| 2 Tape | `TapeStage` | built in web, ready to port. Reports 10 ms latency (fixed delay line center). |
| 3 Vinyl | `VinylStage` | built in web, ready to port. No latency. Noise is generated in the stage (xorshift32 RNG). |
| 4 Crusher | `CrusherStage` | built in web, ready to port (see comments in `product/stages.js`) |
