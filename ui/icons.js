// Drawn SVG icons: the four apparatus and the mode switch glyphs.
// Static for now. Animation (press slams, reels spin, record spins, screen
// pixelates) comes after the DSP, per Machine Science 02 Icon Animations.pdf.

(function (root) {
  'use strict';

  // All apparatus are drawn in a 160 x 120 viewBox, filled in the slot colour.
  const apparatus = {
    ducker: function (c) {
      return '<svg viewBox="0 0 160 120" class="apparatus">' +
        '<rect x="30" y="8" width="100" height="10" rx="3" fill="' + c + '"/>' +
        '<rect x="38" y="18" width="9" height="88" fill="' + c + '"/>' +
        '<rect x="113" y="18" width="9" height="88" fill="' + c + '"/>' +
        '<rect x="76" y="18" width="8" height="26" fill="' + c + '" class="ram"/>' +
        '<rect x="54" y="44" width="52" height="16" rx="2" fill="' + c + '" class="ram"/>' +
        '<rect x="60" y="78" width="40" height="14" rx="2" fill="' + c + '"/>' +
        '<rect x="24" y="100" width="112" height="10" rx="5" fill="' + c + '"/>' +
        '</svg>';
    },
    tape: function (c) {
      const reel = function (cx) {
        return '<g class="reel" style="transform-origin:' + cx + 'px 46px">' +
          '<circle cx="' + cx + '" cy="46" r="26" fill="none" stroke="' + c + '" stroke-width="5"/>' +
          '<circle cx="' + cx + '" cy="46" r="5" fill="' + c + '"/>' +
          '<line x1="' + cx + '" y1="46" x2="' + cx + '" y2="22" stroke="' + c + '" stroke-width="5" stroke-linecap="round"/>' +
          '<line x1="' + cx + '" y1="46" x2="' + (cx - 20) + '" y2="58" stroke="' + c + '" stroke-width="5" stroke-linecap="round"/>' +
          '<line x1="' + cx + '" y1="46" x2="' + (cx + 20) + '" y2="58" stroke="' + c + '" stroke-width="5" stroke-linecap="round"/>' +
          '</g>';
      };
      return '<svg viewBox="0 0 160 120" class="apparatus">' +
        reel(48) + reel(112) +
        '<rect x="70" y="80" width="20" height="12" rx="2" fill="' + c + '"/>' +
        '<rect x="14" y="96" width="132" height="8" rx="4" fill="' + c + '"/>' +
        '</svg>';
    },
    vinyl: function (c) {
      let rings = '';
      for (let r = 40; r >= 12; r -= 7) {
        rings += '<circle cx="62" cy="56" r="' + r + '" fill="none" stroke="' + c + '" stroke-width="4"/>';
      }
      return '<svg viewBox="0 0 160 120" class="apparatus">' +
        '<g class="record" style="transform-origin:62px 56px">' + rings +
        '<circle cx="62" cy="56" r="4" fill="' + c + '"/>' +
        '<line x1="62" y1="56" x2="62" y2="44" stroke="' + c + '" stroke-width="3" stroke-linecap="round"/></g>' +
        '<line x1="128" y1="20" x2="86" y2="56" stroke="' + c + '" stroke-width="5" stroke-linecap="round"/>' +
        '<circle cx="128" cy="20" r="8" fill="' + c + '"/>' +
        '<rect x="14" y="104" width="132" height="8" rx="4" fill="' + c + '"/>' +
        '</svg>';
    },
    crusher: function (c) {
      return '<svg viewBox="0 0 160 120" class="apparatus">' +
        '<rect x="12" y="6" width="136" height="88" rx="6" fill="' + c + '"/>' +
        '<rect x="20" y="14" width="96" height="72" rx="2" fill="#424C60"/>' +
        '<g stroke="' + c + '" stroke-width="1" opacity="0.6">' +
        '<line x1="44" y1="14" x2="44" y2="86"/><line x1="68" y1="14" x2="68" y2="86"/><line x1="92" y1="14" x2="92" y2="86"/>' +
        '<line x1="20" y1="38" x2="116" y2="38"/><line x1="20" y1="62" x2="116" y2="62"/></g>' +
        '<g fill="' + c + '" class="steps">' +
        '<rect x="26" y="44" width="16" height="6"/><rect x="40" y="32" width="18" height="6"/>' +
        '<rect x="58" y="58" width="16" height="6"/><rect x="74" y="68" width="14" height="6"/>' +
        '<rect x="88" y="40" width="14" height="6"/><rect x="100" y="26" width="12" height="6"/></g>' +
        '<circle cx="133" cy="28" r="7" fill="none" stroke="#424C60" stroke-width="3"/>' +
        '<circle cx="133" cy="52" r="7" fill="none" stroke="#424C60" stroke-width="3"/>' +
        '<rect x="126" y="70" width="14" height="8" rx="1" fill="#424C60"/>' +
        '<rect x="70" y="94" width="20" height="8" fill="' + c + '"/>' +
        '<rect x="46" y="102" width="68" height="8" rx="4" fill="' + c + '"/>' +
        '</svg>';
    }
  };

  // Mode glyphs, 28 x 14 viewBox, stroked in white.
  const S = 'fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"';
  const modeGlyphs = {
    ducker: [
      '<path ' + S + ' d="M3 3 L7 11 Q12 11 25 11"/>',
      '<path ' + S + ' d="M3 3 L7 11 Q17 10 25 6"/>',
      '<path ' + S + ' d="M3 3 L7 11 Q14 4 25 3"/>'
    ],
    tape: [
      '<circle ' + S + ' cx="9" cy="7" r="4"/><circle ' + S + ' cx="19" cy="7" r="4"/>',
      '<rect ' + S + ' x="4" y="3" width="20" height="9" rx="1.5"/><circle ' + S + ' cx="10" cy="7.5" r="1.6"/><circle ' + S + ' cx="18" cy="7.5" r="1.6"/>',
      '<rect ' + S + ' x="5" y="4" width="18" height="7" rx="1"/><line ' + S + ' x1="9" y1="7.5" x2="19" y2="7.5"/>'
    ],
    vinyl: [
      '<circle ' + S + ' cx="14" cy="7" r="5.5"/><circle fill="currentColor" cx="14" cy="7" r="1.6"/>',
      '<circle ' + S + ' cx="14" cy="7" r="4"/><circle fill="currentColor" cx="14" cy="7" r="1.4"/>',
      '<circle ' + S + ' cx="14" cy="7" r="2.6"/>'
    ],
    crusher: [
      '<path ' + S + ' d="M3 11 H10 V7 H17 V3 H25"/>',
      '<path ' + S + ' d="M3 9 H8 V4 H13 V10 H18 V5 H25"/>',
      '<path ' + S + ' d="M3 11 H7 M10 8 H14 M17 5 H21 M23 3 H25"/>'
    ]
  };

  root.MSIcons = { apparatus: apparatus, modeGlyphs: modeGlyphs };
})(window);
