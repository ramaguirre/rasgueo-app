// Draws the score with VexFlow (window.Vex, loaded by index.html) and records where every
// note, chord symbol and bar is, so clicks can be mapped back to the song.

(function (R) {
  "use strict";

  const { spell, KEY_NAMES, melodyTab, parseChord, guitarShape, writtenChord, songMelodyTab, isTriplet, tripletNominal, markTuplets } = R.theory;
  const { melodyBars, display, noteLyrics, rhChords } = R.model;
  const { barSteps, resolveSteps, stepButtons } = R.patterns;

  const SEL = "#d62828";
  const PLAY = "#1d7bd8";
  const EDITED = "#9a5b00";

  const VFKEY = (s) => `${s.letter.toLowerCase()}${s.alter > 0 ? "#".repeat(s.alter) : "b".repeat(-s.alter)}/${s.octave}`;
  const ACC = { "-2": "bb", "-1": "b", 0: "n", 1: "#", 2: "##" };

  /** Accidental state for one bar of one staff: shows a sign only when it differs from the key or an earlier note. */
  function accidentals(fifths) {
    const keyAlt = {};
    const base = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
    const sharps = ["F", "C", "G", "D", "A", "E", "B"];
    const flats = ["B", "E", "A", "D", "G", "C", "F"];
    if (fifths > 0) sharps.slice(0, fifths).forEach((l) => (base[l] = 1));
    if (fifths < 0) flats.slice(0, -fifths).forEach((l) => (base[l] = -1));
    return (s) => {
      const k = s.letter + s.octave;
      const cur = k in keyAlt ? keyAlt[k] : base[s.letter];
      keyAlt[k] = s.alter;
      return cur === s.alter ? null : ACC[s.alter];
    };
  }

  /**
   * Render the song into `el` (an empty div). Returns {regions, caret} for hit testing.
   * opts: {width, sel: {kind:'melody', index} | {kind:'bass', bar, step}, playing: {bar, t} | null}
   */
  function renderSong(el, song, opts = {}) {
    const VF = window.Vex.Flow;
    el.innerHTML = "";
    const width = Math.max(360, opts.width || el.clientWidth || 1000);
    const guitar = song.mode === "guitar";
    const mel = melodyBars(song);
    // right-hand chords (accordion): a second voice on the treble staff, stems down
    const rhOn = !guitar && R.model.hasRh(song);
    const rh = rhOn ? rhChords(song) : null;
    const lower = song.barLengths.map((_, b) => {
      const steps = resolveSteps(song, b, barSteps(song, b, guitar ? "guitar" : "accordion"), guitar ? "guitar" : "accordion");
      return steps;
    });
    const showTab = guitar && song.tab !== "none";

    // ---- line breaking: estimate a minimum width per bar
    const minW = song.barLengths.map((_, b) => 36 + 26 * Math.max(mel[b].length, lower[b].length));
    const lines = [];
    let cur = [];
    let used = 0;
    const headW = (first) => 70 + 9 * Math.abs(song.key) + (first ? 30 : 0);
    song.barLengths.forEach((_, b) => {
      const extra = cur.length === 0 ? headW(lines.length === 0) : 0;
      if (cur.length && used + minW[b] + extra > width - 20) { lines.push(cur); cur = []; used = 0; }
      cur.push(b);
      used += minW[b] + (cur.length === 1 ? headW(lines.length === 0) : 0);
    });
    if (cur.length) lines.push(cur);

    const diagrams = guitar && song.diagrams !== false;
    const off = diagrams ? 64 : 0; // room for chord diagrams above the chord names
    const lyr = noteLyrics(song);
    const hasLyrics = lyr.some(Boolean);
    const lyrOff = hasLyrics ? 36 : 0; // room for a line of lyrics under the melody
    const sysH = (guitar ? (showTab ? 260 : 150) : 250) + off + lyrOff;
    let lastDiagram = null;
    const height = lines.length * sysH + 40;
    const renderer = new VF.Renderer(el, VF.Renderer.Backends.SVG);
    renderer.resize(width, height);
    const ctx = renderer.getContext();
    ctx.setFont("Arial", 10);

    const regions = [];
    let caret = null;
    const sel = opts.sel || {};
    const fifths = song.key;
    const keyName = KEY_NAMES[fifths];
    let pendingTie = null; // melody note waiting for its tied continuation
    let slur = null; // an open legato slur: {note (VexFlow), line}
    let lastSung = null; // the last sounding melody note drawn, and its line (to close slurs at a line end)
    const tabPos = song.mode === "guitar" && song.tab === "melody" ? songMelodyTab(song) : [];

    // title
    const svg = el.querySelector("svg");
    text(svg, width / 2, 22, song.title, { size: 18, anchor: "middle", weight: "bold" });
    if (song.composer) text(svg, width - 12, 22, song.composer, { size: 12, anchor: "end" });

    lines.forEach((bars, li) => {
      const sung = []; // syllables of this line, for the hyphens between them
      const y = 36 + li * sysH;
      const first = li === 0;
      const totalMin = bars.reduce((a, b) => a + minW[b], 0) + headW(first);
      const last = li === lines.length - 1;
      const stretch = last && totalMin < width * 0.7 ? 1 : (width - 20) / totalMin;
      let x = 10;
      const staves = [];
      bars.forEach((b, k) => {
        const w = (minW[b] + (k === 0 ? headW(first) : 0)) * stretch;
        const top = new VF.Stave(x, y + 20 + off, w);
        const by = y + 130 + off + lyrOff;
        const bot = guitar ? (showTab ? new VF.TabStave(x, by, w) : null) : new VF.Stave(x, by, w);
        if (k === 0) {
          top.addClef("treble").addKeySignature(keyName);
          if (bot && !guitar) bot.addClef("bass").addKeySignature(keyName);
          if (bot && guitar) bot.addClef("tab");
          if (first) {
            const ts = `${song.time[0]}/${song.time[1]}`;
            top.addTimeSignature(ts);
            if (bot && !guitar) bot.addTimeSignature(ts);
          }
        }
        if (b === song.barLengths.length - 1) { top.setEndBarType(VF.Barline.type.END); bot?.setEndBarType(VF.Barline.type.END); }
        // repeats and 1st / 2nd endings
        const bar = song.bars[b];
        const BT = VF.Barline.type;
        if (bar.repeatStart) { top.setBegBarType(BT.REPEAT_BEGIN); bot?.setBegBarType(BT.REPEAT_BEGIN); }
        if (bar.repeatEnd) { top.setEndBarType(BT.REPEAT_END); bot?.setEndBarType(BT.REPEAT_END); }
        if (bar.ending) {
          const VT = VF.VoltaType;
          const prevSame = k > 0 && song.bars[b - 1]?.ending === bar.ending;
          const nextSame = k < bars.length - 1 && song.bars[b + 1]?.ending === bar.ending;
          const type = !prevSame && !nextSame ? VT.BEGIN_END : !prevSame ? VT.BEGIN : !nextSame ? VT.END : VT.MID;
          top.setVoltaType(type, `${bar.ending}.`, diagrams ? -56 : 0); // above the chord names (and diagrams)
        }
        top.setContext(ctx).draw();
        bot?.setContext(ctx).draw();
        if (k === 0) {
          text(svg, x, y + 26, String(song.pickup ? b : b + 1), { size: 10, fill: "#888" });
          if (bot) {
            new VF.StaveConnector(top, bot).setType(VF.StaveConnector.type.SINGLE_LEFT).setContext(ctx).draw();
            if (!guitar) new VF.StaveConnector(top, bot).setType(VF.StaveConnector.type.BRACE).setContext(ctx).draw();
          }
        }
        staves.push({ b, top, bot, x, w });
        x += w;
      });

      for (const { b, top, bot, x: bx, w } of staves) {
        // ---- melody voice
        const accT = accidentals(fifths);
        const mNotes = mel[b].map((p) => {
          let n;
          if (p.rest && p.filler && rhOn) {
            n = new VF.GhostNote({ duration: p.vf, dots: p.dots }); // empty melody under right-hand chords: no rests
          } else if (p.rest) {
            n = new VF.StaveNote({ keys: ["b/4"], duration: p.vf + "r", dots: p.dots });
          } else {
            const s = spell(p.midi, fifths);
            n = new VF.StaveNote({ keys: [VFKEY(s)], duration: p.vf, dots: p.dots, ...(rhOn ? { stem_direction: 1 } : { auto_stem: true }) });
            const a = accT(s);
            if (a) n.addModifier(new VF.Accidental(a), 0);
            // articulations live on the note, drawn on its first piece only
            const note = song.melody[p.index];
            if (p.first && note?.stacc) {
              const up = n.getStemDirection() === 1;
              n.addModifier(new VF.Articulation("a.").setPosition(up ? VF.Modifier.Position.BELOW : VF.Modifier.Position.ABOVE), 0);
            }
            if (p.first && note?.finger) n.addModifier(new VF.Annotation(String(note.finger)).setFont("Arial", 10, "italic").setVerticalJustification(VF.Annotation.VerticalJustify.TOP), 0);
          }
          if (p.dots) VF.Dot.buildAndAttach([n], { all: true });
          const isSel = sel.kind === "melody" && p.index !== null && p.index === sel.index;
          const isPlay = opts.playing && opts.playing.kind === "melody" && opts.playing.index === p.index && p.index !== null;
          if (isSel || isPlay) n.setStyle({ fillStyle: isSel ? SEL : PLAY, strokeStyle: isSel ? SEL : PLAY });
          if (p.filler) n.setStyle({ fillStyle: "#bbb", strokeStyle: "#bbb" });
          return n;
        });
        const voiceM = new VF.Voice({ num_beats: song.barLengths[b] / 3, beat_value: 32 }).setMode(VF.Voice.Mode.SOFT);
        // "3" brackets: made before the notes join the voice, so their time is scaled (three in two)
        const tuplets = [];
        const bracket = (notes, pieces) => {
          markTuplets(pieces).forEach((g) => {
            const ns = g.map((i) => notes[i]).filter(Boolean);
            if (ns.length) tuplets.push(new VF.Tuplet(ns, { num_notes: 3, notes_occupied: 2, bracketed: true }));
          });
        };
        bracket(mNotes, mel[b]);
        voiceM.addTickables(mNotes);

        // ---- lower voice (accordion left hand or guitar tab)
        const steps = lower[b];
        let lNotes = [];
        if (!guitar) {
          const accB = accidentals(fifths);
          lNotes = steps.map((s) => {
            const d = durOf(s.dur);
            let n;
            if (s.kind === "S") n = new VF.StaveNote({ keys: ["d/3"], duration: d.vf + "r", dots: d.dots, clef: "bass" });
            else {
              // every button pressed on this step (usually one; two for bass + chord or chord pairs), on one stem
              const btns = stepButtons(s);
              const midis = [...new Set(btns.flatMap((x) => (x.kind === "C" ? writtenChord(x.chord, song.bassNotation) : [x.midi])))].sort((p, q) => p - q);
              const sp = midis.map((m) => spell(m, fifths));
              const chords = btns.filter((x) => x.kind === "C");
              n = new VF.StaveNote({ keys: sp.map(VFKEY), duration: d.vf, dots: d.dots, clef: "bass", stem_direction: chords.length ? -1 : 1 });
              sp.forEach((x, i) => { const a = accB(x); if (a) n.addModifier(new VF.Accidental(a), i); });
              if (chords.length) n.addModifier(new VF.Annotation(chords.map((c) => c.chord.type).join("+")).setFont("Arial", 10, "bold").setVerticalJustification(VF.Annotation.VerticalJustify.TOP), 0);
              if (btns.some((x) => x.kind === "T")) n.addModifier(new VF.Annotation("—").setFont("Arial", 14, "bold").setVerticalJustification(VF.Annotation.VerticalJustify.BOTTOM), 0);
              if (s.finger) n.addModifier(new VF.Annotation(String(s.finger)).setFont("Arial", 10, "italic").setVerticalJustification(VF.Annotation.VerticalJustify.TOP), 0);
            }
            if (d.dots) VF.Dot.buildAndAttach([n], { all: true });
            styleLower(n, b, s);
            return n;
          });
        } else if (showTab) {
          lNotes = song.tab === "melody"
            ? mel[b].map((p) => {
              if (p.rest) return new VF.GhostNote({ duration: p.vf, dots: p.dots });
              const pos = tabPos[p.index];
              const n = new VF.TabNote({ positions: [{ str: pos.string, fret: pos.fret }], duration: p.vf, dots: p.dots }, true);
              n.rasgueoDots = p.dots;
              return n;
            })
            : steps.map((s) => {
              const d = durOf(s.dur);
              if (s.kind === "S") return new VF.GhostNote({ duration: d.vf, dots: d.dots });
              const positions = s.strings.map((n) => ({ str: n.string, fret: n.muted ? "X" : n.fret }));
              const n = new VF.TabNote({ positions, duration: d.vf, dots: d.dots }, true);
              n.rasgueoDots = d.dots;
              const mark = { v: "↓", "^": "↑", X: "✕" }[s.kind];
              if (mark) n.addModifier(new VF.Annotation(mark).setFont("Arial", 13, "bold").setVerticalJustification(VF.Annotation.VerticalJustify.TOP), 0);
              styleLower(n, b, s);
              return n;
            });
        }
        const voices = [voiceM];
        // the right-hand chord voice
        let voiceR = null;
        let rNotes = [];
        if (rhOn) {
          const accR = accidentals(fifths);
          rNotes = rh[b].map((x, i) => {
            const d = durOf(x.dur);
            if (!x.notes && x.own) {
              // in a right hand edited by hand the rests show (and can be clicked to fill them)
              const r = new VF.StaveNote({ keys: ["a/3"], duration: d.vf + "r", dots: d.dots, stem_direction: -1 }); // low: under the melody
              if (sel.kind === "rh" && sel.bar === b && sel.step === i) r.setStyle({ fillStyle: SEL, strokeStyle: SEL });
              return r;
            }
            if (!x.notes) return new VF.GhostNote({ duration: d.vf, dots: d.dots });
            const sp = x.notes.map((m) => spell(m, fifths));
            const n = new VF.StaveNote({ keys: sp.map(VFKEY), duration: d.vf, dots: d.dots, stem_direction: -1 });
            sp.forEach((q, k) => { const a = accR(q); if (a) n.addModifier(new VF.Accidental(a), k); });
            if (d.dots) VF.Dot.buildAndAttach([n], { all: true });
            if (sel.kind === "rh" && sel.bar === b && sel.step === i) n.setStyle({ fillStyle: SEL, strokeStyle: SEL });
            return n;
          });
          voiceR = new VF.Voice({ num_beats: song.barLengths[b] / 3, beat_value: 32 }).setMode(VF.Voice.Mode.SOFT);
          bracket(rNotes, rh[b].map((x) => ({ ticks: x.dur })));
          voiceR.addTickables(rNotes);
          voices.push(voiceR);
        }
        let voiceL = null;
        if (lNotes.length) {
          voiceL = new VF.Voice({ num_beats: song.barLengths[b] / 3, beat_value: 32 }).setMode(VF.Voice.Mode.SOFT);
          const lowPieces = song.tab === "melody" && guitar ? mel[b] : steps.map((st) => ({ ticks: st.dur }));
          bracket(lNotes, lowPieces);
          voiceL.addTickables(lNotes);
          voices.push(voiceL);
        }
        // beams for eighths and shorter, grouped by beat. They must exist BEFORE the notes are drawn:
        // a note that is not yet beamed draws its own flag, and the picture then has flags and beams.
        let beams = [];
        try {
          const groups = VF.Beam.getDefaultBeamGroups(`${song.time[0]}/${song.time[1]}`);
          const keep = { groups, beam_rests: false, maintain_stem_directions: rhOn };
          beams = VF.Beam.generateBeams(mNotes.filter((n) => n instanceof VF.StaveNote), keep);
          if (rhOn) beams = beams.concat(VF.Beam.generateBeams(rNotes.filter((n) => n instanceof VF.StaveNote), { ...keep, maintain_stem_directions: true }));
        } catch { beams = []; /* beaming is cosmetic */ }
        const startX = Math.max(top.getNoteStartX(), bot ? bot.getNoteStartX() : 0);
        top.setNoteStartX(startX);
        bot?.setNoteStartX(startX);
        const fmt = new VF.Formatter();
        fmt.joinVoices(voiceR ? [voiceM, voiceR] : [voiceM]);
        if (voiceL) fmt.joinVoices([voiceL]);
        fmt.format(voices, Math.max(20, bx + w - startX - 14));
        voiceM.draw(ctx, top);
        if (voiceR) voiceR.draw(ctx, top);
        if (voiceL) voiceL.draw(ctx, bot);
        beams.forEach((bm) => bm.setContext(ctx).draw());
        tuplets.forEach((tp) => tp.setContext(ctx).draw());
        // VexFlow attaches dots to stemmed tab notes but does not draw them: put them beside the stem
        if (guitar) {
          for (const n of lNotes) {
            if (!(n instanceof VF.TabNote) || !n.rasgueoDots || !n.hasStem()) continue;
            const ext = n.getStemExtents();
            const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
            Object.entries({ cx: n.getStemX() + 9, cy: Math.max(ext.topY, ext.baseY) - 3, r: 1.8, fill: "#111", class: "tabdot" }).forEach(([k, v]) => c.setAttribute(k, v));
            svg.appendChild(c);
          }
        }


        // ---- ties in the melody (also across bars and lines)
        mel[b].forEach((p, i) => {
          const n = mNotes[i];
          if (pendingTie && !p.rest && p.index === pendingTie.index) {
            const sameLine = pendingTie.line === li;
            if (sameLine) new VF.StaveTie({ first_note: pendingTie.note, last_note: n, first_indices: [0], last_indices: [0] }).setContext(ctx).draw();
            else {
              new VF.StaveTie({ first_note: pendingTie.note, last_note: null, first_indices: [0], last_indices: [0] }).setContext(ctx).draw();
              new VF.StaveTie({ first_note: null, last_note: n, first_indices: [0], last_indices: [0] }).setContext(ctx).draw();
            }
            pendingTie = null;
          }
          if (p.tie) pendingTie = { note: n, index: p.index, line: li };
        });

        // ---- legato slurs: a note marked "slur" is joined to the next sounding note
        mel[b].forEach((p, i) => {
          if (!p.first || p.rest) return;
          const n = mNotes[i];
          const note = song.melody[p.index];
          const curve = (a, z) => slurPath(svg, a, z);
          if (slur && slur.line !== li) {
            // the slur crosses a line break: finish it at the end of the last line, go on from here
            if (lastSung && lastSung.note !== slur.note) curve(slur.note, lastSung.note);
            slur = { note: n, line: li };
          }
          if (slur && !note.slur) { if (slur.note !== n) curve(slur.note, n); slur = null; } else if (!slur && note.slur) slur = { note: n, line: li };
          lastSung = { note: n, line: li };
        });

        // ---- lyrics: one syllable under the start of each sung note
        if (hasLyrics) {
          mel[b].forEach((p, i) => {
            const syl = p.first && !p.rest ? lyr[p.index] : null;
            if (!syl) return;
            const nx = mNotes[i].getAbsoluteX() + 5;
            const ly = top.getYForLine(4) + 38;
            text(svg, nx, ly, syl.text, { size: 13, anchor: "middle", cls: "lyric" });
            sung.push({ x: nx, y: ly, syl, w: syl.text.length * 7 });
          });
        }

        // ---- hit regions
        mel[b].forEach((p, i) => {
          const bb = mNotes[i].getBoundingBox?.();
          if (!bb) return;
          regions.push({ type: "melody", index: p.index, bar: b, t: p.t, x: bb.getX() - 3, y: top.getYForLine(-2), w: bb.getW() + 6, h: top.getYForLine(6) - top.getYForLine(-2), filler: !!p.filler });
        });
        // the lower staff: accordion steps, guitar tab steps, or the melody's tab
        const tabMel = guitar && showTab && song.tab === "melody";
        const tabLine = (str) => (bot ? bot.getYForLine(str - 1) : 0); // string 1 (high e) is the top line
        const tabBox = (n) => {
          // a tab note's area; a rest (ghost note) has no box, so give it a fixed one where it sits
          const bb = n?.getBoundingBox?.();
          if (bb) return { x: bb.getX() - 3, w: bb.getW() + 6 };
          const x = n?.getAbsoluteX?.();
          return x === undefined ? null : { x: x - 4, w: 18 };
        };
        const tabArea = { y: tabLine(1) - 8, h: tabLine(6) - tabLine(1) + 16 };
        if (tabMel) {
          mel[b].forEach((p, i) => {
            const box = tabBox(lNotes[i]);
            if (!box || p.rest) return;
            regions.push({ type: "tabmel", index: p.index, bar: b, ...box, ...tabArea, line1: tabLine(1), gap: tabLine(2) - tabLine(1) });
          });
        } else {
          steps.forEach((st, i) => {
            const n = lNotes[i];
            if (!bot) return;
            if (guitar) {
              const box = tabBox(n);
              if (box) regions.push({ type: "lower", bar: b, step: i, ...box, ...tabArea, line1: tabLine(1), gap: tabLine(2) - tabLine(1) });
              return;
            }
            const bb = n?.getBoundingBox?.();
            if (!bb) return;
            regions.push({ type: "lower", bar: b, step: i, x: bb.getX() - 3, y: bot.getYForLine(-3), w: bb.getW() + 6, h: bot.getYForLine(7) - bot.getYForLine(-3), midiY: noteY(n) });
          });
        }
        // the tab cursor: a box on the selected string of the selected note
        if (guitar && showTab && sel.string) {
          let n = null;
          if (!tabMel && sel.kind === "lower" && sel.bar === b) n = lNotes[sel.step];
          if (tabMel && sel.kind === "melody") { const i = mel[b].findIndex((p) => p.index === sel.index && p.first); if (i >= 0) n = lNotes[i]; }
          const box = n ? tabBox(n) : null;
          if (box) {
            const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
            const cy = tabLine(sel.string);
            Object.entries({ x: box.x + 1, y: cy - 7, width: Math.max(14, box.w - 2), height: 14, fill: "none", stroke: SEL, "stroke-width": 1.8, rx: 2, class: "tabcursor" }).forEach(([k, v]) => r.setAttribute(k, v));
            svg.appendChild(r);
          }
        }
        rNotes.forEach((n, i) => {
          const bb = n instanceof VF.StaveNote ? n.getBoundingBox?.() : null;
          if (bb) regions.push({ type: "rh", bar: b, step: i, x: bb.getX() - 2, y: bb.getY() - 2, w: bb.getW() + 4, h: bb.getH() + 4 });
        });
        regions.push({ type: "bar", bar: b, x: bx, y: top.getYForLine(-1), w, h: top.getYForLine(5) - top.getYForLine(-1) });
        // the whole height of the system at this bar (for the playhead)
        const lowY = bot ? bot.getYForLine(guitar ? 6 : 5) : top.getYForLine(5);
        regions.push({ type: "barspan", bar: b, x: bx, y: top.getYForLine(-1), w, h: lowY - top.getYForLine(-1) + 4 });

        // ---- chord symbols above the melody, placed at their tick
        const marks = [];
        mel[b].forEach((p, i) => marks.push([p.t, mNotes[i].getAbsoluteX()]));
        let tt = 0;
        steps.forEach((s, i) => { if (lNotes[i]?.getAbsoluteX) marks.push([tt, lNotes[i].getAbsoluteX()]); tt += s.dur; });
        marks.sort((a, c) => a[0] - c[0]);
        const xAt = (t) => {
          const exact = marks.find((m) => m[0] === t);
          if (exact) return exact[1];
          const before = [...marks].reverse().find((m) => m[0] < t) || [0, startX];
          const after = marks.find((m) => m[0] > t) || [song.barLengths[b], bx + w - 8];
          return before[1] + ((t - before[0]) / (after[0] - before[0] || 1)) * (after[1] - before[1]);
        };
        const cy = top.getYForLine(0) - 26;
        song.bars[b].chords.forEach((c, ci) => {
          const cx = xAt(c.t);
          const label = display(c.sym, song);
          const isSel = sel.kind === "chord" && sel.bar === b && sel.index === ci;
          text(svg, cx, cy, label, { size: 15, weight: "bold", fill: isSel ? SEL : "#111", cls: "chordsym" });
          // a diagram at each change of chord (and again at the start of each line)
          const ch = parseChord(c.sym);
          const key = ch ? `${ch.root}:${ch.quality}` : null;
          if (diagrams && ch && (key !== lastDiagram || (b === bars[0] && ci === 0))) {
            chordDiagram(svg, cx, cy - 60, guitarShape(ch));
            lastDiagram = key;
          }
          regions.push({ type: "chord", bar: b, index: ci, x: cx - 6, y: cy - 16, w: Math.max(30, label.length * 9), h: 22 });
        });
        regions.push({ type: "chordzone", bar: b, x: bx, y: cy - 18, w, h: 24, xAt });
        if (song.bars[b][guitar ? "guitar" : "bass"]) text(svg, bx + w - 6, (bot || top).getYForLine(guitar ? 7 : 5) + 16, "editado", { size: 9, anchor: "end", fill: EDITED });
        const pat = song.bars[b][guitar ? "guitarPattern" : "pattern"];
        if (pat) text(svg, bx + 4, (bot || top).getYForLine(-1) - 6, "▸ " + pat, { size: 10, fill: EDITED });

        // ---- caret: after the selected melody note, or at the start of the melody
        if (sel.kind === "melody") {
          const pieces = mel[b];
          const lastPiece = [...pieces].reverse().find((p) => p.index === sel.index);
          if (lastPiece) {
            const r = [...regions].reverse().find((g) => g.type === "melody" && g.index === sel.index && g.bar === b);
            if (r) caret = { x: r.x + r.w + 2, y: top.getYForLine(-1), h: top.getYForLine(5) - top.getYForLine(-1) };
          }
          if (sel.index === -1 && b === 0) caret = { x: startX - 4, y: top.getYForLine(-1), h: top.getYForLine(5) - top.getYForLine(-1) };
          // the cursor waits at the start of the bar where the next note goes (after a full bar)
          if (opts.cursorBar === b && sel.index >= 0 && !mel[b].some((p) => p.index === sel.index)) {
            const ended = mel[b].every((p) => p.index === null || p.index < sel.index); // the selected note is before this bar
            if (ended) caret = { x: startX - 4, y: top.getYForLine(-1), h: top.getYForLine(5) - top.getYForLine(-1) };
          }
        }
      }
      // hyphens between the syllables of a word, halfway between them
      for (let k = 0; k + 1 < sung.length; k++) {
        const a = sung[k], c = sung[k + 1];
        if (a.syl.syllabic === "begin" || a.syl.syllabic === "middle") {
          text(svg, (a.x + a.w / 2 + c.x - c.w / 2) / 2, a.y, "-", { size: 13, anchor: "middle", cls: "lyric" });
        }
      }
    });

    if (caret) {
      const ln = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      Object.entries({ x: caret.x, y: caret.y, width: 2.5, height: caret.h, fill: SEL, class: "caret" }).forEach(([k, v]) => ln.setAttribute(k, v));
      svg.appendChild(ln);
    }
    return { regions, height, svg };

    function styleLower(n, b, s) {
      const isSel = sel.kind === "lower" && sel.bar === b && sel.step === steps_index(b, s);
      if (isSel) n.setStyle({ fillStyle: SEL, strokeStyle: SEL });
    }
    function steps_index(b, s) {
      return lower[b].indexOf(s);
    }
    function noteY(n) {
      try { return n.getYs()[0]; } catch { return null; }
    }
  }

  /**
   * A legato slur from note a to note z, drawn as an arc beside the noteheads: below them when
   * both stems point up, above them otherwise (as engravers place slurs).
   */
  function slurPath(svg, a, z) {
    const head = (n) => ({ x: n.getAbsoluteX() + 6, y: n.getYs()[0], up: n.getStemDirection() === 1 });
    const A = head(a);
    const Z = head(z);
    const below = A.up && Z.up;
    const d = below ? 1 : -1;
    const y1 = A.y + d * 9;
    const y2 = Z.y + d * 9;
    const lift = d * Math.min(22, 8 + Math.abs(Z.x - A.x) / 12);
    const yc = (below ? Math.max(y1, y2) : Math.min(y1, y2)) + lift;
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    // a filled crescent (two curves) reads like an engraved slur: thin at the ends, thicker in the middle
    const dd = `M${A.x},${y1} Q${(A.x + Z.x) / 2},${yc} ${Z.x},${y2} Q${(A.x + Z.x) / 2},${yc - d * 2.2} ${A.x},${y1} Z`;
    Object.entries({ d: dd, fill: "#111", stroke: "#111", "stroke-width": 0.6, class: "slur" }).forEach(([k, v]) => path.setAttribute(k, v));
    svg.appendChild(path);
  }

  /**
   * A chord box: 6 strings (6th on the left), 4 frets, a dot per fretted string, "o" for an open
   * string and "x" for a muted one. When the shape sits up the neck, the first fret is numbered.
   */
  function chordDiagram(svg, x, y, frets) {
    const NS = "http://www.w3.org/2000/svg";
    const gap = 8, fh = 10, W = gap * 5, H = fh * 4;
    const played = frets.filter((f) => f > 0);
    const base = played.length && Math.max(...played) > 4 ? Math.min(...played) : 1;
    const g = document.createElementNS(NS, "g");
    g.setAttribute("class", "diagram");
    const line = (x1, y1, x2, y2, w = 0.8) => {
      const l = document.createElementNS(NS, "line");
      Object.entries({ x1, y1, x2, y2, stroke: "#333", "stroke-width": w }).forEach(([k, v]) => l.setAttribute(k, v));
      g.appendChild(l);
    };
    for (let i = 0; i < 6; i++) line(x + i * gap, y, x + i * gap, y + H);
    for (let j = 0; j <= 4; j++) line(x, y + j * fh, x + W, y + j * fh, j === 0 && base === 1 ? 2.5 : 0.8);
    frets.forEach((f, i) => {
      const sx = x + i * gap;
      if (f < 0 || f === 0) {
        const t = document.createElementNS(NS, "text");
        Object.entries({ x: sx, y: y - 2.5, "font-size": 8, "text-anchor": "middle", "font-family": "Arial", fill: "#333" }).forEach(([k, v]) => t.setAttribute(k, v));
        t.textContent = f < 0 ? "x" : "o";
        g.appendChild(t);
      } else {
        const c = document.createElementNS(NS, "circle");
        Object.entries({ cx: sx, cy: y + (f - base + 0.5) * fh, r: 3.2, fill: "#111" }).forEach(([k, v]) => c.setAttribute(k, v));
        g.appendChild(c);
      }
    });
    if (base > 1) {
      const t = document.createElementNS(NS, "text");
      Object.entries({ x: x + W + 3, y: y + fh * 0.8, "font-size": 8, "font-family": "Arial", fill: "#333" }).forEach(([k, v]) => t.setAttribute(k, v));
      t.textContent = `${base}`;
      g.appendChild(t);
    }
    svg.appendChild(g);
  }

  function durOf(ticks) {
    if (isTriplet(ticks)) { const t3 = tripletNominal(ticks); if (t3) return { vf: t3.vf, dots: 0 }; }
    const T = { 96: ["w", 0], 72: ["h", 1], 48: ["h", 0], 36: ["q", 1], 24: ["q", 0], 18: ["8", 1], 12: ["8", 0], 9: ["16", 1], 6: ["16", 0], 3: ["32", 0] };
    const d = T[ticks];
    if (d) return { vf: d[0], dots: d[1] };
    // odd lengths (a hand-shortened step): show the nearest shorter value
    const k = Object.keys(T).map(Number).sort((a, c) => c - a).find((t) => t <= ticks) || 3;
    return { vf: T[k][0], dots: T[k][1] };
  }

  function text(svg, x, y, s, { size = 12, anchor = "start", weight = "normal", fill = "#111", cls = "" } = {}) {
    const t = document.createElementNS("http://www.w3.org/2000/svg", "text");
    Object.entries({ x, y, "font-size": size, "text-anchor": anchor, "font-weight": weight, fill, "font-family": "Arial, sans-serif", class: cls }).forEach(([k, v]) => t.setAttribute(k, v));
    t.textContent = s;
    svg.appendChild(t);
    return t;
  }

  R.render = { renderSong };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
