// Tiny retro beeps with WebAudio. The context is created lazily on the first
// tap, since browsers only allow audio after a user gesture.

let ac: AudioContext | null = null;
let master: GainNode | null = null; // every sound goes through this, for overall volume
let volume = 1;

function ctx(): AudioContext | null {
  try {
    if (!ac) {
      ac = new AudioContext();
      master = ac.createGain();
      master.gain.value = volume;
      master.connect(ac.destination);
    }
    if (ac.state === "suspended") void ac.resume();
    return ac;
  } catch {
    return null;
  }
}

function tone(freq: number, start: number, dur: number, type: OscillatorType = "square", vol = 0.08): void {
  const a = ctx();
  if (!a) return;
  const t = a.currentTime + start;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain).connect(master ?? a.destination);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

// Sample files in public/sounds/ (relative URLs: the Board serves the app from
// a folder). The bytes are fetched at startup; they're decoded into WebAudio
// once the first tap creates the AudioContext. If WebAudio can't decode them,
// an <audio> element plays the file instead, and only if that fails too do we
// fall back to a beep.
//
// The movie clips (X, O, win, tie) are gitignored and only present at home.
// A published build has only the committed *_public sounds, so X and O fall
// back to those; win and tie have none and beep.
const SAMPLE_NAMES = ["X", "O", "win", "tie"] as const;
type SampleName = (typeof SAMPLE_NAMES)[number];
const PUBLIC_FALLBACK: Partial<Record<SampleName, string>> = { X: "X_public", O: "O_public" };

const fileUrl = (file: string) => `./sounds/${file}.wav`;
const fetchWav = (file: string) =>
  fetch(fileUrl(file)).then((r) =>
    r.ok ? r.arrayBuffer().then((b) => ({ file, b })) : Promise.reject(new Error(`HTTP ${r.status}`)));

const bytes = new Map<SampleName, Promise<ArrayBuffer>>();
const buffers = new Map<SampleName, AudioBuffer>();
const elements = new Map<SampleName, HTMLAudioElement>();

for (const n of SAMPLE_NAMES) {
  const alt = PUBLIC_FALLBACK[n];
  const found = fetchWav(n).catch((err) => (alt ? fetchWav(alt) : Promise.reject(err)));
  bytes.set(n, found.then((x) => x.b));
  bytes.get(n)!.catch(() => {}); // a missing file is expected; decodeSamples reports it
  // The <audio> element uses whichever file was found.
  found.then(({ file }) => {
    const el = new Audio(fileUrl(file));
    el.preload = "auto";
    elements.set(n, el);
  }, () => {});
}

let decodeStarted = false;
function decodeSamples(a: AudioContext): void {
  if (decodeStarted) return;
  decodeStarted = true;
  for (const n of SAMPLE_NAMES) {
    bytes.get(n)!
      .then((b) => a.decodeAudioData(b.slice(0)))
      .then((buf) => buffers.set(n, buf))
      .catch((err) => console.warn(`[sound] WebAudio can't decode ${n}.wav, using <audio>`, err));
  }
}

// At the 0-player blinding pace, sounds would pile into a roar; skip a repeat
// of the same sound that comes too soon after the last one.
const MIN_GAP_MS = 70;
const lastPlayed = new Map<SampleName, number>();

function playSample(n: SampleName, fallback: () => void): void {
  const now = performance.now();
  if (now - (lastPlayed.get(n) ?? -Infinity) < MIN_GAP_MS) return;
  lastPlayed.set(n, now);
  const a = ctx();
  const buf = buffers.get(n);
  if (a && buf) {
    const src = a.createBufferSource();
    src.buffer = buf;
    src.connect(master ?? a.destination);
    src.start();
    return;
  }
  const el = elements.get(n);
  if (!el) { fallback(); return; } // no file for this sound
  el.currentTime = 0;
  el.volume = volume;
  el.play().catch((err) => { console.warn(`[sound] can't play ${n}.wav, beeping`, err); fallback(); });
}

export const sound = {
  /** Overall effects volume, 0..1. */
  setVolume(v: number): void {
    volume = Math.max(0, Math.min(1, v));
    if (master && ac) master.gain.setTargetAtTime(volume, ac.currentTime, 0.05);
  },
  unlock(): void { const a = ctx(); if (a) decodeSamples(a); },
  click(): void { tone(1320, 0, 0.05, "square", 0.05); },
  placeX(): void { playSample("X", () => { tone(660, 0, 0.09); tone(880, 0.09, 0.09); }); },
  placeO(): void { playSample("O", () => { tone(440, 0, 0.09); tone(330, 0.09, 0.09); }); },
  win(): void { playSample("win", () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.12, 0.16))); },
  /** Very quiet, low "power-up" hum: a soft sine gliding up an octave. */
  newMatch(): void {
    const a = ctx();
    if (!a) return;
    const t = a.currentTime;
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(280, t + 0.18);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.03, t + 0.03); // gentle fade in
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    osc.connect(gain).connect(master ?? a.destination);
    osc.start(t);
    osc.stop(t + 0.35);
  },
  tie(): void { playSample("tie", () => { tone(220, 0, 0.35, "triangle", 0.1); tone(220, 0.4, 0.35, "triangle", 0.1); }); },
};
