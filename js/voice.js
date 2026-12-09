// Ride mode's voice. Recorded clips (voice/<id>/<clip>, made by tools/make_voice.py from voice/phrases.json) by default:
// on iPhone an audio file plays over music in another app, while the phone's own voice stops it for good (found with
// sound-check.html). The phone's voices can be picked instead, but stop the music. The pick and its speed are kept on
// this device (every phone has its own voices).
//
// The natural recorded voices (Deepgram Aura-2, voices.json "speaker") also say road names: "onto Northeast Strother
// Road." made by the API's /speak (worker/), fetched when a ride starts while there's signal and played after the
// turn. Only the name is sent; a name not there yet is just left out.
import { API_URL } from './config.js';
import { louder } from './loud.js';

const KEY = 'rf2-voice-pick';
export const SAMPLE = { text: 'In half a mile, turn right onto Missouri D.', clips: ['dhalf', 'right'], name: 'MO D' };
export const RATES = [['0.85', 'Slower'], ['1', 'Normal'], ['1.15', 'Faster']];
// How much louder than recorded the clips play, in dB (loud.js), and the default: Loud (12-09, it was under his music).
export const LEVELS = [['0', 'Normal'], ['6', 'Loud'], ['12', 'Loudest']];
/** @param {{ boost?: string }} pick */
export const boostOf = pick => Number(pick.boost ?? '6') || 0;
export const log = [];  // the words of each thing said (for tests)

let library = [];  // the recorded voices, [{ id, label, ext, chime }], from voice/voices.json
const CHIME = 'voice/chime.wav';
export const loadVoices = () => fetch('voice/voices.json').then(r => r.json()).then(list => { library = list; return list; }).catch(() => []);
export const recorded = () => library;

// { id } a recorded voice, or { phone: true, uri } one of the phone's ('' its default); and rate. Nothing picked (or
// a recorded voice that's gone): the first recorded voice.
/** @typedef {{ id?: string, phone?: boolean, uri?: string, rate?: string, boost?: string }} VoicePick */
/** @returns {VoicePick} */
export function voicePick() {
  /** @type {VoicePick} */
  let pick = {};
  try { pick = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { /* none */ }
  return pick.phone || library.some(v => v.id === pick.id) ? pick : { ...pick, id: library[0] && library[0].id };
}
export function setVoicePick(pick) {
  try { localStorage.setItem(KEY, JSON.stringify(pick)); } catch (e) { /* storage unavailable */ }
}

// The phone's English voices, the better-sounding ones (Premium, Enhanced, Natural) first, then US ones.
export function phoneVoices() {
  const all = globalThis.speechSynthesis ? speechSynthesis.getVoices() : [];
  const rank = v => (/premium|enhanced|natural|neural/i.test(v.name) ? 0 : 2) + (v.lang === 'en-US' ? 0 : 1);
  return all.filter(v => /^en/i.test(v.lang)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

// Safari's audio session: "transient" lets an audio file play over other apps' audio (the default stops it).
function mixIn() {
  try { if (navigator.audioSession) navigator.audioSession.type = 'transient'; } catch (e) { /* not supported */ }
}

// One player for every clip: an iPhone lets a page play sound only after a tap has played it once (Ride mode's
// start does), then from then on. A phrase is a few clips played one after another.
const player = typeof Audio === 'function' ? new Audio() : null;
let queue = [];
const loaded = new Map();  // clip URL → the clip's bytes in memory (preload): plays with no signal, and no partial loads
export const clipsLoaded = () => loaded.size;
// "<dB>|<clip URL or name key>" → the clip at that loudness, ready to play (a blob URL). Made when first played, at most
// once for each clip and level (three), so it's no bigger than the clips times three.
const made = new Map();
/** @param {string} key @param {ArrayBuffer} raw @param {number} db */
function playable(key, raw, db) {
  const k = `${db}|${key}`;
  if (!made.has(k)) made.set(k, URL.createObjectURL(new Blob([(db && louder(raw, db)) || raw], { type: 'audio/wav' })));
  return made.get(k);
}
const next = () => {
  const src = queue.shift();
  if (!src) return;
  player.src = src;
  player.play().catch(() => { queue = []; });
};
if (player) player.addEventListener('ended', next);

// A road's name the way it's said: route numbers spelled out ("MO 150" → "Missouri 150").
/** @type {[RegExp, string][]} */
const SAY = [[/^MO\b/, 'Missouri'], [/^KS\b/, 'Kansas'], [/^TX\b/, 'Texas'], [/^US\b/, 'U.S.'], [/^I[- ](?=\d)/, 'Interstate '],
  [/^FM\b/, 'Farm to Market'], [/^RM\b/, 'Ranch to Market'], [/^CR\b/, 'County Road'],
  [/^SH\b/, 'State Highway'], [/^OK\b/, 'Oklahoma'], [/^AR\b/, 'Arkansas'],
  // Missouri's other neighbors (2026-11-20). Nebraska's routes are "N 2": only with a number, so "N Main St" stays.
  [/^IL\b/, 'Illinois'], [/^KY\b/, 'Kentucky'], [/^IA\b/, 'Iowa'], [/^TN\b/, 'Tennessee'], [/^SR\b/, 'State Route'],
  [/^NE(?=[- ]?\d)/, 'Nebraska'], [/^N(?=[- ]?\d)/, 'Nebraska']];
export function sayable(name) {
  let s = String(name).trim();
  for (const [re, w] of SAY) s = s.replace(re, w);
  return s.replace(/-/g, ' ');
}
const named = new Map();  // "<speaker>|onto <name>." → the clip's bytes (a WAV), a fetch in flight, or null (couldn't)
const nameText = name => `onto ${sayable(name)}.`;

// Fetch the name clips for these roads in the picked voice, if it's one that can say them.
export function loadNames(names, pick = voicePick()) {
  const v = !pick.phone && library.find(x => x.id === pick.id);
  if (!v || !v.speaker) return Promise.resolve();
  return Promise.all([...new Set(names.filter(Boolean))].map(name => {
    const text = nameText(name), key = `${v.speaker}|${text}`;
    if (!/^[\p{L}\p{N} .,'’&!?:;()/-]{1,120}$/u.test(text)) return null;
    if (named.has(key)) return named.get(key);
    // A WAV, so it can be made louder like the rest (loud.js).
    const job = fetch(`${API_URL}/speak`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice: v.speaker, format: 'wav' }) })
      .then(r => (r.ok ? r.arrayBuffer() : null))
      .then(b => { const raw = b && b.byteLength ? b : null; named.set(key, raw); return raw; })
      .catch(() => { named.delete(key); return null; });  // no signal: try again next time
    named.set(key, job);
    return job;
  }));
}
/** @param {{ speaker?: string }} v @param {string | undefined} name @param {number} db */
const nameClip = (v, name, db) => {
  const key = v.speaker && name ? `${v.speaker}|${nameText(name)}` : '', raw = key ? named.get(key) : null;
  return raw instanceof ArrayBuffer ? playable(`name:${key}`, raw, db) : null;
};

// Say a phrase { text, clips, name? }: the clips in the picked recorded voice (then the road's name, if the voice has
// it), else the text in the phone's voice.
export function speak(phrase, pick = voicePick()) {
  if (!phrase) return;
  log.push(phrase.text);
  mixIn();
  const v = !pick.phone && phrase.clips && player && library.find(x => x.id === pick.id);
  if (v) {
    if (globalThis.speechSynthesis) speechSynthesis.cancel();
    // A robotic voice (chime) beeps first: a robot calling in, not one trying to sound like a person.
    const db = boostOf(pick), name = nameClip(v, phrase.name, db);
    if (!name && phrase.name) void loadNames([phrase.name], pick);  // for next time (a heads-up comes before the call)
    // A clip not loaded yet plays from the site, as recorded.
    queue = [...(v.chime ? [CHIME] : []), ...phrase.clips.map(k => `voice/${v.id}/${k}.${v.ext}`)].map(u => (loaded.has(u) ? playable(u, loaded.get(u), db) : u));
    if (name) queue.push(name);
    player.playbackRate = Number(pick.rate) || 1;
    return next();
  }
  if (!globalThis.speechSynthesis || !phrase.text) return;
  queue = [];
  if (player) player.pause();
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(phrase.text), pv = pick.uri && speechSynthesis.getVoices().find(x => x.voiceURI === pick.uri);
  if (pv) u.voice = pv;
  u.lang = pv ? pv.lang : 'en-US';
  u.rate = Number(pick.rate) || 1;
  speechSynthesis.speak(u);
}

export function hush() {
  queue = [];
  if (player) player.pause();
  if (globalThis.speechSynthesis) speechSynthesis.cancel();
}

// Load every clip of the picked voice now, while there's signal, so the ride's calls play without it.
export async function preload(pick = voicePick()) {
  const v = !pick.phone && library.find(x => x.id === pick.id);
  if (!v) return;
  try {
    const keys = Object.keys(await (await fetch('voice/phrases.json')).json());
    const urls = [...(v.chime ? [CHIME] : []), ...keys.map(k => `voice/${v.id}/${k}.${v.ext}`)];
    await Promise.all(urls.map(async url => {
      if (loaded.has(url)) return;
      const res = await fetch(url).catch(() => null);
      if (res && res.ok) loaded.set(url, await res.arrayBuffer());
    }));
  } catch (e) { /* offline: the calls play if they were loaded before */ }
}
