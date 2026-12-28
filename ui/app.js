// Machine Science browser shell: the stand-in for PluginGUI + PluginProcessor.
// UI state lives here and is pushed to the audio worklet as parameters, the
// same parameter set the JUCE build exposes to the host.

(function () {
  'use strict';

  const P = window.MSProduct, SLOTS = P.slots;
  const $ = id => document.getElementById(id);
  const clamp = v => Math.min(1, Math.max(0, v));
  const copy = o => JSON.parse(JSON.stringify(o));

  // ---------- State (mirrors ParameterID + slot params) ----------
  const GAIN_MIN = -60, GAIN_MAX = 12;
  function initState() {
    return {
      inputGain: 0, tone: 0, stereo: 100, dryWetMix: 100, limiterHardness: 0, outputGain: 0,
      slots: SLOTS.map(d => ({ x: d.defaultX, y: d.defaultY, xOn: 1, yOn: 1, mode: d.defaultMode, aux: d.aux ? d.aux.def : 0 }))
    };
  }
  let state = initState();

  // ---------- Audio ----------
  let ctx = null, ready = null, node = null, post = null, playing = false, source = 'beat';
  let keyOn = true, demo = {}, fileBuffer = null, fileEl = null, fileElSrc = null, micStream = null, srcNodes = [];
  const meters = { inPeak: 0, outPeak: 0, keyPeak: 0 };
  window.MSMeters = meters;

  function ensureAudio() { return ready || (ready = setupAudio()); }
  async function setupAudio() {
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    goFullscreen();
    ctx.resume();                      // must happen inside the tap on iOS
    for (const f of ['product/slots.js', 'product/stages.js', 'engine/engine-worklet.js']) {
      await ctx.audioWorklet.addModule(f + '?v=' + window.MS_BUILD);
    }
    node = new AudioWorkletNode(ctx, 'machine-science', {
      numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers'
    });
    node.port.onmessage = e => { if (e.data.type === 'meter') Object.assign(meters, e.data); };
    post = m => node.port.postMessage(m);
    node.connect(ctx.destination);
    pushState();
  }
  const send = (id, value) => { if (post) post({ type: 'param', id: id, value: value }); };
  const sendSlot = (s, key, value) => { if (post) post({ type: 'slot', slot: s, key: key, value: value }); };
  const pushState = () => { if (post) post({ type: 'state', state: copy(state) }); };

  // Only the source stops. The engine keeps running, so tails ring out.
  function stopSources() {
    srcNodes.forEach(n => { try { if (n.stop) n.stop(); } catch (e) {} n.disconnect(); });
    srcNodes = [];
  }
  function micOff() {
    if (micStream) { micStream.getTracks().forEach(t => t.stop()); micStream = null; }
  }
  // input 0 is the signal, input 1 the Ducker's sidechain key.
  function loop(buffer, input, when) {
    const n = ctx.createBufferSource();
    n.buffer = buffer; n.loop = true; n.connect(node, 0, input); n.start(when);
    srcNodes.push(n);
  }
  async function fourOnFloor() {
    return demo.four || (demo.four = await window.MSDemo.renderFourOnFloor(ctx.sampleRate));
  }
  async function start() {
    try { await ensureAudio(); } catch (e) { status('audio is blocked here'); return false; }
    if (ctx.state !== 'running') await ctx.resume();
    stopSources();
    if (source !== 'mic') micOff();
    if (source === 'mic') {
      try {
        micStream = micStream || await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      } catch (e) { status('no mic access'); return false; }
      const m = ctx.createMediaStreamSource(micStream);
      m.connect(node, 0, 0); srcNodes.push(m);
      if (keyOn) loop(await fourOnFloor(), 1, ctx.currentTime);
      status('use headphones with the mic');
      return true;
    }
    if (source === 'file' && !fileBuffer && !fileEl) { $('fileInput').click(); return false; }
    const t = ctx.currentTime + 0.05;
    if (source === 'file' && !fileBuffer) {
      // Streaming fallback for files the decoder refused.
      fileElSrc.connect(node, 0, 0);
      fileEl.currentTime = 0;
      try { await fileEl.play(); } catch (e) { status('that file did not play'); return false; }
      srcNodes.push({ stop() { fileEl.pause(); }, disconnect() { fileElSrc.disconnect(); } });
      if (keyOn) loop(await fourOnFloor(), 1, t);
    } else if (source === 'file') {
      loop(fileBuffer, 0, t);
      if (keyOn) loop(await fourOnFloor(), 1, t);
    } else {
      demo.beat = demo.beat || await window.MSDemo.render(ctx.sampleRate);
      loop(demo.beat.mix, 0, t);
      if (keyOn) loop(demo.beat.key, 1, t);
    }
    status('');
    return true;
  }
  function showPlaying(on) {
    playing = on;
    $('play').classList.toggle('playing', on);
    $('play').setAttribute('aria-label', on ? 'stop' : 'play');
  }
  function status(t) { $('status').textContent = t; if (t && $('app').classList.contains('wide')) flash(t); }
  function selectSource(s) {
    source = s;
    document.querySelectorAll('#source button').forEach(b => b.classList.toggle('on', b.dataset.src === s));
  }
  $('play').addEventListener('click', async () => {
    if (playing) { stopSources(); micOff(); showPlaying(false); status(''); }
    else showPlaying(await start());
  });
  document.querySelectorAll('#source button').forEach(b => b.addEventListener('click', async () => {
    const s = b.dataset.src;
    if (s === 'file') {
      // Start audio inside this tap. iOS only unlocks audio during a tap,
      // and the file picker's answer arrives after the tap is over.
      ensureAudio().catch(() => {});
      if (ctx && ctx.state !== 'running') ctx.resume();
      $('fileInput').click();
      return;
    }
    selectSource(s);
    if (playing) showPlaying(await start());
  }));
  $('keyBtn').addEventListener('click', async () => {
    keyOn = !keyOn;
    $('keyBtn').classList.toggle('on', keyOn);
    $('keyBtn').setAttribute('aria-pressed', keyOn);
    if (playing) showPlaying(await start());
  });
  function readFile(f) {
    if (f.arrayBuffer) return f.arrayBuffer();
    return new Promise((ok, fail) => {
      const r = new FileReader();
      r.onload = () => ok(r.result); r.onerror = () => fail(r.error);
      r.readAsArrayBuffer(f);
    });
  }
  function decode(bytes) {
    // Callback form too: older Safari only supports that one.
    return new Promise((ok, fail) => {
      const p = ctx.decodeAudioData(bytes, ok, fail);
      if (p && p.then) p.then(ok, fail);
    });
  }
  $('fileInput').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    status('loading');
    try { await ensureAudio(); } catch (err) { status('audio is blocked here'); return; }
    if (playing) { stopSources(); showPlaying(false); }
    let buf = null;
    try { buf = await decode(await readFile(f)); } catch (err) { buf = null; }
    e.target.value = '';
    if (buf) {
      fileBuffer = buf;
    } else {
      // Decoder said no (some MP3s on iOS). Stream it through an audio
      // element instead, which uses the system player.
      try {
        if (!fileEl) {
          fileEl = new Audio();
          fileEl.loop = true;
          fileEl.setAttribute('playsinline', '');
          fileElSrc = ctx.createMediaElementSource(fileEl);
        }
        if (fileEl.src) URL.revokeObjectURL(fileEl.src);
        fileEl.src = URL.createObjectURL(f);
        fileBuffer = null;
      } catch (err) { status('that file did not load'); return; }
    }
    selectSource('file');
    showPlaying(await start());
    if (playing) status(f.name.length > 40 ? f.name.slice(0, 38) + '...' : f.name);
  });

  // ---------- Panel ----------
  const panel = $('panel');
  const BOX = 178, BX = 12, BY = 146;

  // Pointer position inside an element as 0..1 across and down. On a phone
  // held upright the whole app is turned 90 degrees, so the axes swap.
  let turned = false;
  function within(e, el) {
    const r = el.getBoundingClientRect();
    return turned
      ? { u: (e.clientY - r.top) / r.height, v: (r.right - e.clientX) / r.width }
      : { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height };
  }

  const pills = SLOTS.map((def, s) => {
    const el = document.createElement('div');
    el.className = 'pill';
    el.style.background = def.colour;
    el.innerHTML = '<div class="ro"><div class="rx"></div><div class="ry"></div></div>' +
      '<div class="sw">' + window.MSIcons.glyphs[def.key].map((g, m) =>
        '<button data-m="' + m + '" aria-label="' + def.modeNames[m] + '"><svg viewBox="0 0 16 16">' + g + '</svg></button>').join('') + '</div>' +
      (def.aux ? '<div class="aux"><i></i><b></b><u></u></div>' : '') +
      '<div class="xy"><div class="gx"></div><div class="gy"></div><span class="ttl">' + def.title + '</span><span class="axx">' +
      def.xAxisName + '</span><span class="axy">' + def.yAxisName + '</span></div><div class="puck"></div>' +
      '<svg class="ico" viewBox="0 0 140 170">' + window.MSIcons.apparatus[def.key].svg(def.colour) + '</svg>';
    panel.appendChild(el);
    const q = c => el.querySelector(c);
    const p = { el: el, puck: q('.puck'), rx: q('.rx'), ry: q('.ry'), gx: q('.gx'), gy: q('.gy'), xy: q('.xy'), ico: q('.ico'),
      aux: q('.aux'), modes: Array.from(el.querySelectorAll('.sw button')), timer: null, mem: {} };

    let drag = false, lastTap = 0;
    const move = e => {
      const q = within(e, p.xy);
      setPad(s, clamp(q.u), clamp(1 - q.v));
    };
    el.addEventListener('pointerdown', e => {
      if (e.target.closest('.sw, .aux')) return;
      wake(s);
      const now = performance.now();
      if (now - lastTap < 300) { lastTap = 0; setPad(s, def.defaultX, def.defaultY); return; }
      lastTap = now; drag = true;
      el.setPointerCapture(e.pointerId); el.classList.add('drag');
      move(e);
    });
    el.addEventListener('pointermove', e => { if (drag) move(e); });
    const end = () => { drag = false; el.classList.remove('drag'); rest(s); };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') wake(s); });
    el.addEventListener('pointerleave', () => { if (!drag) rest(s); });

    p.modes.forEach((b, m) => b.addEventListener('click', () => {
      state.slots[s].mode = m; sendSlot(s, 'mode', m);
      renderPill(s); flash(def.modeNames[m]); wake(s); rest(s);
    }));
    if (p.aux) slider(p.aux, 10, v => { setAux(s, v); wake(s); }, () => setAux(s, def.aux.def), () => rest(s));
    return p;
  });

  // Shared drag behaviour. inset is unscaled px between the hit area and
  // the ends of the track.
  function slider(el, inset, set, reset, done) {
    let drag = false, lastTap = 0;
    const move = e => {
      const i = inset / el.offsetWidth;
      set(clamp((within(e, el).u - i) / (1 - 2 * i)));
    };
    el.addEventListener('pointerdown', e => {
      const now = performance.now();
      if (now - lastTap < 300) { lastTap = 0; reset(); return; }
      lastTap = now; drag = true; el.setPointerCapture(e.pointerId); move(e);
    });
    el.addEventListener('pointermove', e => { if (drag) move(e); });
    const end = () => { drag = false; if (done) done(); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  }

  function wake(s) { clearTimeout(pills[s].timer); pills[s].el.classList.add('act'); }
  function rest(s) { clearTimeout(pills[s].timer); pills[s].timer = setTimeout(() => pills[s].el.classList.remove('act'), 600); }
  function setPad(s, x, y) {
    state.slots[s].x = x; state.slots[s].y = y;
    sendSlot(s, 'x', x); sendSlot(s, 'y', y); renderPill(s);
  }
  function setAux(s, v) {
    state.slots[s].aux = v; sendSlot(s, 'aux', v); renderPill(s);
    flash(SLOTS[s].aux.name + ' ' + SLOTS[s].aux.format(v));
  }
  function renderPill(s) {
    const d = SLOTS[s], v = state.slots[s], p = pills[s], px = v.x * BOX, py = (1 - v.y) * BOX;
    p.puck.style.left = (BX + px) + 'px'; p.puck.style.top = (BY + py) + 'px';
    p.gx.style.top = py + 'px'; p.gy.style.left = px + 'px';
    p.rx.textContent = 'X ' + d.formatX(v.x); p.ry.textContent = 'Y ' + d.formatY(v.y);
    p.modes.forEach((b, m) => b.classList.toggle('on', m === v.mode));
    if (p.aux) {
      p.aux.querySelector('b').style.width = (v.aux * 102) + 'px';
      p.aux.querySelector('u').style.left = (10 + v.aux * 102) + 'px';
    }
  }

  // ---------- Compounds sliders ----------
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

  const col = document.createElement('div');
  col.id = 'col';
  panel.appendChild(col);
  col.insertAdjacentHTML('beforeend',
    '<button class="btn" id="name">init</button><input class="btn" id="edit" type="text" maxlength="24" aria-label="preset name" hidden>' +
    '<button class="btn" id="prev" aria-label="previous preset"><svg viewBox="0 0 18 18"><path d="M11 4L6 9L11 14"/></svg></button>' +
    '<button class="btn" id="save">save</button>' +
    '<button class="btn" id="next" aria-label="next preset"><svg viewBox="0 0 18 18"><path d="M7 4L12 9L7 14"/></svg></button>' +
    '<div class="title">' + P.name + '</div><div class="sub"><span>' + P.subtitle + '</span><span>' + P.version + '</span></div>');

  rows.forEach((row, i) => {
    const el = row.el = document.createElement('div');
    el.className = 'sl'; el.style.top = (128 + i * 67) + 'px';
    el.innerHTML = '<svg class="g" viewBox="-4 -1 30 18"></svg><div class="tr"></div>' +
      (row.detent !== undefined ? '<div class="ce" style="left:' + (row.detent * 100) + '%"></div>' : '') +
      '<div class="fi"></div><div class="th"></div><span class="lb">' + row.label + '</span><span class="vl"></span>';
    col.appendChild(el);
    slider(el, 0, n => {
      if (row.detent !== undefined && Math.abs(n - row.detent) < 0.02) return setRow(row, row.def);
      setRow(row, Math.round((row.min + n * (row.max - row.min)) / row.step) * row.step);
    }, () => setRow(row, row.def));
  });
  function setRow(row, v) { state[row.id] = v; send(row.id, v); renderRow(row); }
  function renderRow(row) {
    const v = state[row.id], n = (v - row.min) / (row.max - row.min), q = c => row.el.querySelector(c);
    const from = row.id === 'tone' || row.id === 'stereo' ? 0.5 : 0;
    q('.th').style.left = (n * 100) + '%';
    q('.fi').style.left = (Math.min(n, from) * 100) + '%'; q('.fi').style.width = (Math.abs(n - from) * 100) + '%';
    q('.g').innerHTML = glyphDraw[row.glyph](n);
    q('.vl').textContent = row.fmt(v);
  }

  // ---------- Presets ----------
  const STORE = 'machinescience.presets.v1';
  const factory = P.presets.map(pr => {
    const st = initState();
    if (pr.slots) pr.slots.forEach((v, i) => Object.assign(st.slots[i], { x: v[0], y: v[1], mode: v[2] }, v[3] === null ? {} : { aux: v[3] }));
    return { name: pr.name, state: st };
  });
  let user = [], index = 0, flashTimer = null;
  try { user = JSON.parse(localStorage.getItem(STORE)) || []; } catch (e) {}
  const all = () => factory.concat(user);

  function flash(text) {
    clearTimeout(flashTimer);
    $('name').textContent = text; $('name').classList.add('flash');
    flashTimer = setTimeout(showName, 1800);
  }
  function showName() { clearTimeout(flashTimer); $('name').classList.remove('flash'); $('name').textContent = all()[index].name; }
  function apply(i) {
    const list = all();
    index = (i + list.length) % list.length;
    state = copy(list[index].state);
    pushState(); renderAll(); showName();
  }
  $('prev').addEventListener('click', () => apply(index - 1));
  $('next').addEventListener('click', () => apply(index + 1));
  $('name').addEventListener('click', () => apply(index));
  $('save').addEventListener('click', () => {
    $('name').hidden = true; $('edit').hidden = false;
    $('edit').value = index >= factory.length ? all()[index].name : 'user ' + (user.length + 1);
    $('edit').focus(); $('edit').select();
  });
  function closeEdit(save) {
    if ($('edit').hidden) return;
    const name = $('edit').value.trim();
    $('edit').hidden = true; $('name').hidden = false;
    window.scrollTo(0, 0); fit();
    if (!save || !name) return;
    const at = user.findIndex(p => p.name === name), entry = { name: name, state: copy(state) };
    if (at >= 0) user[at] = entry; else user.push(entry);
    index = factory.length + (at >= 0 ? at : user.length - 1);
    try { localStorage.setItem(STORE, JSON.stringify(user)); } catch (e) {}
    showName();
  }
  $('edit').addEventListener('keydown', e => { if (e.key === 'Enter') closeEdit(true); if (e.key === 'Escape') closeEdit(false); });
  $('edit').addEventListener('blur', () => closeEdit(true));

  function renderAll() { SLOTS.forEach((d, s) => renderPill(s)); rows.forEach(renderRow); }

  // ---------- Icons ----------
  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    SLOTS.forEach((d, s) => {
      const v = state.slots[s];
      window.MSIcons.apparatus[d.key].tick(pills[s].ico, dt,
        { x: v.x, y: v.y, aux: v.aux, mode: v.mode, colour: d.colour, playing: playing, level: meters.inPeak, key: meters.keyPeak, mem: pills[s].mem });
    });
    requestAnimationFrame(frame);
  }

  // ---------- Landscape only, edge to edge on phones ----------
  // Browsers will not let a page lock an iPhone's orientation, so a touch
  // screen held upright gets the landscape app turned on its side.
  // "wide" is the phone layout: transport on the left, everything spread
  // across the full width. Squarer screens keep the bar above the panel.
  const touch = window.matchMedia('(pointer: coarse)');
  const probe = document.createElement('div');
  probe.id = 'insets';
  document.body.appendChild(probe);

  function fit() {
    if ($('edit') && !$('edit').hidden) return;       // keyboard is up
    const vw = window.innerWidth, vh = window.innerHeight;
    turned = touch.matches && vh > vw;
    const W = turned ? vh : vw, H = turned ? vw : vh;
    const cs = getComputedStyle(probe), px = k => parseFloat(cs['padding' + k]) || 0;
    // Screen edges as the app sees them. Turned: left = top of the phone.
    let [l, t, rt, b] = turned ? [px('Top'), px('Right'), px('Bottom'), px('Left')] : [px('Left'), px('Top'), px('Right'), px('Bottom')];
    // Phones report the notch gap on both sides. Only one side has it.
    if (!turned && l > 30 && rt > 30) {
      if (window.orientation === 90) rt = 30; else if (window.orientation === -90) l = 30;
    }
    l = Math.max(l, 12); rt = Math.max(rt, 12); b = Math.min(b, 8);
    const w = W - l - rt, h = H - t - b, wide = w / h > 1.75;
    const app = $('app'), stage = $('stage');
    stage.style.width = W + 'px'; stage.style.height = H + 'px';
    stage.style.transform = turned ? 'translateX(' + vw + 'px) rotate(90deg)' : 'none';
    app.classList.toggle('wide', wide);
    document.body.classList.toggle('wide', wide);

    let scale, lw, lh, first, step, colLeft, colWidth;
    if (wide) {
      scale = Math.min(h / 626, w / 1230);
      lw = w / scale; lh = 626;
      const extra = lw - 1230;
      colWidth = 244 + Math.min(130, extra * 0.4);
      const gap = (lw - 76 - colWidth - 4 * 202) / 5;
      first = 76 + gap; step = 202 + gap; colLeft = lw - colWidth;
    } else {
      scale = Math.min(w / 1200, (h - 16) / 721);
      lw = 1200; lh = 721; first = 22; step = 228; colLeft = 933; colWidth = 244;
    }
    app.style.width = lw + 'px'; app.style.height = lh + 'px';
    app.style.transform = 'translate(' + (l + (w - lw * scale) / 2) + 'px,' + (t + (h - lh * scale) / 2) + 'px) scale(' + scale + ')';
    pills.forEach((p, s) => { p.el.style.left = (first + s * step) + 'px'; });
    col.style.left = colLeft + 'px'; col.style.width = colWidth + 'px';
    const ttl = col.querySelector('.title');
    ttl.style.fontSize = '38px';
    ttl.style.fontSize = Math.min(44, Math.floor(38 * colWidth / ttl.offsetWidth * 10) / 10) + 'px';
  }

  // Android can hide the browser bars and really lock the rotation. iPhone
  // gets the same from Add to Home Screen.
  function goFullscreen() {
    const d = document.documentElement;
    if (!touch.matches || !d.requestFullscreen || document.fullscreenElement) return;
    try {
      d.requestFullscreen({ navigationUI: 'hide' }).then(() => screen.orientation.lock('landscape')).catch(() => {});
    } catch (e) {}
  }
  window.addEventListener('resize', fit);
  window.addEventListener('orientationchange', () => { fit(); setTimeout(fit, 300); });
  if (document.fonts) document.fonts.ready.then(fit);
  fit(); renderAll(); requestAnimationFrame(frame);
})();
