// Approved Machine Science apparatus (flat navy, 140 x 170) and mode glyphs
// (16 x 16). They move only while audio plays.
(function (root) {
  'use strict';
  const N = '#313043';
  const glyphs = {
    ducker: ['<path d="M1 3L4 13Q6 13 15 13"/>', '<path d="M1 3L4 13Q10 12 15 5"/>', '<path d="M1 3L4 13Q5 4 15 3"/>'],
    tape: [
      '<circle cx="4.5" cy="7" r="3.2"/><circle cx="11.5" cy="7" r="3.2"/><path d="M2 13H14"/>',
      '<rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/><circle cx="5.5" cy="8" r="1.4"/><circle cx="10.5" cy="8" r="1.4"/>',
      '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><circle cx="8" cy="7" r="2.2"/>'],
    vinyl: [
      '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r=".9" fill="#fff"/>',
      '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="2.4"/>',
      '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="3.8"/><circle cx="8" cy="8" r="1.6"/>'],
    crusher: ['<path d="M1 13H3V11H5V9H7V7H9V5H11V3H15"/>', '<path d="M1 13H4V9H8V5H12V2H15"/>', '<path d="M1 13H6V7H11V2H15"/>']
  };
  const map = root.MSProduct.map;
  const R = (x, y, w, h, r, c, extra) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + r + '" fill="' + c + '" ' + (extra || '') + '/>';
  const C = (x, y, r, c) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + c + '"/>';

  // svg(colour), then tick(el, dt, s) per frame.
  // s = { x, y, mode, colour, playing, level, key, mem }
  const apparatus = {
    ducker: {
      svg: c => R(8, 152, 124, 14, 2, N) + R(16, 40, 10, 114, 0, N) + R(114, 40, 10, 114, 0, N) + R(10, 26, 120, 20, 4, N) +
        R(52, 44, 36, 22, 2, N) + R(65, 64, 10, 20, 0, N, 'data-rod') + R(34, 84, 72, 10, 2, N, 'data-ram') +
        R(46, 118, 48, 34, 2, N, 'data-wp') + R(40, 31, 60, 4, 2, c),
      // The key slams the press. Depth sets the stroke, release the lift.
      tick(el, dt, s) {
        const m = s.mem, q = k => el.querySelector(k);
        const hit = s.playing ? Math.min(1, s.key * 1.4) : 0;
        m.env = Math.max(hit, (m.env || 0) * Math.exp(-dt * 1400 / map.releaseMs(s.x)));
        const bot = 94 + m.env * s.y * 40, top = Math.max(118, bot);
        q('[data-rod]').setAttribute('height', bot - 74); q('[data-ram]').setAttribute('y', bot - 10);
        const wp = q('[data-wp]');
        wp.setAttribute('y', top); wp.setAttribute('height', 152 - top);
        wp.setAttribute('x', 46 - (top - 118) * 0.35); wp.setAttribute('width', 48 + (top - 118) * 0.7);
      }
    },
    tape: {
      svg: c => [40, 100].map(x => '<g transform="translate(' + x + ' 54)">' + C(0, 0, 27, N) + '<g data-reel>' +
          C(14, 0, 6.5, c) + C(-7, 12.1, 6.5, c) + C(-7, -12.1, 6.5, c) + '</g>' + C(0, 0, 3.5, c) + '</g>').join('') +
        R(10, 84, 120, 74, 6, N) + R(18, 158, 14, 7, 0, N) + R(108, 158, 14, 7, 0, N) + R(20, 94, 44, 28, 3, c) +
        '<line data-n x1="42" y1="119" x2="42" y2="99" stroke="' + N + '" stroke-width="2.2" stroke-linecap="round"/>' +
        R(76, 96, 12, 7, 1.5, c) + R(92, 96, 12, 7, 1.5, c) + R(108, 96, 12, 7, 1.5, c) +
        R(20, 138, 100, 4, 2, c) + R(62, 132, 16, 12, 2, c) + R(66, 135, 8, 9, 0, N),
      // Reels roll with the audio and wobble with wow. The needle is a real
      // level meter, pushed further by drive.
      tick(el, dt, s) {
        const m = s.mem;
        m.t = (m.t || 0) + dt;
        m.speed = (m.speed || 0) + ((s.playing ? [150, 230, 190][s.mode] : 0) - (m.speed || 0)) * Math.min(1, dt * 4);
        m.ang = ((m.ang || 0) + dt * m.speed * (1 + s.x * 0.35 * Math.sin(m.t * 5) + s.x * 0.1 * Math.sin(m.t * 44))) % 3600;
        el.querySelectorAll('[data-reel]').forEach((g, i) => g.setAttribute('transform', 'rotate(' + (m.ang * (i ? 1.1 : 1)).toFixed(1) + ')'));
        const want = s.playing ? Math.min(1, s.level * (0.7 + 0.5 * s.y)) : 0;
        m.vu = (m.vu || 0) + (want - (m.vu || 0)) * Math.min(1, dt * (want > (m.vu || 0) ? 14 : 5));
        const a = (-55 + m.vu * 110) * Math.PI / 180, n = el.querySelector('[data-n]');
        n.setAttribute('x2', (42 + Math.sin(a) * 20).toFixed(1)); n.setAttribute('y2', (119 - Math.cos(a) * 20).toFixed(1));
      }
    },
    vinyl: {
      svg: c => '<rect x="8" y="64" width="124" height="96" rx="7" fill="none" stroke="' + N + '" stroke-width="6"/>' +
        R(20, 160, 14, 7, 0, N) + R(106, 160, 14, 7, 0, N) + C(62, 113, 40, N) +
        [34, 28, 22].map(r => '<circle cx="62" cy="113" r="' + r + '" fill="none" stroke="' + c + '" stroke-width="1" opacity=".5"/>').join('') +
        '<g data-sp>' + C(62, 113, 11, c) + R(60, 103, 4, 6, 1, N) +
        '<path d="M62 78A35 35 0 0 1 90 92" fill="none" stroke="' + c + '" stroke-width="2" opacity=".6"/></g>' + C(62, 113, 2.5, N) +
        '<g data-cr></g><path data-arm d="M114 80L106 126L94 132" fill="none" stroke="' + N +
        '" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' + C(114, 80, 8, N) + C(114, 80, 2.5, c),
      // Spins at the mode's real speed. Wear warps the arm, noise throws dust.
      tick(el, dt, s) {
        const m = s.mem, rpm = [33.3, 45, 78][s.mode];
        m.rpm = (m.rpm || 0) + ((s.playing ? rpm : 0) - (m.rpm || 0)) * Math.min(1, dt * 4);
        m.ang = ((m.ang || 0) + m.rpm * 6 * dt) % 360;
        el.querySelector('[data-sp]').setAttribute('transform', 'rotate(' + m.ang.toFixed(1) + ' 62 113)');
        m.wait = (m.wait || 0) - dt;
        if (m.wait <= 0) {
          m.wait = 0.07;
          let h = '';
          const n = s.playing ? Math.round(s.y * 8 * Math.random()) : 0;
          for (let i = 0; i < n; i++) {
            const a = Math.random() * 6.283, r = 14 + Math.random() * 24;
            h += C((62 + Math.cos(a) * r).toFixed(1), (113 + Math.sin(a) * r).toFixed(1), (0.8 + Math.random() * 1.4).toFixed(1), s.colour);
          }
          el.querySelector('[data-cr]').innerHTML = h;
        }
        const j = s.x * 2 * Math.sin(m.ang * Math.PI / 180);
        el.querySelector('[data-arm]').setAttribute('d', 'M114 80L' + (106 + j).toFixed(1) + ' 126L' + (94 + j).toFixed(1) + ' 132');
      }
    },
    crusher: {
      svg: c => R(10, 60, 120, 94, 8, N) + R(20, 154, 16, 8, 0, N) + R(104, 154, 16, 8, 0, N) + R(20, 70, 80, 64, 4, c) +
        '<path d="M20 102H100M60 70V134" stroke="' + N + '" stroke-width="1" opacity=".22"/>' +
        '<path data-w fill="none" stroke="' + N + '" stroke-width="2.6"/>' + C(115, 84, 7, c) + C(115, 108, 7, c) +
        '<path data-k stroke="' + N + '" stroke-width="2" stroke-linecap="round"/>' + R(108, 124, 14, 6, 2, c),
      // The trace gets blockier as rate and bits drop.
      tick(el, dt, s) {
        const m = s.mem;
        m.ph = (m.ph || 0) + (s.playing ? dt * 2.4 : 0);
        m.amp = (m.amp === undefined ? 0.5 : m.amp) + ((s.playing ? 0.3 + 0.7 * Math.min(1, s.level) : 0.5) - (m.amp === undefined ? 0.5 : m.amp)) * Math.min(1, dt * 8);
        const lv = Math.pow(2, Math.min(map.crushBits(s.y), 7)) / 2, step = 1 + s.x * 14;
        let d = '', last = null;
        for (let x = 0; x <= 76; x++) {
          const xs = Math.floor(x / step) * step;
          let v = m.amp * (Math.sin(xs / 76 * 9.42 + m.ph) * 0.8 + Math.sin(xs / 76 * 28.3 + m.ph * 1.7) * 0.15);
          v = Math.round(v * lv) / lv;
          const y = (102 - Math.max(-1, Math.min(1, v)) * 26).toFixed(1);
          d += last === null ? 'M22 ' + y : last !== y ? 'H' + (22 + x) + 'V' + y : '';
          last = y;
        }
        el.querySelector('[data-w]').setAttribute('d', d + 'H98');
        const knob = (v, cy) => { const a = (-140 + v * 280) * Math.PI / 180; return 'M115 ' + cy + 'L' + (115 + Math.sin(a) * 6).toFixed(1) + ' ' + (cy - Math.cos(a) * 6).toFixed(1); };
        el.querySelector('[data-k]').setAttribute('d', knob(s.x, 84) + knob(s.y, 108));
      }
    }
  };
  root.MSIcons = { apparatus: apparatus, glyphs: glyphs };
})(window);
