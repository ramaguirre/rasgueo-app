// Playback. `songEvents` turns the song into timed notes (pure, tested in Node); `Player`
// plays them with WebAudio: a reed-like tone for the accordion and melody, and a plucked
// string (Karplus-Strong: a noise burst fed through a short delay loop that loses a little
// treble each pass) for the guitar.

(function (R) {
  "use strict";

  const { TPQ } = R.theory;
  const { barStarts, noteStarts, melodyBars, playOrder } = R.model;
  const { barSteps, resolveSteps } = R.patterns;

  /**
   * All sounding events, on the played timeline (repeats unfolded), starting at the first time
   * bar `fromBar` is played: [{t, dur (ticks), midi: [..], part, strum?, ref}] sorted by t.
   */
  function songEvents(song, fromBar = 0) {
    const ev = [];
    const starts = noteStarts(song);
    const bs = barStarts(song);
    const mel = melodyBars(song);
    const mode = song.mode === "guitar" ? "guitar" : "accordion";
    const rh = mode === "accordion" && R.model.hasRh(song) ? R.model.rhChords(song) : null;
    let order = playOrder(song);
    const k0 = Math.max(0, order.indexOf(fromBar));
    order = order.slice(k0);
    let T = 0;
    order.forEach((b, k) => {
      const prev = k > 0 ? order[k - 1] : null;
      const next = k + 1 < order.length ? order[k + 1] : null;
      const len = song.barLengths[b];
      // melody: a note sounds from its start, or from the barline when we arrive by a jump
      for (const p of mel[b]) {
        if (p.rest || p.index === null) continue;
        if (!(p.first || (p.t === 0 && prev !== b - 1))) continue;
        const n = song.melody[p.index];
        const left = starts[p.index] + n.dur - (bs[b] + p.t);
        const dur = next === b + 1 ? left : Math.min(left, len - p.t);
        ev.push({ t: T + p.t, dur, midi: [n.midi], part: "melody", ref: { kind: "melody", index: p.index } });
      }
    if (rh) rh[b].forEach((x, i) => { if (x.notes) ev.push({ t: T + x.t, dur: x.dur, midi: x.notes, part: "rh", ref: { kind: "rh", bar: b, step: i } }); });
    const steps = resolveSteps(song, b, barSteps(song, b, mode), mode);
      steps.forEach((s, i) => {
        const t = T + s.t;
        const ref = { kind: "lower", bar: b, step: i };
        if (s.kind === "S") return;
        if (mode === "accordion") {
          for (const x of R.patterns.stepButtons(s)) {
            if (x.kind === "C") ev.push({ t, dur: s.dur, midi: x.chord.notes, part: "chord", ref });
            else ev.push({ t, dur: s.dur, midi: [x.midi, x.midi + 12], part: "bass", ref });
          }
        } else {
          const strum = s.kind === "v" ? "down" : s.kind === "^" ? "up" : s.kind === "X" ? "mute" : "bass";
          ev.push({ t, dur: s.dur, midi: s.strings.map((x) => x.midi), part: "guitar", strum, ref });
        }
      });
      T += len;
    });
    return ev.sort((a, b) => a.t - b.t);
  }

  const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);

  class Player {
    constructor() { this.ctx = null; this.timer = null; this.onTick = null; this.plucks = new Map(); this.volume = { melody: 0.9, lower: 0.8 }; }

    ensure() {
      if (!this.ctx) {
        this.ctx = new (window.AudioContext || window.webkitAudioContext)();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.5;
        const comp = this.ctx.createDynamicsCompressor();
        this.master.connect(comp).connect(this.ctx.destination);
      }
      if (this.ctx.state === "suspended") this.ctx.resume();
      return this.ctx;
    }

    /** One short note, for feedback while typing. */
    preview(midi, part = "melody") {
      const ctx = this.ensure();
      if (part === "guitar") this.pluck(midi, ctx.currentTime, 0.6, 0.8);
      else this.reed(midi, ctx.currentTime, 0.35, part === "melody" ? 0.35 : 0.25, part);
    }

    reed(midi, at, len, gain, part) {
      const ctx = this.ctx;
      const g = ctx.createGain();
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = part === "bass" ? 900 : 2600;
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(gain, at + 0.02);
      g.gain.setValueAtTime(gain, at + Math.max(0.03, len - 0.04));
      g.gain.linearRampToValueAtTime(0, at + len + 0.05);
      lp.connect(g).connect(this.master);
      // two reeds a few cents apart give the accordion "musette" beating
      for (const det of part === "melody" ? [-6, 6] : [0]) {
        const o = ctx.createOscillator();
        o.type = "sawtooth";
        o.frequency.value = hz(midi);
        o.detune.value = det;
        o.connect(lp);
        o.start(at);
        o.stop(at + len + 0.1);
      }
    }

    pluckBuffer(midi) {
      if (this.plucks.has(midi)) return this.plucks.get(midi);
      const ctx = this.ctx;
      const sr = ctx.sampleRate;
      const n = Math.floor(sr * 1.6);
      const buf = ctx.createBuffer(1, n, sr);
      const d = buf.getChannelData(0);
      const period = Math.max(2, Math.round(sr / hz(midi)));
      const ring = new Float32Array(period);
      for (let i = 0; i < period; i++) ring[i] = Math.random() * 2 - 1;
      let p = 0;
      for (let i = 0; i < n; i++) {
        const next = (p + 1) % period;
        const v = 0.497 * (ring[p] + ring[next]); // averaging two samples = a gentle lowpass each round trip
        d[i] = ring[p];
        ring[p] = v;
        p = next;
      }
      this.plucks.set(midi, buf);
      return buf;
    }

    pluck(midi, at, len, gain) {
      const ctx = this.ctx;
      const src = ctx.createBufferSource();
      src.buffer = this.pluckBuffer(midi);
      const g = ctx.createGain();
      g.gain.setValueAtTime(gain, at);
      g.gain.setValueAtTime(gain, at + Math.max(0.02, len));
      g.gain.linearRampToValueAtTime(0, at + len + 0.08);
      src.connect(g).connect(this.master);
      src.start(at);
      src.stop(at + len + 0.1);
    }

    chop(at) {
      // the "chasquido": the palm stops the strings, leaving a short percussive noise
      const ctx = this.ctx;
      const n = Math.floor(ctx.sampleRate * 0.05);
      const buf = ctx.createBuffer(1, n, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (n / 5));
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const f = ctx.createBiquadFilter();
      f.type = "bandpass";
      f.frequency.value = 1800;
      const g = ctx.createGain();
      g.gain.value = 0.9;
      src.connect(f).connect(g).connect(this.master);
      src.start(at);
    }

    /** Play from bar `fromBar`. `onTick(ev)` is called as each event sounds (for highlighting). */
    play(song, fromBar = 0, onEnd = null) {
      this.stop();
      const ctx = this.ensure();
      const secPerTick = 60 / song.tempo / TPQ;
      const fromTick = 0;
      const events = songEvents(song, fromBar);
      const t0 = ctx.currentTime + 0.12;
      for (const e of events) {
        const at = t0 + (e.t - fromTick) * secPerTick;
        const len = e.dur * secPerTick * 0.92;
        if (e.part === "melody") this.reed(e.midi[0], at, len, 0.32 * this.volume.melody, "melody");
        else if (e.part === "bass") e.midi.forEach((m, i) => this.reed(m, at, len * 0.8, (i ? 0.1 : 0.22) * this.volume.lower, "bass"));
        else if (e.part === "chord") e.midi.forEach((m) => this.reed(m, at, len * 0.6, 0.09 * this.volume.lower, "chord"));
        else if (e.part === "rh") e.midi.forEach((m) => this.reed(m, at, len * 0.7, 0.08 * this.volume.melody, "chord"));
        else if (e.part === "guitar") {
          if (e.strum === "mute") { this.chop(at); continue; }
          const order = e.strum === "up" ? [...e.midi].sort((a, b) => b - a) : [...e.midi].sort((a, b) => a - b);
          order.forEach((m, i) => this.pluck(m, at + i * 0.012, Math.max(0.15, len), 0.28 * this.volume.lower));
        }
      }
      const end = events.length ? Math.max(...events.map((e) => e.t + e.dur)) : fromTick;
      const start = performance.now() + 120;
      let k = 0;
      this.timer = setInterval(() => {
        const nowTick = fromTick + (performance.now() - start) / 1000 / secPerTick;
        while (k < events.length && events[k].t <= nowTick) { this.onTick?.(events[k], nowTick); k++; }
        this.onTime?.(nowTick); // where the music is now (ticks on the played timeline, from the start bar)
        if (nowTick > end + TPQ) { this.stop(); onEnd?.(); }
      }, 25);
    }

    stop() {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      if (this.ctx && this.master) {
        // drop everything scheduled: reconnect a fresh output
        this.master.disconnect();
        this.master = this.ctx.createGain();
        this.master.gain.value = 0.5;
        const comp = this.ctx.createDynamicsCompressor();
        this.master.connect(comp).connect(this.ctx.destination);
      }
    }

    get playing() { return !!this.timer; }
  }

  R.audio = { songEvents, Player };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
