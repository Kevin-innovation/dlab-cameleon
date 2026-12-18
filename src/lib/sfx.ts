/**
 * Procedural game sounds on Web Audio: no files to load, nothing to fetch.
 * Every cue is short and quiet enough to sit under the taunt whistle.
 */
export type Cue = "shot" | "caught" | "stun" | "huntStart" | "tick" | "win" | "lose";

export type CueOptions = {
  /** -1 (left) .. 1 (right). */
  pan?: number;
  /** Metres from the listener; quieter with distance. */
  distance?: number;
};

let noise: AudioBuffer | null = null;

function noiseBuffer(ctx: AudioContext) {
  if (noise && noise.sampleRate === ctx.sampleRate) return noise;
  noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.4), ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

/** Volume falloff shared with the taunt whistle: full at 0 m, half at 8 m. */
export function distanceGain(distance = 0) {
  return 1 / (1 + Math.max(0, distance) / 8);
}

type Note = { f: number; f2?: number; at: number; len: number; type?: OscillatorType; vol: number };

const NOTES: Record<Exclude<Cue, "shot">, Note[]> = {
  // Paint pop on a catch: a bright drop then a rising chirp.
  caught: [
    { f: 520, f2: 180, at: 0, len: 0.12, type: "triangle", vol: 0.16 },
    { f: 660, f2: 1320, at: 0.08, len: 0.22, type: "sine", vol: 0.12 },
  ],
  // Misfire: a falling buzz the stunned hunter cannot miss.
  stun: [{ f: 220, f2: 70, at: 0, len: 0.45, type: "sawtooth", vol: 0.07 }],
  // Hunt starts: two horn notes.
  huntStart: [
    { f: 392, at: 0, len: 0.22, type: "square", vol: 0.06 },
    { f: 523, at: 0.24, len: 0.38, type: "square", vol: 0.06 },
  ],
  tick: [{ f: 1046, at: 0, len: 0.06, type: "sine", vol: 0.08 }],
  win: [
    { f: 523, at: 0, len: 0.16, type: "triangle", vol: 0.12 },
    { f: 659, at: 0.14, len: 0.16, type: "triangle", vol: 0.12 },
    { f: 784, at: 0.28, len: 0.4, type: "triangle", vol: 0.13 },
  ],
  lose: [
    { f: 392, at: 0, len: 0.24, type: "triangle", vol: 0.11 },
    { f: 330, at: 0.22, len: 0.24, type: "triangle", vol: 0.11 },
    { f: 262, at: 0.44, len: 0.5, type: "triangle", vol: 0.11 },
  ],
};

/** Plays `cue` now; a no-op until the context is unlocked by a user gesture. */
export function playCue(ctx: AudioContext | undefined, cue: Cue, opts: CueOptions = {}) {
  if (!ctx || ctx.state !== "running") return;
  const start = ctx.currentTime;
  const out = ctx.createStereoPanner();
  out.pan.value = Math.max(-1, Math.min(1, opts.pan ?? 0));
  out.connect(ctx.destination);
  const level = distanceGain(opts.distance);

  if (cue === "shot") {
    // Paint gun: a filtered noise crack over a short low thump.
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer(ctx);
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 1800;
    band.Q.value = 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.22 * level, start);
    g.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
    src.connect(band).connect(g).connect(out);
    src.start(start);
    src.stop(start + 0.16);
    tone(ctx, out, { f: 140, f2: 55, at: 0, len: 0.12, type: "sine", vol: 0.18 * level }, start);
    return;
  }
  for (const note of NOTES[cue]) tone(ctx, out, { ...note, vol: note.vol * level }, start);
}

function tone(ctx: AudioContext, out: AudioNode, n: Note, t0: number) {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  const at = t0 + n.at;
  osc.type = n.type ?? "sine";
  osc.frequency.setValueAtTime(n.f, at);
  if (n.f2) osc.frequency.exponentialRampToValueAtTime(n.f2, at + n.len);
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(n.vol, at + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, at + n.len);
  osc.connect(g).connect(out);
  osc.start(at);
  osc.stop(at + n.len + 0.02);
}
