// Music theory helpers: pitches, spelling, chord symbols, Stradella bass mapping,
// guitar chord shapes. Pure functions, no DOM, so they run in Node tests too.

(function (R) {
  "use strict";

  const TPQ = 24; // ticks per quarter note (divisible by 2, 3, 4, 8 so dots and 16ths are whole numbers)

  const LETTERS = ["C", "D", "E", "F", "G", "A", "B"];
  const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const LATIN = { DO: "C", RE: "D", MI: "E", FA: "F", SOL: "G", LA: "A", SI: "B" };
  const LATIN_OUT = { C: "Do", D: "Re", E: "Mi", F: "Fa", G: "Sol", A: "La", B: "Si" };

  // Key signatures as fifths (-7..7), major keys. Order of sharps / flats.
  const SHARP_ORDER = ["F", "C", "G", "D", "A", "E", "B"];
  const FLAT_ORDER = ["B", "E", "A", "D", "G", "C", "F"];
  const KEY_NAMES = {
    "-7": "Cb", "-6": "Gb", "-5": "Db", "-4": "Ab", "-3": "Eb", "-2": "Bb", "-1": "F",
    0: "C", 1: "G", 2: "D", 3: "A", 4: "E", 5: "B", 6: "F#", 7: "C#",
  };

  /** Alteration (-1, 0, +1) of each letter in a key with `fifths` sharps (>0) or flats (<0). */
  function keyAlterations(fifths) {
    const alt = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
    if (fifths > 0) SHARP_ORDER.slice(0, fifths).forEach((l) => (alt[l] = 1));
    if (fifths < 0) FLAT_ORDER.slice(0, -fifths).forEach((l) => (alt[l] = -1));
    return alt;
  }

  /**
   * Spell a MIDI number as {letter, alter, octave} for a key. Diatonic notes take the key's
   * spelling; chromatic ones are sharps in sharp keys (and C) and flats in flat keys.
   */
  function spell(midi, fifths = 0) {
    const pc = ((midi % 12) + 12) % 12;
    const alt = keyAlterations(fifths);
    for (const l of LETTERS) {
      if ((LETTER_PC[l] + alt[l] + 12) % 12 === pc) return finish(l, alt[l]);
    }
    const preferFlat = fifths < 0;
    for (const l of LETTERS) {
      const a = preferFlat ? -1 : 1;
      if ((LETTER_PC[l] + a + 12) % 12 === pc) return finish(l, a);
    }
    return finish("C", 0); // unreachable
    function finish(letter, alter) {
      // octave follows the letter (B#3 is MIDI 60, Cb4 is MIDI 59)
      const octave = Math.floor((midi - LETTER_PC[letter] - alter) / 12) - 1;
      return { letter, alter, octave };
    }
  }

  /** "C#4" / "Bb3" / "Do#4" -> MIDI (C4 = 60). */
  function parsePitch(s) {
    const m = /^([A-Ga-g]|do|re|mi|fa|sol|la|si)([#b]*)(-?\d+)$/i.exec(s.trim());
    if (!m) throw new Error(`Bad pitch: ${s}`);
    const letter = toLetter(m[1]);
    let alter = 0;
    for (const c of m[2]) alter += c === "#" ? 1 : -1;
    return (parseInt(m[3], 10) + 1) * 12 + LETTER_PC[letter] + alter;
  }

  function toLetter(name) {
    const up = name.toUpperCase();
    return LATIN[up] || up;
  }

  function pitchName(midi, fifths = 0) {
    const s = spell(midi, fifths);
    return s.letter + (s.alter > 0 ? "#".repeat(s.alter) : "b".repeat(-s.alter)) + s.octave;
  }

  function pcName(pc, fifths = 0, latin = false) {
    const s = spell(60 + pc, fifths);
    const l = latin ? LATIN_OUT[s.letter] : s.letter;
    return l + (s.alter > 0 ? "#" : s.alter < 0 ? "b" : "");
  }

  // ---------------------------------------------------------------- chord symbols

  // Chord qualities: intervals (semitones above the root) and the Stradella button they map to.
  // M, m, 7, d are the four chord rows of a standard Stradella left hand.
  const QUALITIES = {
    "": { iv: [0, 4, 7], strad: "M", xml: "major" },
    m: { iv: [0, 3, 7], strad: "m", xml: "minor" },
    7: { iv: [0, 4, 7, 10], strad: "7", xml: "dominant" },
    m7: { iv: [0, 3, 7, 10], strad: "m", xml: "minor-seventh" },
    maj7: { iv: [0, 4, 7, 11], strad: "M", xml: "major-seventh" },
    6: { iv: [0, 4, 7, 9], strad: "M", xml: "major-sixth" },
    m6: { iv: [0, 3, 7, 9], strad: "m", xml: "minor-sixth" },
    dim: { iv: [0, 3, 6], strad: "d", xml: "diminished" },
    dim7: { iv: [0, 3, 6, 9], strad: "d", xml: "diminished-seventh" },
    m7b5: { iv: [0, 3, 6, 10], strad: "d", xml: "half-diminished" },
    aug: { iv: [0, 4, 8], strad: "M", xml: "augmented" },
    sus4: { iv: [0, 5, 7], strad: "M", xml: "suspended-fourth" },
    9: { iv: [0, 4, 7, 10, 14], strad: "7", xml: "dominant-ninth" },
  };

  const QUALITY_ALIASES = {
    "": "", M: "", maj: "", mayor: "",
    m: "m", min: "m", "-": "m", menor: "m",
    7: "7", dom7: "7",
    m7: "m7", "-7": "m7", min7: "m7",
    maj7: "maj7", M7: "maj7", "7M": "maj7", "Δ": "maj7", "Δ7": "maj7",
    6: "6", m6: "m6",
    dim: "dim", "°": "dim", o: "dim", dis: "dim",
    dim7: "dim7", "°7": "dim7", o7: "dim7",
    m7b5: "m7b5", "ø": "m7b5", "ø7": "m7b5",
    aug: "aug", "+": "aug",
    sus4: "sus4", sus: "sus4",
    9: "9",
  };

  /**
   * Parse a chord symbol: "C", "Am", "G7", "F#m7", "Bbmaj7", "Ddim", "Sol7", "Rem", "Lam/Mi".
   * Returns {root: pc, quality, bass: pc|null} or null for an unreadable symbol.
   */
  function parseChord(sym) {
    if (!sym) return null;
    const s = sym.trim();
    const m = /^(do|re|mi|fa|sol|la|si|[A-Ga-g])([#b]?)([^/]*)(?:\/(do|re|mi|fa|sol|la|si|[A-Ga-g])([#b]?))?$/i.exec(s);
    if (!m) return null;
    // "Fa" alone is the latin F, but "Fm" is F minor: try latin names first only when they match a full word
    let rootName = m[1];
    let rest = m[3];
    const letter = toLetter(rootName);
    if (!(letter in LETTER_PC)) return null;
    const root = (LETTER_PC[letter] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + 12) % 12;
    const q = QUALITY_ALIASES[rest] ?? QUALITY_ALIASES[rest.toLowerCase()];
    if (q === undefined) return null;
    let bass = null;
    if (m[4]) {
      const bl = toLetter(m[4]);
      bass = (LETTER_PC[bl] + (m[5] === "#" ? 1 : m[5] === "b" ? -1 : 0) + 12) % 12;
    }
    return { root, quality: q, bass };
  }

  /**
   * Name the chord made by some pressed keys (MIDI numbers, any octave, any order).
   * Tries every pressed note as the root and keeps the quality whose notes match best:
   * exact matches first, then the fewest missing / extra notes; ties go to the lowest key,
   * which is where a player usually puts the root. Two keys are read as root + third (major or
   * minor) or a bare fifth (major). Returns {root, quality, bass: null} or null.
   */
  function identifyChord(midis) {
    const ms = [...new Set(midis)].sort((a, b) => a - b);
    const pcs = [...new Set(ms.map((m) => ((m % 12) + 12) % 12))];
    if (pcs.length < 2) return null;
    const lowest = ((ms[0] % 12) + 12) % 12;
    let best = null;
    for (const root of pcs) {
      const have = new Set(pcs.map((p) => (p - root + 12) % 12));
      for (const [q, def] of Object.entries(QUALITIES)) {
        const want = new Set(def.iv.map((i) => i % 12));
        let missing = 0;
        let extra = 0;
        want.forEach((i) => { if (!have.has(i)) missing++; });
        have.forEach((i) => { if (!want.has(i)) extra++; });
        // a missing fifth is normal in real voicings; anything else counts fully
        const cost = (missing - (want.has(7) && !have.has(7) ? 0.6 : 0)) * 2 + extra * 3 +
          (root === lowest ? 0 : 0.5) + (["", "m", "7"].includes(q) ? 0 : 0.1);
        if (!best || cost < best.cost) best = { cost, root, quality: q };
      }
    }
    return best ? { root: best.root, quality: best.quality, bass: null } : null;
  }

  /** Format a parsed chord back to a symbol, in letter (C D E) or latin (Do Re Mi) names. */
  function chordName(ch, fifths = 0, latin = false) {
    if (!ch) return "";
    let s = pcName(ch.root, fifths, latin) + ch.quality;
    if (ch.bass !== null && ch.bass !== undefined) s += "/" + pcName(ch.bass, fifths, latin);
    return s;
  }

  // ---------------------------------------------------------------- accordion (Stradella)

  // Written ranges for American accordion notation in the bass clef: bass notes below the
  // middle line (D3), chords above it. These are written pitches; the accordion sounds what
  // its reeds sound, which is the usual convention in method books.
  // Bass notes must be written on or below the middle line (D3) and chords above it, or a bass E
  // and a chord E land on the same space and cannot be told apart.
  const BASS_LOW = 39; // Eb2: bass notes are written in Eb2..D3 (D on the middle line)
  const CHORD_LOW = 52; // E3: the written chord note(s) start at E3 or above

  /** Written MIDI of a bass button with pitch class pc. */
  function bassMidi(pc) {
    return BASS_LOW + ((pc - BASS_LOW) % 12 + 12) % 12;
  }

  /** Pitch class played by an accordion step for a chord: B root, A fifth (bajo cruzado), T counterbass (major third). */
  function bassPc(kind, ch) {
    const root = ch.bass !== null && ch.bass !== undefined && kind === "B" ? ch.bass : ch.root;
    if (kind === "A") return (ch.root + 7) % 12;
    if (kind === "T") return (ch.root + 4) % 12;
    return root;
  }

  /** Written notes of a Stradella chord button (root position triad, or the 3-note 7 and d buttons). */
  /**
   * The notes written on the staff for a chord button. AAA notation (the American Accordionists'
   * Association standard, the default) writes one note, the root, above the middle line, with
   * the row letter (M, m, 7, d) over it; "spelled" writes every note of the button.
   */
  // ---------------------------------------------------------------- right-hand chords (voicings)

  /** Pitch classes of a chord for the right hand: up to 4 notes (a 9th chord drops its fifth). */
  function chordTones(ch) {
    let iv = QUALITIES[ch.quality].iv.map((i) => i % 12);
    iv = [...new Set(iv)];
    if (iv.length > 4) iv = iv.filter((i) => i !== 7);
    return iv.map((i) => (ch.root + i) % 12);
  }

  /**
   * Every close-position voicing of a chord with its lowest note in [lo, hi]: each inversion
   * (which chord tone is at the bottom), stacked upwards within an octave.
   * Returns [{notes: [midi ascending], inv}] (inv 0 = root position, 1 = first inversion, ...).
   */
  function voicings(ch, lo = 52, hi = 76) {
    const pcs = chordTones(ch).slice().sort((x, y) => ((x - ch.root + 12) % 12) - ((y - ch.root + 12) % 12));
    const out = [];
    pcs.forEach((_, inv) => {
      const order = pcs.slice(inv).concat(pcs.slice(0, inv));
      for (let base = lo; base <= hi; base++) {
        if (((base % 12) + 12) % 12 !== order[0]) continue;
        const notes = [base];
        for (let k = 1; k < order.length; k++) {
          let m = notes[k - 1] + 1;
          while (((m % 12) + 12) % 12 !== order[k]) m++;
          notes.push(m);
        }
        out.push({ notes, inv });
      }
    });
    return out.sort((x, y) => x.notes[0] - y.notes[0]);
  }

  const mean = (ns) => ns.reduce((a, n) => a + n, 0) / ns.length;

  /** How far the fingers travel from one chord to the next (each note to its nearest new note, both ways). */
  function handMovement(a, b) {
    const near = (x, set) => Math.min(...set.map((y) => Math.abs(x - y)));
    return a.reduce((s, x) => s + near(x, b), 0) + b.reduce((s, y) => s + near(y, a), 0);
  }

  /**
   * Right-hand voicing of a chord. With no previous chord: the requested inversion, nearest the
   * register's centre. After one: the voicing that moves the hand least (common notes stay, the
   * others step to the nearest chord tone), with a gentle pull back to the centre so a long song
   * does not drift up or down the keyboard.
   */
  function rhVoicing(ch, prev, { inversion = 0, center = 64, ceiling = null } = {}) {
    let cands = voicings(ch, center - 12, center + 8);
    // stay under the melody: every chord note below the lowest melody note sounding with it
    // (only while it can stay in a comfortable range: with a very low tune the chord keeps its
    // usual place instead of sinking into ledger lines)
    if (ceiling) {
      const under = voicings(ch, center - 9, center + 8).filter((c) => c.notes[c.notes.length - 1] < ceiling);
      if (under.length) cands = under;
    }
    if (!cands.length) return null;
    if (!prev) {
      const n = chordTones(ch).length;
      const want = cands.filter((c) => c.inv === inversion % n);
      return (want.length ? want : cands).reduce((best, c) => (Math.abs(mean(c.notes) - center) < Math.abs(mean(best.notes) - center) ? c : best)).notes;
    }
    let best = null;
    for (const c of cands) {
      const cost = handMovement(prev, c.notes) + 0.35 * Math.abs(mean(c.notes) - center);
      if (!best || cost < best.cost) best = { cost, notes: c.notes };
    }
    return best.notes;
  }

  /** Tab positions of a melody: its notes' hand-chosen strings (note.str) are kept. */
  function songMelodyTab(song) {
    return melodyTab(song.melody.map((n) => n.midi), song.melody.map((n) => n.str));
  }

  function writtenChord(chord, notation = "aaa") {
    return notation === "spelled" ? chord.notes : [chord.notes[0]];
  }

  /** One Stradella chord button: its root (pitch class) and row (M, m, 7, d), with its written notes. */
  function buttonChord(root, type) {
    const iv = { M: [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 10], d: [0, 3, 9] }[type];
    const r = ((root % 12) + 12) % 12;
    const base = CHORD_LOW + ((r - CHORD_LOW) % 12 + 12) % 12;
    return { type, root: r, notes: iv.map((i) => base + i) };
  }

  function stradChord(ch) {
    return buttonChord(ch.root, QUALITIES[ch.quality].strad);
  }

  /**
   * The chord buttons that sound a chord: one for the four rows (M m 7 d), or two pressed
   * together for the chords the rows lack, as accordionists do:
   *   maj7 = M + m a third up (C + Em = C E G B)    m7 = m + M a minor third up (Am + C)
   *   6    = M + m a sixth up (C + Am = C E G A)    9  = 7 + m a fifth up (C7 + Gm)
   */
  function stradButtons(ch) {
    const r = ch.root;
    switch (ch.quality) {
      case "maj7": return [buttonChord(r, "M"), buttonChord(r + 4, "m")];
      case "m7": return [buttonChord(r, "m"), buttonChord(r + 3, "M")];
      case "6": return [buttonChord(r, "M"), buttonChord(r + 9, "m")];
      case "9": return [buttonChord(r, "7"), buttonChord(r + 7, "m")];
      default: return [stradChord(ch)];
    }
  }

  // ---------------------------------------------------------------- guitar

  const GUITAR_TUNING = [40, 45, 50, 55, 59, 64]; // E2 A2 D3 G3 B3 E4, index 0 = 6th string

  // Open-position shapes (frets from 6th string to 1st, -1 = not played).
  const OPEN = {
    "0:": [-1, 3, 2, 0, 1, 0], "0:7": [-1, 3, 2, 3, 1, 0], "0:maj7": [-1, 3, 2, 0, 0, 0],
    "2:": [-1, -1, 0, 2, 3, 2], "2:m": [-1, -1, 0, 2, 3, 1], "2:7": [-1, -1, 0, 2, 1, 2], "2:m7": [-1, -1, 0, 2, 1, 1],
    "4:": [0, 2, 2, 1, 0, 0], "4:m": [0, 2, 2, 0, 0, 0], "4:7": [0, 2, 0, 1, 0, 0], "4:m7": [0, 2, 0, 0, 0, 0],
    "5:maj7": [-1, -1, 3, 2, 1, 0],
    "7:": [3, 2, 0, 0, 0, 3], "7:7": [3, 2, 0, 0, 0, 1],
    "9:": [-1, 0, 2, 2, 2, 0], "9:m": [-1, 0, 2, 2, 1, 0], "9:7": [-1, 0, 2, 0, 2, 0], "9:m7": [-1, 0, 2, 0, 1, 0],
    "11:7": [-1, 2, 1, 2, 0, 2],
  };
  // Movable shapes relative to the root fret r: E shape (root on 6th string), A shape (root on 5th).
  const E_SHAPE = {
    "": [0, 2, 2, 1, 0, 0], m: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0],
    maj7: [0, null, 1, 1, 0, null], 6: [0, null, 2, 1, 2, null], m6: [0, null, 1, 0, 2, null],
    sus4: [0, 2, 2, 2, 0, 0], aug: [0, null, 2, 1, 1, null], 9: [0, null, 0, 1, 0, 2],
  };
  const A_SHAPE = {
    "": [null, 0, 2, 2, 2, 0], m: [null, 0, 2, 2, 1, 0], 7: [null, 0, 2, 0, 2, 0], m7: [null, 0, 2, 0, 1, 0],
    maj7: [null, 0, 2, 1, 2, 0], 6: [null, 0, 2, 2, 2, 2], m6: [null, 0, 2, 2, 1, 2],
    dim: [null, 0, 1, 2, 1, null], dim7: [null, 0, 1, 2, 1, 2], m7b5: [null, 0, 1, 0, 1, null],
    aug: [null, 0, 3, 2, 2, 1], sus4: [null, 0, 2, 2, 3, 0], 9: [null, 0, -1, 0, 0, 0],
  };

  /** Guitar voicing for a chord: frets per string (index 0 = 6th string), -1 = muted. */
  function guitarShape(ch) {
    const open = OPEN[`${ch.root}:${ch.quality}`];
    if (open) return open.slice();
    const opts = [];
    for (const [shape, rootString] of [[E_SHAPE, 0], [A_SHAPE, 1]]) {
      const rel = shape[ch.quality];
      if (!rel) continue;
      let r = ((ch.root - GUITAR_TUNING[rootString]) % 12 + 12) % 12;
      if (r + Math.min(...rel.filter((x) => x !== null)) < 1) r += 12; // keep barre shapes off the nut
      opts.push(rel.map((x) => (x === null ? -1 : r + x)));
    }
    if (!opts.length) return guitarShape({ ...ch, quality: QUALITIES[ch.quality].strad === "m" ? "m" : "" });
    opts.sort((a, b) => Math.max(...a) - Math.max(...b));
    return opts[0];
  }

  /** Sounding MIDI of each played string of a shape, as [{string (1..6, 1 = high e), fret, midi}]. */
  function shapeNotes(frets) {
    const out = [];
    frets.forEach((f, i) => {
      if (f >= 0) out.push({ string: 6 - i, fret: f, midi: GUITAR_TUNING[i] + f });
    });
    return out;
  }

  /**
   * Guitar positions for a whole melody, chosen together (a shortest path over all candidate
   * positions) so the hand stays in one place where it can, as a guitarist would play it.
   * Input: *written* MIDI numbers of the melody (null for rests). Guitar music is written an
   * octave above its sound, so a written C4 is played as C3 (5th string, 3rd fret).
   * `fixed` optionally gives, per note, a string chosen by hand (1..6).
   * Output: [{string (1..6, 1 = high e), fret, midi (sounding)} | null].
   *
   * Costs: moving the hand more than a 4-fret stretch is expensive, small moves are cheap,
   * open strings leave the hand where it is, frets above the 12th cost a little extra,
   * and changing strings costs a little (to avoid zig-zag fingerings).
   */
  function melodyTab(written, fixed = []) {
    const midis = written.map((m) => (m === null || m === undefined ? null : m - 12));
    const cands = midis.map((m, k) => {
      if (m === null || m === undefined) return null;
      // a note placed on a string by hand stays there (if the string can play it)
      const want = fixed[k];
      if (want) {
        const fret = m - GUITAR_TUNING[6 - want];
        if (fret >= 0 && fret <= 24) return [{ string: want, fret }];
      }
      const out = [];
      for (let i = 0; i < 6; i++) {
        const fret = m - GUITAR_TUNING[i];
        if (fret >= 0 && fret <= 15) out.push({ string: 6 - i, fret });
      }
      return out.length ? out : [{ string: m < GUITAR_TUNING[0] ? 6 : 1, fret: Math.max(0, m - (m < GUITAR_TUNING[0] ? GUITAR_TUNING[0] : GUITAR_TUNING[5])) }];
    });
    // State = (position on the string, hand position h): the hand covers frets h..h+3. Notes in
    // the window are free; shifting the hand costs 1 plus a bit per fret shifted. Open strings
    // leave the hand where it is. Low positions are slightly preferred, high frets cost more.
    const own = (c) => 0.03 * c.fret + (c.fret > 12 ? 0.6 * (c.fret - 12) : 0);
    const hands = (c) => {
      if (c.fret === 0) return [...Array(12).keys()].map((i) => i + 1);
      const out = [];
      for (let h = Math.max(1, c.fret - 3); h <= c.fret; h++) out.push(h);
      return out;
    };
    const idx = cands.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
    if (!idx.length) return midis.map(() => null);
    let prev = [];
    for (const c of cands[idx[0]]) for (const h of hands(c)) prev.push({ c, h, cost: own(c) + 0.02 * h, back: -1 });
    const layers = [prev];
    for (let k = 1; k < idx.length; k++) {
      const cur = [];
      for (const c of cands[idx[k]]) {
        for (const h of hands(c)) {
          let best = null;
          prev.forEach((p, j) => {
            const shift = Math.abs(h - p.h);
            let t = shift ? 1 + 0.3 * shift : 0;
            if (c.fret === 0 && h !== p.h) return; // an open string never moves the hand
            t += 0.05 * Math.abs(c.string - p.c.string);
            const cost = p.cost + t + own(c);
            if (!best || cost < best.cost) best = { c, h, cost, back: j };
          });
          if (best) cur.push(best);
        }
      }
      layers.push(cur);
      prev = cur;
    }
    let j = prev.reduce((bi, p, i) => (p.cost < prev[bi].cost ? i : bi), 0);
    const out = midis.map(() => null);
    for (let k = idx.length - 1; k >= 0; k--) {
      const st = layers[k][j];
      out[idx[k]] = { string: st.c.string, fret: st.c.fret, midi: midis[idx[k]] };
      j = st.back;
    }
    return out;
  }

  // ---------------------------------------------------------------- durations

  /** Ticks of a duration code: 1 whole, 2 half, 4 quarter, 8 eighth, 16 sixteenth, 32; with dots. */
  function durTicks(code, dots = 0, triplet = false) {
    if (triplet) return (TPQ * 4 * 2) / (code * 3); // two thirds of the value, no dots
    let t = (TPQ * 4) / code;
    let add = t;
    for (let i = 0; i < dots; i++) { add /= 2; t += add; }
    return t;
  }

  const DUR_TABLE = [
    [96, "w", 0], [72, "h", 1], [48, "h", 0], [36, "q", 1], [24, "q", 0],
    [18, "8", 1], [12, "8", 0], [9, "16", 1], [6, "16", 0], [3, "32", 0],
  ];
  // Triplet values: two thirds of a normal value (three in the time of two). With 24 ticks a
  // quarter, every normal length is a multiple of 3 ticks and no triplet length is, so the
  // length alone says whether a note is a triplet: nothing else needs storing.
  const TRIPLET_TABLE = [[64, "w"], [32, "h"], [16, "q"], [8, "8"], [4, "16"]];

  /** Is this length a triplet value (or a sum of them)? */
  function isTriplet(ticks) {
    return ticks % 3 !== 0;
  }

  /** The written (nominal) value of a triplet length: 8 ticks is drawn as an eighth inside a "3". */
  function tripletNominal(ticks) {
    const d = TRIPLET_TABLE.find(([t]) => t === ticks);
    return d ? { vf: d[1], dots: 0, ticks, triplet: true, nominal: (ticks * 3) / 2 } : null;
  }

  /**
   * Split ticks into printable values (largest first): [{vf: "q", dots: 1, ticks: 36}].
   * Triplet lengths come out as triplet values ({vf: "8", ticks: 8, triplet: true}).
   */
  function splitTicks(ticks) {
    const out = [];
    let left = ticks;
    // the triplet part first, so what remains is a normal (multiple-of-3) length
    while (left > 0 && isTriplet(left)) {
      const d = TRIPLET_TABLE.find(([t]) => t <= left && !isTriplet(left - t)) || TRIPLET_TABLE.find(([t]) => t <= left);
      if (!d) break;
      out.push(tripletNominal(d[0]));
      left -= d[0];
    }
    while (left > 0) {
      const d = DUR_TABLE.find(([t]) => t <= left);
      if (!d) break; // remainder smaller than a 32nd: dropped
      out.push({ vf: d[1], dots: d[2], ticks: d[0] });
      left -= d[0];
    }
    return out;
  }

  /** Is this tick count one printable value (no tie needed)? */
  function isSimpleDur(ticks) {
    return DUR_TABLE.some(([t]) => t === ticks) || TRIPLET_TABLE.some(([t]) => t === ticks);
  }

  /**
   * Mark triplet groups in a bar's sequence of printable pieces ({ticks}): consecutive triplet
   * pieces form one "3" bracket, closed when they add up to two of their largest written value
   * (three triplet eighths = one quarter) or when a normal value follows. Sets p.tuplet = group
   * number, p.tupStart and p.tupStop. Returns the groups as arrays of indexes.
   */
  function markTuplets(pieces) {
    const groups = [];
    let cur = null;
    let sum = 0;
    let unit = 0;
    const close = () => { if (cur) { groups.push(cur); cur = null; sum = 0; unit = 0; } };
    pieces.forEach((p, i) => {
      if (!isTriplet(p.ticks)) { close(); return; }
      if (!cur) cur = [];
      cur.push(i);
      sum += p.ticks;
      unit = Math.max(unit, (p.ticks * 3) / 2);
      if (sum % (2 * unit) === 0 || sum % 24 === 0) close();
    });
    close();
    groups.forEach((g, k) => g.forEach((i, j) => {
      pieces[i].tuplet = k;
      pieces[i].tupStart = j === 0;
      pieces[i].tupStop = j === g.length - 1;
    }));
    return groups;
  }

  R.theory = { buttonChord, stradButtons, chordTones, voicings, handMovement, rhVoicing, isTriplet, tripletNominal, markTuplets, songMelodyTab, identifyChord, writtenChord, TPQ, KEY_NAMES, keyAlterations, spell, parsePitch, pitchName, pcName, QUALITIES, parseChord, chordName, BASS_LOW, CHORD_LOW, bassMidi, bassPc, stradChord, GUITAR_TUNING, guitarShape, shapeNotes, melodyTab, durTicks, splitTicks, isSimpleDur };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
