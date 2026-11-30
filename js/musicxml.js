// MusicXML export and import.
//
// Export: accordion mode writes one "Acordeón" part with two staves (melody + American-notation
// left hand); guitar mode writes the melody and a guitar part as tablature. Chord symbols are
// <harmony> elements, so MuseScore, Finale, Sibelius and Dorico show them as chord symbols.
//
// Import reads the melody (first part, top staff, first voice), chord symbols, key, time, tempo
// and pickup bar from any MusicXML file. The rasgueo settings (patterns, hand edits of the bass)
// travel inside <miscellaneous-field name="rasgueo">, so a file saved here and reopened here
// keeps them, while edits made to the notes elsewhere (MuseScore) are still read.

(function (R) {
  "use strict";

  const { TPQ, spell, parseChord, QUALITIES, splitTicks, melodyTab, guitarShape, writtenChord, songMelodyTab, isTriplet, markTuplets } = R.theory;
  const { layout, melodyBars, newSong, noteLyrics, lyricsText, rhChords, rhAnchorsOut, rhAnchorsIn } = R.model;
  const { barSteps, resolveSteps, barTicks, stepButtons } = R.patterns;
  const { esc, parseXml, q } = R.xml;

  const TYPE = { w: "whole", h: "half", q: "quarter", 8: "eighth", 16: "16th", 32: "32nd" };
  const KIND_BY_XML = Object.fromEntries(Object.entries(QUALITIES).map(([k, v]) => [v.xml, k]));
  Object.assign(KIND_BY_XML, {
    "major-minor": "7", "minor-major": "m", "dominant-11th": "7", "dominant-13th": "7", "major-ninth": "maj7",
    "minor-ninth": "m7", "suspended-second": "", power: "", "augmented-seventh": "7", other: "", none: "",
  });

  function pitchXml(midi, fifths) {
    const s = spell(midi, fifths);
    return `<pitch><step>${s.letter}</step>${s.alter ? `<alter>${s.alter}</alter>` : ""}<octave>${s.octave}</octave></pitch>`;
  }

  /** A MusicXML fret diagram (<frame>) for the guitar shape the editor uses. */
  function frameXml(ch) {
    const frets = guitarShape(ch);
    const played = frets.filter((f) => f > 0);
    const base = played.length && Math.max(...played) > 4 ? Math.min(...played) : 1;
    let x = `<frame><frame-strings>6</frame-strings><frame-frets>4</frame-frets>${base > 1 ? `<first-fret>${base}</first-fret>` : ""}`;
    frets.forEach((f, i) => { if (f >= 0) x += `<frame-note><string>${6 - i}</string><fret>${f}</fret></frame-note>`; });
    return x + "</frame>";
  }

  function harmonyXml(sym, offset, fifths, diagram = false) {
    const ch = parseChord(sym);
    if (!ch) return "";
    const r = spell(60 + ch.root, fifths);
    let x = `<harmony print-frame="no"><root><root-step>${r.letter}</root-step>${r.alter ? `<root-alter>${r.alter}</root-alter>` : ""}</root>`;
    x += `<kind text="${esc(ch.quality)}">${QUALITIES[ch.quality].xml}</kind>`;
    if (ch.bass !== null) {
      const b = spell(60 + ch.bass, fifths);
      x += `<bass><bass-step>${b.letter}</bass-step>${b.alter ? `<bass-alter>${b.alter}</bass-alter>` : ""}</bass>`;
    }
    if (diagram) x += frameXml(ch);
    if (offset) x += `<offset>${offset}</offset>`;
    return x + "</harmony>";
  }

  function noteXml({ midi, ticks, vf, dots, tieStart, tieStop, voice, staff, chord, fifths, extra = "", notehead = "", technical = "", arpeggio = "", lyric = null, tup = null }) {
    let x = "<note>";
    if (chord) x += "<chord/>";
    x += midi === null ? "<rest/>" : pitchXml(midi, fifths);
    x += `<duration>${ticks}</duration>`;
    if (tieStop) x += '<tie type="stop"/>';
    if (tieStart) x += '<tie type="start"/>';
    x += `<voice>${voice}</voice><type>${TYPE[vf]}</type>` + "<dot/>".repeat(dots);
    // a triplet note: three in the time of two
    if (isTriplet(ticks)) x += "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>";
    if (notehead) x += `<notehead>${notehead}</notehead>`;
    if (staff) x += `<staff>${staff}</staff>`;
    const bracket = tup && !chord ? (tup.tupStart ? '<tuplet type="start" bracket="yes"/>' : "") + (tup.tupStop ? '<tuplet type="stop"/>' : "") : "";
    const nots = (tieStop ? '<tied type="stop"/>' : "") + (tieStart ? '<tied type="start"/>' : "") + bracket + arpeggio +
      (technical ? `<technical>${technical}</technical>` : "") + extra;
    if (nots) x += `<notations>${nots}</notations>`;
    if (lyric) x += `<lyric number="1"><syllabic>${lyric.syllabic}</syllabic><text>${esc(lyric.text)}</text></lyric>`;
    return x + "</note>";
  }

  /** Staccato, fingering and slur marks of melody note i (a slur joins notes marked "slur" to the next sounding note). */
  function articulationXml(song, i) {
    const n = song.melody[i];
    let prev = null;
    for (let k = i - 1; k >= 0; k--) if (song.melody[k].midi !== null) { prev = song.melody[k]; break; }
    let extra = "";
    if (prev?.slur && !n.slur) extra += '<slur type="stop" number="1"/>';
    if (n.slur && !prev?.slur) extra += '<slur type="start" number="1"/>';
    if (n.stacc) extra += "<articulations><staccato/></articulations>";
    return { extra, technical: n.finger ? `<fingering>${n.finger}</fingering>` : "" };
  }

  function words(text, placement, staff) {
    return `<direction placement="${placement}"><direction-type><words font-size="9">${esc(text)}</words></direction-type>${staff ? `<staff>${staff}</staff>` : ""}</direction>`;
  }

  /** Song -> MusicXML text. */
  function toMusicXml(song) {
    layout(song);
    const fifths = song.key;
    const mel = melodyBars(song);
    const guitar = song.mode === "guitar";
    const rh = !guitar && R.model.hasRh(song) ? rhChords(song) : null; // right-hand chords, where applied
    const extra = {
      mode: song.mode, pattern: song.pattern, guitarPattern: song.guitarPattern, latin: song.latin, tab: song.tab, diagrams: song.diagrams, bassNotation: song.bassNotation, rh: song.rh, rhInversion: song.rhInversion, rhRegister: song.rhRegister, minBars: song.minBars || undefined,
      melodyStrings: song.melody.some((n) => n.str) ? song.melody.map((n) => n.str || 0) : undefined,
      customPatterns: song.customPatterns,
      bars: song.bars.map((b) => ({ bass: b.bass, guitar: b.guitar, pattern: b.pattern, guitarPattern: b.guitarPattern, rhAnchors: rhAnchorsOut(b), rh: b.rh || undefined, rhSteps: b.rhSteps || undefined })),
    };
    let x = '<?xml version="1.0" encoding="UTF-8"?>\n';
    x += '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n';
    x += '<score-partwise version="4.0">\n';
    x += `<work><work-title>${esc(song.title)}</work-title></work>\n`;
    x += "<identification>";
    if (song.composer) x += `<creator type="composer">${esc(song.composer)}</creator>`;
    x += `<encoding><software>rasgueo</software></encoding><miscellaneous><miscellaneous-field name="rasgueo">${esc(JSON.stringify(extra))}</miscellaneous-field></miscellaneous></identification>\n`;
    x += "<part-list>";
    if (guitar) {
      x += '<score-part id="P1"><part-name>Melodía</part-name></score-part>';
      x += '<score-part id="P2"><part-name>Guitarra</part-name></score-part>';
    } else x += '<score-part id="P1"><part-name>Acordeón</part-name></score-part>';
    x += "</part-list>\n";

    const measureHead = (b, attrs) => {
      const implicit = b === 0 && song.pickup ? ' implicit="yes"' : "";
      return `<measure number="${song.pickup ? b : b + 1}"${implicit}>` + (b === 0 ? attrs : "");
    };
    const timeXml = `<time><beats>${song.time[0]}</beats><beat-type>${song.time[1]}</beat-type></time>`;
    const keyXml = `<key><fifths>${fifths}</fifths></key>`;
    const tempoXml = `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${song.tempo}</per-minute></metronome></direction-type><sound tempo="${song.tempo}"/></direction>`;

    // ---- P1: melody (+ accordion left hand on staff 2)
    x += '<part id="P1">\n';
    let prevTie = false; // ties cross barlines, so this carries from bar to bar
    const lyr = noteLyrics(song);
    song.barLengths.forEach((len, b) => {
      const attrs = guitar
        ? `<attributes><divisions>${TPQ}</divisions>${keyXml}${timeXml}<clef><sign>G</sign><line>2</line></clef></attributes>${tempoXml}`
        : `<attributes><divisions>${TPQ}</divisions>${keyXml}${timeXml}<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>${tempoXml}`;
      x += measureHead(b, attrs) + barlineLeft(song, b);
      const chords = song.bars[b].chords.slice();
      for (const p of mel[b]) {
        while (chords.length && chords[0].t < p.t + p.ticks) {
          const c = chords.shift();
          x += harmonyXml(c.sym, Math.max(0, c.t - p.t), fifths, guitar && song.diagrams !== false);
        }
        const lyric = p.first && !p.rest ? lyr[p.index] : null;
        const art = p.first && !p.rest ? articulationXml(song, p.index) : { extra: "", technical: "" };
        x += noteXml({ midi: p.rest ? null : p.midi, ticks: p.ticks, vf: p.vf, dots: p.dots, tieStart: p.tie, tieStop: prevTie && !p.rest, voice: 1, staff: guitar ? 0 : 1, fifths, lyric, tup: p, ...art });
        prevTie = p.tie;
      }
      if (!guitar) {
        if (rh) x += `<backup><duration>${len}</duration></backup>` + rhBar(rh[b], fifths);
        x += `<backup><duration>${len}</duration></backup>`;
        x += accordionBar(song, b, fifths);
      }
      x += barlineRight(song, b) + "</measure>\n";
    });
    x += "</part>\n";

    if (guitar) {
      x += '<part id="P2">\n';
      song.barLengths.forEach((len, b) => {
        const attrs = `<attributes><divisions>${TPQ}</divisions>${keyXml}${timeXml}<clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines>` +
          [["E", 2], ["A", 2], ["D", 3], ["G", 3], ["B", 3], ["E", 4]].map(([s, o], i) => `<staff-tuning line="${i + 1}"><tuning-step>${s}</tuning-step><tuning-octave>${o}</tuning-octave></staff-tuning>`).join("") +
          "</staff-details></attributes>";
        x += measureHead(b, attrs) + barlineLeft(song, b);
        x += song.tab === "melody" ? melodyTabBar(song, mel[b], fifths) : guitarBar(song, b, fifths);
        x += barlineRight(song, b) + "</measure>\n";
      });
      x += "</part>\n";
    }
    return x + "</score-partwise>\n";
  }

  /** Start-repeat and the start of a 1st / 2nd ending bracket, at the left of bar b. */
  function barlineLeft(song, b) {
    const bar = song.bars[b];
    const endingStart = bar.ending && song.bars[b - 1]?.ending !== bar.ending;
    if (!bar.repeatStart && !endingStart) return "";
    return '<barline location="left">' + (bar.repeatStart ? "<bar-style>heavy-light</bar-style>" : "") +
      (endingStart ? `<ending number="${bar.ending}" type="start">${bar.ending}.</ending>` : "") +
      (bar.repeatStart ? '<repeat direction="forward"/>' : "") + "</barline>";
  }

  /** End-repeat, the end of an ending bracket, or the final barline, at the right of bar b. */
  function barlineRight(song, b) {
    const bar = song.bars[b];
    const last = b === song.bars.length - 1;
    const endingStop = bar.ending && song.bars[b + 1]?.ending !== bar.ending;
    if (!bar.repeatEnd && !endingStop && !last) return "";
    const style = bar.repeatEnd || last ? "light-heavy" : "";
    // a bracket closed by a repeat sign has its end hook ("stop"); an open-ended one does not
    return '<barline location="right">' + (style ? `<bar-style>${style}</bar-style>` : "") +
      (endingStop ? `<ending number="${bar.ending}" type="${bar.repeatEnd ? "stop" : "discontinue"}"/>` : "") +
      (bar.repeatEnd ? '<repeat direction="backward"/>' : "") + "</barline>";
  }

  /** A bar's steps cut into printable pieces, with triplet brackets marked across the whole bar. */
  function stepPieces(steps) {
    const out = [];
    for (const s of steps) {
      const parts = splitTicks(s.dur);
      parts.forEach((d, k) => out.push({ s, k, d, ticks: d.ticks, n: parts.length }));
    }
    markTuplets(out);
    return out;
  }

  /** The right-hand chords of one bar: voice 2 on the treble staff, stems down; rests are silent gaps. */
  function rhBar(steps, fifths) {
    let x = "";
    const pieces = [];
    steps.forEach((st) => { const parts = splitTicks(st.dur); parts.forEach((d, k) => pieces.push({ st, d, k, n: parts.length, ticks: d.ticks })); });
    markTuplets(pieces);
    for (const p of pieces) {
      const { st, d, k } = p;
      if (!st.notes) { x += `<forward><duration>${d.ticks}</duration><voice>2</voice><staff>1</staff></forward>`; continue; }
      st.notes.forEach((m, i) => {
        x += noteXml({ midi: m, ticks: d.ticks, vf: d.vf, dots: d.dots, voice: 2, staff: 1, chord: i > 0, fifths, tieStart: k < p.n - 1, tieStop: k > 0, tup: p });
      });
    }
    return x;
  }

  function accordionBar(song, b, fifths) {
    let x = "";
    const steps = resolveSteps(song, b, barSteps(song, b, "accordion"), "accordion");
    for (const p of stepPieces(steps)) {
      const { s, k, d } = p;
      const tieStart = s.kind !== "S" && k < p.n - 1;
      const tieStop = s.kind !== "S" && k > 0;
      const btns = stepButtons(s);
      const chords = btns.filter((q) => q.kind === "C");
      if (k === 0 && chords.length) x += words(chords.map((c) => c.chord.type).join("+"), "above", 2);
      if (k === 0 && btns.some((q) => q.kind === "T")) x += words("—", "below", 2);
      if (s.kind === "S") { x += noteXml({ midi: null, ticks: d.ticks, vf: d.vf, dots: d.dots, voice: 5, staff: 2, fifths, tup: p }); continue; }
      // every button of the step as one chord (one stem)
      const midis = [...new Set(btns.flatMap((q) => (q.kind === "C" ? writtenChord(q.chord, song.bassNotation) : [q.midi])))].sort((a, z) => a - z);
      const fing = k === 0 && s.finger ? `<fingering>${s.finger}</fingering>` : "";
      midis.forEach((m, i) => (x += noteXml({ midi: m, ticks: d.ticks, vf: d.vf, dots: d.dots, voice: 5, staff: 2, chord: i > 0, tieStart, tieStop, fifths, tup: p, technical: i === 0 ? fing : "" })));
    }
    return x;
  }

  function guitarBar(song, b, fifths) {
    let x = "";
    const steps = resolveSteps(song, b, barSteps(song, b, "guitar"), "guitar");
    for (const p of stepPieces(steps)) {
      const { s, k, d } = p;
      if (s.kind === "S" || k > 0) { x += noteXml({ midi: null, ticks: d.ticks, vf: d.vf, dots: d.dots, voice: 1, fifths, tup: p }); continue; }
      const strum = s.kind === "v" ? '<arpeggiate direction="up"/>' : s.kind === "^" ? '<arpeggiate direction="down"/>' : "";
      s.strings.slice().sort((a, c) => c.string - a.string).forEach((n, i) => {
        x += noteXml({
          midi: n.midi, ticks: d.ticks, vf: d.vf, dots: d.dots, voice: 1, chord: i > 0, fifths,
          notehead: s.kind === "X" ? "x" : "", arpeggio: i === 0 ? strum : "",
          technical: `<string>${n.string}</string><fret>${n.fret}</fret>`, tup: p,
        });
      });
    }
    return x;
  }

  function melodyTabBar(song, pieces, fifths) {
    const pos = songMelodyTab(song);
    let x = "";
    for (const p of pieces) {
      if (p.rest) { x += noteXml({ midi: null, ticks: p.ticks, vf: p.vf, dots: p.dots, voice: 1, fifths, tup: p }); continue; }
      const t = pos[p.index];
      x += noteXml({ midi: t.midi, ticks: p.ticks, vf: p.vf, dots: p.dots, voice: 1, fifths, technical: `<string>${t.string}</string><fret>${t.fret}</fret>`, tup: p });
    }
    return x;
  }

  // ---------------------------------------------------------------- import

  const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

  /** MusicXML text -> song. Throws a readable error for files it cannot use. */
  function fromMusicXml(text) {
    const root = parseXml(text);
    if (root.name === "score-timewise") throw new Error("MusicXML 'timewise' no está soportado; guárdalo como 'partwise'.");
    if (root.name !== "score-partwise") throw new Error("No parece un archivo MusicXML.");
    const song = newSong();
    song.bars = [];
    song.melody = [];
    song.title = q.text(q.one(root, "work"), "work-title") || q.text(root, "movement-title") || "Sin título";
    const ident = q.one(root, "identification");
    song.composer = q.all(ident, "creator").find((c) => c.attrs.type === "composer")?.text.trim() || "";
    let extra = null;
    for (const f of q.deep(ident, "miscellaneous-field")) {
      if (f.attrs.name === "rasgueo") { try { extra = JSON.parse(f.text); } catch { /* ignore */ } }
    }
    const part = q.one(root, "part");
    if (!part) throw new Error("El archivo no tiene partes.");

    let div = 1;
    let melStaff = "1";
    let melVoice = null;
    let tempoSet = false;
    const measures = q.all(part, "measure");
    let pendingTie = null; // index of a melody note whose tie continues
    const lyrByNote = {};
  const slurMarks = {}; // per note: a slur starts / stops here
    let curEnding = 0;
    measures.forEach((meas, b) => {
      const bar = { chords: [], bass: null, guitar: null };
      if (curEnding) bar.ending = curEnding; // inside an ending bracket that started earlier
      let pos = 0;
      let maxPos = 0;
      let lastNoteStart = 0;
      for (const el of meas.children) {
        if (el.name === "barline") {
          const rep = q.one(el, "repeat");
          if (rep?.attrs.direction === "forward") bar.repeatStart = true;
          if (rep?.attrs.direction === "backward") bar.repeatEnd = true;
          const end = q.one(el, "ending");
          if (end) {
            const num = parseInt(end.attrs.number, 10) || 1;
            if (end.attrs.type === "start") { curEnding = num; bar.ending = num; }
            else { bar.ending = curEnding || num; curEnding = 0; }
          }
        } else if (el.name === "attributes") {
          div = parseFloat(q.text(el, "divisions", div)) || div;
          const k = q.one(el, "key");
          if (k && b === 0) song.key = Math.max(-7, Math.min(7, parseInt(q.text(k, "fifths", "0"), 10)));
          const t = q.one(el, "time");
          if (t && b === 0) song.time = [parseInt(q.text(t, "beats", "4"), 10), parseInt(q.text(t, "beat-type", "4"), 10)];
        } else if (el.name === "direction") {
          const snd = q.one(el, "sound");
          if (snd?.attrs.tempo && !tempoSet) { song.tempo = Math.round(parseFloat(snd.attrs.tempo)); tempoSet = true; }
          const met = q.deep(el, "per-minute")[0];
          if (met && !tempoSet) { song.tempo = Math.round(parseFloat(met.text)); tempoSet = true; }
        } else if (el.name === "harmony") {
          const sym = harmonySym(el);
          const off = Math.round((parseFloat(q.text(el, "offset", "0")) * TPQ) / div);
          if (sym && (q.text(el, "staff") || melStaff) === melStaff) bar.chords.push({ t: Math.max(0, pos + off), sym });
        } else if (el.name === "backup") pos -= Math.round((parseFloat(q.text(el, "duration", "0")) * TPQ) / div);
        else if (el.name === "forward") pos += Math.round((parseFloat(q.text(el, "duration", "0")) * TPQ) / div);
        else if (el.name === "note") {
          if (q.one(el, "grace") || q.one(el, "cue")) continue;
          const dur = Math.round((parseFloat(q.text(el, "duration", "0")) * TPQ) / div);
          const isChord = !!q.one(el, "chord");
          const staff = q.text(el, "staff", "1");
          const voice = q.text(el, "voice", "1");
          const start = isChord ? lastNoteStart : pos;
          if (!isChord) { lastNoteStart = pos; pos += dur; }
          maxPos = Math.max(maxPos, pos);
          if (staff !== melStaff) continue;
          if (melVoice === null) melVoice = voice;
          if (voice !== melVoice || isChord) continue;
          const p = q.one(el, "pitch");
          let midi = null;
          if (p) {
            midi = (parseInt(q.text(p, "octave", "4"), 10) + 1) * 12 + STEP_PC[q.text(p, "step", "C")] + Math.round(parseFloat(q.text(p, "alter", "0")));
          }
          const ties = q.all(el, "tie").map((t) => t.attrs.type);
          const melTicks = song.melody.reduce((a, n) => a + n.dur, 0);
          const absStart = barStartGuess(song, b) + start;
          if (absStart > melTicks) song.melody.push({ midi: null, dur: absStart - melTicks }); // gap (e.g. hidden rests)
          if (absStart < melTicks) continue; // overlapping voice material: skip
          if (pendingTie !== null && ties.includes("stop") && song.melody[pendingTie].midi === midi) {
            song.melody[pendingTie].dur += dur;
          } else {
            song.melody.push({ midi, dur });
            const nots = q.one(el, "notations");
            if (q.deep(nots, "staccato").length || q.deep(nots, "staccatissimo").length) song.melody[song.melody.length - 1].stacc = true;
            const fg = parseInt(q.deep(nots, "fingering")[0]?.text, 10);
            if (fg >= 1 && fg <= 5) song.melody[song.melody.length - 1].finger = fg;
            const sl = q.deep(nots, "slur").map((x) => x.attrs.type);
            slurMarks[song.melody.length - 1] = { start: sl.includes("start"), stop: sl.includes("stop") };
            const ly = q.all(el, "lyric").find((l) => (l.attrs.number || "1") === "1") || q.one(el, "lyric");
            if (ly && q.text(ly, "text")) lyrByNote[song.melody.length - 1] = { text: q.text(ly, "text"), syllabic: q.text(ly, "syllabic", "single") };
            pendingTie = song.melody.length - 1;
          }
          if (!ties.includes("start")) pendingTie = null;
        }
      }
      // measure length: the first one may be a pickup
      if (b === 0) {
        const full = barTicks(song.time);
        if (maxPos > 0 && maxPos < full) song.pickup = maxPos;
        else song.pickup = 0;
        song._starts = [0];
      }
      song._starts[b + 1] = song._starts[b] + (b === 0 && song.pickup ? song.pickup : barTicks(song.time));
      song.bars.push(bar);
    });
    delete song._starts;
    applySlurMarks(song.melody, slurMarks);
    // lyrics: one entry per sung note (rests skipped), joined back into the text form
    const sungLyr = song.melody.filter((n) => n.midi !== null).map((n) => lyrByNote[song.melody.indexOf(n)] || null);
    while (sungLyr.length && !sungLyr[sungLyr.length - 1]) sungLyr.pop();
    song.lyrics = sungLyr.length ? lyricsText(sungLyr) : "";
    if (extra) {
      for (const k of ["mode", "pattern", "guitarPattern", "latin", "tab", "diagrams", "bassNotation", "rh", "rhInversion", "rhRegister", "minBars", "customPatterns"]) if (extra[k] !== undefined) song[k] = extra[k];
      (extra.bars || []).forEach((eb, i) => { if (song.bars[i]) Object.assign(song.bars[i], eb); });
      rhAnchorsIn(song);
    }
    // merge consecutive rests produced by splitting
    song.melody = song.melody.reduce((acc, n) => {
      const last = acc[acc.length - 1];
      if (last && last.midi === null && n.midi === null) last.dur += n.dur;
      else acc.push(n);
      return acc;
    }, []);
    // trailing rests are just the empty end of the score
    while (song.melody.length && song.melody[song.melody.length - 1].midi === null) song.melody.pop();
    // strings chosen by hand for the melody tab (only if the notes still line up one to one)
    if (extra?.melodyStrings?.length === song.melody.length) {
      extra.melodyStrings.forEach((st, i) => { if (st) song.melody[i].str = st; });
    }
    return layout(song);
  }

  /** Turn slur start/stop marks (per note index) into "slur to the next note" flags. */
  function applySlurMarks(melody, marks) {
    let open = false;
    let prev = null;
    melody.forEach((n, i) => {
      if (n.midi === null) return;
      if (open && prev) prev.slur = true;
      if (marks[i]?.stop) open = false;
      if (marks[i]?.start) open = true;
      prev = n;
    });
  }

  function barStartGuess(song, b) {
    return song._starts?.[b] ?? 0;
  }

  function harmonySym(h) {
    const root = q.one(h, "root");
    if (!root) return null;
    const step = q.text(root, "root-step");
    const alter = Math.round(parseFloat(q.text(root, "root-alter", "0")));
    const kind = q.one(h, "kind");
    const qual = KIND_BY_XML[kind?.text.trim() || "major"] ?? "";
    let s = step + (alter > 0 ? "#" : alter < 0 ? "b" : "") + qual;
    const bass = q.one(h, "bass");
    if (bass) {
      const bs = q.text(bass, "bass-step");
      const ba = Math.round(parseFloat(q.text(bass, "bass-alter", "0")));
      if (bs) s += "/" + bs + (ba > 0 ? "#" : ba < 0 ? "b" : "");
    }
    return parseChord(s) ? s : null;
  }

  R.musicxml = { applySlurMarks, toMusicXml, fromMusicXml };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
