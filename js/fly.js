// Fly-through: a 3D camera that rides a planned route, looking ahead, with play/pause, speed,
// the elevation chart as a scrubber, and blind crests called out as they come up.
import { FLY, TERRAIN, WEATHER } from './config.js';
import { cumulative, bearing, miles, fmtDuration, boundsOf, nearestIndex } from './geo.js';
import { timesAlong, sky } from './weather.js';
import { routeRefs } from './routing.js';
import { icon, h, elevationChart } from './ui.js';
import { check } from './check.js';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Index i with arr[i] <= v < arr[i + 1] (arr ascending), and how far v is between them.
function bracket(arr, v) {
  let lo = 0, hi = arr.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) lo = mid; else hi = mid;
  }
  const span = arr[lo + 1] - arr[lo];
  return { i: lo, f: span > 0 ? clamp((v - arr[lo]) / span, 0, 1) : 0 };
}

// A route as something to play: where the rider is (meters along) at each second of riding,
// and back, the point at any meters, and which way to look from there.
export function flight(route) {
  const path = route.path, cum = cumulative(path), t = timesAlong(route);
  const total = cum[cum.length - 1], seconds = t[t.length - 1];
  const map = (from, to, v) => {
    if (path.length < 2) return 0;
    const { i, f } = bracket(from, v);
    return to[i] + (to[i + 1] - to[i]) * f;
  };
  const pointAt = m => {
    if (path.length < 2) return path[0];
    const { i, f } = bracket(cum, clamp(m, 0, total)), a = path[i], b = path[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  return {
    total, seconds, pointAt,
    metersAtIndex: i => cum[clamp(i, 0, cum.length - 1)],
    metersAt: s => map(t, cum, clamp(s, 0, seconds)),
    secondsAt: m => map(cum, t, clamp(m, 0, total)),
    index: m => bracket(cum, clamp(m, 0, total)).i,
    // Toward the route `ahead` meters on (near the end, along its last stretch).
    lookFrom: (m, ahead) => {
      const from = clamp(Math.min(m, total - ahead), 0, total);
      return bearing(pointAt(from), pointAt(from + ahead));
    },
  };
}

// Valhalla maneuvers that aren't a turn to call out: starts and arrivals (every stop is one),
// "becomes", "continue", "stay straight".
const NOT_TURNS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 22]);

// The next turn after path index `at`, or null.
export const nextTurn = (maneuvers, at) => (maneuvers || []).find(x => x.at > at && !NOT_TURNS.has(x.type) && x.text) || null;

// The road's grade in % at meters m (up positive), over about ±halfM; null without a profile.
export function gradeAt(profile, m, halfM = 150) {
  if (!profile) return null;
  const s = profile.samples, n = s.length - 1, step = profile.meters / n || 1;
  const j = Math.round(m / step), k = Math.max(1, Math.round(halfM / step));
  const a = s[clamp(j - k, 0, n)], b = s[clamp(j + k, 0, n)];
  return b.m > a.m ? (b.ft - a.ft) / 3.281 / (b.m - a.m) * 100 : 0;
}

// The road's height at the middle of `heights` (the terrain's, read every stepM along the road, as many either side
// of the spot): the highest of them, each lowered by `grade` per metre away. Where the terrain climbs and falls no
// faster than grade (a road), that's the terrain under the spot. Where it dips more steeply (the ground under a bridge
// or a flyover, which the terrain data has instead of the deck) the dip is filled in, sagging at most grade over half
// the span. A height of 0 (terrain not loaded there yet) never wins over a real one.
/** @param {number[]} heights @param {number} stepM @param {number} grade @returns {number} */
export function roadHeight(heights, stepM, grade) {
  if (!check(heights.length % 2 === 1 && stepM > 0 && grade >= 0, 'roadHeight: an odd number of heights, a step, a grade')) return 0;
  const mid = (heights.length - 1) / 2;
  let best = -Infinity;
  heights.forEach((z, i) => { best = Math.max(best, z - grade * stepM * Math.abs(i - mid)); });
  return best;
}

// The road a turn goes onto: its route numbers and name ("MO 350 / Blue Parkway"), else the
// router's words. An exit says what its sign says: the number, the road with the way it heads (the sign's, as the
// road's own name has no "North"), and where it's toward ("Exit 79 · I 435 North toward Topeka").
export function turnOnto(t) {
  const names = [...new Set(t.names || [])].slice(0, 2), s = t.sign || {};
  const head = [s.num ? `Exit ${s.num}` : '', s.branch || names.join(' / ')].filter(Boolean).join(' · ');
  if (!head) return t.text;
  return s.toward ? `${head} toward ${s.toward}` : head;
}

// An arrow for a Valhalla maneuver type.
const RIGHT = new Set([9, 10, 11, 18, 20, 23, 37]), LEFT = new Set([14, 15, 16, 19, 21, 24, 38]);  // 37, 38: merge right, left
export const turnArrow = type => RIGHT.has(type) ? '↱' : LEFT.has(type) ? '↰' : type === 12 || type === 13 ? '↶'
  : type === 26 || type === 27 ? '⟲' : '↑';

// A heading turned part of the way (k, 0–1) toward another, the short way around.
export const turn = (from, to, k) => (from + ((to - from + 540) % 360 - 180) * k + 360) % 360;

// A ride drawn small, north up, in a box of class `cls`: { el, x(lon), y(lat) in the drawing, dot (the rider: place
// it with put([lat, lon])), ridden(path so far: drawn grey over the line), marks([{ p, color }]: dots on it), at(click
// event) → [lat, lon] }. The fly-through's and Ride mode's mini-map.
export function miniMap(path, cls) {
  const b = boundsOf(path), k = Math.cos((b[0] + b[2]) / 2 * Math.PI / 180);
  const w = (b[3] - b[1]) * k || 1e-6, ht = b[2] - b[0] || 1e-6, S = 100 / Math.max(w, ht);
  const x = lon => (lon - b[1]) * k * S + (100 - w * S) / 2, y = lat => (b[2] - lat) * S + (100 - ht * S) / 2;
  const pts = list => {
    const step = Math.max(1, Math.floor(list.length / 500));
    return list.filter((_, i) => i % step === 0).concat([list[list.length - 1]]).map(p => `${x(p[1]).toFixed(1)},${y(p[0]).toFixed(1)}`).join(' ');
  };
  const el = h(`div.${cls}`);
  el.innerHTML = `<svg viewBox="-8 -8 116 116"><polyline points="${pts(path)}" fill="none" stroke="#4dabf7" stroke-width="3"
    stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <polyline class="ridden" points="" fill="none" stroke="#868e96" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <g class="marks"></g>
    <circle cx="${x(path[0][1]).toFixed(1)}" cy="${y(path[0][0]).toFixed(1)}" r="4" fill="#fff"/>
    <circle class="dot" r="6" fill="#ffd43b" stroke="#111" stroke-width="2"/></svg>`;
  const dot = el.querySelector('.dot');
  return {
    el, x, y, dot,
    put: p => { dot.setAttribute('cx', x(p[1]).toFixed(1)); dot.setAttribute('cy', y(p[0]).toFixed(1)); },
    ridden: list => el.querySelector('.ridden').setAttribute('points', list && list.length > 1 ? pts(list) : ''),
    marks: list => { el.querySelector('.marks').innerHTML = list.map(m => `<circle cx="${x(m.p[1]).toFixed(1)}" cy="${y(m.p[0]).toFixed(1)}" r="3.5" fill="${m.color}" stroke="#111" stroke-width="1.5"/>`).join(''); },
    at: e => {
      const box = el.querySelector('svg').getBoundingClientRect();
      const cx = (e.clientX - box.left) / box.width * 116 - 8, cy = (e.clientY - box.top) / box.height * 116 - 8;
      return [b[2] - (cy - (100 - ht * S) / 2) / S, b[1] + (cx - (100 - w * S) / 2) / S / k];
    },
  };
}

export class Fly {
  // crests: [{ mile }] along the route; profile: the elevation profile, or null; roadAt(p, heading):
  // the road there as { ref, name, curvy, limit, posted }, if known (else the router's names);
  // weatherAt(m, s): the forecast row (weather.js atPassing) at meters m, s seconds into the ride.
  constructor(mapView, { route, profile, crests, roadAt, weatherAt, onClose }) {
    this.mapView = mapView;
    this.map = mapView.map;
    this.route = route;
    this.f = flight(route);
    this.profile = profile;
    this.crests = (crests || []).map(c => c.mile * 1609.34);
    this.onClose = onClose;
    this.roadAt = roadAt || (() => null);
    this.weatherAt = weatherAt || (() => null);
    this.shown = 0;
    this.lift = this.liftTo = FLY.exaggeration;  // how much taller than life the terrain is drawn
    this.speed = FLY.speed;
    this.s = 0;
    this.heading = null;
    this.pitch = innerHeight > innerWidth ? FLY.pitchTall : FLY.pitch;  // a tall phone screen: less sky
    this.dip = 0;  // degrees steeper than pitch, while a hill would hide the rider
    this.zoom = FLY.zoom;  // as asked for (a zoom by hand is kept); the camera may back off from hills
    this.playing = false;
    this.raf = null;
    /** @type {number | null} */
    this.level = null;  // while playing: the height the camera looks at (roadLevel), in the map's exaggerated metres
    this.levelM = 0;  // and where along the ride it was worked out
    this.saved = { pitch: this.map.getPitch(), bearing: this.map.getBearing(), maxPitch: this.map.getMaxPitch(), terrain: this.map.getTerrain(),
      clamped: this.map.getCenterClampedToGround() };
    this.key = e => {
      if (e.key === 'Escape') this.close();
      else if (e.key === ' ' && !e.target.closest('input, button')) { e.preventDefault(); this.toggle(); }
    };
    this.build();
    this.resize = () => this.pad();
    // Asked for every frame: the map lowers the tilt when the camera would be inside a hill (or
    // looks it, before the terrain there has loaded). A tilt by hand is kept.
    this.tilted = e => { if (e.originalEvent) { this.pitch = this.map.getPitch(); this.dip = 0; } };
    this.zoomed = e => { if (e.originalEvent) this.zoom = this.map.getZoom(); };
    this.map.on('pitchend', this.tilted);
    this.map.on('zoomend', this.zoomed);
    document.addEventListener('keydown', this.key);
    addEventListener('resize', this.resize);
    document.body.classList.add('flying');
    this.map.setMaxPitch(TERRAIN.maxPitch);
    this.map.setTerrain({ source: 'dem', exaggeration: this.lift });
    mapView.showRoadMarks(false);
    this.pad();
    const p = this.f.pointAt(0);
    this.heading = this.f.lookFrom(0, FLY.aheadM);
    this.map.jumpTo({ center: [p[1], p[0]], zoom: FLY.zoom, pitch: this.pitch, bearing: this.heading });
    this.draw();
    this.play();
  }

  // The rider sits low on the screen (still above the bar), so most of the view is the road
  // ahead. Only top padding: more padding lowers how far the map lets the camera tilt.
  pad() {
    this.map.setPadding({ top: Math.round(innerHeight * 0.4), bottom: 0, left: 0, right: 0 });
  }

  build() {
    this.playBtn = h('button.icon-btn.fly-play', { title: 'Play / pause (space)', onclick: () => this.toggle() });
    this.speedBtn = h('button.btn.small.fly-speed', { title: 'Speed, times real riding time', onclick: () => {
      const s = FLY.speeds;
      this.speed = s[(s.indexOf(this.speed) + 1) % s.length];
      this.speedBtn.textContent = `${this.speed}×`;
    } }, `${this.speed}×`);
    this.readout = h('div.fly-readout');
    this.callout = h('div.fly-crest', { hidden: true });
    this.sign = h('div.fly-road');
    this.turnEl = h('div.fly-turn', { hidden: true });
    this.limitEl = h('div.fly-limit', { hidden: true });
    this.paceEl = h('span.fly-pace');
    this.wxEl = h('div.fly-wx', { hidden: true });
    this.mini = this.miniMap();
    // What comes and goes (the turn, the speed limit) sits last in each column, so it never
    // pushes the steady things (weather, mini-map) around.
    this.hud = h('div.fly-hud', {}, h('div.fly-hud-left', {}, this.wxEl, this.turnEl),
      h('div.fly-hud-right', {}, this.mini, this.limitEl));
    this.now = h('div.fly-now');
    let down = false;
    const chart = this.profile ? elevationChart(this.profile, s => { if (down && s) this.seek(this.f.secondsAt(s.m)); }) : null;
    if (chart) {
      chart.classList.add('fly-chart');
      chart.append(this.now);
      // Capture: before the chart's own pointerdown, which reports the spot (and so seeks).
      chart.addEventListener('pointerdown', () => { down = true; this.wasPlaying = this.playing; this.pause(); }, true);
      addEventListener('pointerup', this.up = () => { if (down) { down = false; if (this.wasPlaying) this.play(); } });
    }
    this.slider = chart ? null : h('input.fly-slider', { type: 'range', min: 0, max: 1000, value: 0,
      oninput: e => this.seek(this.f.seconds * e.target.value / 1000) });
    // Above the bar: the road you're on, and a blind crest coming up stacked over it (they
    // grow upward from the bar, so the road sign never moves).
    this.bar = h('div.fly-bar', {},
      h('div.fly-above', {}, this.callout, this.sign),
      h('div.fly-top', {}, this.readout, h('button.icon-btn', { title: 'Close (Esc)', html: icon.x, onclick: () => this.close() })),
      chart || this.slider,
      h('div.fly-controls', {}, this.playBtn, this.speedBtn, this.paceEl,
        h('span.muted.small.grow', {}, `${miles(this.f.total)} mi · ${fmtDuration(this.f.seconds)}`)));
    document.body.append(this.hud, this.bar);
    this.riderEl = h('div.fly-rider', { hidden: true });
    this.map.getContainer().append(this.riderEl);
  }

  play() {
    if (this.s >= this.f.seconds - 0.5) this.s = 0;
    this.playing = true;
    // The camera's height comes from roadLevel while playing; paused (and panning by hand), the map's own.
    this.map.setCenterClampedToGround(false);
    this.map.dragPan.disable();
    this.playBtn.innerHTML = icon.pause;
    this.last = performance.now();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(now => this.frame(now));
  }

  pause() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.level = null;
    this.map.setCenterClampedToGround(this.saved.clamped);
    this.showRider(this.f.pointAt(this.f.metersAt(this.s)));
    this.map.dragPan.enable();
    this.playBtn.innerHTML = icon.play;
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  seek(s) {
    this.s = clamp(s, 0, this.f.seconds);
    this.heading = null;  // look straight down the road from the new spot
    this.draw();
  }

  frame(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.s += dt * this.speed;
    if (this.s >= this.f.seconds) { this.s = this.f.seconds; this.draw(dt); return this.pause(); }
    this.draw(dt);
    this.raf = requestAnimationFrame(t => this.frame(t));
  }

  // Camera, rider dot and readout for the current moment. dt: seconds since the last frame,
  // for easing the turn (none: face the road at once).
  draw(dt) {
    const m = this.f.metersAt(this.s), p = this.f.pointAt(m), want = this.f.lookFrom(m, FLY.aheadM);
    this.heading = this.heading == null || !dt ? want : turn(this.heading, want, 1 - Math.exp(-dt / FLY.turnS));
    // What's under the rider, and the text, a few times a second is plenty.
    const due = !dt || performance.now() - this.shown >= 250;
    if (due) {
      this.here = this.roadAt(p, this.f.lookFrom(m, 40));
      this.liftTo = this.here && this.here.curvy ? FLY.exaggeration : FLY.flatExaggeration;
    }
    this.terrainLift(dt);
    const view = { center: [p[1], p[0]], bearing: this.heading, pitch: this.pitch - this.dip };
    const level = this.playing ? this.roadLevel(m, dt) : null;
    this.map.jumpTo(level == null ? view : { ...view, elevation: level });
    this.keepTilt(dt, p);
    this.showRider(p);
    this.miniDot.setAttribute('cx', this.miniX(p[1]).toFixed(1));
    this.miniDot.setAttribute('cy', this.miniY(p[0]).toFixed(1));
    this.now.style.left = `${m / this.f.total * 100}%`;
    if (this.slider) this.slider.value = Math.round(this.s / this.f.seconds * 1000);
    if (!due) return;
    this.shown = performance.now();
    const at = this.f.index(m), man = (this.route.maneuvers || []).find(x => at >= x.at && at < x.end);
    this.showRoad(this.here, man);
    this.showTurn(at, m);
    this.showWeather(m);
    // The pace the router expects here: what the playback runs at, times the speed button.
    const mph = man && man.s > 0 ? man.km / man.s * 3600 / 1.609 : null;
    this.paceEl.textContent = mph ? `riding ~${Math.round(mph)} mph` : '';
    const sample = this.profile && this.profile.samples[Math.round(m / this.f.total * (this.profile.samples.length - 1))];
    const grade = gradeAt(this.profile, m);
    this.readout.replaceChildren(
      h('b', {}, `Mile ${miles(m)}`), ` · ${fmtDuration(this.s)} in`,
      sample ? ` · ${Math.round(sample.ft).toLocaleString()} ft` : '',
      grade != null && Math.abs(grade) >= 3 ? h('span.fly-grade', {}, ` · ${grade > 0 ? '↗' : '↘'} ${Math.round(Math.abs(grade))}%`) : '');
    const crest = this.crests.find(c => c - m > -40 && c - m < FLY.crestM);
    this.callout.hidden = crest == null;
    if (crest != null) this.callout.textContent = crest - m > 30 ? `⚠ Blind crest ahead · ${Math.round((crest - m) * 3.281 / 10) * 10} ft` : '⚠ Blind crest';
  }

  // MapLibre flattens the view when the camera would be inside a hill (zoomed in close among
  // hills, or before the terrain there has loaded), down to looking straight down. Back the
  // camera off instead, and ease back in to the zoom asked for once it's clear. A hill can also
  // sit between the camera and the rider (p) and hide the dot. Backing off doesn't help there (the
  // camera moves back along the same line of sight), so look down more steeply until it clears,
  // and ease back up after.
  keepTilt(dt, p) {
    const map = this.map, tilt = () => map.jumpTo({ pitch: this.pitch - this.dip });
    const flat = () => map.getPitch() < this.pitch - this.dip - 1;
    for (let k = 0; k < 40 && flat(); k++) map.jumpTo({ zoom: map.getZoom() - 0.1, pitch: this.pitch - this.dip });
    if (dt && !map.isZooming() && map.getZoom() < this.zoom - 0.01) {
      const z = map.getZoom();
      map.jumpTo({ zoom: Math.min(this.zoom, z + 0.5 * dt), pitch: this.pitch - this.dip });
      if (flat()) map.jumpTo({ zoom: z, pitch: this.pitch - this.dip });  // not clear yet
    }
    for (let k = 0; k < 40 && this.dip < FLY.maxDip && this.hidden(p); k++) { this.dip = Math.min(FLY.maxDip, this.dip + 1); tilt(); }
    if (dt && this.dip > 0) {
      const d = this.dip;
      this.dip = Math.max(0, d - FLY.dipBack * dt);
      tilt();
      if (flat() || this.hidden(p)) { this.dip = d; tilt(); }  // not clear yet
    }
  }

  // The height the camera looks at while playing, at meters m: the road's (roadHeight, from the
  // terrain around m), eased over roadEaseM of riding and roadS of time, so the terrain loading in
  // sharper or the road changing slope doesn't jolt it. Null until there's terrain here.
  /** @param {number} m @param {number} [dt] @returns {number | null} */
  roadLevel(m, dt) {
    const k = Math.round(FLY.roadM / FLY.roadStepM), heights = [];
    for (let i = -k; i <= k; i++) {
      const q = this.f.pointAt(m + i * FLY.roadStepM);
      heights.push(this.map.queryTerrainElevation([q[1], q[0]]) || 0);
    }
    const want = roadHeight(heights, FLY.roadStepM, FLY.roadGrade * this.lift);  // the heights are exaggerated too
    const moved = Math.abs(m - this.levelM);
    this.levelM = m;
    if (!want) return this.level;
    const from = this.level ?? this.map.transform.elevation;
    this.level = dt ? from + (want - from) * (1 - Math.exp(-moved / FLY.roadEaseM - dt / FLY.roadS)) : want;
    return this.level;
  }

  // Whether the ground rises above the line from the camera down to the rider at p ([lat, lon]):
  // samples the terrain along it, up to just short of the road. Paused, the map sets the camera's
  // height from the ground only on the next frame, so it's taken from the ground at the rider.
  hidden(p) {
    const map = this.map, tr = map.transform;
    if (!p || !map.terrain) return false;
    const ground = map.queryTerrainElevation([p[1], p[0]]) || 0, base = map.getCenterClampedToGround() ? ground : tr.elevation;
    const c = tr.getCameraLngLat(), up = tr.getCameraAltitude() - tr.elevation + base;
    for (let k = 1; k <= 40; k++) {
      const t = k / 40 * 0.96, at = [c.lng + (p[1] - c.lng) * t, c.lat + (p[0] - c.lat) * t];
      if ((map.queryTerrainElevation(at) || 0) > up + (ground - up) * t + 1.5) return true;
    }
    return false;
  }

  // The rider at p ([lat, lon]). Playing, the camera looks at the rider's spot at the road's height, so that's the
  // map's center point, and the rider is drawn there over the map: as a dot on the map it lies on the ground, which
  // sank into the gap under every bridge. Paused, the camera is on the ground again and the map can be panned, so
  // the dot goes back on the map.
  /** @param {number[]} p */
  showRider(p) {
    this.riderEl.hidden = !this.playing;
    this.mapView.setRider(this.playing ? null : p);
    if (!this.playing) return;
    const c = this.map.transform.centerPoint;
    this.riderEl.style.transform = `translate(${c.x}px, ${c.y}px)`;
  }

  // The road sign (route number and name) and its speed limit: from our road data under the
  // rider, else the router's street names (and no limit).
  showRoad(here, man) {
    const refs = man ? routeRefs(man) : [], names = man ? man.names.filter(n => !routeRefs({ names: [n] }).length) : [];
    const ref = here ? here.ref : refs[0], name = here ? here.name : names[0];
    this.sign.replaceChildren(ref ? h('span.fly-ref', {}, ref) : '', name && name !== ref ? h('span.fly-name', {}, name) : '');
    this.sign.hidden = !ref && !name;
    const limit = here && here.limit;
    this.limitEl.hidden = !limit;
    if (limit) {
      this.limitEl.classList.toggle('est', !here.posted);
      this.limitEl.replaceChildren(h('small', {}, here.posted ? 'SPEED LIMIT' : 'LIKELY'), h('b', {}, limit));
      this.limitEl.title = here.posted ? 'Posted speed limit' : 'No posted limit in OpenStreetMap: the usual limit for this kind of road';
    }
  }

  // The whole ride, north up, with the rider on it; a tap there jumps the ride to that spot.
  miniMap() {
    const path = this.route.path, m = miniMap(path, 'fly-mini');
    this.miniX = m.x;
    this.miniY = m.y;
    this.miniDot = m.dot;
    m.el.title = 'The whole ride: tap to jump there';
    m.el.addEventListener('click', e => this.seek(this.f.secondsAt(this.f.metersAtIndex(nearestIndex(path, m.at(e))))));
    return m.el;
  }

  // The forecast here, for when you'd be here: the clock time, sky, temperature, rain, gusts.
  showWeather(m) {
    const r = this.weatherAt(m, this.s);
    this.wxEl.hidden = !r || r.none;
    if (!r || r.none) return;
    const bad = r.code >= 95 || r.rain >= WEATHER.rainPct || r.gust >= WEATHER.gustMph || r.temp <= WEATHER.coldF || r.temp >= WEATHER.hotF;
    this.wxEl.classList.toggle('warn', bad);
    this.wxEl.replaceChildren(
      h('b', {}, new Date(r.when).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })),
      ` ${sky(r.code)[2]} ${Math.round(r.temp)}°F · rain ${r.rain ?? 0}%`, r.gust >= 20 ? ` · gusts ${Math.round(r.gust)} mph` : '');
    this.wxEl.title = `${sky(r.code)[1]}: the forecast here for when you'd be here, leaving at the time set under Weather`;
  }

  // The next turn, from a mile and a half out.
  // On the map too: the road you'll turn onto, on a tag standing over the turn.
  showTurn(at, m) {
    const t = nextTurn(this.route.maneuvers, at), d = t ? this.f.metersAtIndex(t.at) - m : Infinity;
    this.turnEl.hidden = d > 2400;
    if (d <= 2400) this.turnEl.replaceChildren(h('b', {}, d < 50 ? 'Now' : `In ${miles(d)} mi`), ` ${t.text}`);
    const onto = d <= 2400 ? turnOnto(t) : null;
    this.mapView.setTurnTag(onto && this.route.path[t.at], onto, onto && turnArrow(t.type));
  }

  // Tall hills on back roads, where they're the point. On highways and in town the terrain data
  // has no bridges (an overpass is the ground under it) and cuts and fills look like canyons
  // when exaggerated, so it eases down there. MapLibre reads the terrain's exaggeration every
  // frame, so changing it in place is smooth (setTerrain would rebuild the terrain).
  terrainLift(dt) {
    this.lift += (this.liftTo - this.lift) * (dt ? 1 - Math.exp(-dt / FLY.liftS) : 1);
    if (this.map.terrain) this.map.terrain.exaggeration = this.lift;
  }

  close() {
    this.pause();
    document.removeEventListener('keydown', this.key);
    removeEventListener('resize', this.resize);
    this.map.off('pitchend', this.tilted);
    this.map.off('zoomend', this.zoomed);
    if (this.up) removeEventListener('pointerup', this.up);
    this.bar.remove();
    this.hud.remove();
    this.riderEl.remove();
    this.mapView.setTurnTag(null);
    document.body.classList.remove('flying');
    this.mapView.setRider(null);
    this.mapView.showRoadMarks(true);
    this.map.setTerrain(this.saved.terrain);
    this.map.jumpTo({ pitch: this.saved.pitch, bearing: this.saved.bearing });
    this.map.setMaxPitch(this.saved.maxPitch);
    this.onClose();
  }
}
