// The editor: wires the page, the keyboard and the mouse to the song.

(function (R) {
  "use strict";

  const { TPQ, KEY_NAMES, durTicks, parseChord, chordName, pcName, bassMidi, spell, identifyChord, GUITAR_TUNING, songMelodyTab, isTriplet, voicings, chordTones, stradChord } = R.theory;
  const { newSong, layout, serialize, deserialize, History, applyProgression, formatProgression, barStarts, noteStarts, barAt, display, syllables, firstFullBar, deleteBar, insertBar, rhChords, insertLowerStep, removeLowerStep, appendBar } = R.model;
  const { PRESETS, parsePattern, findPattern, patternAt, barSteps, resolveSteps, barTicks, beatTicks } = R.patterns;
  const { renderSong } = R.render;
  const { Player } = R.audio;
  const { toMusicXml, fromMusicXml } = R.musicxml;
  const { mxlToXml } = R.zip;
  const { toLilyPond, fromLilyPond } = R.lilypond;

  const $ = (id) => document.getElementById(id);
  const STORE = "rasgueo.song";
  const LIB = "rasgueo.patterns";

  // Physical keys (layout independent) laid out like a piano: semitones above C of the current octave.
  const PIANO = {
    KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11,
    KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17,
  };
  const PIANO_LABEL = { 0: "A", 1: "W", 2: "S", 3: "E", 4: "D", 5: "F", 6: "T", 7: "G", 8: "Y", 9: "H", 10: "U", 11: "J", 12: "K", 13: "O", 14: "L", 15: "P", 16: "Ñ" };
  const DURS = [
    { code: 1, key: "1", glyph: "𝅝", name: "redonda" },
    { code: 2, key: "2", glyph: "𝅗𝅥", name: "blanca" },
    { code: 4, key: "4", glyph: "♩", name: "negra" },
    { code: 8, key: "8", glyph: "♪", name: "corchea" },
    { code: 16, key: "6", glyph: "𝅘𝅥𝅯", name: "semicorchea" },
  ];
  const KINDS = {
    accordion: [
      { kind: "B", key: "B", label: "Bajo" }, { kind: "A", key: "N", label: "Alterno" }, { kind: "T", key: "M", label: "Contrabajo" },
      { kind: "C", key: "C", label: "Acorde" }, { kind: "S", key: "0", label: "Silencio" },
    ],
    guitar: [
      { kind: "B", key: "B", label: "Bajo" }, { kind: "A", key: "N", label: "Alterno" }, { kind: "v", key: "C", label: "↓ Abajo" },
      { kind: "^", key: "V", label: "↑ Arriba" }, { kind: "X", key: "M", label: "✕ Chasquido" }, { kind: "S", key: "0", label: "Silencio" },
    ],
  };

  let song = load();
  const history = new History();
  let sel = { kind: "melody", index: song.melody.length - 1 };
  let selByNav = false; // true when the selection was made by clicking/arrows (then a duration key changes that note)
  let dur = { code: 4, dots: 0, trip: false }; // trip: triplet mode (two thirds of the value)
  let octave = 4;
  let view = null; // last render: {regions, svg}
  const player = new Player();

  // ---------------------------------------------------------------- persistence

  function load() {
    try {
      const t = localStorage.getItem(STORE);
      if (t) return deserialize(t);
    } catch { /* storage blocked or bad data: start fresh */ }
    return demoSong();
  }

  function save() {
    try { localStorage.setItem(STORE, serialize(song)); } catch { /* private window */ }
  }

  function library() {
    try { return JSON.parse(localStorage.getItem(LIB) || "[]"); } catch { return []; }
  }

  function saveLibrary(list) {
    try { localStorage.setItem(LIB, JSON.stringify(list)); } catch { /* ignore */ }
  }

  function demoSong() {
    const s = newSong();
    s.title = "Vals de ejemplo";
    s.time = [3, 4];
    layout(s);
    const n = (m, d) => ({ midi: m, dur: d });
    s.melody = [n(64, 24), n(67, 24), n(72, 24), n(71, 48), n(67, 24), n(65, 24), n(67, 24), n(71, 24), n(74, 72),
      n(72, 24), n(71, 24), n(69, 24), n(67, 48), n(65, 24), n(64, 24), n(62, 24), n(60, 24), n(64, 72)];
    layout(s);
    applyProgression(s, "| C | G7 | G7 | G7 | F | C | G7 | C |");
    return s;
  }

  // ---------------------------------------------------------------- changes

  /** Every edit goes through here: undo point, layout, autosave, redraw. */
  function commit(fn, { quiet = false } = {}) {
    history.push(song);
    fn();
    layout(song);
    save();
    render();
    if (!quiet) syncControls();
  }

  function mode() { return song.mode === "guitar" ? "guitar" : "accordion"; }
  function lowerKey() { return song.mode === "guitar" ? "guitar" : "bass"; }
  function patKey() { return song.mode === "guitar" ? "guitarPattern" : "pattern"; }
  function curTicks() { return durTicks(dur.code, dur.trip ? 0 : dur.dots, dur.trip); }

  /**
   * The bar the cursor is in. A note you clicked (or reached with the arrows) is in its own bar;
   * while typing, the cursor is where the next note will go, which after a full bar is the start
   * of the next bar. A click on an empty part of a bar puts the cursor in that bar.
   */
  function currentBar() {
    if (sel.kind === "lower" || sel.kind === "chord" || sel.kind === "rh") return sel.bar;
    if (sel.kind === "melody" && sel.bar !== undefined) return sel.bar;
    if (sel.kind === "melody" && sel.index >= 0 && song.melody.length) {
      const i = Math.min(sel.index, song.melody.length - 1);
      const start = noteStarts(song)[i];
      if (selByNav) return barAt(song, start);
      return Math.min(song.bars.length - 1, barAt(song, start + song.melody[i].dur));
    }
    return song.pickup ? 1 : 0;
  }

  // ---- melody

  function insertNote(midi, preview = true) {
    const note = { midi, dur: curTicks() };
    // the cursor was put in an empty bar after the end of the tune: a rest fills the gap to it
    let at = sel.index + 1;
    const target = sel.bar;
    commit(() => {
      if (target !== undefined && sel.index === song.melody.length - 1) {
        const end = song.melody.reduce((t, n) => t + n.dur, 0);
        const gap = (barStarts(song)[target] ?? end) - end;
        if (gap > 0) { song.melody.push({ midi: null, dur: gap }); at++; }
      }
      song.melody.splice(at, 0, note);
    });
    sel = { kind: "melody", index: at };
    selByNav = false;
    if (midi !== null && preview) player.preview(midi, "melody");
    render();
    say(midi === null ? "Silencio" : `${noteLabel(midi)} · ${DURS.find((d) => d.code === dur.code).name}${dur.dots ? " con puntillo" : ""}`);
  }

  function deleteNote(backward = true) {
    if (sel.kind !== "melody" || sel.index < 0 || !song.melody.length) return;
    const i = sel.index;
    commit(() => song.melody.splice(i, 1));
    sel = { kind: "melody", index: backward ? i - 1 : Math.min(i, song.melody.length - 1) };
    render();
  }

  function transposeNote(delta) {
    const n = song.melody[sel.index];
    if (!n || n.midi === null) return;
    commit(() => { n.midi = Math.max(21, Math.min(108, n.midi + delta)); }, { quiet: true });
    player.preview(n.midi);
    say(noteLabel(n.midi));
  }

  function setNoteDur() {
    const n = song.melody[sel.index];
    if (!n) return;
    commit(() => { n.dur = curTicks(); }, { quiet: true });
  }

  /** Staccato, legato (slur to the next note) and fingering on the selected melody note. */
  function setArticulation(what, value) {
    const n = song.melody[sel.index];
    if (sel.kind !== "melody" || !n || n.midi === null) { say("Selecciona una nota de la melodía.", true); return; }
    commit(() => {
      if (what === "stacc") { if (n.stacc) delete n.stacc; else n.stacc = true; }
      if (what === "slur") { if (n.slur) delete n.slur; else n.slur = true; }
      if (what === "finger") { if (!value || n.finger === value) delete n.finger; else n.finger = value; }
    }, { quiet: true });
    updateSelPanel();
    if (what === "stacc") say(n.stacc ? "Picado (staccato)." : "Sin picado.");
    if (what === "slur") say(n.slur ? "Ligado a la nota siguiente (marca varias seguidas para una ligadura larga)." : "Sin ligado.");
    if (what === "finger") say(n.finger ? `Digitación ${n.finger}.` : "Sin digitación.");
  }

  function toggleTie() {
    const n = song.melody[sel.index];
    if (!n || n.midi === null) return;
    commit(() => { if (n.tie) delete n.tie; else n.tie = true; }, { quiet: true });
  }

  function noteLabel(midi) {
    const s = spell(midi, song.key);
    return pcName(midi % 12, song.key, song.latin) + s.octave;
  }

  // ---- accompaniment (lower staff)

  function stepsOf(b) {
    return song.bars[b][lowerKey()] || barSteps(song, b, mode()).map((s) => ({ kind: s.kind, dur: s.dur, ...(s.plus ? { plus: s.plus.map((p) => ({ ...p })) } : {}) }));
  }

  /** Edit the steps of bar b by hand (the first edit copies the automatic ones). */
  function editLower(b, fn) {
    commit(() => {
      const steps = stepsOf(b).map((s) => ({ ...s }));
      fn(steps);
      song.bars[b][lowerKey()] = steps;
    }, { quiet: true });
    updateSelPanel();
  }

  /** Add a second button to the selected left-hand step (bass + chord, two chords...), or take it away. */
  function togglePlus(kind) {
    const { bar, step } = sel;
    const names = { B: "bajo", A: "alterno", T: "contrabajo", C: "acorde" };
    let msg = "";
    editLower(bar, (steps) => {
      const s = steps[step];
      if (!s) return;
      if (s.kind === "S") { s.kind = kind; msg = `Botón ${names[kind]}.`; return; }
      if (s.kind === kind && !s.plus?.length) { msg = `Ya es ${names[kind]}: elige otro botón para sumarlo.`; return; }
      const plus = s.plus || [];
      const i = plus.findIndex((p) => p.kind === kind);
      if (i >= 0) { plus.splice(i, 1); msg = `Sin el ${names[kind]} extra.`; } else { plus.push({ kind }); msg = `${names[kind][0].toUpperCase() + names[kind].slice(1)} junto con el botón principal.`; }
      if (plus.length) s.plus = plus; else delete s.plus;
    });
    previewStep(resolveSteps(song, bar, stepsOf(bar), mode())[step]);
    say(msg);
  }

  function setKind(kind) {
    const { bar, step } = sel;
    editLower(bar, (steps) => {
      if (!steps[step]) return;
      steps[step].kind = kind;
      delete steps[step].midi;
    });
    const r = resolveSteps(song, bar, stepsOf(bar), mode())[step];
    previewStep(r);
  }

  function shiftLower(delta, diatonic = false) {
    const { bar, step } = sel;
    const r = resolveSteps(song, bar, stepsOf(bar), mode())[step];
    if (!r || !["B", "A", "T"].includes(r.kind) || mode() === "guitar") {
      say(mode() === "guitar" ? "En guitarra el bajo sale del acorde: cambia el acorde o el tipo de paso." : "Para mover un acorde, cambia el acorde arriba del pentagrama.", true);
      return;
    }
    const midi = diatonic ? diatonicShift(r.midi, delta) : r.midi + delta;
    editLower(bar, (steps) => { steps[step].midi = Math.max(28, Math.min(64, midi)); });
    player.preview(midi, "bass");
  }

  function setLowerDur(ticks) {
    const { bar, step } = sel;
    editLower(bar, (steps) => {
      const s = steps[step];
      if (!s) return;
      const old = s.dur;
      s.dur = ticks;
      if (ticks < old) steps.splice(step + 1, 0, { kind: "S", dur: old - ticks }); // the gap becomes a rest you can change
      else {
        let over = ticks - old;
        let j = step + 1;
        while (over > 0 && j < steps.length) {
          if (steps[j].dur <= over) { over -= steps[j].dur; steps.splice(j, 1); } else { steps[j].dur -= over; over = 0; }
        }
        if (over > 0) s.dur -= over; // cannot pass the barline
      }
    });
  }

  function resetBar(b) {
    if (!song.bars[b][lowerKey()]) { say("Este compás ya sigue el patrón."); return; }
    commit(() => { song.bars[b][lowerKey()] = null; }, { quiet: true });
    say(`Compás ${barLabel(b)} vuelve al patrón.`);
    updateSelPanel();
  }

  function previewStep(r) {
    if (!r || r.kind === "S") return;
    if (mode() === "guitar") (r.strings || []).forEach((n) => player.preview(n.midi, "guitar"));
    else R.patterns.stepButtons(r).forEach((x) => (x.kind === "C" ? x.chord.notes.forEach((m) => player.preview(m, "chord")) : player.preview(x.midi, "bass")));
  }

  function diatonicShift(midi, steps) {
    const tonic = ((song.key * 7) % 12 + 12) % 12;
    const scale = [0, 2, 4, 5, 7, 9, 11].map((i) => (tonic + i) % 12);
    let m = midi;
    const dir = Math.sign(steps);
    for (let k = 0; k < Math.abs(steps); k++) {
      do { m += dir; } while (!scale.includes(((m % 12) + 12) % 12));
    }
    return m;
  }

  function barLabel(b) { return song.pickup ? b : b + 1; }

  // ---- chords

  const chordEdit = $("chord-edit");
  let chordTarget = null;

  function openChordEditor(bar, t, index, x, y) {
    chordTarget = { bar, t, index };
    const c = index !== null ? song.bars[bar].chords[index] : null;
    chordEdit.value = c ? display(c.sym, song) : "";
    chordEdit.hidden = false;
    if (x === undefined) {
      const r = view.regions.find((g) => g.type === "chordzone" && g.bar === bar);
      x = r ? r.xAt(t) : 20;
      y = r ? r.y : 20;
    }
    const svgBox = view.svg.getBoundingClientRect();
    const wrapBox = $("score-wrap").getBoundingClientRect();
    chordEdit.style.left = `${svgBox.left - wrapBox.left + $("score-wrap").scrollLeft + x - 6}px`;
    chordEdit.style.top = `${svgBox.top - wrapBox.top + $("score-wrap").scrollTop + y - 4}px`;
    chordEdit.focus();
    chordEdit.select();
    say("Escribe el acorde (C, Am, G7, Sol7, Rem…). Enter acepta · Tab siguiente compás · vacío borra · Esc cancela.");
  }

  function closeChordEditor(apply, next = false) {
    if (!chordTarget) return;
    const { bar, t, index } = chordTarget;
    const txt = chordEdit.value.trim();
    if (apply) {
      if (txt && !parseChord(txt)) { say(`No reconozco el acorde "${txt}".`, true); chordEdit.select(); return; }
      commit(() => {
        const chords = song.bars[bar].chords;
        if (index !== null) chords.splice(index, 1);
        if (txt) {
          const sym = chordName(parseChord(txt), song.key, false);
          const at = chords.findIndex((c) => c.t === t);
          if (at >= 0) chords.splice(at, 1);
          chords.push({ t, sym });
          chords.sort((a, b) => a.t - b.t);
        }
      });
      if (txt) previewChord(txt);
    }
    chordTarget = null;
    chordEdit.hidden = true;
    if (next) {
      const nb = bar + 1;
      if (nb >= song.bars.length) song.bars.push({ chords: [], bass: null, guitar: null });
      layout(song);
      render();
      const ex = song.bars[nb].chords.findIndex((c) => c.t === 0);
      openChordEditor(nb, 0, ex >= 0 ? ex : null);
      return;
    }
    $("score").focus();
  }

  function previewChord(txt) {
    const ch = parseChord(txt);
    if (!ch) return;
    [0, 4, 7].forEach((i) => player.preview(60 + ((ch.root + (ch.quality.startsWith("m") && i === 4 ? 3 : i)) % 12), "chord"));
  }

  // ---------------------------------------------------------------- render

  function render() {
    const el = $("score");
    const scroll = $("score-wrap").scrollTop;
    view = renderSong(el, song, { width: el.clientWidth - 2, sel, cursorBar: sel.kind === "melody" && !selByNav ? currentBar() : null });
    $("score-wrap").scrollTop = scroll;
    updateStatus();
  }

  /** The chord field shows (and replaces) the progression from the cursor's bar on. */
  function progressionStart() {
    return sel.kind === "melody" && sel.index < 0 ? firstFullBar(song) : currentBar();
  }

  function syncProgression() {
    const b = progressionStart();
    $("prog-label").textContent = b <= firstFullBar(song) ? "Acordes" : `Acordes desde el compás ${barLabel(b)}`;
    if (document.activeElement !== $("progression")) $("progression").value = formatProgression(song, b);
  }

  function updateStatus() {
    syncProgression();
    const p = patternAt(song, currentBar(), mode());
    const d = DURS.find((x) => x.code === dur.code);
    $("status-right").textContent = `${song.mode === "guitar" ? "Guitarra" : "Acordeón"} · ${p.name} · compás ${barLabel(currentBar())} · octava ${octave} · ${d.name}${dur.trip ? " de tresillo" : dur.dots ? " con puntillo" : ""}`;
    $("oct").textContent = octave;
    document.querySelectorAll("#durs button").forEach((b) => b.classList.toggle("on", Number(b.dataset.code) === dur.code));
    $("btn-dot").classList.toggle("on", dur.dots > 0 && !dur.trip);
    $("btn-trip").classList.toggle("on", dur.trip);
    updateSelPanel();
    updatePatternPanel();
    updateBarPanel();
  }

  let sayTimer = null;
  function say(msg, warn = false) {
    const s = $("status");
    s.textContent = msg;
    s.classList.toggle("warn", warn);
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => { s.textContent = ""; }, 6000);
  }

  function updateSelPanel() {
    const info = $("sel-info");
    $("sel-lower").hidden = sel.kind !== "lower";
    const mn = sel.kind === "melody" ? song.melody[sel.index] : null;
    $("sel-melody").hidden = !mn || mn.midi === null;
    if (mn) {
      $("btn-stacc").classList.toggle("on", !!mn.stacc);
      $("btn-slur").classList.toggle("on", !!mn.slur);
      document.querySelectorAll("#fingers button").forEach((b) => b.classList.toggle("on", Number(b.dataset.f) === mn.finger));
    }
    if (sel.kind === "melody") {
      const n = song.melody[sel.index];
      info.textContent = n
        ? `Melodía, nota ${sel.index + 1}: ${n.midi === null ? "silencio" : noteLabel(n.midi)} (${n.dur / TPQ} tiempos de negra)${n.tie ? ", ligada" : ""}`
        : "Melodía: escribe con el teclado; la nota entra después del cursor rojo.";
    } else if (sel.kind === "lower") {
      const steps = resolveSteps(song, sel.bar, stepsOf(sel.bar), mode());
      const r = steps[sel.step];
      const names = Object.fromEntries(KINDS[mode()].map((k) => [k.kind, k.label]));
      let what = names[r?.kind] || "";
      if (r?.midi !== undefined) what += ` ${noteLabel(r.midi)}`;
      if (r?.chord) what += ` (${r.chord.type})`;
      info.textContent = `Compás ${barLabel(sel.bar)}, paso ${sel.step + 1}: ${what}${song.bars[sel.bar][lowerKey()] ? " · editado a mano" : ""}`;
      const k = $("kinds");
      k.innerHTML = "";
      for (const kd of KINDS[mode()]) {
        const b = document.createElement("button");
        b.innerHTML = `${kd.label}<small>${kd.key}</small>`;
        b.classList.toggle("on", r?.kind === kd.kind);
        b.onclick = (ev) => (ev.shiftKey && mode() === "accordion" && kd.kind !== "S" ? togglePlus(kd.kind) : setKind(kd.kind));
        k.appendChild(b);
      }
    } else info.textContent = "Nada seleccionado.";
  }

  function updateBarPanel() {
    const b = currentBar();
    const bar = song.bars[b];
    $("bar-title").textContent = `Compás ${barLabel(b)}`;
    document.querySelectorAll("#bar-marks button").forEach((btn) => {
      const m = btn.dataset.mark;
      const on = m === "ending1" ? bar.ending === 1 : m === "ending2" ? bar.ending === 2 : !!bar[m];
      btn.classList.toggle("on", on);
    });
  }

  function toggleMark(m) {
    const b = currentBar();
    commit(() => {
      const bar = song.bars[b];
      if (m === "ending1" || m === "ending2") {
        const n = m === "ending1" ? 1 : 2;
        if (bar.ending === n) delete bar.ending; else bar.ending = n;
        // a 1st ending normally ends with the repeat sign
        if (n === 1 && bar.ending === 1 && !song.bars[b + 1]?.ending) bar.repeatEnd = true;
      } else if (bar[m]) delete bar[m]; else bar[m] = true;
    });
    updateBarPanel();
  }

  function patternOptions(sel_, value, withInherit = false) {
    sel_.innerHTML = "";
    if (withInherit) sel_.add(new Option("— igual que antes —", ""));
    const m = mode();
    for (const [id, p] of Object.entries(PRESETS[m])) sel_.add(new Option(`${p.name} (${p.time.join("/")})`, id));
    const customs = [...(song.customPatterns || []), ...library()].filter((p, i, a) => p.mode === m && a.findIndex((q) => q.id === p.id && q.mode === p.mode) === i);
    if (customs.length) {
      const g = document.createElement("optgroup");
      g.label = "Mis patrones";
      customs.forEach((p) => g.appendChild(new Option(`${p.name} (${p.time.join("/")})`, p.id)));
      sel_.appendChild(g);
    }
    sel_.value = value || "";
  }

  function updatePatternPanel() {
    const b = currentBar();
    const p = patternAt(song, b, mode());
    const ta = $("pat-text");
    if (document.activeElement !== ta) ta.value = p.text;
    $("pat-legend").innerHTML = mode() === "guitar"
      ? "<b>v</b> abajo · <b>^</b> arriba · <b>X</b> chasquido · <b>B</b> bajo · <b>A</b> alterno · <b>S</b> silencio — con duración: v8 ^16 B4 X8 (8t = tresillo).  «|» separa compases."
      : "<b>B</b> bajo · <b>A</b> alterno (cruzado) · <b>T</b> contrabajo · <b>C</b> acorde · <b>S</b> silencio — con duración: B4 C8 A4 (C8t = tresillo). «|» separa compases.";
    const here = $("pat-here");
    if (document.activeElement !== here) patternOptions(here, song.bars[b]?.[patKey()] || "", true);
    $("pat-here-label").textContent = `Desde el compás ${barLabel(b)}:`;
    $("pat-current").textContent = `En este compás: ${p.name} (${(p.time || song.time).join("/")})`;
  }

  function syncControls() {
    $("title").value = song.title;
    $("composer").value = song.composer;
    $("tempo").value = song.tempo;
    $("time").value = song.time.join("/");
    $("key").value = String(song.key);
    fillPickup();
    $("pickup").value = String(song.pickup);
    $("latin").value = song.latin ? "1" : "0";
    $("tab").value = song.tab;
    $("tab-label").hidden = song.mode !== "guitar";
  $("bass-label").hidden = song.mode === "guitar";
  $("bass-notation").value = song.bassNotation === "spelled" ? "spelled" : "aaa";
    $("diag-label").hidden = song.mode !== "guitar";
  $("panel-rh").hidden = song.mode === "guitar";
  $("rh-on").checked = song.rh === "on";
  $("rh-inv").value = String(song.rhInversion || 0);
  $("rh-reg").value = song.rhRegister || "mid";
    $("diagrams").checked = song.diagrams !== false;
    document.querySelectorAll("#mode button").forEach((b) => b.classList.toggle("on", b.dataset.mode === mode()));
    patternOptions($("pattern"), song[patKey()]);
    syncProgression();
    if (document.activeElement !== $("lyrics")) $("lyrics").value = song.lyrics || "";
    buildPiano();
  }

  function fillPickup() {
    const full = barTicks(song.time);
    const sel_ = $("pickup");
    sel_.innerHTML = "";
    sel_.add(new Option("sin anacrusa", "0"));
    for (const [t, name] of [[12, "1 corchea"], [24, "1 negra"], [36, "negra con puntillo"], [48, "2 negras"], [72, "3 negras"]]) {
      if (t < full) sel_.add(new Option(name, String(t)));
    }
  }

  function buildPiano() {
    if (strad) { buildStradella(); return; }
    const el = $("piano");
    el.classList.remove("strad");
    el.innerHTML = "";
    const whites = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16];
    const w = 100 / whites.length;
    whites.forEach((s, i) => {
      const k = key(s, "w");
      k.style.left = `${i * w}%`;
      k.style.width = `${w}%`;
      el.appendChild(k);
    });
    [[1, 1], [3, 2], [6, 4], [8, 5], [10, 6], [13, 8], [15, 9]].forEach(([s, after]) => {
      const k = key(s, "b");
      k.style.left = `${after * w - w * 0.3}%`;
      k.style.width = `${w * 0.6}%`;
      el.appendChild(k);
    });
    function key(semi, cls) {
      const d = document.createElement("div");
      d.className = cls;
      d.dataset.semi = semi;
      const midi = (octave + 1) * 12 + semi;
      d.innerHTML = `<span class="name">${cls === "w" ? pcName(midi % 12, song.key, song.latin) : ""}</span><b>${PIANO_LABEL[semi] || ""}</b>`;
      d.onmousedown = (e) => { e.preventDefault(); pianoPress(semi); };
      return d;
    }
  }

  function flashKey(semi) {
    const k = document.querySelector(`#piano [data-semi="${semi}"]`);
    if (!k) return;
    k.classList.add("down");
    setTimeout(() => k.classList.remove("down"), 140);
  }

  // Keys held down together make a chord. Notes are collected while any piano key is held; when
  // the last one is released, one key enters a note and several keys a chord. Each key sounds at once.
  const held = new Set();
  let group = [];

  function keyDown(id, midi) {
    held.add(id);
    group.push(midi);
    player.preview(midi, sel.kind === "lower" ? "bass" : "melody");
  }

  function keyUp(id) {
    if (!held.delete(id) || held.size) return;
    const ms = group;
    group = [];
    if (ms.length === 1) enterNote(ms[0]);
    else if (ms.length > 1) enterChord(ms);
  }

  /** One key: a melody note, or (with a bass step selected) a bass note, then on to the next step. */
  function enterNote(midi) {
    if (sel.kind === "rh") { writeRh([midi]); return; }
    if (sel.kind === "lower") writeLower([midi]);
    else insertNote(midi, false);
  }

  /** Several keys: a chord symbol at the melody cursor, or a chord button on the selected bass step. */
  function enterChord(ms) {
    if (sel.kind === "rh") { writeRh(ms); return; }
    const ch = identifyChord(ms);
    if (!ch) { say("No reconozco ese acorde.", true); return; }
    if (sel.kind === "lower") writeLower(ms, ch);
    else chordAtCursor(ch);
  }

  function pianoPress(semi) {
    // a click on the on-screen piano: one note at a time
    flashKey(semi);
    const midi = (octave + 1) * 12 + semi;
    player.preview(midi, sel.kind === "lower" ? "bass" : "melody");
    enterNote(midi);
  }

  /** Put a chord symbol on the beat where the next melody note will go. */
  function chordAtCursor(ch) {
    const starts = noteStarts(song);
    const t = sel.index < 0 ? 0 : starts[sel.index] + song.melody[sel.index].dur;
    const b = barAt(song, t);
    const bt = beatTicks(song.time);
    let tin = Math.floor((t - barStarts(song)[b]) / bt) * bt;
    if (tin >= song.barLengths[b]) tin = 0;
    const sym = chordName(ch, song.key, false);
    commit(() => {
      const chords = song.bars[b].chords.filter((c) => c.t !== tin);
      chords.push({ t: tin, sym });
      chords.sort((x, y) => x.t - y.t);
      song.bars[b].chords = chords;
    });
    say(`Acorde ${display(sym, song)} en el compás ${barLabel(b)}, tiempo ${tin / bt + 1}.`);
  }

  /**
   * Write on the selected bass step and move to the next one, so a bass line can be typed note by
   * note. One key: a bass note (the button of that note). A chord: a chord button (accordion) or a
   * strum of that chord (guitar). On a rest, the step first takes the current note length; on
   * other steps the rhythm is kept and only the note changes.
   */
  function writeLower(ms, ch = null) {
    const { bar, step } = sel;
    const g = mode() === "guitar";
    if (g && !ch) { tabNote(ms[0]); return; }
    if (!g) {
      const newStep = ch ? { kind: "C", ch: { root: ch.root, quality: ch.quality, bass: null }, dur: curTicks() } : { kind: "B", midi: bassMidi(ms[0] % 12), dur: curTicks() };
      placeLower(newStep);
      say(ch ? `Acorde ${chordName(ch, song.key, song.latin)}` : `Bajo ${pcName(ms[0] % 12, song.key, song.latin)}`);
      return;
    }
    editLower(bar, (steps) => {
      const s = steps[step];
      if (!s) return;
      if (s.kind === "S" && curTicks() < s.dur) {
        steps.splice(step + 1, 0, { kind: "S", dur: s.dur - curTicks() });
        s.dur = curTicks();
      }
      delete s.ch;
      delete s.midi;
      delete s.frets;
      if (ch) {
        s.ch = { root: ch.root, quality: ch.quality, bass: null };
        if (g) { if (!["v", "^", "X"].includes(s.kind)) s.kind = "v"; } else s.kind = "C";
      } else {
        if (!["B", "A", "T"].includes(s.kind)) s.kind = "B";
        s.midi = bassMidi(ms[0] % 12);
      }
    });
    say(ch ? `Acorde ${chordName(ch, song.key, song.latin)}` : `Bajo ${pcName(ms[0] % 12, song.key, song.latin)}`);
    moveLower(1, false);
  }

  // ---- the guitar tab, edited like a tab editor: a cursor on one string of one note

  const openString = (str) => GUITAR_TUNING[6 - str]; // sounding MIDI of an open string (1 = high e)

  /** Frets of a tab step as an array (index 0 = 6th string, -1 = not played), from what it shows now. */
  function stepFrets(bar, step) {
    const r = resolveSteps(song, bar, stepsOf(bar), mode())[step];
    const f = [-1, -1, -1, -1, -1, -1];
    (r?.strings || []).forEach((n) => { f[6 - n.string] = n.fret; });
    return f;
  }

  /** Type a fret on the selected string: of an accompaniment step, or of a melody note in the melody tab. */
  function setFret(fret) {
    const str = sel.string || 1;
    if (sel.kind === "melody") {
      const n = song.melody[sel.index];
      if (!n || n.midi === null) return;
      if (fret < 0) return;
      commit(() => { n.midi = openString(str) + fret + 12; n.str = str; }, { quiet: true }); // written an octave up
      player.preview(n.midi - 12, "guitar");
      say(`Cuerda ${str}, traste ${fret}: ${noteLabel(n.midi)}`);
      return;
    }
    const { bar, step } = sel;
    const frets = stepFrets(bar, step);
    frets[6 - str] = fret;
    editLower(bar, (steps) => {
      const s = steps[step];
      if (!s) return;
      if (s.kind === "S") {
        if (curTicks() < s.dur) { steps.splice(step + 1, 0, { kind: "S", dur: s.dur - curTicks() }); s.dur = curTicks(); }
        s.kind = "B"; // a single plucked note
      }
      delete s.ch;
      delete s.midi;
      s.frets = frets;
    });
    if (fret >= 0) { player.preview(openString(str) + fret, "guitar"); say(`Cuerda ${str}, traste ${fret}`); }
    else say(`Cuerda ${str} sin tocar`);
  }

  /** ↑ / ↓ in the tab: move the cursor to another string (the melody tab moves the note there, same pitch). */
  function moveString(dir) {
    const str = Math.min(6, Math.max(1, (sel.string || 1) + dir));
    if (sel.kind === "melody") {
      const n = song.melody[sel.index];
      const fret = n ? n.midi - 12 - openString(str) : -1;
      if (!n || n.midi === null || fret < 0 || fret > 24) { say(`Esa nota no se puede tocar en la cuerda ${str}.`, true); return; }
      commit(() => { n.str = str; }, { quiet: true });
      say(`Cuerda ${str}, traste ${fret}`);
    }
    sel.string = str;
    render();
  }

  /** A single piano key on a tab step: that note, on the cursor's string if it fits, else the nearest one. */
  function tabNote(written) {
    const sounding = written - 12;
    const fretOn = (str) => sounding - openString(str);
    let str = sel.string || 3;
    if (fretOn(str) < 0 || fretOn(str) > 15) {
      const ok = [1, 2, 3, 4, 5, 6].filter((x) => fretOn(x) >= 0 && fretOn(x) <= 15);
      if (!ok.length) { say("Esa nota está fuera del rango de la guitarra.", true); return; }
      str = ok.sort((a, b) => Math.abs(a - (sel.string || 3)) - Math.abs(b - (sel.string || 3)))[0];
    }
    const { bar, step } = sel;
    const frets = [-1, -1, -1, -1, -1, -1];
    frets[6 - str] = fretOn(str);
    editLower(bar, (steps) => {
      const s = steps[step];
      if (!s) return;
      if (s.kind === "S" && curTicks() < s.dur) { steps.splice(step + 1, 0, { kind: "S", dur: s.dur - curTicks() }); s.dur = curTicks(); }
      if (!["B", "A"].includes(s.kind)) s.kind = "B";
      delete s.ch;
      s.frets = frets;
    });
    say(`Cuerda ${str}, traste ${fretOn(str)}`);
    sel.string = str;
    moveLower(1, false);
  }

  // two digits typed quickly make one fret (1 then 2 = 12th fret)
  let fretTyped = { value: null, at: 0, target: "" };
  function typeFret(dg) {
    const target = JSON.stringify([sel.kind, sel.bar, sel.step, sel.index, sel.string]);
    const now = performance.now();
    let f = dg;
    if (fretTyped.target === target && now - fretTyped.at < 900 && fretTyped.value !== null && fretTyped.value * 10 + dg <= 24) {
      f = fretTyped.value * 10 + dg;
    }
    fretTyped = { value: f < 3 ? f : null, at: now, target }; // only 1x and 2x can take a second digit
    setFret(f);
  }

  // ---- right-hand chords: choose another inversion for one chord; the following ones lead on from it

  const INV_NAMES = ["fundamental", "1ª inversión", "2ª inversión", "3ª inversión"];

  function revoiceRh(dir) {
    const x = rhChords(song)[sel.bar]?.[sel.step];
    if (!x?.notes) return;
    if (!x.sym) { say("Este acorde viene de un botón escrito a mano en el bajo: cambia ese botón.", true); return; }
    const c = song.bars[x.sym.bar].chords[x.sym.index];
    const ch = parseChord(c.sym);
    const cands = voicings(ch, 45, 84);
    const same = (a, z) => a.length === z.length && a.every((m, k) => m === z[k]);
    let i = cands.findIndex((v) => same(v.notes, x.notes));
    if (i < 0) i = cands.findIndex((v) => v.notes[0] >= x.notes[0]);
    const next = cands[Math.min(cands.length - 1, Math.max(0, i + dir))];
    if (!next || same(next.notes, x.notes)) return;
    commit(() => { c.rh = next.notes.slice(); }, { quiet: true });
    next.notes.forEach((m) => player.preview(m, "chord"));
    say(`${display(c.sym, song)}: ${INV_NAMES[next.inv] || ""} (${next.notes.map((m) => noteLabel(m)).join(" ")}). Los siguientes se acomodan desde aquí.`);
  }

  function resetRh() {
    const x = rhChords(song)[sel.bar]?.[sel.step];
    if (!x?.sym) return;
    const c = song.bars[x.sym.bar].chords[x.sym.index];
    if (!c.rh) { say("Este acorde ya es automático."); return; }
    commit(() => { delete c.rh; }, { quiet: true });
    say("Inversión automática.");
  }

  // ---- right-hand chords edited by hand: the bar keeps exactly what is written (bar.rhSteps)

  /** The right hand of bar b as editable steps: the hand-written ones, or a copy of the automatic ones. */
  function rhEditSteps(b) {
    const own = song.bars[b].rhSteps;
    if (own) return own.map((x) => ({ dur: x.dur, notes: x.notes ? x.notes.slice() : null }));
    return rhChords(song)[b].map((x) => ({ dur: x.dur, notes: x.notes ? x.notes.slice() : null }));
  }

  function editRh(b, fn) {
    commit(() => {
      const steps = rhEditSteps(b);
      fn(steps);
      song.bars[b].rhSteps = steps;
      song.bars[b].rh = true;
    }, { quiet: true });
  }

  /** Keys played on a selected right-hand chord: exactly those notes (held keys = a chord); then the next one. */
  function writeRh(ms) {
    const notes = [...new Set(ms)].sort((a, z) => a - z);
    const { bar, step } = sel;
    editRh(bar, (steps) => { if (steps[step]) steps[step].notes = notes; });
    say(`Mano derecha: ${notes.map((m) => noteLabel(m)).join(" ")}`);
    moveRh(1, false);
  }

  /** Move between the right-hand steps (chords and rests of bars that have a right hand). */
  function moveRh(dir, sound = true) {
    const all = rhChords(song).flatMap((bar, bb) => bar.map((x, i) => ({ bar: bb, step: i, x })))
      .filter((y) => y.x.notes || y.x.own);
    const at = all.findIndex((y) => y.bar === sel.bar && y.step === sel.step);
    const to = all[at + dir];
    if (!to) { render(); return; }
    sel = { kind: "rh", bar: to.bar, step: to.step };
    selByNav = sound;
    render();
    if (sound && to.x.notes) to.x.notes.forEach((m) => player.preview(m, "chord"));
  }

  /** Up / down on a chord edited by hand: the next inversion (the lowest note goes up an octave, or the highest down). */
  function invertRh(dir) {
    const { bar, step } = sel;
    editRh(bar, (steps) => {
      const s0 = steps[step];
      if (!s0?.notes || s0.notes.length < 2) { if (s0?.notes) s0.notes = s0.notes.map((m) => m + 12 * dir); return; }
      const ns = s0.notes.slice().sort((a, z) => a - z);
      if (dir > 0) ns.push(ns.shift() + 12); else ns.unshift(ns.pop() - 12);
      s0.notes = ns;
    });
    const n = song.bars[bar].rhSteps[step].notes;
    if (n) n.forEach((m) => player.preview(m, "chord"));
  }

  /** A new length for the selected right-hand step: shorter leaves a rest after it, longer takes from what follows. */
  function setRhDur(ticks) {
    const { bar, step } = sel;
    editRh(bar, (steps) => {
      const s0 = steps[step];
      if (!s0) return;
      const old = s0.dur;
      s0.dur = ticks;
      if (ticks < old) steps.splice(step + 1, 0, { dur: old - ticks, notes: null });
      else {
        let over = ticks - old;
        let j = step + 1;
        while (over > 0 && j < steps.length) {
          if (steps[j].dur <= over) { over -= steps[j].dur; steps.splice(j, 1); } else { steps[j].dur -= over; over = 0; }
        }
        if (over > 0) s0.dur -= over;
      }
    });
  }

  /** Empty the bar of the selected step: one rest, ready to type a bass line from scratch. */
  function clearLowerBar() {
    const b = sel.bar;
    commit(() => { song.bars[b][lowerKey()] = [{ kind: "S", dur: song.barLengths[b] }]; }, { quiet: true });
    sel = { kind: "lower", bar: b, step: 0 };
    render();
    say(`Compás ${barLabel(b)} vacío: elige la duración (4, 8…) y toca las notas del bajo.`);
  }

  // ---------------------------------------------------------------- MIDI keyboard

  /**
   * Web MIDI: each key pressed on a MIDI keyboard enters a note, exactly like the PC keys
   * (the length comes from the number keys). With a bass note selected, it picks the bass button.
   */
  async function connectMidi() {
    if (!navigator.requestMIDIAccess) { say("Este navegador no tiene Web MIDI: usa Chrome o Edge.", true); return; }
    try {
      const access = await navigator.requestMIDIAccess();
      const hook = () => {
        const names = [];
        access.inputs.forEach((inp) => { inp.onmidimessage = onMidi; names.push(inp.name); });
        $("btn-midi").classList.toggle("on", names.length > 0);
        say(names.length ? `Teclado MIDI: ${names.join(", ")}. Toca para escribir notas.` : "No hay teclados MIDI conectados.", !names.length);
      };
      hook();
      access.onstatechange = hook; // plugged in or out later
    } catch (err) {
      say(`No se pudo abrir el MIDI: ${err.message}`, true);
    }
  }

  function onMidi(e) {
    const [status, note, velocity] = e.data;
    const type = status & 0xf0;
    const off = type === 0x80 || (type === 0x90 && velocity === 0); // note-on with velocity 0 means note-off
    if (off) { keyUp(`midi${note}`); return; }
    if (type !== 0x90) return;
    if (typing({ target: document.activeElement }) || $("help").open || chordTarget) return;
    keyDown(`midi${note}`, note);
  }

  // ---------------------------------------------------------------- Stradella keyboard (F2)
  //
  // Four rows of the PC keyboard are four rows of the accordion's left hand, and each column is one
  // note of the circle of fifths, as on the instrument. The rows are in the hand's order: the bass
  // row (nearest the bellows) on top, the seventh row (furthest out) at the bottom, so the fingers
  // reach for them as on the instrument. The C column is 5 - T - G - B.
  //   1 2 3 4 5 6 7 8 9 0   basses                (Shift: counterbass, a major third up)
  //   Q W E R T Y U I O P   major chords
  //   A S D F G H J K L Ñ   minor chords
  //   Z X C V B N M , . -   seventh chords        (Shift: diminished)

  const STRAD_COLS = [8, 3, 10, 5, 0, 7, 2, 9, 4, 11]; // Ab Eb Bb F C G D A E B
  const STRAD_ROWS = {
    B: ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Digit0"],
    M: ["KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI", "KeyO", "KeyP"],
    m: ["KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK", "KeyL", "Semicolon"],
    7: ["KeyZ", "KeyX", "KeyC", "KeyV", "KeyB", "KeyN", "KeyM", "Comma", "Period", "Slash"],
  };
  const STRAD_KEYS = {};
  for (const [row, codes] of Object.entries(STRAD_ROWS)) codes.forEach((c, i) => (STRAD_KEYS[c] = { row, col: i }));
  const STRAD_LABEL = { Semicolon: "Ñ", Comma: ",", Period: ".", Slash: "-" };
  let strad = false;
  const stradHeld = new Set();
  let stradGroup = [];

  /** The button a key plays: {kind: "B" | "T", midi} for basses, {kind: "C", ch} for chords. */
  function stradButton(code, shift) {
    const k = STRAD_KEYS[code];
    if (!k) return null;
    const pc = STRAD_COLS[k.col];
    if (k.row === "B") return shift ? { kind: "T", midi: bassMidi(pc + 4) } : { kind: "B", midi: bassMidi(pc) };
    const quality = k.row === "M" ? "" : k.row === "m" ? "m" : shift ? "dim" : "7";
    return { kind: "C", ch: { root: pc, quality, bass: null } };
  }

  function buttonName(btn) {
    if (btn.kind === "C") return chordName(btn.ch, song.key, song.latin);
    return pcName(btn.midi % 12, song.key, song.latin) + (btn.kind === "T" ? " (contrabajo)" : "");
  }

  function soundButton(btn) {
    if (btn.kind === "C") stradChord(btn.ch).notes.forEach((m) => player.preview(m, "chord"));
    else player.preview(btn.midi, "bass");
  }

  function setStradella(on) {
    if (on && song.mode === "guitar") { say("El teclado Stradella es para el acordeón.", true); return; }
    strad = on;
    lastWritten = null;
    stradHeld.clear();
    stradGroup = [];
    $("btn-strad").classList.toggle("on", strad);
    if (strad && sel.kind !== "lower") sel = { kind: "lower", bar: currentBar(), step: 0 };
    buildPiano();
    render();
    say(strad
      ? "Teclado Stradella: la columna de Do es 5 · T · G · B (bajo, mayor, menor, séptima). Mayús = contrabajo / disminuido. Teclas juntas = botones juntos. Alt+1…5 = digitación · Alt+Mayús+4, 8… = duración. F2 o Esc vuelve al piano."
      : "Teclado de piano.");
  }

  /** Write the buttons pressed together on the selected left-hand step, then go on to the next step. */
  function writeButtons(btns) {
    // a bass goes first (it decides the stem and the pitch of the step), then the others
    const ordered = [...btns.filter((b) => b.kind !== "C"), ...btns.filter((b) => b.kind === "C")];
    const asStep = (b) => (b.kind === "C" ? { kind: "C", ch: { ...b.ch } } : { kind: b.kind, midi: b.midi });
    const newStep = { ...asStep(ordered[0]), dur: curTicks() };
    if (ordered.length > 1) newStep.plus = ordered.slice(1).map(asStep);
    const at = placeLower(newStep);
    say(ordered.map(buttonName).join(" + "));
    lastWritten = at;
  }

  /**
   * Put a new left-hand step in, like a melody note: on a selected rest it fills the rest; otherwise
   * it goes after the selected step and the rest of the left hand moves later (flowing into the
   * next bars if needed). The new step becomes the selection, so the next one goes after it.
   */
  function placeLower(newStep) {
    if (sel.kind !== "lower") sel = { kind: "lower", bar: currentBar(), step: 0 };
    const { bar, step } = sel;
    const cur = stepsOf(bar)[step];
    let at = null;
    commit(() => { at = insertLowerStep(song, mode(), bar, step, newStep, !!cur && cur.kind === "S"); }, { quiet: true });
    sel = { kind: "lower", bar: at.bar, step: at.step };
    selByNav = false;
    render();
    return at;
  }

  let lastWritten = null; // the step the Stradella keyboard wrote last (Alt + finger goes there)

  /** A finger number (1-5) on a left-hand step; the same number again (or 0) takes it away. */
  function setStepFinger(bar, step, n) {
    let now = null;
    editLower(bar, (steps) => {
      const s = steps[step];
      if (!s) return;
      if (!n || s.finger === n) delete s.finger; else s.finger = n;
      now = s.finger || null;
    });
    say(now ? `Digitación ${now} en el bajo.` : "Sin digitación.");
  }

  function stradKeyDown(e) {
    const k = e.key;
    if (e.code === "F2" || k === "Escape") { e.preventDefault(); setStradella(false); return; }
    // Alt + 1..5: fingering on the step just played (Alt + 0 clears)
    if (e.altKey && !e.shiftKey && /^Digit[0-5]$/.test(e.code)) {
      e.preventDefault();
      const target = lastWritten || (sel.kind === "lower" ? { bar: sel.bar, step: sel.step } : null);
      if (target) setStepFinger(target.bar, target.step, parseInt(e.code.slice(5), 10));
      return;
    }
    // lengths: Alt + Shift + 1 / 2 / 4 / 8 / 6, Alt + Shift + . dot, Alt + Shift + 3 triplet
    if (e.altKey) {
      const dg = /^Digit(\d)$/.exec(e.code);
      const dd = dg && DURS.find((x) => x.key === dg[1]);
      if (dd) { e.preventDefault(); dur = { code: dd.code, dots: 0, trip: dur.trip }; updateStatus(); return; }
      if (e.code === "Period") { e.preventDefault(); dur.dots = dur.dots ? 0 : 1; dur.trip = false; updateStatus(); return; }
      if (e.code === "Digit3") { e.preventDefault(); dur.trip = !dur.trip; if (dur.trip) dur.dots = 0; updateStatus(); return; }
      return;
    }
    if (e.code in STRAD_KEYS) {
      e.preventDefault();
      if (e.repeat) return;
      const btn = stradButton(e.code, e.shiftKey);
      stradHeld.add(e.code);
      stradGroup.push(btn);
      soundButton(btn);
      flashStrad(e.code);
      return;
    }
    if ((k === "Delete" || k === "Backspace") && e.shiftKey) { e.preventDefault(); if (sel.kind === "lower") clearLowerBar(); return; }
    if (k === "Backspace") { e.preventDefault(); if (sel.kind === "lower") { const { bar, step } = sel; commit(() => removeLowerStep(song, mode(), bar, step), { quiet: true }); sel = { kind: "lower", bar, step: Math.max(0, step - 1) }; render(); } return; }
    if (k === "Delete") { e.preventDefault(); if (sel.kind === "lower") { setKind("S"); moveLower(1, false); } return; }
    if (k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); if (sel.kind === "lower") moveLower(k === "ArrowRight" ? 1 : -1); return; }
    if (k === " ") { e.preventDefault(); togglePlay(); }
  }

  function stradKeyUp(e) {
    if (!stradHeld.delete(e.code) || stradHeld.size) return;
    const btns = stradGroup;
    stradGroup = [];
    // the same button twice (a key pressed again while others are held) counts once
    const seen = new Set();
    const uniq = btns.filter((b) => { const id = JSON.stringify(b); if (seen.has(id)) return false; seen.add(id); return true; });
    if (uniq.length) writeButtons(uniq);
  }

  function flashStrad(code) {
    const k = document.querySelector(`#piano [data-code="${code}"]`);
    if (!k) return;
    k.classList.add("down");
    setTimeout(() => k.classList.remove("down"), 140);
  }

  /** The on-screen Stradella diagram: four staggered rows, each button with its PC key. */
  function buildStradella() {
    const el = $("piano");
    el.innerHTML = "";
    el.classList.add("strad");
    const rows = [["B", ""], ["M", "M"], ["m", "m"], ["7", "7"]];
    rows.forEach(([row, suffix], r) => {
      const line = document.createElement("div");
      line.className = "srow";
      line.style.marginLeft = `${r * 7}px`; // each row leans right, like the PC keyboard (and the instrument's diagonal)
      STRAD_ROWS[row].forEach((code, i) => {
        const pc = STRAD_COLS[i];
        const d = document.createElement("div");
        d.className = `sbtn${row === "B" ? " sbass" : ""}${pc === 0 ? " sc" : ""}`;
        d.dataset.code = code;
        // the flat side of the circle is spelled with flats (Ab Eb Bb), as on every Stradella chart
        const name = pcName(pc, i < 4 ? -4 : 0, song.latin) + (row === "M" ? "" : row === "B" ? "" : suffix);
        const keyLabel = STRAD_LABEL[code] || code.replace(/^(Key|Digit)/, "");
        d.innerHTML = `<b>${keyLabel}</b><span>${name}</span>`;
        d.title = `${row === "B" ? "Bajo" : "Acorde"} ${name} (tecla ${keyLabel})`;
        d.onmousedown = (ev) => { ev.preventDefault(); const btn = stradButton(code, ev.shiftKey); soundButton(btn); writeButtons([btn]); };
        line.appendChild(d);
      });
      el.appendChild(line);
    });
    const hint = document.createElement("div");
    hint.className = "small";
    hint.textContent = "Filas: bajos · mayores · menores · séptimas. Mayús: contrabajo (bajos) · disminuido (séptimas). Alt+1…5 digitación.";
    el.appendChild(hint);
  }

  // ---------------------------------------------------------------- keyboard

  function typing(e) {
    const t = e.target;
    return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") && t !== document.body;
  }

  document.addEventListener("keydown", (e) => {
    if ($("help").open) return;
    if (e.target === chordEdit) {
      if (e.key === "Enter") { e.preventDefault(); closeChordEditor(true); }
      else if (e.key === "Tab") { e.preventDefault(); closeChordEditor(true, true); }
      else if (e.key === "Escape") { e.preventDefault(); closeChordEditor(false); }
      else if (e.key === "Delete") { e.preventDefault(); chordEdit.value = ""; closeChordEditor(true); } // Supr: delete the chord
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && e.code === "KeyS") { e.preventDefault(); saveFile(); return; }
    if (typing(e)) return;
    if (e.code === "F2" && !strad) { e.preventDefault(); setStradella(true); return; }
    if (ctrl && e.code === "KeyZ") { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (ctrl && e.code === "KeyY") { e.preventDefault(); redo(); return; }
    if (ctrl && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); removeBar(); return; }
    if (ctrl && e.key === "Insert") { e.preventDefault(); addBar(); return; }
    if (ctrl && e.key === "End") { e.preventDefault(); addBarAtEnd(); return; }
    // Alt + 1..5: fingering on the selected note (Alt + 0 clears it)
    if (strad && !ctrl) { stradKeyDown(e); return; }
    if (e.altKey && /^Digit[0-5]$/.test(e.code)) {
      e.preventDefault();
      const n = parseInt(e.code.slice(5), 10);
      if (sel.kind === "lower") setStepFinger(sel.bar, sel.step, n); else setArticulation("finger", n);
      return;
    }
    if (ctrl || e.altKey) return;

    const lower = sel.kind === "lower";
    if (e.code in PIANO) {
      e.preventDefault();
      if (!e.repeat) { flashKey(PIANO[e.code]); keyDown(e.code, (octave + 1) * 12 + PIANO[e.code]); }
      return;
    }
    const k = e.key;
    // in the tab, number keys type frets and Shift + number sets the length
    const inTab = sel.string && mode() === "guitar" && (lower || sel.kind === "melody");
    const digit = /^(Digit|Numpad)(\d)$/.exec(e.code);
    if (inTab && digit && !e.shiftKey) { e.preventDefault(); typeFret(parseInt(digit[2], 10)); return; }
    if (inTab && digit && e.shiftKey) {
      const dd = DURS.find((x) => x.key === digit[2]);
      if (dd) {
        e.preventDefault();
        dur = { code: dd.code, dots: 0, trip: dur.trip };
        if (lower) setLowerDur(curTicks()); else setNoteDur();
        updateStatus();
      }
      return;
    }
    if (inTab && (k === "ArrowUp" || k === "ArrowDown")) { e.preventDefault(); moveString(k === "ArrowUp" ? -1 : 1); return; }
    if (inTab && lower && (k === "Delete" || k === "Backspace") && !e.shiftKey) { e.preventDefault(); setFret(-1); return; }
    // durations
    const d = DURS.find((x) => x.key === k);
    if (d) {
      e.preventDefault();
      dur = { code: d.code, dots: 0, trip: dur.trip };
      if (sel.kind === "rh" && selByNav) setRhDur(curTicks());
      else if (lower && selByNav) setLowerDur(curTicks());
      else if (!lower && selByNav && sel.index >= 0) setNoteDur();
      updateStatus();
      return;
    }
    if (k === "3" && !(sel.string && mode() === "guitar")) { e.preventDefault(); toggleTriplet(); return; }
    if (k === "." || e.code === "NumpadDecimal") {
      e.preventDefault();
      dur.dots = dur.dots ? 0 : 1;
      dur.trip = false;
      if (sel.kind === "rh" && selByNav) setRhDur(curTicks());
      else if (lower && selByNav) setLowerDur(curTicks());
      else if (!lower && selByNav && sel.index >= 0) setNoteDur();
      updateStatus();
      return;
    }
    if (k === "0" || e.code === "Numpad0") { e.preventDefault(); if (lower) setKind("S"); else insertNote(null); return; }
    if (e.code === "KeyZ") { octave = Math.max(1, octave - 1); buildPiano(); updateStatus(); return; }
    if (e.code === "KeyX") { octave = Math.min(7, octave + 1); buildPiano(); updateStatus(); return; }
    if (k === "+" || k === "=" || e.code === "NumpadAdd") { e.preventDefault(); if (!lower) toggleTie(); return; }
    if (k === "," && !lower) { e.preventDefault(); setArticulation("stacc"); return; }
    if ((k === "-" || e.code === "NumpadSubtract") && !lower) { e.preventDefault(); setArticulation("slur"); return; }
    if (k === " ") { e.preventDefault(); togglePlay(); return; }
    if (k === "?") { $("help").showModal(); return; }
    if (k === "Escape") { if (player.playing) togglePlay(); sel = { kind: "melody", index: lastMelodyIndexBefore(currentBar()) }; render(); return; }
    if (k === "Enter") { e.preventDefault(); const b = currentBar(); const ex = song.bars[b].chords.findIndex((c) => c.t === 0); openChordEditor(b, 0, ex >= 0 ? ex : null); return; }

    if (sel.kind === "rh") {
      const own = !!song.bars[sel.bar]?.rhSteps;
      if (k === "ArrowUp" || k === "ArrowDown") { e.preventDefault(); if (own) invertRh(k === "ArrowUp" ? 1 : -1); else revoiceRh(k === "ArrowUp" ? 1 : -1); return; }
      if (e.code === "KeyR") {
        // back to automatic: a bar edited by hand loses its edits; an automatic chord loses its chosen inversion
        if (own) { commit(() => { delete song.bars[sel.bar].rhSteps; }, { quiet: true }); say("Mano derecha automática en este compás."); } else resetRh();
        return;
      }
      if ((k === "Delete" || k === "Backspace") && e.shiftKey) {
        e.preventDefault();
        const b = sel.bar;
        commit(() => { delete song.bars[b].rhSteps; delete song.bars[b].rh; }, { quiet: true });
        sel = { kind: "melody", index: lastMelodyIndexBefore(b), bar: b };
        render();
        say(`Sin acordes de la mano derecha en el compás ${barLabel(b)}.`);
        return;
      }
      if (k === "Delete" || k === "Backspace") { e.preventDefault(); const { bar, step } = sel; editRh(bar, (st) => { if (st[step]) st[step].notes = null; }); say("Silencio en la mano derecha."); return; }
      if (k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); moveRh(k === "ArrowRight" ? 1 : -1); return; }
      return;
    }
    if (lower) {
      const kd = KINDS[mode()].find((x) => x.key.toLowerCase() === k.toLowerCase());
      if (kd && e.shiftKey && mode() === "accordion" && kd.kind !== "S") { e.preventDefault(); togglePlus(kd.kind); return; }
      if (kd) { e.preventDefault(); setKind(kd.kind); return; }
      if (e.code === "KeyR") { resetBar(sel.bar); return; }
      if (k === "ArrowUp" || k === "ArrowDown") { e.preventDefault(); shiftLower(k === "ArrowUp" ? (e.shiftKey ? 12 : 1) : (e.shiftKey ? -12 : -1)); return; }
      if (k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); moveLower(k === "ArrowRight" ? 1 : -1); return; }
      if ((k === "Delete" || k === "Backspace") && e.shiftKey) { e.preventDefault(); clearLowerBar(); return; }
      if (k === "Backspace" && mode() === "accordion") {
        // like the melody: take the step out; what follows moves earlier, a rest fills the end
        e.preventDefault();
        const { bar, step } = sel;
        commit(() => removeLowerStep(song, mode(), bar, step), { quiet: true });
        sel = { kind: "lower", bar, step: Math.max(0, step - 1) };
        render();
        return;
      }
      if (k === "Delete" || k === "Backspace") { e.preventDefault(); setKind("S"); return; }
      return;
    }
    // melody
    if (k === "ArrowLeft") { e.preventDefault(); sel = { kind: "melody", index: Math.max(-1, sel.index - 1) }; selByNav = true; render(); return; }
    if (k === "ArrowRight") { e.preventDefault(); sel = { kind: "melody", index: Math.min(song.melody.length - 1, sel.index + 1) }; selByNav = true; render(); return; }
    if (k === "Home") { sel = { kind: "melody", index: -1 }; selByNav = false; render(); return; }
    if (k === "End") { sel = { kind: "melody", index: song.melody.length - 1 }; selByNav = false; render(); return; }
    if (k === "ArrowUp" || k === "ArrowDown") { e.preventDefault(); const st = ctrl || e.shiftKey ? 12 : 1; transposeNote(k === "ArrowUp" ? st : -st); return; }
    if (k === "Backspace") { e.preventDefault(); deleteNote(true); return; }
    if (k === "Delete") { e.preventDefault(); deleteNote(false); return; }
    if (e.code === "KeyR" && !lower) { resetBar(currentBar()); return; }
  });

  document.addEventListener("keyup", (e) => {
    if (strad) { stradKeyUp(e); return; }
    if (e.code in PIANO) keyUp(e.code);
  });
  window.addEventListener("blur", () => { held.clear(); group = []; stradHeld.clear(); stradGroup = []; }); // a key released elsewhere

  function moveLower(dir, sound = true) {
    let { bar, step } = sel;
    step += dir;
    if (step < 0) { if (bar === 0) return; bar--; step = resolveSteps(song, bar, stepsOf(bar), mode()).length - 1; }
    else if (step >= resolveSteps(song, bar, stepsOf(bar), mode()).length) { if (bar >= song.bars.length - 1) return; bar++; step = 0; }
    sel = { kind: "lower", bar, step, ...(sel.string ? { string: sel.string } : {}) };
    selByNav = true;
    render();
    if (sound) previewStep(resolveSteps(song, bar, stepsOf(bar), mode())[step]);
  }

  /**
   * Triplets: "3" turns triplet mode on or off for the next notes. A note you selected by hand
   * (or the selected accompaniment step) is turned into a triplet value, or back.
   */
  function toggleTriplet() {
    const flip = (t) => {
      if ([96, 48, 24, 12, 6].includes(t)) return (t * 2) / 3; // to a triplet: two thirds
      if (isTriplet(t) && [64, 32, 16, 8, 4].includes(t)) return (t * 3) / 2; // back to normal
      return null;
    };
    if (sel.kind === "lower") {
      const s0 = stepsOf(sel.bar)[sel.step];
      const t = s0 && flip(s0.dur);
      if (t) setLowerDur(t);
      dur.trip = !!(t && isTriplet(t));
    } else if (selByNav && song.melody[sel.index]) {
      const n = song.melody[sel.index];
      const t = flip(n.dur);
      if (!t) { say("Solo valores simples (sin puntillo) pasan a tresillo.", true); return; }
      commit(() => { n.dur = t; }, { quiet: true });
      dur.trip = isTriplet(t);
    } else dur.trip = !dur.trip;
    if (dur.trip) dur.dots = 0;
    say(dur.trip ? "Tresillo: tres notas en el tiempo de dos (vuelve a pulsar 3 para salir)." : "Valores normales.");
    updateStatus();
  }

  /** Delete the cursor's bar (notes, chords, accompaniment, marks); the rest moves left. */
  function removeBar() {
    const b = currentBar();
    if (song.bars.length <= 1) return;
    commit(() => deleteBar(song, b));
    sel = { kind: "melody", index: Math.min(lastMelodyIndexBefore(Math.max(0, b - 1)), song.melody.length - 1) };
    render();
    say(`Compás ${barLabel(b)} borrado.`);
  }

  /** Insert an empty bar before the cursor's bar. */
  /** Add an empty bar at the end; the cursor goes there (the next note goes into it). */
  function addBarAtEnd() {
    let b = 0;
    commit(() => { b = appendBar(song); });
    sel = { kind: "melody", index: song.melody.length - 1, bar: b };
    selByNav = false;
    render();
    const wrap = $("score-wrap");
    wrap.scrollTo({ top: wrap.scrollHeight, behavior: "smooth" });
    say(`Compás ${barLabel(b)} añadido al final.`);
  }

  function addBar() {
    const b = Math.max(currentBar(), song.pickup ? 1 : 0);
    commit(() => insertBar(song, b));
    sel = { kind: "melody", index: lastMelodyIndexBefore(b - 1) };
    render();
    say(`Compás vacío insertado (compás ${barLabel(b)}).`);
  }

  function lastMelodyIndexBefore(b) {
    const end = barStarts(song)[b] + song.barLengths[b];
    const st = noteStarts(song);
    let idx = -1;
    st.forEach((t, i) => { if (t < end) idx = i; });
    return idx;
  }

  // ---------------------------------------------------------------- mouse

  let drag = null;

  $("score").addEventListener("mousedown", (e) => {
    if (!view) return;
    // clicking the score takes the keyboard back from a menu, checkbox or text box
    const f = document.activeElement;
    if (f && f !== chordEdit && f !== document.body && typing({ target: f })) f.blur();
    const box = view.svg.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    const hit = (type) => view.regions.find((r) => r.type === type && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    const chord = hit("chord");
    if (chord) { e.preventDefault(); openChordEditor(chord.bar, song.bars[chord.bar].chords[chord.index].t, chord.index, chord.x + 6, chord.y + 4); return; }
    const rhHit = hit("rh");
    if (rhHit) {
      e.preventDefault();
      sel = { kind: "rh", bar: rhHit.bar, step: rhHit.step };
      selByNav = true;
      const x = rhChords(song)[rhHit.bar][rhHit.step];
      x?.notes?.forEach((m) => player.preview(m, "chord"));
      render();
      say("Mano derecha: teclas juntas = ese acorde · ↑ ↓ inversión · 4, 8… duración · Supr silencio · Mayús+Supr quita la mano derecha del compás · R automático · Esc melodía.");
      return;
    }
    const mel = hit("melody");
    if (mel && !mel.filler) {
      e.preventDefault();
      sel = { kind: "melody", index: mel.index };
      selByNav = true;
      const n = song.melody[mel.index];
      if (n?.midi !== null && n) player.preview(n.midi);
      render();
      return;
    }
    const stringAt = (r) => Math.min(6, Math.max(1, Math.round((y - r.line1) / r.gap) + 1));
    const tm = hit("tabmel");
    if (tm) {
      e.preventDefault();
      const pos = songMelodyTab(song)[tm.index];
      sel = { kind: "melody", index: tm.index, string: pos ? pos.string : stringAt(tm) };
      selByNav = true;
      if (pos) player.preview(pos.midi, "guitar");
      render();
      say("Tablatura: números = traste · ↑↓ cambia de cuerda · Mayús+número = duración · Esc sale.");
      return;
    }
    const low = hit("lower");
    if (low) {
      e.preventDefault();
      sel = { kind: "lower", bar: low.bar, step: low.step, ...(low.line1 !== undefined ? { string: stringAt(low) } : {}) };
      selByNav = true;
      render();
      const r = resolveSteps(song, low.bar, stepsOf(low.bar), mode())[low.step];
      previewStep(r);
      if (mode() === "accordion" && r && ["B", "A", "T"].includes(r.kind)) drag = { y: e.clientY, midi: r.midi, bar: low.bar, step: low.step, moved: 0, pushed: false };
      return;
    }
    const zone = hit("chordzone");
    if (zone) {
      e.preventDefault();
      const len = song.barLengths[zone.bar];
      const bt = beatTicks(song.time);
      let best = 0;
      for (let t = 0; t < len; t += bt) if (Math.abs(zone.xAt(t) - x) < Math.abs(zone.xAt(best) - x)) best = t;
      const ex = song.bars[zone.bar].chords.findIndex((c) => c.t === best);
      openChordEditor(zone.bar, best, ex >= 0 ? ex : null);
      return;
    }
    const bar = hit("bar") || hit("melody");
    if (bar) {
      sel = { kind: "melody", index: lastMelodyIndexBefore(bar.bar), bar: bar.bar };
      selByNav = false;
      render();
    }
  });

  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const steps = Math.round((drag.y - e.clientY) / 5); // one staff step = half a line space = 5 px
    if (steps === drag.moved) return;
    const midi = diatonicShift(drag.midi, steps);
    if (!drag.pushed) { history.push(song); drag.pushed = true; }
    const s = stepsOf(drag.bar).map((x) => ({ ...x }));
    s[drag.step].midi = Math.max(28, Math.min(64, steps === 0 ? drag.midi : midi));
    song.bars[drag.bar][lowerKey()] = s;
    drag.moved = steps;
    render();
    player.preview(s[drag.step].midi, "bass");
  });

  window.addEventListener("mouseup", () => {
    if (drag?.pushed) { save(); updateSelPanel(); }
    drag = null;
  });

  // ---------------------------------------------------------------- controls

  function undo() {
    const s = history.undo(song);
    if (s) { song = s; clampSel(); save(); render(); syncControls(); }
  }
  function redo() {
    const s = history.redo(song);
    if (s) { song = s; clampSel(); save(); render(); syncControls(); }
  }
  function clampSel() {
    if (sel.kind === "melody") sel.index = Math.min(sel.index, song.melody.length - 1);
    if (sel.kind === "lower" && sel.bar >= song.bars.length) sel = { kind: "melody", index: song.melody.length - 1 };
  }

  function togglePlay() {
    if (player.playing) { player.stop(); $("btn-play").textContent = "▶ Tocar"; hidePlayhead(); return; }
    const cb = currentBar();
    // from the first full bar means from the very start (the pickup included)
    const from = cb === (song.pickup ? 1 : 0) ? 0 : cb;
    // the bars in the order they are played (repeats unfolded), with the tick where each starts
    const all = R.model.playOrder(song);
    const order = all.slice(Math.max(0, all.indexOf(from)));
    const at = [];
    let t = 0;
    for (const b of order) { at.push(t); t += song.barLengths[b]; }
    player.onTick = null;
    player.onTime = (now) => {
      let k = at.length - 1;
      while (k > 0 && at[k] > now) k--;
      showPlayhead(order[k], now - at[k]);
    };
    player.play(song, from, () => { $("btn-play").textContent = "▶ Tocar"; hidePlayhead(); });
    $("btn-play").textContent = "■ Parar";
  }

  // the playhead: a line that moves through every bar as the music plays, and keeps itself in view
  const playhead = document.createElement("div");
  playhead.className = "playhead";
  playhead.style.cssText = "position:absolute;pointer-events:none;width:3px;border-radius:2px;background:rgba(29,123,216,.75);box-shadow:0 0 0 3px rgba(29,123,216,.15);display:none;z-index:3";
  $("score-wrap").appendChild(playhead);
  let lastPlayBar = null;
  function showPlayhead(bar, tin) {
    if (!view) return;
    const span = view.regions.find((g) => g.type === "barspan" && g.bar === bar);
    const zone = view.regions.find((g) => g.type === "chordzone" && g.bar === bar);
    if (!span) return;
    const x = zone ? zone.xAt(Math.max(0, Math.min(tin, song.barLengths[bar]))) : span.x + (tin / song.barLengths[bar]) * span.w;
    const svgBox = view.svg.getBoundingClientRect();
    const wrap = $("score-wrap");
    const wrapBox = wrap.getBoundingClientRect();
    const top = svgBox.top - wrapBox.top + wrap.scrollTop + span.y;
    Object.assign(playhead.style, {
      display: "block",
      left: `${svgBox.left - wrapBox.left + wrap.scrollLeft + x}px`,
      top: `${top}px`,
      height: `${span.h}px`,
    });
    // follow the music down the page: when a new line starts, scroll it into view
    if (bar !== lastPlayBar) {
      lastPlayBar = bar;
      const viewTop = wrap.scrollTop;
      const viewBottom = viewTop + wrap.clientHeight;
      if (top < viewTop + 10 || top + span.h > viewBottom - 10) wrap.scrollTo({ top: Math.max(0, top - 60), behavior: "smooth" });
    }
  }
  function hidePlayhead() { playhead.style.display = "none"; lastPlayBar = null; }

  function bind() {
    for (let f = -7; f <= 7; f++) {
      const major = KEY_NAMES[f];
      const minor = pcName(((f * 7) % 12 + 12 + 9) % 12, f, false);
      $("key").add(new Option(`${major} / ${minor}m${f ? ` (${Math.abs(f)}${f > 0 ? "♯" : "♭"})` : ""}`, String(f)));
    }
    DURS.forEach((d) => {
      const b = document.createElement("button");
      b.dataset.code = d.code;
      b.title = `${d.name} (${d.key})`;
      b.innerHTML = `<b>${d.glyph}</b><small>${d.key}</small>`;
      b.onclick = () => {
        dur = { code: d.code, dots: 0, trip: dur.trip };
        if (sel.kind === "lower") setLowerDur(curTicks());
        else if (selByNav && sel.index >= 0) setNoteDur();
        updateStatus();
      };
      $("durs").appendChild(b);
    });
    $("btn-dot").onclick = () => { dur.dots = dur.dots ? 0 : 1; dur.trip = false; if (selByNav && sel.kind === "melody" && sel.index >= 0) setNoteDur(); updateStatus(); };
    $("btn-trip").onclick = toggleTriplet;
    // the option only says what "Aplicar" will do; nothing changes on the page until then
    $("rh-on").onchange = () => {
      commit(() => { song.rh = $("rh-on").checked ? "on" : "off"; }, { quiet: true });
      say(song.rh === "on"
        ? "Al aplicar los acordes se añadirán acordes en la mano derecha (desde el compás del cursor)."
        : "Al aplicar los acordes se quitarán los de la mano derecha en esos compases.");
    };
    $("rh-inv").onchange = () => commit(() => { song.rhInversion = parseInt($("rh-inv").value, 10); });
    $("rh-reg").onchange = () => commit(() => { song.rhRegister = $("rh-reg").value; });
    $("btn-stacc").onclick = () => setArticulation("stacc");
    $("btn-slur").onclick = () => setArticulation("slur");
    document.querySelectorAll("#fingers button").forEach((b) => (b.onclick = () => setArticulation("finger", Number(b.dataset.f))));
    $("btn-del-bar").onclick = removeBar;
    $("btn-ins-bar").onclick = addBar;
    $("btn-add-bar").onclick = addBarAtEnd;
    $("btn-rest").onclick = () => insertNote(null);
    $("btn-tie").onclick = () => toggleTie();
    $("oct-down").onclick = () => { octave = Math.max(1, octave - 1); buildPiano(); updateStatus(); };
    $("oct-up").onclick = () => { octave = Math.min(7, octave + 1); buildPiano(); updateStatus(); };
    document.querySelectorAll("#bar-marks button").forEach((btn) => (btn.onclick = () => toggleMark(btn.dataset.mark)));
    $("btn-clear-bar").onclick = () => sel.kind === "lower" && clearLowerBar();
  $("btn-reset-bar").onclick = () => sel.kind === "lower" && resetBar(sel.bar);

    $("title").oninput = () => { song.title = $("title").value; save(); render(); };
    $("composer").oninput = () => { song.composer = $("composer").value; save(); render(); };
    $("tempo").onchange = () => commit(() => { song.tempo = Math.max(30, Math.min(300, parseInt($("tempo").value, 10) || 100)); });
    $("time").onchange = () => {
      const t = $("time").value.split("/").map(Number);
      const edited = song.bars.some((b) => b.bass || b.guitar);
      if (edited && !confirm("Cambiar el compás borra los cambios hechos a mano en el acompañamiento. ¿Seguir?")) { syncControls(); return; }
      commit(() => {
        const oldBeat = beatTicks(song.time);
        song.time = t;
        song.bars.forEach((b) => { b.bass = null; b.guitar = null; });
        if (song.pickup >= barTicks(t)) song.pickup = 0;
        // chords keep their beat number (beat 2 stays beat 2); those past the new bar end are dropped
        const newBeat = beatTicks(t);
        song.bars.forEach((b) => {
          b.chords = b.chords.map((c) => ({ ...c, t: Math.round(c.t / oldBeat) * newBeat })).filter((c) => c.t < barTicks(t));
        });
      });
    };
    $("key").onchange = () => commit(() => { song.key = parseInt($("key").value, 10); });
    $("pickup").onchange = () => commit(() => {
      const before = song.pickup;
      song.pickup = parseInt($("pickup").value, 10);
      // the pickup is a bar of its own: add or remove it at the front so the chords stay on their bars
      if (!before && song.pickup) song.bars.unshift({ chords: [], bass: null, guitar: null });
      if (before && !song.pickup) song.bars.shift();
    });
    $("latin").onchange = () => commit(() => { song.latin = $("latin").value === "1"; });
    $("tab").onchange = () => commit(() => { song.tab = $("tab").value; });
  $("bass-notation").onchange = () => commit(() => { song.bassNotation = $("bass-notation").value; });
    $("diagrams").onchange = () => commit(() => { song.diagrams = $("diagrams").checked; });
    document.querySelectorAll("#mode button").forEach((b) => (b.onclick = () => {
      if (b.dataset.mode === "guitar" && strad) setStradella(false);
      commit(() => { song.mode = b.dataset.mode; });
      if (sel.kind === "lower") sel = { kind: "melody", index: song.melody.length - 1 };
      render();
      checkPatternTime(patternAt(song, currentBar(), mode()));
    }));
    $("pattern").onchange = () => choosePattern($("pattern").value, null);
    $("pat-here").onchange = () => {
      const b = currentBar();
      choosePattern($("pat-here").value, b);
    };
    $("btn-prog").onclick = applyProgressionText;
    // lyrics redraw as you type; one undo point per editing session of the field
    $("lyrics").addEventListener("focus", () => history.push(song));
    $("lyrics").addEventListener("input", () => { song.lyrics = $("lyrics").value; save(); render(); lyricsCount(); });
    $("lyrics").addEventListener("focus", lyricsCount);
    $("lyrics").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); $("lyrics").blur(); } });
    $("progression").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyProgressionText(); $("progression").blur(); } });

    $("pat-text").addEventListener("input", () => {
      try { parsePattern($("pat-text").value, mode()); $("pat-err").textContent = ""; } catch (err) { $("pat-err").textContent = err.message; }
    });
    $("btn-pat-try").onclick = () => savePattern(false);
    $("btn-pat-save").onclick = () => savePattern(true);

    $("btn-new").onclick = () => {
      if (!confirm("¿Empezar una canción nueva? (la actual se pierde si no la guardaste)")) return;
      history.push(song);
      song = newSong();
      sel = { kind: "melody", index: -1 };
      save(); render(); syncControls();
    };
    $("btn-open").onclick = () => $("file-input").click();
    $("file-input").onchange = openFile;
    $("btn-save").onclick = saveFile;
    $("btn-export").onclick = (e) => { e.stopPropagation(); $("export-menu").hidden = !$("export-menu").hidden; };
    document.addEventListener("click", () => ($("export-menu").hidden = true));
    document.querySelectorAll("[data-export]").forEach((b) => (b.onclick = () => exportAs(b.dataset.export)));
    $("btn-undo").onclick = undo;
    $("btn-redo").onclick = redo;
    $("btn-play").onclick = togglePlay;
    $("btn-help").onclick = () => $("help").showModal();
    $("btn-midi").onclick = connectMidi;
    $("btn-strad").onclick = () => setStradella(!strad);
    // buttons should not keep the keyboard focus, or Space would press them again
    document.querySelectorAll("button").forEach((b) => b.addEventListener("mouseup", () => b.blur()));
    window.addEventListener("resize", () => { clearTimeout(window._rz); window._rz = setTimeout(render, 120); });
  }

  /** Say how many syllables there are for how many sung notes, so a missing hyphen shows at once. */
  function lyricsCount() {
    const syl = syllables(song.lyrics).length;
    const sung = song.melody.filter((n, i) => n.midi !== null && !(i > 0 && song.melody[i - 1].tie && song.melody[i - 1].midi === n.midi)).length;
    if (!syl) return;
    if (syl === sung) say(`${syl} sílabas para ${sung} notas.`);
    else if (syl > sung) say(`${syl} sílabas para ${sung} notas: sobran ${syl - sung} (quedan sin nota).`, true);
    else say(`${syl} sílabas para ${sung} notas: faltan ${sung - syl}.`);
  }

  function applyProgressionText() {
    const txt = $("progression").value;
    let errors = [];
    const b = progressionStart();
    commit(() => { errors = applyProgression(song, txt, b); });
    if (errors.length) say(`No entiendo: ${errors.join(", ")}`, true);
    else {
      $("progression").value = formatProgression(song, b); // show what the song has now, from the cursor on
      let msg = `Acordes aplicados desde el compás ${barLabel(b)}: el acompañamiento se rellenó solo`;
      if (song.rh === "on" && song.mode !== "guitar") {
        // say where the right hand stays silent because the bass there was written by hand
        const n = R.model.parseProgression(txt, song, b).bars.length;
        const skipped = [];
        for (let i = b; i < b + n && i < song.bars.length; i++) if (song.bars[i].bass) skipped.push(barLabel(i));
        msg += ", con acordes en la mano derecha";
        if (skipped.length) msg += ` (salvo en ${skipped.length > 1 ? "los compases" : "el compás"} ${skipped.join(", ")}: el bajo está escrito a mano; R en el bajo lo devuelve al patrón)`;
      }
      say(msg + ".");
    }
  }

  function choosePattern(id, bar) {
    const m = mode();
    let p = findPattern(song, id, m);
    // a pattern from the library is copied into the song, so the file carries it
    const lib = library().find((x) => x.id === id && x.mode === m);
    commit(() => {
      if (lib && !(song.customPatterns || []).some((x) => x.id === id && x.mode === m)) song.customPatterns = [...(song.customPatterns || []), lib];
      if (bar === null || bar === undefined) song[patKey()] = id;
      else if (id) song.bars[bar][patKey()] = id;
      else delete song.bars[bar][patKey()];
    });
    if (id) { p = findPattern(song, id, m); checkPatternTime(p); }
  }

  function checkPatternTime(p) {
    if (!p?.time) return;
    if (p.time.join("/") === song.time.join("/")) return;
    const empty = !song.melody.length && !song.bars.some((b) => b.bass || b.guitar);
    if (empty) {
      commit(() => { song.time = p.time.slice(); });
      say(`El patrón ${p.name} es en ${p.time.join("/")}: la canción pasa a ${p.time.join("/")}.`);
    } else say(`Ojo: ${p.name} está escrito en ${p.time.join("/")} y la canción en ${song.time.join("/")}; se repite o se corta para llenar el compás.`, true);
  }

  /** Replace the pattern in force at bar b: that of its section if it is in one, else the song's. */
  function setPatternInForce(b, id) {
    for (let i = b; i >= 0; i--) {
      if (song.bars[i][patKey()]) { song.bars[i][patKey()] = id; return; }
    }
    song[patKey()] = id;
  }

  function slug(s) {
    return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "patron";
  }

  function savePattern(asNew) {
    const text = $("pat-text").value.trim();
    try { parsePattern(text, mode()); } catch (err) { $("pat-err").textContent = err.message; return; }
    const m = mode();
    const b = currentBar();
    if (!asNew) {
      // try it: a temporary pattern on the song, replaced each time
      const id = "prueba";
      commit(() => {
        song.customPatterns = (song.customPatterns || []).filter((p) => !(p.id === id && p.mode === m));
        song.customPatterns.push({ id, name: "Prueba", mode: m, time: song.time.slice(), text });
        setPatternInForce(b, id);
      });
      say("Patrón de prueba aplicado. Si te gusta, ponle nombre y «Guardar como nuevo».");
      return;
    }
    const name = $("pat-name").value.trim();
    if (!name) { $("pat-err").textContent = "Ponle un nombre al patrón."; $("pat-name").focus(); return; }
    const id = slug(name);
    const pat = { id, name, mode: m, time: song.time.slice(), text };
    saveLibrary([...library().filter((p) => !(p.id === id && p.mode === m)), pat]);
    commit(() => {
      song.customPatterns = [...(song.customPatterns || []).filter((p) => !(p.id === id && p.mode === m) && p.id !== "prueba"), pat];
      setPatternInForce(b, id);
      song.bars.forEach((x) => { if (x[patKey()] === "prueba") x[patKey()] = id; });
      if (song[patKey()] === "prueba") song[patKey()] = id;
    });
    $("pat-name").value = "";
    $("pat-err").textContent = "";
    say(`Patrón «${name}» guardado: queda en tu lista para otras canciones.`);
  }

  // ---------------------------------------------------------------- files

  function download(name, text, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function baseName() { return slug(song.title || "cancion"); }

  function saveFile() {
    download(`${baseName()}.rasgueo.json`, serialize(song), "application/json");
    say("Canción guardada (archivo .rasgueo.json en Descargas).");
  }

  function exportAs(kind) {
    $("export-menu").hidden = true;
    if (kind === "musicxml") { download(`${baseName()}.musicxml`, toMusicXml(song), "application/vnd.recordare.musicxml+xml"); say("MusicXML exportado: ábrelo en MuseScore, Finale, Sibelius o Dorico."); }
    if (kind === "lilypond") { download(`${baseName()}.ly`, toLilyPond(song), "text/x-lilypond"); say("LilyPond exportado: «lilypond archivo.ly» crea un PDF."); }
    if (kind === "pdf") printPdf();
  }

  function printPdf() {
    // redraw at page width, without selection marks, then use the browser's "Save as PDF"
    const keep = sel;
    sel = {};
    const el = $("score");
    view = renderSong(el, song, { width: 720, sel });
    const done = () => { sel = keep; render(); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    setTimeout(() => window.print(), 50);
    say("En el diálogo de impresión elige «Guardar como PDF».");
  }

  async function openFile() {
    const f = $("file-input").files[0];
    $("file-input").value = "";
    if (!f) return;
    try {
      let s;
      const name = f.name.toLowerCase();
      const text = name.endsWith(".mxl") ? "" : await f.text();
      if (name.endsWith(".mxl")) s = fromMusicXml(await mxlToXml(await f.arrayBuffer()));
      else if (name.endsWith(".ly")) s = fromLilyPond(text);
      else if (name.endsWith(".musicxml") || name.endsWith(".xml") || text.trimStart().startsWith("<")) s = fromMusicXml(text);
      else s = deserialize(text);
      history.push(song);
      song = s;
      sel = { kind: "melody", index: -1 }; // at the start: the chord field shows the whole progression
      save(); render(); syncControls();
      say(`Abierto: ${f.name} (${song.melody.length} notas, ${song.bars.filter((b) => b.chords.length).length} compases con acordes).`);
    } catch (err) {
      say(`No pude abrir ${f.name}: ${err.message}`, true);
    }
  }

  // ---------------------------------------------------------------- start

  bind();
  syncControls();
  render();
  say("Escribe la melodía con el teclado (A S D F G H J K = Do Re Mi…), los acordes arriba, y el acompañamiento sale solo. «?» muestra la ayuda.");
  window.rasgueo = { get song() { return song; }, render, get view() { return view; }, get sel() { return sel; } }; // for tests and the console
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
