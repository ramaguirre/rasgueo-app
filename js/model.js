// The song: what is saved, plus the derived layout (bar lengths, melody split into bars).
//
// The melody is one flat list of notes for the whole song, so inserting or deleting a note
// reflows everything after it, like typing text. Bars are computed from it, and notes that
// cross a barline are drawn as tied pieces. Chords, patterns and hand edits of the
// accompaniment live per bar.

(function (R) {
  "use strict";

  const { splitTicks, parseChord, chordName, markTuplets } = R.theory;
  const { barTicks, beatTicks } = R.patterns;

  const MIN_BARS = 8;

  function newSong() {
    return layout({
      version: 1,
      title: "Sin título",
      composer: "",
      tempo: 100,
      time: [3, 4],
      key: 0,
      pickup: 0,
      mode: "accordion",
      pattern: "vals",
      guitarPattern: "vals",
      latin: false,
      diagrams: true, // chord diagrams above the guitar part
      bassNotation: "aaa", // accordion chords: "aaa" (one note + letter) or "spelled" (all the notes)
      tab: "accomp", // guitar tablature: "accomp" (the strumming), "melody", or "none"
      melody: [],
      lyrics: "",
    rh: "off", // add right-hand chords when a progression is applied: "off" | "on"
    rhInversion: 0, // inversion of the first right-hand chord (0 root position, 1 first, 2 second, 3 third)
    rhRegister: "mid", // "low" | "mid" | "high"

      bars: [],
      customPatterns: [],
    });
  }

  /** What is written to disk: the song without derived fields. */
  function serialize(song) {
    const { barLengths, ...rest } = song; // eslint-disable-line no-unused-vars
    return JSON.stringify(rest, null, 1);
  }

  function deserialize(text) {
    const s = JSON.parse(text);
    const base = newSong();
    const song = layout({ ...base, ...s, bars: s.bars || [], melody: s.melody || [] });
    return song;
  }

  function melodyTicks(song) {
    return song.melody.reduce((a, n) => a + n.dur, 0);
  }

  /**
   * Recompute bar lengths and make sure there are enough bars for the melody and chords
   * (plus MIN_BARS). Changes the song in place and returns it.
   */
  function layout(song) {
    const full = barTicks(song.time);
    const pickup = song.pickup > 0 && song.pickup < full ? song.pickup : 0;
    song.pickup = pickup;
    const need = melodyTicks(song);
    const used = (b) => (b.chords || []).length || b.bass || b.guitar || b.pattern || b.guitarPattern || b.repeatStart || b.repeatEnd || b.ending || b.rh || b.rhSteps;
    const lastUsed = song.bars.reduce((a, b, i) => (used(b) ? i : a), -1);
    const lengths = [];
    let total = 0;
    const add = () => { const len = lengths.length === 0 && pickup ? pickup : full; lengths.push(len); total += len; };
    while (total < need) add();
    if (need > 0 && total === need) add(); // a free bar after the melody, so there is always room to type
    // never fewer than MIN_BARS, the last bar with something in it, or the bars asked for (song.minBars)
    while (lengths.length < Math.max(MIN_BARS, lastUsed + 1, song.minBars || 0)) add();
    while (song.bars.length < lengths.length) song.bars.push({ chords: [], bass: null, guitar: null });
    song.bars.length = lengths.length;
    for (const b of song.bars) { b.chords = b.chords || []; b.bass = b.bass || null; b.guitar = b.guitar || null; }
    song.barLengths = lengths;
    return song;
  }

  /** Start tick of each bar. */
  function barStarts(song) {
    const out = [];
    let t = 0;
    for (const len of song.barLengths) { out.push(t); t += len; }
    return out;
  }

  /** Bar index containing absolute tick t. */
  function barAt(song, t) {
    const starts = barStarts(song);
    for (let i = starts.length - 1; i >= 0; i--) if (t >= starts[i]) return i;
    return 0;
  }

  /** Start tick of each melody note. */
  function noteStarts(song) {
    const out = [];
    let t = 0;
    for (const n of song.melody) { out.push(t); t += n.dur; }
    return out;
  }

  /**
   * The melody cut into bars: for each bar a list of pieces
   * {index, midi, ticks, vf, dots, t (in bar), tie (tied to the next piece), rest}.
   * Rests fill each bar to its length.
   */
  function melodyBars(song) {
    const bars = song.barLengths.map(() => []);
    const starts = barStarts(song);
    let t = 0;
    song.melody.forEach((note, index) => {
      let left = note.dur;
      let pos = t;
      while (left > 0) {
        const b = barAt(song, pos);
        const inBar = pos - starts[b];
        const room = song.barLengths[b] - inBar;
        const chunk = Math.min(left, room);
        const parts = splitTicks(chunk);
        let p = inBar;
        parts.forEach((d, k) => {
          const last = left - chunk === 0 && k === parts.length - 1;
          bars[b].push({
            index, midi: note.midi, rest: note.midi === null, ticks: d.ticks, vf: d.vf, dots: d.dots, t: p,
            tie: note.midi !== null && (!last || !!note.tie),
            first: pos === t && k === 0,
          });
          p += d.ticks;
        });
        left -= chunk;
        pos += chunk;
        if (b === song.barLengths.length - 1 && left > 0) break; // should not happen after layout()
      }
      t += note.dur;
    });
    // fill each bar with rests
    bars.forEach((pieces, b) => {
      const used = pieces.reduce((a, p) => a + p.ticks, 0);
      const len = song.barLengths[b];
      if (used < len) {
        let p = used;
        for (const d of splitTicks(len - used)) {
          pieces.push({ index: null, midi: null, rest: true, filler: true, ticks: d.ticks, vf: d.vf, dots: d.dots, t: p });
          p += d.ticks;
        }
      }
      markTuplets(pieces); // "3" brackets over triplet notes
    });
    return bars;
  }

  // ---------------------------------------------------------------- right-hand chords

  const RH_CENTER = { low: 58, mid: 64, high: 70 };

  /** The chord symbol in force at tick t of bar b, as {bar, index} (or null). */
  function chordSymbolAt(song, b, t) {
    for (let i = b; i >= 0; i--) {
      const cs = song.bars[i]?.chords || [];
      for (let k = cs.length - 1; k >= 0; k--) if (i < b || cs[k].t <= t) return { bar: i, index: k };
    }
    return null;
  }

  /**
   * The right hand's chords, bar by bar (accordion, when song.rh is "on"): a chord wherever the
   * left hand's applied pattern plays a chord button, a rest elsewhere, so both hands share one
   * rhythm. Bars whose left hand was written or edited by hand get no right-hand chords. Voicings:
   * the first chord in the chosen inversion and register; each new chord then moves the hand
   * least. A chord symbol may carry its own voicing (.rh, set with up/down): it starts a new
   * series that the following chords lead on from.
   * Returns per bar [{t, dur, notes: [midi] | null, sym: {bar, index} | null}].
   */
  function rhChords(song) {
    const { resolveSteps, barSteps, chordAt } = R.patterns;
    const { rhVoicing } = R.theory;
    const opts = { inversion: song.rhInversion || 0, center: RH_CENTER[song.rhRegister] || RH_CENTER.mid };
    const out = [];
    let prev = null;
    let prevKey = null;
    // the lowest melody note sounding between two moments: the right hand stays under it
    const starts = noteStarts(song);
    const bs = barStarts(song);
    const lowestMelody = (from, to) => {
      let low = null;
      song.melody.forEach((n, i) => {
        if (n.midi === null) return;
        if (starts[i] < to && starts[i] + n.dur > from) low = low === null ? n.midi : Math.min(low, n.midi);
      });
      return low;
    };
    song.barLengths.forEach((_, b) => {
      // a bar whose right hand was edited by hand: exactly what was written
      const own = song.bars[b].rhSteps;
      if (own) {
        let t = 0;
        out.push(own.map((x) => { const r = { t, dur: x.dur, notes: x.notes ? x.notes.slice() : null, sym: null, own: true }; t += x.dur; return r; }));
        const sounding = own.filter((x) => x.notes);
        prev = sounding.length ? sounding[sounding.length - 1].notes.slice() : prev;
        prevKey = null;
        return;
      }
      const steps = resolveSteps(song, b, barSteps(song, b, "accordion"), "accordion");
      // only in bars where right-hand chords were applied (with the progression), and only while the
      // left hand plays its applied pattern: a bar written or edited by hand gets none
      if (!song.bars[b].rh || song.bars[b].bass) {
        out.push([{ t: 0, dur: song.barLengths[b], notes: null, sym: null }]);
        prev = null;
        prevKey = null;
        return;
      }
      out.push(steps.map((s) => {
        if (s.kind !== "C" && !(s.extra || []).some((x) => x.kind === "C")) return { t: s.t, dur: s.dur, notes: null, sym: null };
        const ch = s.ch || chordAt(song, b, s.t);
        if (!ch) return { t: s.t, dur: s.dur, notes: null, sym: null };
        const sym = s.ch ? null : chordSymbolAt(song, b, s.t);
        const key = s.ch ? `step:${b}:${s.t}:${ch.root}:${ch.quality}` : `${sym?.bar}:${sym?.index}`;
        let notes;
        const ceiling = lowestMelody(bs[b] + s.t, bs[b] + s.t + s.dur);
        const anchor = sym ? song.bars[sym.bar].chords[sym.index].rh : null;
        const tones = new Set(R.theory.chordTones(ch));
        const valid = anchor && anchor.length && anchor.every((m) => tones.has(((m % 12) + 12) % 12));
        const fits = (ns) => !ceiling || Math.max(...ns) < ceiling;
        if (key === prevKey && prev && (fits(prev) || valid)) notes = prev; // the same chord goes on: same voicing
        else if (valid && key !== prevKey) notes = anchor.slice(); // a voicing chosen by hand
        else notes = rhVoicing(ch, prev, { ...opts, ceiling });
        prev = notes;
        prevKey = key;
        return { t: s.t, dur: s.dur, notes, sym };
      }));
    });
    return out;
  }

  /** Does any bar carry right-hand chords? */
  function hasRh(song) {
    return song.mode !== "guitar" && song.bars.some((b) => b.rh);
  }

  /** Right-hand voicings chosen by hand, per bar, for the files' side channel. */
  function rhAnchorsOut(bar) {
    return bar.chords.some((c) => c.rh) ? bar.chords.map((c) => ({ t: c.t, rh: c.rh || null })) : undefined;
  }

  /** Put back voicings chosen by hand (bar.rhAnchors from a file) onto the chords at the same beat. */
  function rhAnchorsIn(song) {
    song.bars.forEach((bar) => {
      (bar.rhAnchors || []).forEach((a) => {
        const c = bar.chords.find((x) => x.t === a.t);
        if (c && a.rh) c.rh = a.rh;
      });
      delete bar.rhAnchors;
    });
  }

  // ---------------------------------------------------------------- left hand entered by hand

  const lowerKey = (mode) => (mode === "guitar" ? "guitar" : "bass");
  const copySteps = (steps) => steps.map((x) => ({ ...x, ...(x.plus ? { plus: x.plus.map((p) => ({ ...p })) } : {}) }));

  /** The steps of bar b to edit: the hand-written ones, or a copy of the pattern's. */
  function editableSteps(song, b, mode) {
    return copySteps(song.bars[b][lowerKey(mode)] || R.patterns.barSteps(song, b, mode));
  }

  /**
   * Put a new left-hand step in, the way the melody takes a new note:
   * - on a selected rest (`fill`), the step fills the rest from its start (what is left stays a rest);
   * - otherwise it is inserted after step `index` and what follows moves later. If the bar gets too
   *   full, rests at its end absorb the extra first; whatever still does not fit flows into the next
   *   bar, and so on.
   * Returns where the new step ended up: {bar, step}.
   */
  function insertLowerStep(song, mode, bar, index, newStep, fill = false) {
    const key = lowerKey(mode);
    let steps = editableSteps(song, bar, mode);
    let pos;
    const cur = steps[index];
    if (fill && cur && cur.kind === "S") {
      const d = Math.min(newStep.dur, cur.dur);
      const rest = cur.dur - d;
      steps.splice(index, 1, { ...newStep, dur: d }, ...(rest > 0 ? [{ kind: "S", dur: rest }] : []));
      pos = index;
    } else {
      steps.splice(index + 1, 0, newStep);
      pos = index + 1;
      // after the last step of a full bar: the new step starts the next bar instead
      const startsAt = steps.slice(0, pos).reduce((t, x) => t + x.dur, 0);
      if (startsAt >= song.barLengths[bar]) {
        if (bar + 1 >= song.bars.length) { song.bars.push({ chords: [], bass: null, guitar: null }); layout(song); }
        const next = editableSteps(song, bar + 1, mode);
        const fillNext = next[0] && next[0].kind === "S";
        return insertLowerStep(song, mode, bar + 1, fillNext ? 0 : -1, newStep, fillNext);
      }
    }
    let b = bar;
    let keep = pos; // the new step is never pushed out of its own bar
    for (let guard = 0; guard < 1000; guard++) {
      let over = steps.reduce((a, x) => a + x.dur, 0) - song.barLengths[b];
      // rests at the end of the bar absorb the extra
      while (over > 0 && steps.length - 1 > keep && steps[steps.length - 1].kind === "S") {
        const last = steps[steps.length - 1];
        if (last.dur <= over) { over -= last.dur; steps.pop(); } else { last.dur -= over; over = 0; }
      }
      const carry = [];
      while (over > 0 && steps.length - 1 > keep) {
        const last = steps.pop();
        if (last.dur <= over) { carry.unshift(last); over -= last.dur; } else { carry.unshift({ ...last, dur: over }); last.dur -= over; steps.push(last); over = 0; }
      }
      if (over > 0) steps[keep].dur -= over; // the new step itself is cut at the barline
      song.bars[b][key] = steps;
      if (!carry.length) break;
      b++;
      if (b >= song.bars.length) { song.bars.push({ chords: [], bass: null, guitar: null }); layout(song); }
      steps = carry.concat(editableSteps(song, b, mode));
      keep = -1;
    }
    layout(song);
    return { bar, step: pos };
  }

  /** Remove left-hand step `index` of bar b: the steps after it move earlier and a rest fills the end. */
  function removeLowerStep(song, mode, b, index) {
    const steps = editableSteps(song, b, mode);
    const [gone] = steps.splice(index, 1);
    if (!gone) return;
    const last = steps[steps.length - 1];
    if (last && last.kind === "S") last.dur += gone.dur; else steps.push({ kind: "S", dur: gone.dur });
    song.bars[b][lowerKey(mode)] = steps;
  }

  // ---------------------------------------------------------------- bars

  /**
   * Remove bar b: its slice of the melody (notes that cross its edges are shortened), its chords,
   * hand edits and marks. Everything after it moves left.
   */
  function deleteBar(song, b) {
    if (b < 0 || b >= song.bars.length) return;
    const starts = barStarts(song);
    const from = starts[b];
    const to = from + song.barLengths[b];
    let t = 0;
    const out = [];
    for (const n of song.melody) {
      const s0 = t;
      const e0 = t + n.dur;
      t = e0;
      const cut = Math.max(0, Math.min(e0, to) - Math.max(s0, from)); // the part inside the bar
      if (n.dur - cut > 0) out.push({ ...n, dur: n.dur - cut });
    }
    song.melody = out;
    song.bars.splice(b, 1);
    if (b === 0 && song.pickup) song.pickup = 0; // the pickup bar itself was removed
    if (song.minBars) song.minBars = Math.max(0, song.minBars - 1); // the song really gets one bar shorter
    layout(song);
  }

  /** Add an empty bar at the end of the song (it stays, even while empty). Returns its index. */
  function appendBar(song) {
    song.minBars = song.bars.length + 1;
    layout(song);
    return song.bars.length - 1;
  }

  /** Insert an empty bar before bar b (never before a pickup bar). A note held across the barline is split. */
  function insertBar(song, b) {
    b = Math.max(b, song.pickup > 0 ? 1 : 0);
    const at = barStarts(song)[b] ?? song.melody.reduce((a, n) => a + n.dur, 0);
    const len = barTicks(song.time);
    const out = [];
    let t = 0;
    let placed = false;
    for (const n of song.melody) {
      const e = t + n.dur;
      if (!placed && t >= at) { out.push({ midi: null, dur: len }); placed = true; }
      if (!placed && t < at && e > at) {
        // a note across the new barline: its first part, the empty bar, then the rest of it
        out.push({ ...n, dur: at - t, tie: undefined });
        out.push({ midi: null, dur: len });
        out.push({ ...n, dur: e - at });
        placed = true;
      } else out.push(n);
      t = e;
    }
    out.forEach((n) => { if (n.tie === undefined) delete n.tie; });
    // past the end of the melody there is nothing to move: the bar is just added
    song.melody = out;
    song.bars.splice(b, 0, { chords: [], bass: null, guitar: null });
    if (song.minBars) song.minBars += 1;
    layout(song);
  }

  // ---------------------------------------------------------------- chord progression text

  /**
   * Parse "| C | G7 | C C7 | F G7 |" into per-bar chord lists. In a bar, n chords share the
   * beats evenly. "%" repeats the previous bar, "-" means no new chord on that beat.
   * Latin names work too: "| Do | Sol7 | Lam |".
   */
  /** First bar a progression starts at by default: the first full bar (after a pickup). */
  function firstFullBar(song) {
    return song.pickup > 0 ? 1 : 0;
  }

  function parseProgression(text, song, start = firstFullBar(song)) {
    const segs = text.split("|").map((s) => s.trim());
    if (segs.length && segs[0] === "") segs.shift();
    if (segs.length && segs[segs.length - 1] === "") segs.pop();
    const out = [];
    const errors = [];
    const offset = start;
    segs.forEach((seg, i) => {
      const b = i + offset;
      const len = song.barLengths[b] ?? barTicks(song.time);
      if (seg === "%") { out.push((out[out.length - 1] || []).map((c) => ({ ...c }))); return; }
      const toks = seg ? seg.split(/\s+/) : [];
      const chords = [];
      const beats = Math.round(len / beatTicks(song.time));
      toks.forEach((tok, k) => {
        if (tok === "-" || tok === ".") return;
        const ch = parseChord(tok);
        if (!ch) { errors.push(`compás ${i + 1}: "${tok}"`); return; }
        const t = toks.length <= beats
          ? Math.floor((k * beats) / toks.length) * beatTicks(song.time)
          : Math.round((k * len) / toks.length);
        chords.push({ t, sym: chordName(ch, song.key, false) });
      });
      out.push(chords);
    });
    return { bars: out, errors, offset };
  }

  /**
   * Write a progression starting at bar `start` (default: the first full bar). Only the bars the
   * text covers change: "| A | A |" from bar 5 sets bars 5 and 6 and leaves every other bar alone.
   * Those bars also get (or lose) right-hand chords, as the song's option says.
   */
  function applyProgression(song, text, start = firstFullBar(song)) {
    const { bars, errors, offset } = parseProgression(text, song, start);
    if (errors.length) return errors;
    // make the bars first, so every covered bar exists before it is written
    while (song.bars.length < offset + bars.length) song.bars.push({ chords: [], bass: null, guitar: null });
    const rhOn = song.rh === "on";
    bars.forEach((chords, k) => {
      const b = song.bars[offset + k];
      b.chords = chords;
      if (rhOn) b.rh = true; else delete b.rh;
    });
    layout(song);
    return [];
  }


  /** The progression as text, from bar `from` (default: the first full bar) to the last chord. */
  function formatProgression(song, from = firstFullBar(song)) {
    const offset = from;
    let last = -1;
    song.bars.forEach((b, i) => { if (b.chords.length) last = i; });
    const parts = [];
    for (let i = offset; i <= last; i++) {
      const b = song.bars[i];
      const beats = Math.round(song.barLengths[i] / beatTicks(song.time));
      const chords = b.chords;
      if (!chords.length) { parts.push("-"); continue; }
      // write chords on their beats, with "-" for beats without a change, but only when needed
      const evenly = chords.every((c, k) => c.t === Math.floor((k * beats) / chords.length) * beatTicks(song.time));
      if (evenly) parts.push(chords.map((c) => display(c.sym, song)).join(" "));
      else {
        const cells = Array(beats).fill("-");
        chords.forEach((c) => { cells[Math.min(beats - 1, Math.round(c.t / beatTicks(song.time)))] = display(c.sym, song); });
        parts.push(cells.join(" "));
      }
    }
    return parts.length ? "| " + parts.join(" | ") + " |" : "";
  }

  function display(sym, song) {
    const ch = parseChord(sym);
    return ch ? chordName(ch, song.key, song.latin) : sym;
  }

  // ---------------------------------------------------------------- undo

  class History {
    constructor(limit = 300) { this.past = []; this.future = []; this.limit = limit; }
    push(song) {
      this.past.push(serialize(song));
      if (this.past.length > this.limit) this.past.shift();
      this.future = [];
    }
    undo(song) {
      if (!this.past.length) return null;
      this.future.push(serialize(song));
      return deserialize(this.past.pop());
    }
    redo(song) {
      if (!this.future.length) return null;
      this.past.push(serialize(song));
      return deserialize(this.future.pop());
    }
  }

  // ---------------------------------------------------------------- lyrics

  /**
   * Split lyrics text into syllables: words by spaces, syllables by "-" (or LilyPond's "--"),
   * "_" alone skips a note (one syllable held over several notes).
   * Returns [{text, syllabic: "single"|"begin"|"middle"|"end"} | null (skip)].
   */
  function syllables(text) {
    const out = [];
    for (const word of (text || "").replace(/\s--\s/g, "-").split(/\s+/).filter(Boolean)) {
      if (/^_+$/.test(word)) { for (let i = 0; i < word.length; i++) out.push(null); continue; }
      const parts = word.split("-").filter((p) => p !== "");
      parts.forEach((p, i) => {
        const syllabic = parts.length === 1 ? "single" : i === 0 ? "begin" : i === parts.length - 1 ? "end" : "middle";
        out.push({ text: p.replace(/_/g, " "), syllabic });
      });
    }
    return out;
  }

  /** The syllable sung on each melody note (by note index), or null. Rests and tied continuations get none. */
  function noteLyrics(song) {
    const syl = syllables(song.lyrics);
    const out = song.melody.map(() => null);
    let k = 0;
    song.melody.forEach((n, i) => {
      if (n.midi === null) return;
      if (i > 0 && song.melody[i - 1].tie && song.melody[i - 1].midi === n.midi) return;
      if (k < syl.length) out[i] = syl[k];
      k++;
    });
    return out;
  }

  /** Rebuild lyrics text from per-note syllables (used by the importers). */
  function lyricsText(list) {
    let s = "";
    list.forEach((x) => {
      if (!x) { s += " _"; return; }
      const joinPrev = x.syllabic === "middle" || x.syllabic === "end";
      s += (joinPrev ? "-" : " ") + x.text.replace(/ /g, "_");
    });
    return s.trim();
  }

  // ---------------------------------------------------------------- repeats

  /**
   * The order bars are played in, following repeat signs and 1st / 2nd endings.
   * A bar may carry repeatStart, repeatEnd and ending (1 or 2). Each end-repeat sends the music
   * back once to the last start-repeat (or the beginning); on the second pass, bars marked with
   * ending 1 are skipped and those marked 2 are played.
   */
  function playOrder(song) {
    const order = [];
    const n = song.bars.length;
    const jumped = new Set();
    let start = 0;
    let pass = 1;
    let b = 0;
    let afterEnding = false;
    while (b < n && order.length < 20 * n) {
      const bar = song.bars[b];
      if (bar.repeatStart && b !== start) { start = b; pass = 1; }
      if (bar.ending && bar.ending !== pass) { b++; continue; }
      if (!bar.ending && afterEnding) { pass = 1; start = b; } // past the endings: a fresh section
      afterEnding = !!bar.ending && pass > 1;
      order.push(b);
      if (bar.repeatEnd && !jumped.has(b)) { jumped.add(b); pass++; b = start; continue; }
      b++;
    }
    return order;
  }

  R.model = { appendBar, hasRh, insertLowerStep, removeLowerStep, editableSteps, rhAnchorsOut, rhAnchorsIn, rhChords, chordSymbolAt, RH_CENTER, deleteBar, insertBar, firstFullBar, MIN_BARS, newSong, serialize, deserialize, melodyTicks, layout, barStarts, barAt, noteStarts, melodyBars, parseProgression, applyProgression, formatProgression, display, History, syllables, noteLyrics, lyricsText, playOrder };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
