// Machine Science browser shell: the stand-in for PluginGUI + PluginProcessor.
// UI state lives here and is pushed to the audio worklet as parameters, the
// same parameter set the JUCE build exposes to the host.

(function () {
  'use strict';

  const P = window.MSProduct;
  const SLOTS = P.slots;

  // ---------- State (mirrors ParameterID + slot params) ----------
  const GAIN_MIN = -60, GAIN_MAX = 12;
  function initState() {
    return {
      inputGain: 0, tone: 0, stereo: 100, dryWetMix: 100, limiterHardness: 0, outputGain: 0,
      slots: SLOTS.map(d => ({ x: d.defaultX, y: d.defaultY, xOn: 1, yOn: 1, mode: d.defaultMode }))
    };
  }
  let state = initState();

  // ---------- Audio ----------
  let ctx = null, node = null, playing = false, source = 'beat', keyOn = true;
  let demo = null, fileBuffer = null, fourOnFloor = null, micStream = null;
  let srcNodes = [];

  async function ensureAudio() {
    if (ctx) return;
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    const v = '?v=' + (window.MS_BUILD || '1');
    await ctx.audioWorklet.addModule('product/slots.js' + v);
    await ctx.audioWorklet.addModule('product/stages.js' + v);
    await ctx.audioWorklet.addModule('engine/engine-worklet.js' + v);
    node = new AudioWorkletNode(ctx, 'machine-science', {
      numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers'
    });
    node.connect(ctx.destination);
    node.port.onmessage = onMeter;
    pushState();
    demo = await window.MSDemo.render(ctx.sampleRate);
    fourOnFloor = await window.MSDemo.renderFourOnFloor(ctx.sampleRate);
  }

  function send(id, value) { if (node) node.port.postMessage({ type: 'param', id: id, value: value }); }
  function sendSlot(s, key, value) { if (node) node.port.postMessage({ type: 'slot', slot: s, key: key, value: value }); }
  function pushState() { if (node) node.port.postMessage({ type: 'state', state: JSON.parse(JSON.stringify(state)) }); }

  function stopSources() {
    srcNodes.forEach(n => { try { n.stop ? n.stop() : null; } catch (e) {} try { n.disconnect(); } catch (e) {} });
    srcNodes = [];
  }

  function loopSource(buffer, input, when) {
    const s = ctx.createBufferSource();
    s.buffer = buffer; s.loop = true;
    s.connect(node, 0, input);
    s.start(when);
    srcNodes.push(s);
    return s;
  }

  async function startPlayback() {
    await ensureAudio();
    if (ctx.state !== 'running') await ctx.resume();
    stopSources();
    const t = ctx.currentTime + 0.05;
    if (source === 'beat') {
      loopSource(demo.mix, 0, t);
      if (keyOn) loopSource(demo.key, 1, t);
    } else if (source === 'file') {
      if (!fileBuffer) { pickFile(); return false; }
      loopSource(fileBuffer, 0, t);
      if (keyOn) loopSource(fourOnFloor, 1, t);
    } else if (source === 'mic') {
      try {
        if (!micStream) micStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      } catch (e) { setStatus('no mic'); return false; }
      const m = ctx.createMediaStreamSource(micStream);
      m.connect(node, 0, 0);
      srcNodes.push(m);
      if (keyOn) loopSource(fourOnFloor, 1, t);
    }
    return true;
  }

  async function togglePlay() {
    if (playing) {
      stopSources(); playing = false;
    } else {
      playing = await startPlayback();
    }
    document.getElementById('play').classList.toggle('playing', playing);
    setStatus(playing ? 'running' : 'idle');
  }

  function setStatus(t) {
    document.getElementById('status').textContent = t;
    document.getElementById('statusDot').classList.toggle('live', t === 'running');
  }

  function pickFile() { document.getElementById('fileInput').click(); }

  document.getElementById('fileInput').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    await ensureAudio();
    try {
      fileBuffer = await ctx.decodeAudioData(await f.arrayBuffer());
    } catch (err) { setStatus('bad file'); return; }
    selectSource('file');
    if (playing) await startPlayback(); else await togglePlay();
  });

  function selectSource(s) {
    source = s;
    document.querySelectorAll('#source button').forEach(b => b.classList.toggle('on', b.dataset.src === s));
  }

  document.getElementById('play').addEventListener('click', togglePlay);
  document.querySelectorAll('#source button').forEach(b => b.addEventListener('click', async () => {
    const s = b.dataset.src;
    if (s === 'file' && (!fileBuffer || source === 'file')) { selectSource('file'); pickFile(); return; }
    selectSource(s);
    if (playing) playing = await startPlayback();
  }));
  document.getElementById('keyBtn').addEventListener('click', async (e) => {
    keyOn = !keyOn;
    e.currentTarget.classList.toggle('on', keyOn);
    if (playing) playing = await startPlayback();
  });

  // Meter data arrives ~30 Hz. Kept for the icon animations to come.
  const meters = { inPeak: 0, outPeak: 0, keyPeak: 0 };
  function onMeter(e) { if (e.data.type === 'meter') Object.assign(meters, e.data); }
  window.MSMeters = meters;

  // ---------- Pills ----------
  const pillsEl = document.getElementById('pills');
  const pills = [];

  function gridSvg() {
    return '<svg class="grid" viewBox="0 0 150 150" preserveAspectRatio="none">' +
      '<line x1="75" y1="0" x2="75" y2="150" stroke="rgba(255,255,255,0.28)" stroke-width="1"/>' +
      '<line x1="0" y1="75" x2="150" y2="75" stroke="rgba(255,255,255,0.28)" stroke-width="1"/>' +
      '<line x1="37.5" y1="0" x2="37.5" y2="150" stroke="rgba(255,255,255,0.1)"/>' +
      '<line x1="112.5" y1="0" x2="112.5" y2="150" stroke="rgba(255,255,255,0.1)"/>' +
      '<line x1="0" y1="37.5" x2="150" y2="37.5" stroke="rgba(255,255,255,0.1)"/>' +
      '<line x1="0" y1="112.5" x2="150" y2="112.5" stroke="rgba(255,255,255,0.1)"/></svg>';
  }

  SLOTS.forEach((def, s) => {
    const el = document.createElement('div');
    el.className = 'pill';
    el.style.setProperty('--c', def.colour);
    const glyphs = window.MSIcons.modeGlyphs[def.key];
    el.innerHTML =
      '<div class="modeswitch">' + glyphs.map((g, m) =>
        '<button data-m="' + m + '" aria-label="' + def.modeNames[m] + '"><svg viewBox="0 0 28 14">' + g + '</svg></button>').join('') + '</div>' +
      '<div class="chrome readout"><div><b>X</b><span class="rx"></span></div><div><b>Y</b><span class="ry"></span></div></div>' +
      '<div class="xybox"><div class="chrome frame"></div><div class="chrome">' + gridSvg() +
      '<div class="ttl">' + def.title + '</div><div class="ax x">' + def.xAxisName + '</div><div class="ax y">' + def.yAxisName + '</div></div>' +
      '<div class="puck"></div></div>' +
      '<div class="iconwrap">' + window.MSIcons.apparatus[def.key](def.colour) + '</div>';
    pillsEl.appendChild(el);

    const p = {
      el: el, box: el.querySelector('.xybox'), puck: el.querySelector('.puck'),
      rx: el.querySelector('.rx'), ry: el.querySelector('.ry'),
      modes: Array.from(el.querySelectorAll('.modeswitch button')), fadeTimer: null
    };
    pills.push(p);

    // Drag anywhere on the pill moves the puck (relative to the box).
    let dragging = false, lastTap = 0;
    function setFromEvent(e) {
      const r = p.box.getBoundingClientRect();
      const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const y = Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height));
      setPad(s, x, y);
    }
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.modeswitch')) return;
      const now = performance.now();
      if (now - lastTap < 300) { setPad(s, def.defaultX, def.defaultY); lastTap = 0; activate(s); return; }
      lastTap = now;
      dragging = true;
      el.setPointerCapture(e.pointerId);
      activate(s);
      setFromEvent(e);
    });
    el.addEventListener('pointermove', (e) => { if (dragging) setFromEvent(e); });
    const end = () => { if (!dragging) return; dragging = false; release(s); };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('pointerleave', () => { if (!dragging) release(s); });
    el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') activate(s); });

    p.modes.forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const m = +b.dataset.m;
      if (state.slots[s].mode === m) return;
      state.slots[s].mode = m;
      sendSlot(s, 'mode', m);
      renderPill(s);
      flashPreset(def.modeNames[m]);
      activate(s); release(s);
    }));
    el.querySelector('.modeswitch').addEventListener('pointerdown', () => activate(s));
  });

  function activate(s) {
    const p = pills[s];
    clearTimeout(p.fadeTimer);
    p.el.classList.add('active');
  }
  function release(s) {
    const p = pills[s];
    clearTimeout(p.fadeTimer);
    p.fadeTimer = setTimeout(() => p.el.classList.remove('active'), 350);
  }

  function setPad(s, x, y) {
    state.slots[s].x = x; state.slots[s].y = y;
    sendSlot(s, 'x', x); sendSlot(s, 'y', y);
    renderPill(s);
  }

  function renderPill(s) {
    const def = SLOTS[s], sp = state.slots[s], p = pills[s];
    p.puck.style.left = (sp.x * 100) + '%';
    p.puck.style.top = ((1 - sp.y) * 100) + '%';
    p.rx.textContent = def.formatX(sp.x);
    p.ry.textContent = def.formatY(sp.y);
    p.modes.forEach((b, m) => b.classList.toggle('on', m === sp.mode));
  }

  // ---------- Panel sliders (PluginGUI rows) ----------
  const lerp = (a, b, t) => a + (b - a) * t;
  const gainUnity = (0 - GAIN_MIN) / (GAIN_MAX - GAIN_MIN);
  const gainText = v => (v >= -0.005 ? '+' : '-') + Math.abs(v).toFixed(1) + ' dB';

  const glyphDraw = {
    level: n => { const r = lerp(2.3, 5.6, n); return '<circle cx="11" cy="8" r="' + r + '" fill="#fff"/>'; },
    tone: n => {
      const cycles = lerp(0.85, 4.2, n), amp = lerp(5.6, 2.3, n);
      let d = '';
      for (let i = 0; i <= 72; i++) {
        const t = i / 72, x = lerp(1.5, 20.5, t), y = 8 - Math.sin(t * cycles * Math.PI * 2) * amp;
        d += (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2);
      }
      return '<path d="' + d + '" fill="none" stroke="#fff" stroke-width="1.6"/>';
    },
    stereo: n => {
      const sep = lerp(0, 5.4, n);
      return '<circle cx="' + (11 - sep) + '" cy="8" r="3.2" fill="none" stroke="#fff" stroke-width="1.5"/>' +
        '<circle cx="' + (11 + sep) + '" cy="8" r="3.2" fill="none" stroke="#fff" stroke-width="1.5"/>';
    },
    wetdry: n => {
      const cy = 10.2, r = 4.5, apexY = lerp(cy - r, 0.8, n), w = lerp(r * 0.5523, 1.3, n), k = lerp(0, 4.2, n);
      const d = 'M11 ' + apexY + ' C' + (11 + w) + ' ' + (apexY + k) + ' ' + (11 + r) + ' ' + (cy - r * 0.5523) + ' ' + (11 + r) + ' ' + cy +
        ' A' + r + ' ' + r + ' 0 0 1 ' + (11 - r) + ' ' + cy +
        ' C' + (11 - r) + ' ' + (cy - r * 0.5523) + ' ' + (11 - w) + ' ' + (apexY + k) + ' 11 ' + apexY + 'Z';
      return '<path d="' + d + '" fill="#fff"/>';
    },
    limiter: n => {
      const yBot = 13.8, yTop = 2.6, xL = 1.5, xR = 20.5, kx = lerp(8.5, 15.5, n), grip = lerp(6, 0.6, n);
      const preX = kx - grip, preY = yBot - (yBot - yTop) * ((preX - xL) / (kx - xL));
      return '<path d="M' + xL + ' ' + yBot + ' L' + preX + ' ' + preY + ' Q' + kx + ' ' + yTop + ' ' + (kx + grip * 0.6) + ' ' + yTop +
        ' L' + xR + ' ' + yTop + '" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/>';
    }
  };

  const rows = [
    { id: 'inputGain', label: 'input', min: GAIN_MIN, max: GAIN_MAX, def: 0, detent: gainUnity, glyph: 'level', fmt: gainText, step: 0.1 },
    { id: 'tone', label: 'tone', min: -100, max: 100, def: 0, detent: 0.5, glyph: 'tone',
      fmt: v => (v >= 0 ? '+' : '-') + Math.abs(Math.round(v)), step: 1 },
    { id: 'stereo', label: 'stereo', min: 0, max: 200, def: 100, detent: 0.5, glyph: 'stereo', fmt: v => Math.round(v) + '%', step: 1 },
    { id: 'dryWetMix', label: 'wet/dry', min: 0, max: 100, def: 100, glyph: 'wetdry', fmt: v => Math.round(v) + '%', step: 1 },
    { id: 'limiterHardness', label: 'limiter', min: 0, max: 100, def: 0, glyph: 'limiter',
      fmt: v => v <= 0 ? 'soft' : v >= 100 ? 'hard' : Math.round(v) + '%', step: 1 },
    { id: 'outputGain', label: 'output', min: GAIN_MIN, max: GAIN_MAX, def: 0, detent: gainUnity, glyph: 'level', fmt: gainText, step: 0.1 }
  ];

  const slidersEl = document.getElementById('sliders');
  rows.forEach(row => {
    const el = document.createElement('div');
    el.className = 'srow';
    el.innerHTML = '<svg class="glyph" viewBox="0 0 22 16"></svg><div class="track"></div>' +
      (row.detent !== undefined ? '<div class="detent" style="left:' + (row.detent * 100) + '%"></div>' : '') +
      '<div class="thumb"></div><div class="lbl">' + row.label + '</div><div class="val"></div>';
    slidersEl.appendChild(el);
    row.el = el; row.glyphEl = el.querySelector('.glyph'); row.thumb = el.querySelector('.thumb'); row.valEl = el.querySelector('.val');

    let dragging = false, lastTap = 0;
    function setFromEvent(e) {
      const r = el.getBoundingClientRect();
      let n = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      if (row.detent !== undefined && Math.abs(n - row.detent) < 0.018) n = row.detent;
      let v = row.min + n * (row.max - row.min);
      v = Math.round(v / row.step) * row.step;
      if (row.detent !== undefined && n === row.detent) v = row.def;
      setRow(row, v);
    }
    el.addEventListener('pointerdown', (e) => {
      const now = performance.now();
      if (now - lastTap < 300) { setRow(row, row.def); lastTap = 0; return; }
      lastTap = now;
      dragging = true; el.setPointerCapture(e.pointerId); setFromEvent(e);
    });
    el.addEventListener('pointermove', (e) => { if (dragging) setFromEvent(e); });
    el.addEventListener('pointerup', () => { dragging = false; });
    el.addEventListener('pointercancel', () => { dragging = false; });
  });

  function setRow(row, v) {
    state[row.id] = v;
    send(row.id, v);
    renderRow(row);
  }
  function renderRow(row) {
    const v = state[row.id];
    const n = (v - row.min) / (row.max - row.min);
    row.thumb.style.left = (n * 100) + '%';
    row.glyphEl.style.left = (n * 100) + '%';
    row.glyphEl.innerHTML = glyphDraw[row.glyph](n);
    row.valEl.textContent = row.fmt(v);
  }

  // ---------- Presets (PresetManager) ----------
  const STORE_KEY = 'machinescience.presets.v1';
  function loadUserPresets() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY)) || []; } catch (e) { return []; }
  }
  function saveUserPresets(list) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch (e) {}
  }
  const factory = [{ name: 'init', state: initState() }];
  let userPresets = loadUserPresets();
  let presetIndex = 0;
  function allPresets() { return factory.concat(userPresets); }

  const nameEl = document.getElementById('presetName');
  const editEl = document.getElementById('presetEdit');
  let flashTimer = null;

  function applyPreset(i) {
    const list = allPresets();
    presetIndex = (i + list.length) % list.length;
    state = JSON.parse(JSON.stringify(list[presetIndex].state));
    pushState();
    renderAll();
    nameEl.textContent = list[presetIndex].name;
  }
  function flashPreset(text) {
    clearTimeout(flashTimer);
    nameEl.textContent = text;
    nameEl.classList.add('flashing');
    flashTimer = setTimeout(() => {
      nameEl.classList.remove('flashing');
      nameEl.textContent = allPresets()[presetIndex].name;
    }, 2000);
  }

  document.getElementById('prev').addEventListener('click', () => applyPreset(presetIndex - 1));
  document.getElementById('next').addEventListener('click', () => applyPreset(presetIndex + 1));
  nameEl.addEventListener('click', () => applyPreset(presetIndex));
  document.getElementById('save').addEventListener('click', () => {
    nameEl.hidden = true; editEl.hidden = false;
    editEl.value = 'user ' + (userPresets.length + 1);
    editEl.focus(); editEl.select();
  });
  function commitSave() {
    if (editEl.hidden) return;
    const name = editEl.value.trim();
    editEl.hidden = true; nameEl.hidden = false;
    if (!name) return;
    userPresets = userPresets.filter(p => p.name !== name);
    userPresets.push({ name: name, state: JSON.parse(JSON.stringify(state)) });
    saveUserPresets(userPresets);
    presetIndex = factory.length + userPresets.length - 1;
    nameEl.textContent = name;
  }
  editEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') commitSave();
    if (e.key === 'Escape') { editEl.hidden = true; nameEl.hidden = false; }
  });
  editEl.addEventListener('blur', commitSave);

  function renderAll() {
    SLOTS.forEach((d, s) => renderPill(s));
    rows.forEach(renderRow);
  }

  // ---------- Fit the 1180 x 780 panel to the screen ----------
  function fit() {
    const app = document.getElementById('app');
    const s = Math.min(window.innerWidth / 1180, window.innerHeight / 780);
    app.style.transform = 'scale(' + s + ')';
  }
  window.addEventListener('resize', fit);
  fit();
  renderAll();
})();
