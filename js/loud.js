// Ride mode's voice, louder (12-09, the rider: it wasn't louder than his music, which he can't turn down while riding).
// A page can't set the volume on an iPhone, and Web Audio made no sound there (FEATURES.md, the voice), so the clips
// themselves are made louder: a 16-bit PCM WAV turned up `db` decibels, with a limiter holding the peaks under the
// ceiling so it never clips. Speech gets louder on average, which is what carries over music.
import { check } from './check.js';

const CEILING = 0.94 * 32767;  // where the limiter holds the peaks (the recorded clips peak at -0.6 dBFS, just under)
// How quickly the limiter lets go after a peak. Measured on the recorded clips (12-09), the gain on speech: 80 ms
// held it down through whole syllables (+3 to +5 dB at +12); 20 ms gives +4 to +7.5 (Pandora's clips are dense
// already: about +4 at most without distorting them); 10 ms adds under a dB more and starts to roughen voices.
const RELEASE_S = 0.02;
const MAX_CHUNKS = 32;         // a WAV's chunks looked through for its format and samples

/** @param {DataView} v @param {number} o */
const tag = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));

// The format chunk's body at `o`: whether it's 16-bit PCM, and its rate and channels.
/** @param {DataView} v @param {number} o */
function formatAt(v, o) {
  const pcm = v.getUint16(o, true) === 1 && v.getUint16(o + 14, true) === 16;
  return { pcm, channels: v.getUint16(o + 2, true), rate: v.getUint32(o + 4, true) };
}

// Where a 16-bit PCM WAV's samples are: { data, end } (byte offsets), rate and channels; null for anything else. A
// streamed WAV can say its data runs on past the end (0xFFFFFFFF): it ends where the bytes do.
/** @param {ArrayBuffer} bytes @returns {{ data: number, end: number, rate: number, channels: number } | null} */
export function pcm16(bytes) {
  const v = new DataView(bytes);
  if (bytes.byteLength < 44 || tag(v, 0) !== 'RIFF' || tag(v, 8) !== 'WAVE') return null;
  let fmt = null;
  for (let o = 12, k = 0; o + 8 <= bytes.byteLength && k < MAX_CHUNKS; k++) {
    const id = tag(v, o), size = v.getUint32(o + 4, true);
    if (id === 'fmt ' && size >= 16 && o + 24 <= bytes.byteLength) fmt = formatAt(v, o + 8);
    if (id === 'data') return samplesAt(fmt, o + 8, Math.min(bytes.byteLength, o + 8 + size));
    o += 8 + size + (size % 2);
  }
  return null;
}

// The samples from byte `data` to `end`, if the format before them was 16-bit PCM.
/** @param {{ pcm: boolean, rate: number, channels: number } | null} fmt @param {number} data @param {number} end */
function samplesAt(fmt, data, end) {
  if (!fmt || !fmt.pcm || fmt.rate <= 0 || fmt.channels <= 0) return null;
  return { data, end, rate: fmt.rate, channels: fmt.channels };
}

// A copy of the WAV `db` decibels louder (0–24), its peaks held under the ceiling; null if it isn't a 16-bit PCM WAV
// (the caller plays it as it is). The limiter's attack is instant (the gain drops on the peak itself, so nothing gets
// past it) and it lets go over RELEASE_S.
/** @param {ArrayBuffer} bytes @param {number} db @returns {ArrayBuffer | null} */
export function louder(bytes, db) {
  if (!check(bytes instanceof ArrayBuffer && Number.isFinite(db) && db >= 0 && db <= 24, 'louder: WAV bytes, and 0–24 dB')) return null;
  const wav = pcm16(bytes);
  if (!wav) return null;
  const out = bytes.slice(0), v = new DataView(out), gain = 10 ** (db / 20);
  const fall = Math.exp(-1 / (RELEASE_S * wav.rate * wav.channels));
  let env = 0;
  for (let o = wav.data; o + 1 < wav.end; o += 2) {
    const x = v.getInt16(o, true) * gain;
    env = Math.max(Math.abs(x), env * fall);
    v.setInt16(o, Math.round(env > CEILING ? x * CEILING / env : x), true);
  }
  return out;
}
