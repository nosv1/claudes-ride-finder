// Ride mode: turn-by-turn on the planned ride, in the app. The map follows your GPS heading-up, a banner shows the next
// turn and a voice says it. It follows the ride's line, not its stops (nav.js), so there's nothing to remove as you go:
// skip a part and it picks you up where you're back on it; leave the ride and it routes you back on ahead of you.
// A web app only runs in front, so the screen is kept awake (phone mounted, on a charger).
import { NAV, FUEL } from './config.js';
import { Guide, callout, shown, turnName } from './nav.js';
import { bearing, distance, relAngle, miles, fmtDuration } from './geo.js';
import { turnArrow, turnOnto, turn, miniMap } from './fly.js';
import { icon, h, toast } from './ui.js';
import { TAGS, spotKind } from './tags.js';
import { speak, hush, preload, loadNames } from './voice.js';

// What Ride mode says besides the turns: the words (for the phone's voice) and the recorded clip.
const LINES = {
  start: 'Starting your ride.', detour: 'Here’s a way back to your ride.', skipahead: 'Finding a way back further on.',
  voiceon: 'Voice on.', off: 'You’re off the ride. Finding a way back.', back: 'Back on your ride.',
  skipped: 'Picking up your ride from here.', crest: 'Blind crest ahead.',
  arrive: 'You’ve arrived. Nice ride.', arriveloop: 'You’re back where you started. Nice ride.',
  gasnext: 'Get gas at the next station.', gaslow: 'Fuel’s getting low.',
  marked: 'Spot marked.', spotmarked: 'Marked spot ahead.', spotbump: 'Bump ahead.', spotpothole: 'Pothole ahead.',
  spotgravel: 'Gravel ahead.', spothazard: 'Watch out ahead.',
};
const line = k => ({ text: LINES[k], clips: [k] });

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// Closer in slow and twisty, further out at highway speed.
const zoomFor = mps => clamp(17.2 - (mps || 0) / 15, 15, 17.2);

export class Ride {
  // route: the planned ride. reroute(p, heading, target): a route from p onto the ride at target ({ p, heading }), or
  // null. roadAt(p, heading): the road there ({ ref, name, limit, posted }) or null. crests: [{ mile }] on the ride.
  // tagRoad(k, p, heading): tag the road you're on, returning its name (or null if there's no mapped road there).
  // spots: your spots on the ride ([{ spot, mile }]), called out coming up on them; markSpot(p): mark one where you are.
  // gas: { range (miles on a full tank), used (miles since filling up), onTank(used) (to keep it), stops: [{ m, name, city }]
  // along the ride }: the tank counted down, and when to stop.
  // voice: start with it on; onVoice(on) when it's switched. loop: the ride ends where it started. onClose().
  constructor(mapView, { route, reroute, roadAt, crests, tagRoad, spots, markSpot, gas, voice = true, onVoice = (/** @type {boolean} */ _on) => {}, loop = false, onClose }) {
    this.mapView = mapView;
    this.map = mapView.map;
    this.route = route;
    this.roadAt = roadAt || (() => null);
    this.tagRoad = tagRoad;
    this.voice = voice;
    this.onVoice = onVoice;
    this.loop = loop;
    this.onClose = onClose;
    this.crests = (crests || []).map(c => ({ m: c.mile * 1609.34 }));
    this.spots = (spots || []).map(x => ({ m: x.mile * 1609.34, kind: spotKind(x.spot), p: x.spot.spot }));
    this.markSpot = markSpot;
    this.marked = [];         // spots marked on this ride, to label after it
    this.range = gas ? gas.range : 0;
    this.gas = gas ? gas.stops : [];
    this.tankAt = -(gas && gas.used || 0) * 1609.34;   // where the tank was full, in metres ridden (before the start: used)
    this.onTank = gas && gas.onTank || (() => {});
    this.tankSaved = gas && gas.used || 0;
    this.gasSaid = new Set(); // warnings said, so each is said once
    this.guide = new Guide(route, { reroute, onDetour: () => { this.say(line('detour')); this.showDetour(); this.update(); },
      onSide: () => { this.showDetour(); this.update(); } });
    this.fix = null;          // the latest GPS fix
    this.shownAt = null;      // where the arrow is drawn, gliding from fix to fix
    this.glide = null;        // { from, to, t0, ms }
    this.heading = null;      // the way you're going, as drawn (eases toward the latest)
    this.zoomOff = 0;         // a zoom by hand, kept on top of the speed's
    this.following = true;
    this.ridden = 0;
    this.t0 = Date.now();
    this.build();
    document.body.classList.add('riding');
    this.saved = { pitch: this.map.getPitch(), bearing: this.map.getBearing() };
    this.pad();
    this.resize = () => this.pad();
    addEventListener('resize', this.resize);
    // A finger (or mouse) on the map holds the camera still while it's down: the camera moving every frame would cancel
    // a drag as it starts. A drag stops following (Recenter brings it back); a tap doesn't; a zoom by hand is kept.
    this.press = () => { this.held = true; };
    this.release = () => { this.held = false; };
    this.map.getCanvasContainer().addEventListener('pointerdown', this.press);
    for (const type of ['pointerup', 'pointercancel', 'touchend']) addEventListener(type, this.release);
    this.dragged = e => { if (e.originalEvent) this.follow(false); };
    this.zoomed = e => { if (e.originalEvent && this.following) this.zoomOff = this.map.getZoom() - zoomFor(this.fix && this.fix.speed); };
    this.map.on('dragstart', this.dragged);
    this.map.on('zoomend', this.zoomed);
    this.awake = () => { if (!document.hidden) void this.keepAwake(); };  // it catches its own failures
    document.addEventListener('visibilitychange', this.awake);
    void this.keepAwake();
    this.say(line('start'));  // in the tap that opened Ride mode: iPhones only play sound once a tap has let them
    void preload();  // every clip, while there's signal (it catches its own failures)
    void loadNames(this.guide.turns.map(turnName));  // and the roads' names, in a voice that says them
    this.watch = navigator.geolocation ? navigator.geolocation.watchPosition(p => this.onFix(p), e => this.gpsError(e),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }) : null;
    if (this.watch == null) this.gpsError({ code: 2 });
    this.raf = requestAnimationFrame(t => this.frame(t));
    this.update();
  }

  // You sit low on the screen, so most of it is the road ahead.
  pad() { this.map.setPadding({ top: Math.round(innerHeight * 0.42), bottom: 0, left: 0, right: 0 }); }

  build() {
    this.arrowEl = h('div.ride-arrow');
    this.distEl = h('div.ride-dist');
    this.ontoEl = h('div.ride-onto');
    this.thenEl = h('div.ride-then', { hidden: true });
    this.skipBtn = h('button.btn.small.ride-skip', { hidden: true, onclick: () => { this.guide.skip(); this.say(line('skipahead')); this.update(); } }, 'Skip ahead');
    this.sideBtn = h('button.btn.small.ride-skip', { hidden: true, onclick: () => { this.guide.cancelSide(); this.showDetour(); this.update(); } }, 'Cancel gas stop');
    // The whole ride, small, under the banner: where you are on it, what's ridden, your spots. A tap: Overview.
    this.mini = miniMap(this.route.path, 'ride-mini');
    this.mini.marks(this.spots.map(s => ({ p: s.p, color: s.kind.color })));
    this.mini.el.title = 'The whole ride: tap for Overview';
    this.mini.el.addEventListener('click', () => this.overview());
    this.banner = h('div.ride-banner', {}, h('div.ride-next', {}, this.arrowEl, h('div.ride-words', {}, this.distEl, this.ontoEl)),
      this.thenEl, this.skipBtn, this.sideBtn, this.mini.el);
    this.crestEl = h('div.fly-crest.ride-crest', { hidden: true });
    this.spotEl = h('div.fly-crest.ride-crest.ride-spot', { hidden: true });
    // One tap, no menus: a bump just happened. It's labelled after the ride.
    this.markBtn = h('button.btn.ride-mark', { onclick: () => this.mark() }, h('span', { html: icon.pin }), 'Mark spot');
    this.roadEl = h('div.ride-road');
    this.speedEl = h('div.ride-speed');
    this.limitEl = h('div.fly-limit.ride-limit', { hidden: true });
    this.leftEl = h('div.ride-left');
    this.voiceBtn = h('button.btn.ride-btn', { onclick: () => this.setVoice(!this.voice) });
    this.endBtn = h('button.btn.ride-btn.end', { onclick: () => this.end() }, h('span', { html: icon.x }), 'End');
    this.recenterBtn = h('button.btn.primary.ride-recenter', { hidden: true, onclick: () => this.follow(true) }, h('span', { html: icon.go }), 'Recenter');
    // The tank: a line in the bar; a tap says how full it is now.
    this.gasEl = h('button.ride-gas', { hidden: !this.range && !this.gas.length, onclick: () => { this.showGasAhead(); this.tankSheet.hidden = !this.tankSheet.hidden; } });
    this.gasList = h('div.ride-gas-list');
    this.tripInput = h('input.ride-trip', { type: 'number', inputmode: 'decimal', min: 0, max: 999, placeholder: 'Trip meter, mi' });
    this.tankSheet = h('div.ride-tags', { hidden: true },
      h('div.ride-tags-title', {}, 'Gas ahead'),
      this.gasList,
      ...(this.range ? [h('div.ride-tags-title', {}, 'The tank'),
        h('button.ride-tag.wide', { style: '--c:#4dabf7', onclick: () => this.setTank(0) }, 'Filled up'),
        h('div.ride-trip-row', {}, this.tripInput,
          h('button.btn', { onclick: () => { if (this.tripInput.value !== '') this.setTank(Number(this.tripInput.value)); } }, 'Set')),
        h('div.muted.small', {}, 'Or the miles on your trip meter since you filled up.')] : []),
      h('button.btn.wide', { onclick: () => { this.tankSheet.hidden = true; } }, 'Cancel'));
    this.tagSheet = h('div.ride-tags', { hidden: true },
      h('div.ride-tags-title', {}, 'Tag the road you’re on'),
      h('div.ride-tag-grid', {}, ['rough', 'gravel', 'avoid', 'great'].map(k => {
        const t = TAGS.find(x => x.k === k);
        return h('button.ride-tag', { style: `--c:${t.color}`, onclick: () => this.tag(k) }, t.label);
      })),
      h('button.btn.wide', { onclick: () => { this.tagSheet.hidden = true; } }, 'Cancel'));
    this.panel = h('div.ride-panel', {},
      h('div.ride-above', {}, this.crestEl, this.spotEl, this.recenterBtn),
      this.markBtn,
      h('div.ride-status', {}, h('div.ride-here', {}, this.roadEl, this.leftEl), this.speedEl, this.limitEl),
      this.gasEl,
      h('div.ride-btns', {},
        this.voiceBtn,
        h('button.btn.ride-btn', { onclick: () => { this.tagSheet.hidden = !this.tagSheet.hidden; } }, h('span', { html: icon.flag }), 'Tag road'),
        h('button.btn.ride-btn', { onclick: () => this.overview() }, h('span', { html: icon.route }), 'Overview'),
        this.endBtn));
    this.doneEl = h('div.ride-done', { hidden: true });
    document.body.append(this.banner, this.panel, this.tagSheet, this.tankSheet, this.doneEl);
    this.setVoice(this.voice, true);
  }

  setVoice(on, quiet = false) {
    this.voice = on;
    this.voiceBtn.replaceChildren(h('span', { html: on ? icon.sound : icon.mute }), on ? 'Voice on' : 'Voice off');
    if (!on) hush();
    if (!quiet) { this.onVoice(on); if (on) this.say(line('voiceon')); }
  }

  // A phrase: { text, clips }.
  say(phrase) {
    this.lastSaid = phrase.text;
    if (this.voice) speak(phrase);
  }

  async keepAwake() {
    try { if (navigator.wakeLock && !this.lock) { this.lock = await navigator.wakeLock.request('screen'); this.lock.onrelease = () => { this.lock = null; }; } } catch (e) { /* not allowed or not supported */ }
  }

  gpsError(e) {
    this.gpsTrouble = e.code === 1 ? 'denied' : e.code === 3 ? 'slow' : 'none';
    this.update();
  }

  onFix(pos) {
    const c = pos.coords, p = [c.latitude, c.longitude], prev = this.fix, t = pos.timestamp || Date.now();
    const moved = prev ? distance(prev.p, p) : 0;
    // The speed is the phone's own, from the GPS signal (within about 1 mph under open sky, a second behind). iPhones
    // give -1 (and Android null) when they don't know it: then it's how far you went over the last few seconds.
    this.trail = [...(this.trail || []).filter(x => t - x.t < 5000), { p, t }];
    const known = Number.isFinite(c.speed) && c.speed >= 0, from = this.trail[0];
    const speed = known ? c.speed : t - from.t >= 2000 ? distance(from.p, p) / ((t - from.t) / 1000) : prev ? prev.speed : 0;
    // Phones leave out the heading (or give -1) when slow or stopped: take it from the way you moved, else keep the last.
    let heading = Number.isFinite(c.heading) && c.heading >= 0 && speed > 1 ? c.heading : null;
    if (heading == null && prev && moved > 8) heading = bearing(prev.p, p);
    if (heading == null && prev) heading = prev.heading;
    const f = { p, heading, speed, accuracy: c.accuracy || 0, t };
    if (prev && moved < 200) this.ridden += moved;
    this.fix = f;
    this.gpsTrouble = null;
    const event = this.guide.fix(f);
    if (event === 'off') this.say(line('off'));
    else if (event === 'back' || event === 'skipped') { this.say(line(event)); this.showDetour(); }
    else if (event === 'done') this.finish();
    else if (event === 'there') this.atGas(this.lastGas);
    // On the ride, the arrow sits on its line; off it, where the GPS says.
    const leg = this.guide.leg.track, at = leg.on && leg.spot && leg.spot.d < 30 ? leg.spot.p : p;
    this.glide = { from: this.shownAt || at, to: at, t0: performance.now(), ms: clamp(prev ? f.t - prev.t : 0, 300, 1500) };
    this.want = heading ?? (leg.spot && leg.spot.heading) ?? this.want ?? 0;
    if (this.guide.state === 'on' && (!this.riddenAt || Math.abs(this.guide.main.m - this.riddenAt) > 50)) this.showRidden();
    this.speak();
    this.update();
  }

  // The turn calls, and blind crests ahead.
  speak() {
    if (this.guide.done) return;
    const [next] = this.guide.upcoming(1), v = this.fix.speed;
    const call = next && callout(next.turn, next.inM, v);
    if (call) return this.say(call);
    if (this.guide.state !== 'on') return;
    const m = this.guide.main.m, c = this.crests.find(x => x.m - m > 0 && x.m - m < Math.max(150, v * 12));
    if (c && !c.said) { c.said = true; return this.say(line('crest')); }
    const s = this.spots.find(x => x.m - m > 0 && x.m - m < Math.max(150, v * 12));
    if (s && !s.said) { s.said = true; if (s.kind.say) this.say(line(s.kind.say)); }
  }

  // Miles since filling up now (0: just filled up): the count goes on from there, and it's kept.
  setTank(used) {
    this.tankSheet.hidden = true;
    this.tripInput.value = '';
    this.tankAt = this.ridden - Math.max(0, used) * 1609.34;
    this.gasSaid.clear();
    this.saveTank(true);
    this.update();
  }
  tankUsed() { return Math.max(0, (this.ridden - this.tankAt) / 1609.34); }
  // Kept every mile or so (and at the end), so closing the app mid-ride loses little.
  saveTank(now = false) {
    const used = this.tankUsed();
    if (now || Math.abs(used - this.tankSaved) >= 1) { this.tankSaved = used; this.onTank(used); }
  }

  // Miles left in the tank, and what to say about gas: { text, warn, say } for the bar. Only the stations on the ride
  // count, ahead of you; it warns when the next one is the last within reach (keeping FUEL.reserve in the tank) and
  // the rest of the ride is further, or when none is in reach.
  gasState(m, onRide) {
    const left = Math.max(0, this.range - this.tankUsed()), reach = left * FUEL.reserve * 1609.34;
    const ahead = onRide ? this.gas.filter(s => s.m > m + 50) : [], next = ahead[0], mi = s => miles(s.m - m);
    const base = `⛽ ~${Math.round(left)} mi in tank`;
    // Off the ride, or enough to finish it: just the count (and the next station).
    if (!onRide || this.guide.main.total - m <= reach) {
      return { text: next ? `${base} · gas in ${mi(next)} mi` : base };
    }
    const inReach = ahead.filter(s => s.m - m <= reach);
    if (!inReach.length) {
      return { warn: true, say: 'gaslow', key: 'low', text: next ? `⛽ Low: ~${Math.round(left)} mi in tank, next gas ${mi(next)} mi` : `⛽ Low: ~${Math.round(left)} mi in tank, no gas on the rest of the ride` };
    }
    if (inReach.length === 1) {
      const after = ahead[1];
      return { warn: true, say: 'gasnext', key: `next:${next.m}`, text: `⛽ Get gas at ${next.name || 'the next station'} in ${mi(next)} mi${after ? `: the one after is ${mi(after)} mi, past your range` : ': the last on the ride'}` };
    }
    return { text: `${base} · gas in ${mi(next)} mi` };
  }

  /** @typedef {{ p: number[], heading: number | null, speed: number, accuracy: number, t: number }} Fix */
  /** @typedef {{ turn: { type: number, names?: string[], text?: string, sign?: object }, inM: number }} Upcoming */
  /** @typedef {{ m: number, name?: string, city?: string, p?: number[] }} GasStop */
  // Where the gas stop is going, by name.
  sideName() { const to = this.guide.sideTo; return (to && to.name) || 'the gas station'; }

  // The banner: the next turn on what you're following, or what's going on (no GPS, off the ride, arrived).
  /** @param {Fix | null} f @param {string} state @param {Upcoming} [next] @param {Upcoming} [after] */
  showBanner(f, state, next, after) {
    this.arrowEl.style.transform = '';
    if (!f) this.noFix();
    else if (state === 'done') this.words('⚑', this.loop ? 'Back at the start' : 'Arrived', '');
    else if (state === 'off') this.offRide(f);
    else if (state === 'side' && !this.guide.side) {
      this.words('⛽', this.sideName(), this.guide.sideAsking ? 'Finding the way there…' : 'No way there yet (signal?)');
    } else if (next) this.showTurn(state, next, after);
    else this.showLeft(state);
  }
  noFix() {
    const t = this.gpsTrouble;
    this.words('◎', t === 'denied' ? 'Location is off' : 'Finding you…',
      t === 'denied' ? 'Allow location for this site in your phone’s settings, then start the ride again.'
        : t === 'none' ? 'This device can’t give a location.' : 'Waiting for GPS. Out in the open helps.');
  }
  // Off the ride with no way back yet (asking, or no signal): which way the ride is, and how far.
  /** @param {Fix} f */
  offRide(f) {
    const g = this.guide, to = g.target && g.target.p, d = to ? distance(f.p, to) : null;
    const dir = to && f.heading != null ? relAngle(bearing(f.p, to), f.heading) : 0;
    this.words('↑', 'Off your ride', d ? `${g.asking ? 'Finding a way back' : 'No way back yet (signal?)'} · the ride is ${shown(d)} that way` : 'Finding a way back…');
    this.arrowEl.style.transform = `rotate(${Math.round(dir)}deg)`;
  }
  /** @param {string} arrow @param {string} dist @param {string} onto */
  words(arrow, dist, onto) { this.arrowEl.textContent = arrow; this.distEl.textContent = dist; this.ontoEl.textContent = onto; }
  // The next turn (and the one after, if it comes soon), and where it's taking you.
  /** @param {string} state @param {Upcoming} next @param {Upcoming} [after] */
  showTurn(state, next, after) {
    this.words(turnArrow(next.turn.type), shown(next.inM), next.turn.type === 4 ? (this.loop ? 'Back at the start' : 'Arrive') : turnOnto(next.turn));
    if (state === 'detour') this.ontoEl.textContent += ' · on the way back to your ride';
    if (state === 'side') this.ontoEl.textContent += ` · to ${this.sideName()}`;
    if (after && after.inM - next.inM < 400) {
      this.thenEl.hidden = false;
      this.thenEl.textContent = `then ${turnArrow(after.turn.type)} ${turnOnto(after.turn)}`;
    }
  }
  // No turns left on what you're following: how far to where it ends.
  /** @param {string} state */
  showLeft(state) {
    const g = this.guide, way = state === 'side' ? g.side : state === 'detour' ? g.detour : null;
    if (way && state === 'side') this.words('⛽', shown(way.track.total - way.track.m), `and you’re at ${this.sideName()}`);
    else if (way) this.words('↑', shown(way.track.total - way.track.m), 'and you’re back on your ride');
    else this.words('↑', shown(g.leftM), this.loop ? 'to the start' : 'to the end');
  }

  // Gas ahead on the ride, nearest first (up to three), each a button that takes you there (a side trip: the router's
  // way there, then the way back onto the ride). Listed in the tank sheet, which the gas line opens.
  showGasAhead() {
    const m = this.guide.main.m, ahead = this.gas.filter(s => s.m > m + 50 && s.p).slice(0, 3);
    this.gasList.replaceChildren(...(ahead.length ? ahead.map(s => h('button.ride-tag.wide.ride-gas-go', { style: '--c:#40c057', onclick: () => this.goToGas(s) },
      `⛽ ${s.name || 'Gas'}${s.city ? ` · ${s.city}` : ''} · ${miles(s.m - m)} mi ahead`)) : [h('div.muted.small', {}, 'No gas ahead on the ride.')]));
  }
  /** @param {GasStop} s */
  goToGas(s) {
    this.tankSheet.hidden = true;
    this.lastGas = s.name;
    if (s.p) this.guide.goTo({ p: s.p, name: s.name || 'the gas station' });
    toast(`Taking you to ${s.name || 'gas'}, then back to your ride`);
    this.update();
  }
  // At the station: the tank sheet, for Filled up.
  /** @param {string} [name] */
  atGas(name) {
    this.showDetour();
    toast(`At ${name || 'the gas station'}. Tap Filled up once you have.`);
    if (this.range) { this.showGasAhead(); this.tankSheet.hidden = false; }
  }

  // Mark spot: a pin where you are, labelled after the ride.
  mark() {
    const f = this.fix;
    if (!f) return toast('Waiting for GPS to know where you are.');
    this.marked.push(this.markSpot(f.p));
    this.say(line('marked'));
    toast(`Spot marked${this.marked.length > 1 ? ` (${this.marked.length} this ride)` : ''}. Label it after the ride.`);
  }

  frame(now) {
    const dt = Math.min(0.1, ((now - (this.lastFrame || now)) / 1000));
    this.lastFrame = now;
    if (this.glide) {
      const g = this.glide, k = clamp((now - g.t0) / g.ms, 0, 1);
      this.shownAt = [g.from[0] + (g.to[0] - g.from[0]) * k, g.from[1] + (g.to[1] - g.from[1]) * k];
      this.heading = this.heading == null ? this.want : turn(this.heading, this.want, 1 - Math.exp(-dt / 0.7));
      this.mapView.setNavArrow(this.shownAt, this.heading);
      this.mini.put(this.shownAt);
      if (this.following && !this.held) {
        const z = zoomFor(this.fix.speed) + this.zoomOff, zNow = this.map.getZoom();
        this.map.jumpTo({ center: [this.shownAt[1], this.shownAt[0]], bearing: this.heading, pitch: 50, zoom: zNow + (z - zNow) * Math.min(1, dt * 1.5) });
      }
    }
    this.raf = requestAnimationFrame(t => this.frame(t));
  }

  follow(on) {
    this.following = on;
    this.recenterBtn.hidden = on;
    if (on) this.map.setPadding({ top: Math.round(innerHeight * 0.42), bottom: 0, left: 0, right: 0 });
  }

  // The whole ride from above (Recenter goes back to following).
  overview() {
    this.follow(false);
    const b = this.route.path.reduce((a, p) => [Math.min(a[0], p[0]), Math.min(a[1], p[1]), Math.max(a[2], p[0]), Math.max(a[3], p[1])], [90, 180, -90, -180]);
    this.map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    this.map.fitBounds([[b[1], b[0]], [b[3], b[2]]], { padding: { top: 150, bottom: 190, left: 30, right: 30 }, bearing: 0, pitch: 0, duration: 600 });
  }

  // The way back (or the way to gas) on the map, in purple.
  showDetour() {
    const g = this.guide, way = g.side || (g.state === 'detour' ? g.detour : null);
    this.mapView.setDetour(way ? way.route.path : null);
  }

  showRidden() {
    const t = this.guide.main;
    this.riddenAt = t.m;
    const i = t.path.findIndex((_, k) => t.cum[k] > t.m);
    const done = [...t.path.slice(0, i < 0 ? t.path.length : i), t.pointAt(t.m)];
    this.mapView.setRidden(done);
    this.mini.ridden(done);
  }

  tag(k) {
    this.tagSheet.hidden = true;
    const f = this.fix, name = f && this.tagRoad(k, f.p, f.heading);
    toast(name ? `${name} tagged ${TAGS.find(t => t.k === k).label}.` : f ? 'No mapped road right here to tag.' : 'Waiting for GPS to know which road you’re on.');
  }

  // End takes a second tap, so a bump on the mount doesn't end the ride.
  end() {
    if (this.guide.done) return this.close();
    if (this.ending) return this.close();
    this.ending = setTimeout(() => { this.ending = null; this.endBtn.lastChild.textContent = 'End'; this.endBtn.classList.remove('sure'); }, 3000);
    this.endBtn.lastChild.textContent = 'Tap to end';
    this.endBtn.classList.add('sure');
  }

  finish() {
    this.say(line(this.loop ? 'arriveloop' : 'arrive'));
    this.doneEl.replaceChildren(
      h('b', {}, this.loop ? 'Back where you started' : 'You made it'),
      h('div.muted', {}, `${miles(this.ridden)} mi ridden in ${fmtDuration((Date.now() - this.t0) / 1000)}`),
      h('button.btn.primary.wide', { onclick: () => this.close() }, 'Done'));
    this.doneEl.hidden = false;
    this.update();
  }

  // The banner (next turn, or what's going on) and the bar (road, speed, miles left).
  update() {
    const g = this.guide, f = this.fix, state = g.state;
    const [next, after] = g.upcoming(2);
    this.skipBtn.hidden = !(state === 'off' || state === 'detour');
    this.sideBtn.hidden = state !== 'side';
    this.thenEl.hidden = true;
    this.banner.classList.toggle('off', state === 'off');
    this.showBanner(f, state, next, after);
    // The bar.
    const here = f && this.roadAt(f.p, f.heading ?? 0);
    this.roadEl.replaceChildren(...(here ? [here.ref ? h('span.fly-ref', {}, here.ref.split(' / ')[0]) : '', h('span.fly-name', {}, here.name || '')] : []));
    this.limitEl.hidden = !(here && here.limit);
    if (here && here.limit) {
      this.limitEl.classList.toggle('est', !here.posted);
      this.limitEl.replaceChildren(h('small', {}, here.posted ? 'SPEED LIMIT' : 'ABOUT'), h('b', {}, `${here.limit}`));
    }
    // A rough fix (worse than 50 m) can't tell speed.
    this.speedEl.replaceChildren(h('b', {}, f && f.accuracy <= 50 ? `${Math.round(f.speed * 2.237)}` : '–'), h('small', {}, 'mph'));
    const leftS = this.route.seconds * g.leftM / Math.max(1, g.main.total);
    // Miles left, big enough to read at a glance; then when you'd be there.
    this.leftEl.replaceChildren(...(state === 'done' ? [h('b', {}, `${miles(this.ridden)} mi`), ' ridden']
      : [h('b', {}, `${miles(g.leftM)} mi left`), ` · ${this.loop ? 'back' : 'there'} about ${clock(Date.now() + leftS * 1000)}`]));
    const m = g.main.m, crest = state === 'on' && this.crests.find(c => c.m - m > -30 && c.m - m < NAV.crestM);
    const ft = d => `${Math.round(d * 3.281 / 10) * 10} ft`;
    this.crestEl.hidden = !crest;
    if (crest) this.crestEl.textContent = crest.m - m > 30 ? `⚠ Blind crest ahead · ${ft(crest.m - m)}` : '⚠ Blind crest';
    // The tank (and with no range known, just the next gas).
    if (this.range) {
      const gs = this.gasState(m, state === 'on');
      this.gasEl.textContent = gs.text;
      this.gasEl.classList.toggle('warn', !!gs.warn);
      if (gs.say && !this.gasSaid.has(gs.key)) { this.gasSaid.add(gs.key); this.say(line(gs.say)); }
      this.saveTank();
    } else if (this.gas.length) {
      const gas = this.gas.find(s => s.m > m + 50);
      this.gasEl.textContent = gas ? `⛽ Gas in ${miles(gas.m - m)} mi` : '⛽ No more gas on the ride';
    }
    // Your spots, from about 1,000 ft out.
    const spot = state === 'on' && this.spots.find(s => s.m - m > -30 && s.m - m < NAV.spotM);
    this.spotEl.hidden = !spot;
    if (spot) {
      this.spotEl.style.setProperty('--c', spot.kind.color);
      this.spotEl.textContent = spot.m - m > 30 ? `⚠ ${spot.kind.label} ahead · ${ft(spot.m - m)}` : `⚠ ${spot.kind.label}`;
    }
  }

  close() {
    if (this.range) this.saveTank(true);
    if (this.watch != null) navigator.geolocation.clearWatch(this.watch);
    cancelAnimationFrame(this.raf);
    clearTimeout(this.ending);
    hush();
    if (this.lock) this.lock.release().catch(() => {});
    document.removeEventListener('visibilitychange', this.awake);
    removeEventListener('resize', this.resize);
    this.map.off('dragstart', this.dragged);
    this.map.getCanvasContainer().removeEventListener('pointerdown', this.press);
    for (const type of ['pointerup', 'pointercancel', 'touchend']) removeEventListener(type, this.release);
    this.map.off('zoomend', this.zoomed);
    for (const el of [this.banner, this.panel, this.tagSheet, this.tankSheet, this.doneEl]) el.remove();
    document.body.classList.remove('riding');
    this.mapView.setNavArrow(null);
    this.mapView.setDetour(null);
    this.mapView.setRidden(null);
    this.map.jumpTo({ pitch: this.saved.pitch, bearing: this.saved.bearing });
    this.onClose();
  }
}
