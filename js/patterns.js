// Accompaniment patterns and the automatic fill of the left hand / guitar part.
//
// A pattern is written as text so new ones are easy to make:
//
//   accordion:  B = bajo (root)    A = alterno (fifth, "bajo cruzado")   T = contrabajo (major third)
//               C = acorde         S = silencio
//   guitar:     v = rasgueo abajo  ^ = rasgueo arriba   X = chasquido (muted chop)
//               B = bajo           A = bajo alterno     S = silencio
//
// Each step is a letter plus a duration: 4 quarter, 8 eighth, 16 sixteenth, 2 half, a dot for
// dotted ("C4."), a "t" for a triplet ("C8t": three of them fill a quarter). Bars are separated by "|"; the pattern cycles bar by bar while the chord stays
// the same, and restarts from its first bar when the chord changes.
//
//   vals:  "B4 C4 C4 | A4 C4 C4"

(function (R) {
  "use strict";

  const { durTicks, parseChord, bassPc, bassMidi, stradChord, stradButtons, guitarShape, shapeNotes, TPQ } = R.theory;

  const ACCORDION_KINDS = ["B", "A", "T", "C", "S"];
  const GUITAR_KINDS = ["v", "^", "X", "B", "A", "S"];

  const PRESETS = {
    accordion: {
      polka: { name: "Polka", time: [2, 4], text: "B4 C4 | A4 C4" },
      vals: { name: "Vals", time: [3, 4], text: "B4 C4 C4 | A4 C4 C4" },
      bolero: { name: "Bolero", time: [4, 4], text: "B4. C8 A4 C8 C8" },
      marcha: { name: "Marcha", time: [2, 4], text: "B8 C8 A8 C8" },
      // Chamamé: 6/8 felt in two (bass on each dotted quarter). The "sesquiáltera" version
      // answers with a bar felt in three (3/4 grouping), the swing typical of the style.
      chamame: { name: "Chamamé", time: [6, 8], text: "B8 C8 C8 A8 C8 C8" },
      chamame_sesq: { name: "Chamamé sesquiáltera", time: [6, 8], text: "B8 C8 C8 A8 C8 C8 | B4 C4 A4" },
      // Forró: the baião cell is 3+3+2 sixteenths (dotted eighth, dotted eighth, eighth).
      forro: { name: "Forró (baião)", time: [2, 4], text: "B8. A8. C8" },
      xote: { name: "Forró xote", time: [2, 4], text: "B4 C8 C8 | A4 C8 C8" },
      // Chilean and Argentine rhythms, written to match the guitar patterns of the same name
      // (a guitar chasquido becomes a silence on the accordion).
      tonada: { name: "Tonada", time: [6, 8], text: "B4 C8 A4 C8" },
      cueca: { name: "Cueca", time: [6, 8], text: "B4 C8 A4 C8 | B4 C4 A4" },
      zamba: { name: "Zamba", time: [6, 8], text: "B4 C8 S8 C8 C8" },
      chacarera: { name: "Chacarera", time: [6, 8], text: "B8 C8 S8 C8 A8 C8" },
      // Cumbia: bass on the beats, chords on the off-beats, walking root - fifth - third.
      cumbia: { name: "Cumbia", time: [2, 4], text: "B8 C8 A8 C8 | B8 C8 T8 C8" },
    },
    guitar: {
      tonada: { name: "Tonada", time: [6, 8], text: "v8 v16 ^16 X8 v8 v16 ^16 X8" },
      bolero: { name: "Bolero", time: [4, 4], text: "B4 v8 ^8 A4 v8 ^8" },
      vals: { name: "Vals", time: [3, 4], text: "B4 v8 ^8 v8 ^8 | A4 v8 ^8 v8 ^8" },
      zamba: { name: "Zamba", time: [6, 8], text: "B4 v8 X8 v8 ^8" },
      samba: { name: "Samba", time: [2, 4], text: "B8 v16 ^16 A8 v16 ^16" },
      pagode: { name: "Pagode", time: [2, 4], text: "v16 X16 ^16 v16 ^16 v16 X16 ^16" },
      cueca: { name: "Cueca", time: [6, 8], text: "v8 v16 ^16 v8 X8 ^8 v8" },
      chamame: { name: "Chamamé", time: [6, 8], text: "B8 v8 ^8 A8 v8 ^8" },
      chamame_sesq: { name: "Chamamé sesquiáltera", time: [6, 8], text: "B8 v8 ^8 A8 v8 ^8 | B4 v8 ^8 X8 ^8" },
      forro: { name: "Forró (baião)", time: [2, 4], text: "B8. v16 X8 ^8" },
      xote: { name: "Forró xote", time: [2, 4], text: "B4 v8 ^8 | A4 v8 ^8" },
      cumbia: { name: "Cumbia", time: [2, 4], text: "B8 ^8 A8 ^16 ^16" },
      ranchera: { name: "Ranchera (vals)", time: [3, 4], text: "B4 v4 v4 | A4 v4 v4" },
      ranchera_polka: { name: "Ranchera (polka)", time: [2, 4], text: "B8 v8 A8 v8" },
      polka: { name: "Polka", time: [2, 4], text: "B4 v4 | A4 v4" },
      marcha: { name: "Marcha", time: [2, 4], text: "B8 X8 A8 X8" },
      chacarera: { name: "Chacarera", time: [6, 8], text: "v8 v16 ^16 X8 ^8 v8 ^8" },
    },
  };

  /** Parse pattern text into bars of steps [{kind, dur}]. Throws with a readable message. */
  function parsePattern(text, mode = "accordion") {
    const kinds = mode === "guitar" ? GUITAR_KINDS : ACCORDION_KINDS;
    const bars = text.split("|").map((b) => b.trim()).filter(Boolean);
    if (!bars.length) throw new Error("Patrón vacío");
    return bars.map((bar) =>
      bar.split(/\s+/).map((tok) => {
        const m = /^([A-Za-z^](?:\+[A-Za-z^])*)(1|2|4|8|16|32)(\.*|t)$/.exec(tok);
        if (!m) throw new Error(`No entiendo "${tok}" (ej.: B4, C8, v16, A4., C8t)`);
        const parts = m[1].split("+");
        if (parts.length > 1 && mode === "guitar") throw new Error(`"${tok}": en guitarra no se combinan pasos con +`);
        let kind = parts[0];
        const extra = parts.slice(1).map((k) => k.toUpperCase());
        if (extra.some((k) => !ACCORDION_KINDS.includes(k) || k === "S")) throw new Error(`"${tok}": se combinan B, A, T y C (ej.: B+C4)`);
        if (mode !== "guitar") kind = kind.toUpperCase();
        if (mode === "guitar" && kind === "V") kind = "v";
        if (mode === "guitar" && kind === "x") kind = "X";
        if (!kinds.includes(kind)) throw new Error(`"${kind}" no es un paso válido (${kinds.join(" ")})`);
        const trip = m[3] === "t"; // "C8t": a triplet eighth
        const step = { kind, dur: durTicks(parseInt(m[2], 10), trip ? 0 : m[3].length, trip) };
        if (extra.length) step.plus = extra.map((k) => ({ kind: k })); // "B+C4": two buttons at once
        return step;
      }),
    );
  }

  function patternText(bars) {
    const rev = { 96: "1", 48: "2", 24: "4", 12: "8", 6: "16", 3: "32" };
    return bars
      .map((bar) =>
        bar
          .map((s) => {
            const kind = s.kind + (s.plus || []).map((p) => "+" + p.kind).join("");
            for (const [, c] of Object.entries(rev)) {
              if (durTicks(parseInt(c, 10), 0, true) === s.dur) return kind + c + "t";
              for (let dots = 0; dots <= 2; dots++) {
                if (durTicks(parseInt(c, 10), dots) === s.dur) return kind + c + ".".repeat(dots);
              }
            }
            return kind + "4";
          })
          .join(" "),
      )
      .join(" | ");
  }

  /** Fit one pattern bar to a bar length: repeat it if short, cut the last step if long. */
  function fitBar(steps, barTicks) {
    const out = [];
    let t = 0;
    let i = 0;
    const total = steps.reduce((a, s) => a + s.dur, 0);
    if (total <= 0) return [{ kind: "S", dur: barTicks }];
    while (t < barTicks) {
      const s = steps[i % steps.length];
      const dur = Math.min(s.dur, barTicks - t);
      out.push({ kind: s.kind, dur, ...(s.plus ? { plus: s.plus.map((p) => ({ ...p })) } : {}) });
      t += dur;
      i++;
    }
    return out;
  }

  /** Bar length in ticks for a time signature [beats, beatType]. */
  function barTicks(time) {
    return (time[0] * TPQ * 4) / time[1];
  }

  /** Ticks of one counted beat: a quarter in x/4, a dotted quarter in compound x/8 (6/8, 9/8, 12/8). */
  function beatTicks(time) {
    if (time[1] === 8 && time[0] % 3 === 0) return (TPQ * 3) / 2;
    return (TPQ * 4) / time[1];
  }

  /** Chord active at tick `t` of bar `b` (looks back to earlier bars). */
  function chordAt(song, b, t) {
    for (let i = b; i >= 0; i--) {
      const chords = song.bars[i]?.chords || [];
      for (let k = chords.length - 1; k >= 0; k--) {
        if (i < b || chords[k].t <= t) {
          const ch = parseChord(chords[k].sym);
          if (ch) return ch;
        }
      }
    }
    return null;
  }

  /** The pattern in force at bar b (a bar can start a new section with its own pattern). */
  function patternAt(song, b, mode) {
    const key = mode === "guitar" ? "guitarPattern" : "pattern";
    let id = song[key];
    for (let i = 0; i <= b && i < song.bars.length; i++) if (song.bars[i][key]) id = song.bars[i][key];
    const p = findPattern(song, id, mode);
    return { id, ...p };
  }

  function findPattern(song, id, mode) {
    const custom = (song.customPatterns || []).find((p) => p.id === id && p.mode === mode);
    if (custom) return custom;
    return PRESETS[mode][id] || Object.values(PRESETS[mode])[0];
  }

  /**
   * Automatic steps of bar b: the pattern bar to use (cycling while the chord is unchanged),
   * fitted to the bar. Steps carry only kinds and durations; pitches come from `resolveSteps`.
   */
  function autoSteps(song, b, mode) {
    const len = song.barLengths[b];
    if (b === 0 && song.pickup > 0) return [{ kind: "S", dur: len }]; // the pickup bar is left empty
    if (pastTheEnd(song, b)) return [{ kind: "S", dur: len }]; // empty bars after the song stay silent
    const p = patternAt(song, b, mode);
    let bars;
    try { bars = parsePattern(p.text, mode); } catch { bars = [[{ kind: "S", dur: len }]]; }
    // count bars back while the chord at the start of the bar is the same
    const first = chordAt(song, b, 0);
    let n = 0;
    const startOfSection = sectionStart(song, b, mode);
    for (let i = b - 1; i >= startOfSection; i--) {
      if (i === 0 && song.pickup > 0) break;
      const same = sameChord(chordAt(song, i, 0), first) && sameChord(chordAt(song, i, song.barLengths[i] - 1), first);
      if (!same) break;
      n++;
    }
    return fitBar(bars[n % bars.length], len);
  }

  /** True for a bar after both the last chord symbol and the end of the melody. */
  function pastTheEnd(song, b) {
    let lastChordBar = -1;
    song.bars.forEach((x, i) => { if ((x.chords || []).length) lastChordBar = i; });
    if (b <= lastChordBar) return false;
    let start = 0;
    for (let i = 0; i < b; i++) start += song.barLengths[i];
    const melEnd = song.melody.reduce((a, n) => a + n.dur, 0);
    return start >= melEnd;
  }

  function sectionStart(song, b, mode) {
    const key = mode === "guitar" ? "guitarPattern" : "pattern";
    for (let i = b; i > 0; i--) if (song.bars[i][key]) return i;
    return 0;
  }

  function sameChord(a, b) {
    return a && b && a.root === b.root && a.quality === b.quality;
  }

  /** The steps of bar b as they will be shown: the hand-edited ones, or the automatic ones. */
  function barSteps(song, b, mode) {
    const key = mode === "guitar" ? "guitar" : "bass";
    const edited = song.bars[b]?.[key];
    return edited ? edited.map((s) => ({ ...s })) : autoSteps(song, b, mode);
  }

  /**
   * Add pitches to steps. Accordion: {midi} for bass notes, {chord: {type, notes}} for chord buttons.
   * Guitar: {strings: [{string, fret, midi}], shape}.
   * A step may carry its own `midi` (a bass moved by hand): that pitch is kept.
   */
  function resolveSteps(song, b, steps, mode) {
    let t = 0;
    return steps.map((s) => {
      // a step may carry its own chord button (s.ch, typed on the keyboard); else the chord symbol in force
      const ch = s.ch || chordAt(song, b, t);
      const r = { ...s, t };
      t += s.dur;
      if (s.kind === "S") return r;
      // frets typed in the tab (index 0 = 6th string, -1 = not played): exactly what is written
      if (mode === "guitar" && s.frets) {
        r.shape = s.frets.slice();
        r.strings = shapeNotes(s.frets).map((n) => (s.kind === "X" ? { ...n, muted: true } : n));
        if (!r.strings.length) return { ...r, kind: "S" };
        return r;
      }
      // without a chord symbol only buttons typed by hand (own pitch / own chord) can sound
      if (!ch && mode === "guitar") return { ...r, kind: "S" };
      if (!ch && !(["B", "A", "T"].includes(s.kind) && s.midi !== undefined)) return { ...r, kind: "S" };
      if (mode === "guitar") {
        const shape = guitarShape(ch);
        const notes = shapeNotes(shape);
        r.shape = shape;
        if (s.kind === "v") r.strings = notes;
        else if (s.kind === "^") r.strings = notes.filter((n) => n.string <= 4);
        else if (s.kind === "X") r.strings = notes.filter((n) => n.string <= 4).map((n) => ({ ...n, muted: true }));
        else {
          const pc = bassPc(s.kind === "A" ? "A" : "B", ch);
          const pick = s.midi !== undefined
            ? notes.find((n) => n.midi === s.midi)
            : notes.filter((n) => n.string >= 4).find((n) => n.midi % 12 === pc) || notes[0];
          r.strings = pick ? [pick] : [notes[0]];
        }
        return r;
      }
      // the main button, then any pressed with it: chord pairs for maj7 / m7 / 6 / 9, and hand-added ones
      const extra = [];
      if (s.kind === "C") {
        const pair = stradButtons(ch);
        r.chord = pair[0];
        pair.slice(1).forEach((c) => extra.push({ kind: "C", chord: c }));
      } else r.midi = s.midi !== undefined ? s.midi : bassMidi(bassPc(s.kind, ch));
      for (const p of s.plus || []) {
        const pc = p.ch || ch;
        if (p.kind === "C") { if (pc) stradButtons(pc).forEach((c) => extra.push({ kind: "C", chord: c })); }
        else if (p.midi !== undefined || ch) extra.push({ kind: p.kind, midi: p.midi !== undefined ? p.midi : bassMidi(bassPc(p.kind, ch)) });
      }
      if (extra.length) r.extra = extra;
      return r;
    });
  }

  /**
   * Every button a resolved accordion step presses (the main one first): [{kind, midi} | {kind: "C", chord}].
   * Used to draw, play and export steps where two buttons sound together.
   */
  function stepButtons(r) {
    if (!r || r.kind === "S") return [];
    const main = r.kind === "C" ? { kind: "C", chord: r.chord } : { kind: r.kind, midi: r.midi };
    return [main, ...(r.extra || [])];
  }

  R.patterns = { stepButtons, ACCORDION_KINDS, GUITAR_KINDS, PRESETS, parsePattern, patternText, fitBar, barTicks, beatTicks, chordAt, patternAt, findPattern, autoSteps, barSteps, resolveSteps };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
