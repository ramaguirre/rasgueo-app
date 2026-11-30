// LilyPond export and import.
//
// Export writes a complete .ly file (LilyPond 2.24): chord names, melody, and the accordion
// left hand in American notation (chords above the middle line with M/m/7/d, counterbass
// with a dash below) or the guitar part as tablature. Running `lilypond song.ly` makes a PDF.
//
// Import reads common hand-written LilyPond: \relative or absolute pitches, durations, dots,
// ties, rests, \partial, \time, \key, \tempo, \tuplet / \times, and \chordmode blocks.
// A file exported by rasgueo also carries its settings in a "% rasgueo:" comment line.

(function (R) {
  "use strict";

  const { TPQ, spell, parseChord, splitTicks, durTicks, KEY_NAMES, melodyTab, guitarShape, writtenChord, songMelodyTab, markTuplets } = R.theory;
  const { layout, melodyBars, newSong, barStarts, syllables, lyricsText, rhChords, rhAnchorsOut, rhAnchorsIn } = R.model;
  const { barSteps, resolveSteps, barTicks, stepButtons } = R.patterns;

  const LILY_DUR = { w: "1", h: "2", q: "4", 8: "8", 16: "16", 32: "32" };
  const LILY_QUAL = { "": "", m: ":m", 7: ":7", m7: ":m7", maj7: ":maj7", 6: ":6", m6: ":m6", dim: ":dim", dim7: ":dim7", m7b5: ":m7.5-", aug: ":aug", sus4: ":sus4", 9: ":9" };

  function lilyPitch(midi, fifths, withOctave = true) {
    const s = spell(midi, fifths);
    let n = s.letter.toLowerCase() + (s.alter > 0 ? "is".repeat(s.alter) : "es".repeat(-s.alter));
    if (!withOctave) return n;
    const o = s.octave - 3;
    return n + (o > 0 ? "'".repeat(o) : ",".repeat(-o));
  }

  function lilyLen(ticks) {
    const simple = splitTicks(ticks);
    if (simple.length === 1) return LILY_DUR[simple[0].vf] + ".".repeat(simple[0].dots);
    if (ticks % TPQ === 0) return `4*${ticks / TPQ}`;
    if (ticks % (TPQ / 2) === 0) return `8*${ticks / (TPQ / 2)}`;
    if (ticks % (TPQ / 4) === 0) return `16*${ticks / (TPQ / 4)}`;
    return `1*${ticks}/${TPQ * 4}`; // any other length (e.g. a triplet span) as a fraction of a whole
  }

  /** LilyPond marks of melody note i: "-." staccato, "-3" fingering, "(" / ")" slur start / end. */
  function articulation(song, i) {
    const n = song.melody[i];
    let prev = null;
    for (let k = i - 1; k >= 0; k--) if (song.melody[k].midi !== null) { prev = song.melody[k]; break; }
    return (n.stacc ? "-." : "") + (n.finger ? `-${n.finger}` : "") + (prev?.slur && !n.slur ? ")" : "") + (n.slur && !prev?.slur ? "(" : "");
  }

  /** Wrap the tokens of triplet pieces in "\\tuplet 3/2 { ... }" (pieces carry tupStart / tupStop). */
  function tuplets(toks, pieces) {
    return toks.map((t, i) => (pieces[i]?.tupStart ? "\\tuplet 3/2 { " : "") + t + (pieces[i]?.tupStop ? " }" : "")).join(" ");
  }

  /** A bar's steps cut into printable pieces, with triplet brackets marked across the bar. */
  function stepPieces(steps) {
    const out = [];
    for (const s of steps) {
      const parts = splitTicks(s.dur);
      parts.forEach((d, k) => out.push({ s, k, d, ticks: d.ticks, n: parts.length }));
    }
    markTuplets(out);
    return out;
  }

  function str(s) {
    return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }

  function keyLily(fifths) {
    const n = KEY_NAMES[fifths];
    const l = n[0].toLowerCase() + (n[1] === "#" ? "is" : n[1] === "b" ? "es" : "");
    return `\\key ${l} \\major`;
  }

  /** Song -> LilyPond text. */
  function toLilyPond(song) {
    layout(song);
    const fifths = song.key;
    const mel = melodyBars(song);
    const extra = {
      mode: song.mode, pattern: song.pattern, guitarPattern: song.guitarPattern, latin: song.latin, tab: song.tab, diagrams: song.diagrams, bassNotation: song.bassNotation, rh: song.rh, rhInversion: song.rhInversion, rhRegister: song.rhRegister, minBars: song.minBars || undefined,
      melodyStrings: song.melody.some((n) => n.str) ? song.melody.map((n) => n.str || 0) : undefined,
      customPatterns: song.customPatterns,
      bars: song.bars.map((b) => ({ bass: b.bass, guitar: b.guitar, pattern: b.pattern, guitarPattern: b.guitarPattern, rhAnchors: rhAnchorsOut(b), rh: b.rh || undefined, rhSteps: b.rhSteps || undefined })),
    };
    const partial = song.pickup ? `\\partial ${lilyLen(song.pickup)} ` : "";
    let out = '\\version "2.24.0"\n';
    out += `% rasgueo: ${JSON.stringify(extra)}\n`;
    out += `\\header {\n  title = ${str(song.title)}\n${song.composer ? `  composer = ${str(song.composer)}\n` : ""}  tagline = ##f\n}\n\n`;
    out += `global = { ${keyLily(fifths)} \\time ${song.time[0]}/${song.time[1]} \\tempo 4 = ${song.tempo} }\n\n`;

    // melody
    out += "melodia = {\n  \\clef treble \\global " + partial + "\n";
    mel.forEach((pieces, b) => {
      const rc = repeatCommands(song, b);
      out += "  " + (rc ? rc + " " : "") + tuplets(pieces.map((p) => (p.rest ? "r" : lilyPitch(p.midi, fifths)) + LILY_DUR[p.vf] + ".".repeat(p.dots) + (p.first && !p.rest ? articulation(song, p.index) : "") + (p.tie ? "~" : "")), pieces) + " |\n";
    });
    const rcEnd = repeatCommands(song, mel.length);
    if (rcEnd) out += "  " + rcEnd + "\n";
    out += "}\n\n";

    // chords
    out += "acordes = \\chordmode {\n  \\set chordChanges = ##t " + partial + "\n";
    const starts = barStarts(song);
    const events = [];
    song.bars.forEach((bar, b) => bar.chords.forEach((c) => events.push({ t: starts[b] + c.t, sym: c.sym })));
    const total = starts[starts.length - 1] + song.barLengths[song.barLengths.length - 1];
    let t = 0;
    const parts = [];
    if (events.length && events[0].t > 0) { parts.push(`s${lilyLen(events[0].t)}`); t = events[0].t; }
    events.forEach((e, i) => {
      const end = i + 1 < events.length ? events[i + 1].t : total;
      const ch = parseChord(e.sym);
      if (!ch || end <= e.t) return;
      let name = lilyPitch(ch.root, fifths, false) + lilyLen(end - e.t) + LILY_QUAL[ch.quality];
      if (ch.bass !== null) name += "/" + lilyPitch(ch.bass, fifths, false);
      parts.push(name);
      t = end;
    });
    if (!events.length) parts.push(`s${lilyLen(total)}`);
    out += "  " + parts.join(" ") + "\n}\n\n";

    if (song.mode === "guitar") {
      const tabPos = songMelodyTab(song);
      out += "guitarra = {\n  \\global " + partial + "\n";
      song.barLengths.forEach((len, b) => {
        out += "  " + (song.tab === "melody" ? melodyTabBar(mel[b], fifths, tabPos) : guitarBar(song, b, fifths)) + " |\n";
      });
      out += "}\n\n";
      const diag = song.diagrams !== false;
      if (diag) out += storeDiagrams(song) + "\n";
      out += "\\score {\n  <<\n    \\new ChordNames \\acordes\n" + (diag ? "    \\new FretBoards \\acordes\n" : "") + "    \\new Staff \\melodia" + addLyrics(song) + "\n";
      out += "    \\new TabStaff \\with { stringTunings = #guitar-tuning } { \\tabFullNotation \\guitarra }\n  >>\n  \\layout { }\n  \\midi { }\n}\n";
    } else {
      out += "izquierda = {\n  \\clef bass \\global " + partial + "\n";
      song.barLengths.forEach((len, b) => (out += "  " + accordionBar(song, b, fifths) + " |\n"));
      out += "}\n\n";
      const rh = R.model.hasRh(song) ? rhChords(song) : null;
      if (rh) {
        // right-hand chords: a second voice on the treble staff, silent spacers where it rests
        out += "derecha = {\n  \\global " + partial + "\n";
        rh.forEach((steps) => {
          const pieces = [];
          steps.forEach((st) => { const parts = splitTicks(st.dur); parts.forEach((d, k) => pieces.push({ st, d, k, n: parts.length, ticks: d.ticks })); });
          markTuplets(pieces);
          const toks = pieces.map(({ st, d, k, n }) => {
            const dur = LILY_DUR[d.vf] + ".".repeat(d.dots);
            if (!st.notes) return "s" + dur;
            return `<${st.notes.map((m) => lilyPitch(m, fifths)).join(" ")}>${dur}${k < n - 1 ? "~" : ""}`;
          });
          out += "  " + tuplets(toks, pieces) + " |\n";
        });
        out += "}\n\n";
      }
      const lyr = lyricTokens(song);
      const treble = rh
        ? "\\new Staff << \\new Voice = \"mel\" { \\voiceOne \\melodia } \\new Voice { \\voiceTwo \\derecha } >>" + (lyr ? `\n      \\new Lyrics \\lyricsto "mel" { ${lyr} }` : "")
        : "\\new Staff \\melodia" + addLyrics(song);
      out += "\\score {\n  <<\n    \\new ChordNames \\acordes\n    \\new PianoStaff \\with { instrumentName = \"Acordeón\" } <<\n";
      out += "      " + treble + "\n      \\new Staff \\izquierda\n    >>\n  >>\n  \\layout { }\n  \\midi { }\n}\n";
    }
    return out;
  }

  /**
   * Repeat marks at the barline before bar b (b = number of bars: the final barline), as one
   * LilyPond \\set Score.repeatCommands, which maps one to one onto rasgueo's per-bar marks.
   */
  function repeatCommands(song, b) {
    const prev = song.bars[b - 1];
    const cur = song.bars[b];
    const cmds = [];
    if (prev?.repeatEnd) cmds.push("end-repeat");
    if (prev?.ending && prev.ending !== cur?.ending) cmds.push("(volta #f)");
    if (cur?.repeatStart) cmds.push("start-repeat");
    if (cur?.ending && cur.ending !== prev?.ending) cmds.push(`(volta "${cur.ending}.")`);
    return cmds.length ? `\\set Score.repeatCommands = #'(${cmds.join(" ")})` : "";
  }

  /** " \\addlyrics { "Ca" -- "mi" ... }" for the song's lyrics, or "" (LilyPond skips rests and tied notes itself). */
  function lyricTokens(song) {
    const syl = syllables(song.lyrics);
    if (!syl.length) return "";
    return syl.map((x) => (x ? str(x.text) + (x.syllabic === "begin" || x.syllabic === "middle" ? " --" : "") : "_")).join(" ");
  }

  function addLyrics(song) {
    const lyr = lyricTokens(song);
    return lyr ? ` \\addlyrics { ${lyr} }` : "";
  }

  /**
   * Teach LilyPond the editor's guitar shapes, so its FretBoards draw the same fingerings
   * (LilyPond would otherwise use its own table, e.g. a different F or B7).
   */
  function storeDiagrams(song) {
    const seen = new Map();
    for (const bar of song.bars) {
      for (const c of bar.chords) {
        const ch = parseChord(c.sym);
        if (!ch) continue;
        const name = lilyPitch(ch.root, song.key, false) + LILY_QUAL[ch.quality];
        if (seen.has(name)) continue;
        const terse = guitarShape(ch).map((f) => (f < 0 ? "x" : f === 0 ? "o" : String(f))).join(";") + ";";
        seen.set(name, terse);
      }
    }
    let out = "";
    for (const [name, terse] of seen) out += `\\storePredefinedDiagram #default-fret-table \\chordmode { ${name} } #guitar-tuning "${terse}"\n`;
    return out;
  }

  function accordionBar(song, b, fifths) {
    const steps = resolveSteps(song, b, barSteps(song, b, "accordion"), "accordion");
    const pieces = stepPieces(steps);
    const toks = pieces.map(({ s, k, d, n }) => {
      const dur = LILY_DUR[d.vf] + ".".repeat(d.dots);
      const tie = s.kind !== "S" && k < n - 1 ? "~" : "";
      if (s.kind === "S") return "r" + dur;
      // every button of the step as one chord: notes, row letters above (M+m), counterbass dash below
      const btns = stepButtons(s);
      const chords = btns.filter((q) => q.kind === "C");
      const midis = [...new Set(btns.flatMap((q) => (q.kind === "C" ? writtenChord(q.chord, song.bassNotation) : [q.midi])))].sort((a, z) => a - z);
      const marks = k === 0 ? (s.finger ? `-${s.finger}` : "") + (chords.length ? `^"${chords.map((c) => c.chord.type).join("+")}"` : "") + (btns.some((q) => q.kind === "T") ? '_"—"' : "") : "";
      return (midis.length > 1 ? `<${midis.map((m) => lilyPitch(m, fifths)).join(" ")}>` : lilyPitch(midis[0], fifths)) + dur + tie + marks;
    });
    return tuplets(toks, pieces);
  }

  function guitarBar(song, b, fifths) {
    const steps = resolveSteps(song, b, barSteps(song, b, "guitar"), "guitar");
    const pieces = stepPieces(steps);
    const toks = pieces.map(({ s, k, d }) => {
      const dur = LILY_DUR[d.vf] + ".".repeat(d.dots);
      if (s.kind === "S" || k > 0) return "r" + dur;
      const notes = s.strings.slice().sort((a, c) => c.string - a.string).map((n) => `${lilyPitch(n.midi, fifths)}\\${n.string}`).join(" ");
      const mark = s.kind === "v" ? '^"↓"' : s.kind === "^" ? '^"↑"' : "";
      return (s.kind === "X" ? "\\xNote " : "") + `<${notes}>${dur}${mark}`;
    });
    return tuplets(toks, pieces);
  }

  function melodyTabBar(pieces, fifths, tabPos) {
    // the string number (\\2) makes LilyPond use the same positions as the editor
    // sounding pitch (an octave below the written melody) plus the string number
    return tuplets(pieces.map((p) => (p.rest ? "r" : lilyPitch(tabPos[p.index].midi, fifths)) + LILY_DUR[p.vf] + ".".repeat(p.dots) + (p.rest ? "" : `\\${tabPos[p.index].string}`) + (p.tie ? "~" : "")), pieces);
  }

  // ---------------------------------------------------------------- import

  const PC = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
  const QUAL_FROM_LILY = { "": "", m: "m", 7: "7", m7: "m7", maj7: "maj7", maj: "maj7", 6: "6", m6: "m6", dim: "dim", dim7: "dim7", "m7.5-": "m7b5", aug: "aug", sus4: "sus4", sus: "sus4", 9: "9", "5": "", "1.5": "" };

  function stripComments(text) {
    return text.replace(/%\{[\s\S]*?%\}/g, " ").replace(/%[^\n]*/g, " ");
  }

  function alterOf(acc) {
    // dutch: is = sharp, es / s = flat (as, es)
    let a = 0;
    const re = /is|es|s/g;
    let m;
    while ((m = re.exec(acc))) a += m[0] === "is" ? 1 : -1;
    return a;
  }

  /** Find `name = ... { ... }` or `\keyword { ... }` blocks, returning their inner text. */
  function blocks(text) {
    const out = [];
    const re = /(?:([A-Za-z]+)\s*=\s*)?((?:\\[A-Za-z]+(?:\s+[a-g](?:is|es|s)*[',]*)?\s*)*)\{/g;
    let m;
    while ((m = re.exec(text))) {
      const start = m.index + m[0].length;
      let depth = 1;
      let i = start;
      while (i < text.length && depth) { if (text[i] === "{") depth++; else if (text[i] === "}") depth--; i++; }
      const before = text.slice(Math.max(0, m.index - 60), m.index + m[0].length - 1);
      const lyric = /\\(addlyrics|lyricmode|lyricsto\s*(?:"[^"]*"|#?\S+))\s*$/.test(before) || /\\(addlyrics|lyricmode)/.test(m[2] || "");
      out.push({ name: m[1] || "", prefix: m[2] || "", body: text.slice(start, i - 1), at: m.index, lyric });
      re.lastIndex = m[1] ? i : start; // named blocks are taken whole; others are searched inside too
    }
    return out;
  }

  function parseMusic(body, prefix) {
    const notes = [];
    let relMatch = /\\relative\s+([a-g](?:is|es|s)*)([',]*)/.exec(prefix + " " + body.slice(0, 40));
    let relative = /\\relative/.test(prefix) || /^\s*\\relative/.test(body);
    let prev = relMatch ? 48 + PC[relMatch[1][0]] + 12 * octMarks(relMatch[2]) : 48;
    let prevLetter = relMatch ? "cdefgab".indexOf(relMatch[1][0]) : 0;
    let prevOct = Math.floor(prev / 12);
    let dur = TPQ;
    let scale = [];
    const info = {};
    const NB = String.raw`(?<![A-Za-z\\])`; // a note name is a whole word: "treble" holds no notes
    const tok = new RegExp([
      String.raw`\\(?<tup>tuplet|times)\s+(?<tn>\d+)\/(?<td>\d+)\s*\{`,
      String.raw`\\partial\s+(?<pn>\d+)(?<pd>\.*)(?:\*(?<pm>\d+))?`,
      String.raw`\\time\s+(?<tb>\d+)\/(?<tt>\d+)`,
      String.raw`\\key\s+(?<kn>[a-g](?:is|es|s)*)\s*\\(?<km>major|minor)`,
      String.raw`\\tempo\s+(?:"[^"]*"\s*)?(?<mb>\d+)\.?\s*=\s*(?<mv>\d+)`,
      String.raw`\\clef\s+"?[A-Za-z_^0-9]+"?`,
      String.raw`\\set\s+Score\.repeatCommands\s*=\s*#'\((?<rc>(?:[^()]|\([^()]*\))*)\)`,
      String.raw`\\bar\s+"(?<bar>[^"]*)"`,
      String.raw`\\repeat\s+(?:volta|unfold|percent|segno)\s+(?<rep>\d+)\s*\{`,
      String.raw`\\alternative\s*\{`,
      String.raw`\\[A-Za-z]+(?:\s*=\s*#?\S+)?`,
      String.raw`<<|>>`,
      String.raw`<(?<ch>[^<>]*)>(?<cd>\d*)(?<cdot>\.*)(?<ctie>~?)`,
      NB + String.raw`(?<nl>[a-g])(?<na>(?:is|es|s)*)(?![A-Za-z])(?<no>[',]*)[!?]?(?:=[',]*)?(?<nd>\d*)(?<ndot>\.*)(?:\*(?<nm>\d+)(?:\/(?<nv>\d+))?)?(?<ntie>~?)`,
      NB + String.raw`(?<r>[rRs])(?![A-Za-z])(?<rd>\d*)(?<rdot>\.*)(?:\*(?<rm>\d+))?`,
      String.raw`(?<art>-\.)`,
      String.raw`(?<fing>[-^_](?<fd>[1-5])(?![0-9]))`,
      String.raw`(?<sl>[()])`,
      String.raw`"(?:[^"\\]|\\.)*"`,
      String.raw`[{}|~]`,
    ].join("|"), "g");
    let m;
    const pitchOf = (letter, acc, marks) => {
      const L = "cdefgab".indexOf(letter);
      let oct;
      if (relative) {
        // nearest: the letter step from the previous note is at most a fourth
        let diff = L - prevLetter;
        if (diff > 3) diff -= 7;
        if (diff < -3) diff += 7;
        const abs = prevOct * 7 + prevLetter + diff + 7 * octMarks(marks);
        oct = Math.floor(abs / 7);
        prevLetter = L;
        prevOct = oct;
      } else oct = 4 + octMarks(marks); // absolute: c is C3 = MIDI 48 = 4 * 12
      return oct * 12 + PC[letter] + alterOf(acc);
    };
    const ticksOf = (num, dots, mul = 1, divi = 1) => {
      if (num) dur = durTicks(parseInt(num, 10), dots.length);
      let t = (dur * mul) / divi;
      for (const sc of scale) t *= sc;
      return Math.round(t);
    };
    // every "{" opens a frame: plain, tuplet, repeat, alternatives or one alternative
    const frames = [];
    const markers = []; // {t, type: repeatStart | repeatEnd | endingStart | endingStop, n}
    const pos = () => notes.reduce((a, n) => a + n.dur, 0);
    const nextIs = (re) => re.test(body.slice(tok.lastIndex));
    while ((m = tok.exec(body))) {
      const s = m[0];
      const g = m.groups;
      if (g.tup) {
        frames.push({ kind: "tuplet" });
        const [n, d] = [parseInt(g.tn, 10), parseInt(g.td, 10)];
        scale.push(g.tup === "tuplet" ? d / n : n / d); // \tuplet 3/2 = three in the time of two
        continue;
      }
      if (g.rc !== undefined) {
        // \set Score.repeatCommands = #'(end-repeat (volta #f) start-repeat (volta "2."))
        if (/end-repeat/.test(g.rc)) markers.push({ t: pos(), type: "repeatEnd" });
        if (/\(volta\s+#f\)/.test(g.rc)) markers.push({ t: pos(), type: "endingStop" });
        if (/start-repeat/.test(g.rc)) markers.push({ t: pos(), type: "repeatStart" });
        const v = /\(volta\s+"[^"\d]*(\d+)/.exec(g.rc);
        if (v) markers.push({ t: pos(), type: "endingStart", n: parseInt(v[1], 10) });
        continue;
      }
      if (g.bar !== undefined) {
        if (g.bar.includes(":|") || g.bar.includes(":..:")) markers.push({ t: pos(), type: "repeatEnd" });
        if (g.bar.includes("|:") || g.bar.includes(":..:")) markers.push({ t: pos(), type: "repeatStart" });
        continue;
      }
      if (g.rep !== undefined) { markers.push({ t: pos(), type: "repeatStart" }); frames.push({ kind: "repeat" }); continue; }
      if (/^\\alternative/.test(s)) { frames.push({ kind: "alts", count: 0 }); continue; }
      if (g.pn) { info.partial = durTicks(parseInt(g.pn, 10), g.pd.length) * (g.pm ? parseInt(g.pm, 10) : 1); continue; }
      if (g.tb) { info.time = [parseInt(g.tb, 10), parseInt(g.tt, 10)]; continue; }
      if (g.kn) {
        let pc = (PC[g.kn[0]] + alterOf(g.kn.slice(1)) + 12) % 12;
        if (g.km === "minor") pc = (pc + 3) % 12;
        info.key = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5][pc];
        continue;
      }
      if (g.mb) { info.tempo = Math.round((parseInt(g.mv, 10) * 4) / parseInt(g.mb, 10)); continue; }
      if (s === "{") {
        const top = frames[frames.length - 1];
        if (top?.kind === "alts") {
          top.count++;
          markers.push({ t: pos(), type: "endingStart", n: top.count });
          frames.push({ kind: "alt" });
        } else frames.push({ kind: "plain" });
        continue;
      }
      if (s === "}") {
        const f = frames.pop();
        if (f?.kind === "tuplet") scale.pop();
        if (f?.kind === "repeat" && !nextIs(/^\s*\\alternative\b/)) markers.push({ t: pos(), type: "repeatEnd" });
        if (f?.kind === "alt") {
          const lastAlt = nextIs(/^\s*\}/);
          if (!lastAlt) markers.push({ t: pos(), type: "repeatEnd" }); // every alternative but the last goes back
          markers.push({ t: pos(), type: "endingStop" });
        }
        continue;
      }
      if (g.ch !== undefined) {
        // a chord <c e g>: keep its top note for the melody; in \relative the first note sets the reference
        const inner = [...g.ch.matchAll(/([a-g])((?:is|es|s)*)([',]*)/g)];
        if (!inner.length) continue;
        const saveL = prevLetter, saveO = prevOct;
        const pitches = inner.map((x) => pitchOf(x[1], x[2], x[3]));
        if (relative) { prevLetter = saveL; prevOct = saveO; pitchOf(inner[0][1], inner[0][2], inner[0][3]); }
        notes.push({ midi: Math.max(...pitches), dur: ticksOf(g.cd, g.cdot), tie: g.ctie === "~" });
        continue;
      }
      if (g.nl) {
        const midi = pitchOf(g.nl, g.na, g.no);
        notes.push({ midi, dur: ticksOf(g.nd, g.ndot, g.nm ? parseInt(g.nm, 10) : 1, g.nv ? parseInt(g.nv, 10) : 1), tie: g.ntie === "~" });
        continue;
      }
      if (g.r) {
        if (g.r === "R" && !g.rd) continue;
        notes.push({ midi: null, dur: ticksOf(g.rd, g.rdot, g.rm ? parseInt(g.rm, 10) : 1), tie: false });
        continue;
      }
      if (s === "~" && notes.length) notes[notes.length - 1].tie = true;
      // marks after a note belong to that note
      const last = notes[notes.length - 1];
      if (g.art && last) last.stacc = true;
      if (g.fd && last) last.finger = parseInt(g.fd, 10);
      if (g.sl && last) { if (g.sl === "(") last.ss = true; else last.se = true; }
    }
    return { notes, info, markers };
  }

  function octMarks(marks) {
    let o = 0;
    for (const c of marks || "") o += c === "'" ? 1 : c === "," ? -1 : 0;
    return o;
  }

  function parseChordmode(body) {
    const out = [];
    let t = 0;
    let dur = TPQ * 4;
    const re = /(?<![A-Za-z\\])([a-g])((?:is|es)*|s?)(?![A-Za-z])(\d*)(\.*)(?:\*(\d+)(?:\/(\d+))?)?(?::([^\s/}]*))?(?:\/\+?([a-g])((?:is|es)*|s?))?|(?<![A-Za-z\\])([rRs])(?![A-Za-z])(\d*)(\.*)(?:\*(\d+))?|\\partial\s+(\d+)(\.*)(?:\*(\d+))?|\\[A-Za-z]+(?:\s+[a-zA-Z]+\s*=\s*#\S+)?/g;
    let m;
    while ((m = re.exec(body))) {
      if (m[0].startsWith("\\")) continue;
      if (m[1]) {
        if (m[3]) dur = durTicks(parseInt(m[3], 10), m[4].length);
        const len = (dur * (m[5] ? parseInt(m[5], 10) : 1)) / (m[6] ? parseInt(m[6], 10) : 1);
        const root = (PC[m[1]] + alterOf(m[2]) + 12) % 12;
        const qual = QUAL_FROM_LILY[(m[7] || "").replace(/^maj7?$/, "maj7")] ?? (m[7]?.startsWith("m") ? "m" : (m[7] || "").includes("7") ? "7" : "");
        const names = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
        let sym = names[root] + qual;
        if (m[8]) sym += "/" + names[(PC[m[8]] + alterOf(m[9]) + 12) % 12];
        out.push({ t, sym });
        t += len;
      } else if (m[10]) {
        if (m[11]) dur = durTicks(parseInt(m[11], 10), m[12].length);
        t += dur * (m[13] ? parseInt(m[13], 10) : 1);
      }
    }
    return out;
  }

  /** LilyPond text -> song. */
  function fromLilyPond(text) {
    const extraLine = /^%\s*rasgueo:\s*(\{.*\})\s*$/m.exec(text);
    let extra = null;
    if (extraLine) { try { extra = JSON.parse(extraLine[1]); } catch { /* ignore */ } }
    const clean = stripComments(text);
    const song = newSong();
    const title = /title\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(clean);
    if (title) song.title = title[1].replace(/\\(.)/g, "$1");
    const comp = /composer\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(clean);
    if (comp) song.composer = comp[1].replace(/\\(.)/g, "$1");

    const all = blocks(clean);
    const chordBlocks = all.filter((b) => /\\chordmode/.test(b.prefix));
    const lyricBlocks = all.filter((b) => b.lyric);
    const music = all.filter((b) => !b.lyric && !/\\(chordmode|header|layout|midi|paper|lyricmode|addlyrics|drummode|figuremode|with)\b/.test(b.prefix) && !/^(header|layout|midi|paper)$/.test(b.name));
    // global settings can live in their own block (global = { \key ... \time ... })
    const settings = {};
    for (const b of music) Object.assign(settings, parseMusic(b.body, b.prefix).info);
    // the melody: the first block with pitched notes that is not in the bass clef
    let melody = null;
    for (const b of music) {
      if (/\\clef\s+"?bass/.test(b.body)) continue;
      if (/\\(new|context)\s/.test(b.body) && /\\new/.test(b.body)) continue; // the score block itself
      const r = parseMusic(b.body, b.prefix);
      if (r.notes.some((n) => n.midi !== null)) { melody = r; break; }
    }
    if (!melody) {
      // a file with only a \score { \new Staff { ... } }: take the first inner block with notes
      for (const b of all) {
        if (b.lyric) continue;
        const r = parseMusic(b.body, b.prefix);
        if (r.notes.some((n) => n.midi !== null) && !/\\clef\s+"?bass/.test(b.body)) { melody = r; break; }
      }
    }
    if (!melody && !chordBlocks.length) throw new Error("No encontré notas ni acordes en el archivo LilyPond.");
    const info = { ...settings, ...(melody?.info || {}) };
    if (info.time) song.time = info.time;
    if (info.key !== undefined) song.key = info.key;
    if (info.tempo) song.tempo = info.tempo;
    if (info.partial && info.partial < barTicks(song.time)) song.pickup = info.partial;
    song.melody = [];
    for (const n of melody?.notes || []) {
      const last = song.melody[song.melody.length - 1];
      if (last && last.tie && last.midi === n.midi && n.midi !== null) { last.dur += n.dur; last.tie = n.tie; if (n.se) last.se = true; continue; }
      if (last && last.midi === null && n.midi === null) { last.dur += n.dur; continue; }
      const keep = {};
      for (const k of ["tie", "stacc", "finger", "ss", "se"]) if (n[k]) keep[k] = n[k];
      song.melody.push({ midi: n.midi, dur: n.dur, ...keep });
    }
    // slur "(" ... ")" -> "slur to the next note" flags
    const marks = {};
    song.melody.forEach((n, i) => { if (n.ss || n.se) marks[i] = { start: !!n.ss, stop: !!n.se }; });
    R.musicxml.applySlurMarks(song.melody, marks);
    song.melody.forEach((n) => { delete n.tie; delete n.ss; delete n.se; });
    while (song.melody.length && song.melody[song.melody.length - 1].midi === null) song.melody.pop();
    layout(song);

    if (chordBlocks.length) {
      const chords = parseChordmode(chordBlocks[0].body);
      const total = chords.length ? chords[chords.length - 1].t + 1 : 0;
      song.bars.forEach((b) => (b.chords = []));
      // make sure there are bars up to the last chord
      while (barStarts(song).slice(-1)[0] < total) { song.bars.push({ chords: [], bass: null, guitar: null, pattern: undefined }); song.bars[song.bars.length - 1]._keep = true; layout(song); }
      const starts = barStarts(song);
      for (const c of chords) {
        let b = starts.length - 1;
        while (b > 0 && starts[b] > c.t) b--;
        song.bars[b].chords.push({ t: c.t - starts[b], sym: c.sym });
      }
      song.bars.forEach((b) => delete b._keep);
    }
    if (lyricBlocks.length) song.lyrics = parseLyrics(lyricBlocks[0].body);
    applyMarkers(song, melody?.markers || []);
    if (extra) {
      for (const k of ["mode", "pattern", "guitarPattern", "latin", "tab", "diagrams", "bassNotation", "rh", "rhInversion", "rhRegister", "minBars", "customPatterns"]) if (extra[k] !== undefined) song[k] = extra[k];
      (extra.bars || []).forEach((eb, i) => { if (song.bars[i]) Object.assign(song.bars[i], eb); });
      rhAnchorsIn(song);
    }
    // strings chosen by hand for the melody tab (only if the notes still line up one to one)
    if (extra?.melodyStrings?.length === song.melody.length) {
      extra.melodyStrings.forEach((st, i) => { if (st) song.melody[i].str = st; });
    }
    return layout(song);
  }

  /** Put repeat and ending markers (at tick positions) on the bars they belong to. */
  function applyMarkers(song, markers) {
    if (!markers.length) return;
    const total = Math.max(...markers.map((m) => m.t));
    while (barStarts(song).slice(-1)[0] + song.barLengths[song.barLengths.length - 1] < total) {
      song.bars.push({ chords: [], bass: null, guitar: null, repeatStart: true });
      layout(song);
      delete song.bars[song.bars.length - 1].repeatStart;
    }
    const starts = barStarts(song);
    const barAtT = (t) => { let b = 0; starts.forEach((st, i) => { if (st <= t) b = i; }); return b; };
    const barBefore = (t) => barAtT(Math.max(0, t - 1));
    let open = null;
    for (const m of markers) {
      if (m.type === "repeatStart") song.bars[barAtT(m.t)].repeatStart = true;
      if (m.type === "repeatEnd" && m.t > 0) song.bars[barBefore(m.t)].repeatEnd = true;
      if (m.type === "endingStart") open = { n: m.n, t: m.t };
      if (m.type === "endingStop" && open) {
        for (let b = barAtT(open.t); b <= barBefore(m.t); b++) song.bars[b].ending = open.n;
        open = null;
      }
    }
    if (open) for (let b = barAtT(open.t); b < song.bars.length && starts[b] < total; b++) song.bars[b].ending = open.n;
  }

  /** LilyPond lyrics ("Ca -- mi -- no _ "dos" __") -> rasgueo text ("Ca-mi-no _ dos"). */
  function parseLyrics(body) {
    const toks = body.match(/"(?:[^"\\]|\\.)*"|\\[A-Za-z]+(?:\s*#?\S+)?|\S+/g) || [];
    const list = [];
    let join = false;
    for (const t of toks) {
      if (t.startsWith("\\") || t === "__" || t === "{" || t === "}") continue;
      if (t === "--") { join = true; continue; }
      if (t === "_") { list.push(null); join = false; continue; }
      const word = t.startsWith('"') ? t.slice(1, -1).replace(/\\(.)/g, "$1") : t.replace(/\d+\.*$/, "");
      if (join && list.length && list[list.length - 1]) {
        const prev = list[list.length - 1];
        prev.syllabic = prev.syllabic === "single" ? "begin" : prev.syllabic === "end" ? "middle" : prev.syllabic;
        list.push({ text: word, syllabic: "end" });
      } else list.push({ text: word, syllabic: "single" });
      join = false;
    }
    return lyricsText(list);
  }

  R.lilypond = { toLilyPond, fromLilyPond };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
