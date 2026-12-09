// Ride Finder: app state, views and wiring. See FEATURES.md for what each feature must do.
import { CURVE_CLASSES, CORNER_ABOUT, SPEED_BINS, HILLS, FUEL_STATUS, SURFACE, GEN, RAMP_TIERS, RAMP_ABOUT, WEATHER, ROAD_TYPES, HIGHWAYS, ROLLER, BREAK_KINDS, BREAK_COLORS, WALK_KINDS, MAP_ZOOM, tiersFor, APP_VERSION } from './config.js';
import { miles, fmtDuration, spotOnLine, headingOnPath, pad, boundsOf, intersects, km, cumulative, nearestIndex } from './geo.js';
import { visible, hillLevel, stretchOf, bestInView, rollersInView, clusterRoads, summarize, roadNear, roadAlong, setMyMph, limitOf } from './roads.js';
import * as T from './trip.js';
import * as P from './plan.js';
import { localResults, photonResults, normWords } from './search.js';
import { fetchRoute, routeRefs, routerTrouble } from './routing.js';
import { profile } from './elevation.js';
import * as W from './weather.js';
import { Fly } from './fly.js';
import { check } from './check.js';
import { Ride } from './ride.js';
import { phoneVoices, recorded, loadVoices, voicePick, setVoicePick, speak, loadNames, preload, SAMPLE, RATES, LEVELS, boostOf } from './voice.js';
import { newBikeId, complete, rangeOf, bikeFor, upgradeBikes, OCTANES, octaneOf } from './bikes.js';
import { TAGS, allTags, tagOf, setTags, setSpeed, speedFixes, restoreTags, avoidedIds, weightOf, tagWords, tagsForMap, onTagsChanged,
  SPOT_KINDS, spotKind, spots, spotById, addSpot, setSpot, removeSpot, spotsForMap } from './tags.js';
import * as A from './account.js';
import { countUse, startUsage } from './usage.js';
import { store, initData, onRoadsChanged, loadTiles, loadTilesAlong, tilesSettled, loadingCount, coverageBox, loadSignals, loadBreaks } from './store.js';
import { MapView } from './mapview.js';
import { icon, h, elevationChart, Sheet, toast, menu, closeMenu } from './ui.js';
startUsage();  // first, so an open counts even if the map can't load

const HOME = [39.0997, -94.5786];
const SETTINGS_KEY = 'rf2-settings', TRIP_KEY = 'rf2-trip', VOICE_KEY = 'rf2-voice';
const $ = s => document.querySelector(s);
const load = key => { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } };
const save = (key, v) => { try { localStorage.setItem(key, typeof v === 'string' ? v : JSON.stringify(v)); } catch (e) { /* storage unavailable */ } };

// ---------- state ----------

const settings = Object.assign({
  mode: 'ride', roadType: 'all', minSpeed: 45, minHills: 0, hideUnpaved: true, hideUnsure: false, showBlind: true, showFuel: false, mapFood: 'none', mapSights: 'none', rollers: false,
  classes: [0, 1, 2, 3, 4], speedBins: SPEED_BINS.map((_, i) => i), rampTiers: RAMP_TIERS.map((_, i) => i),
  basemap: 'dark', hillshade: true, genHours: 3, genShape: 'loop', genExtra: 1, genBreak: 'none', skipBreaks: [], places: [],
}, load(SETTINGS_KEY));
upgradeBikes(settings);   // one picked bike (before the list) becomes your first, default bike
// Settings saved before the highway tiers existed list only the ramp tiers: show the new ones too.
if (!settings.highwayTiers) {
  settings.rampTiers = [...new Set([...settings.rampTiers, ...RAMP_TIERS.flatMap((t, i) => t.highway ? [i] : [])])];
  settings.highwayTiers = true;
}
// Food & sights (one chip, on or off) became the Food and Sights chips.
if (settings.showBreaks) Object.assign(settings, { mapFood: 'all', mapSights: 'all' });
delete settings.showBreaks;
// Interchanges mode became Best rides with the Highways road type.
if (settings.mode === 'ramps') Object.assign(settings, { mode: 'ride', roadType: 'highway' });

let trip = T.newTrip();
let route = null;            // { path, meters, seconds, maneuvers, fallback }
let info = null;             // what's along the route: { curvy, blind, fuel, profile }
let selected = null;         // { group, piece, at }: the road picked on the map or in a list
let view = 'home', viewArg = null;
let place = null;            // the place last picked in search, { label, sub, at }: its pin opens its card
let naming = false;          // the place card's Save place form is open
let picking = null;          // 'start' | 'stop' | 'road' while waiting for a map tap
let dragging = false;        // a stop row is being dragged: hold re-renders until it's dropped
let showKey = false;         // the map key's explanations are open
let fixing = '';             // status while trying roads the other way to stop doubling back
// Plan a ride's planner: the loops (or ways there) listed and the one picked, whether Generate is running (locating:
// still finding your location for the start), what it says, and next: a longer extra time to try in one tap.
/** @typedef {{ options: any[], index: number, running: boolean, status: string, locating?: boolean, next?: number | null }} Gen */
/** @type {(status?: string, more?: Partial<Gen>) => Gen} */
const genState = (status = '', more = {}) => ({ options: [], index: -1, running: false, status, ...more });
let gen = genState();
let showGoogleParts = false;
let leaveAt = null;          // when the rider leaves (ms), for the weather; null: soon (next quarter hour)
let weather = null;          // { route, points, hourly, at, loading, error }: the forecast along the route
let tilted = false;
let fly = null;               // the fly-through playing, if any
let ride = null;              // Ride mode (turn by turn), if on

const MODES = { ride: 'Best rides', curvy: 'All curvy roads', speed: 'Speed limits' };
const highwaysOnly = () => settings.mode !== 'speed' && settings.roadType === 'highway';

function filters() {
  return { ...settings, classes: new Set(settings.classes), speedBins: new Set(settings.speedBins),
    rampTiers: new Set(settings.rampTiers || RAMP_TIERS.map((_, i) => i)), zoom: mapView.zoom() };
}
function saveSettings() { save(SETTINGS_KEY, settings); A.dataChanged(); }

// ---------- setup ----------

const sheet = new Sheet($('#sheet'), $('#grab'), () => setTimeout(() => mapView.updateInsets(), 300));
const mapView = new MapView('map', {
  center: HOME, zoom: 9,
  insets: () => {
    const c = sheet.covered();
    return { top: Sheet.wide() ? 0 : $('#topbar').getBoundingClientRect().bottom, right: 0, bottom: c.bottom, left: c.left };
  },
});
window.RF = { store, mapView, go: (v, arg) => go(v, arg), get view() { return view; }, get trip() { return trip; }, get route() { return route; }, get info() { return info; }, get gen() { return gen; }, get weather() { return weather; }, get fly() { return fly; }, get ride() { return ride; }, setRoute: r => { cancelRoute(); setRoute(r); }, settings, account: A };

async function start() {
  // The side panel starts below the top bar, whose height depends on how the chips wrap.
  new ResizeObserver(() => document.documentElement.style.setProperty('--topbar-h', `${$('#topbar').offsetHeight}px`)).observe($('#topbar'));
  // The height the browser actually shows (phones hide part of 100vh under toolbars).
  const setAppHeight = () => document.documentElement.style.setProperty('--app-h', `${innerHeight}px`);
  setAppHeight();
  addEventListener('resize', setAppHeight);
  render();
  renderChips();
  await initData();
  store.fuel.forEach((s, k) => { s.k = k; });
  void mapView.ready.then(() => mapView.setCoverage(store.index.regions || []));  // ready never fails
  // Road tiles start loading now; the map may still be fetching its basemap and terrain.
  onRoadsChanged(async () => {
    await mapView.ready;
    applySpeedFixes();
    mapView.setRoads(store.roads);
    if (route) refreshInfo(false);
    if (view === 'home') renderSoon();
  });
  loadView();
  await mapView.ready;
  mapView.updateInsets();
  addEventListener('resize', () => mapView.updateInsets());
  mapView.setStations(store.fuel);
  mapView.setTags(tagsForMap());
  mapView.setSpots(spotsForMap());
  onTagsChanged(() => {
    mapView.setTags(tagsForMap());
    mapView.setSpots(spotsForMap());
    if (applySpeedFixes()) mapView.setRoads(store.roads);
    A.dataChanged();
    renderSoon();
  });
  applySettings();
  loadSavedTrip();
  addEventListener('hashchange', onLinkPasted);
  loadVoices().then(() => { if (view === 'trip') renderSoon(); }).catch(() => { /* offline: the phone's own voice */ });
  // Phones list their voices a moment after the page loads.
  if (globalThis.speechSynthesis) speechSynthesis.addEventListener('voiceschanged', () => { if (view === 'trip') renderSoon(); });
  // Signed in: settings and road tags follow the account (whichever copy changed last), and so do saved rides.
  A.syncData({
    get: () => ({ settings, tags: allTags() }),
    apply: (data, { merge }) => {
      if (data.settings) {
        if (merge && myPlaces().length) data.settings.places = mergePlaces(data.settings.places || [], myPlaces());
        Object.assign(settings, upgradeBikes(data.settings));
        save(SETTINGS_KEY, settings);
        applySettings();
        loadView();
      }
      if (data.tags) restoreTags(merge ? A.mergeTags(allTags(), data.tags) : data.tags);
    },
  });
  A.onAccountChanged(renderSoon);
  // A save the account refused: the ride changed on another device since, and that change stays.
  A.onChangedElsewhere(({ name, onScreen }) => toast(onScreen
    ? `${name} was changed on another device, so this copy wasn’t saved there. It’s just a ride here now: Save it to keep it too.`
    : `${name} was changed on another device, so a change made to it here wasn’t saved.`));
  if (A.signedIn()) A.refresh().catch(() => { /* offline: the rides list shows when the account answers */ });
  let lastZoom = mapView.zoom();
  mapView.on('move', () => {
    loadView();
    if (settings.mode === 'speed' && (lastZoom < 11) !== (mapView.zoom() < 11)) mapView.setFilters(filters());
    lastZoom = mapView.zoom();
    if (view === 'home') renderSoon();
  });
  mapView.on('road', onRoadTap);
  mapView.on('station', k => { if (!usePick(null)) go('station', store.fuel[k]); });
  mapView.on('breakSpot', k => { if (store.breaks && store.breaks[k] && !usePick(store.breaks[k].at)) openBreakSpot(store.breaks[k]); });
  mapView.on('spot', (id, at) => { if (!usePick(at)) go('spot', id); });
  mapView.on('pin', () => { if (place && !usePick(place.at)) go('place', place); });
  mapView.on('stop', () => { if (!picking) go('trip'); });
  mapView.on('empty', at => { if (!usePick(at)) { clearSelection(); void speedAt(at); } });  // speedAt can't fail: it waits, then looks
  mapView.on('hover', onHover);
  mapView.on('menu', spotMenu);
  mapView.map.on('movestart', closeMenu);
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(e => console.warn('No offline copy', e));
  void checkForUpdate();  // it catches its own failures (and below)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    void checkForUpdate();
    A.lookAgain();  // rides, settings and tags changed on another device
  });
}

// ---------- updates ----------

// The site's version.json says the latest version. An app added to the home screen often just resumes where it was,
// so check when it opens and each time it comes back to the front; a newer one gets a toast and an Update link on
// the home list until it's loaded. Rides and settings are saved, so reloading loses nothing.
let updateTo = null;
const newer = (a, b) => {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
async function checkForUpdate() {
  try {
    const { version } = await (await fetch('version.json', { cache: 'no-store' })).json();
    if (!version || !newer(version, APP_VERSION) || version === updateTo) return;
    updateTo = version;
    if (!fly) toast(`A new version of Ride Finder is out (${version})`, { label: 'Update', run: applyUpdate });
    renderSoon();
  } catch (e) { /* offline: nothing to compare with */ }
}
async function applyUpdate() {
  const reg = 'serviceWorker' in navigator && await navigator.serviceWorker.getRegistration();
  if (reg) await reg.update().catch(() => {});
  location.reload();
}

// Roads for what's on screen. None when zoomed out past where the list says "Zoom in": that
// loaded whole states and crashed phones. Speed-only roads just in Speed limits mode, from zoom 9.
const LOAD_ZOOM = MAP_ZOOM.load, SPEED_ZOOM = 9;
function loadView() {
  const z = mapView.zoom();
  if (z < LOAD_ZOOM) return;
  loadTiles(pad(mapView.view(), 0.1), { speed: settings.mode === 'speed' && z >= SPEED_ZOOM });
}

function applySettings() {
  mapView.setFilters(filters());
  mapView.showStations(settings.showFuel);
  showBreakSpots();
  mapView.setBasemap(settings.basemap);
  mapView.showHillshade(settings.hillshade);
  renderChips();
}

// The Paved chip's choices: gravel and dirt roads, and roads with no surface recorded (drawn dashed: in the Ozarks
// many are gravel), shown or hidden. Hiding the maybe-gravel ones hides the known gravel too.
const SURFACE_CHOICES = [
  { label: 'Any surface', chip: 'Any surface', set: { hideUnpaved: false, hideUnsure: false } },
  { label: 'Hide gravel and dirt', chip: 'Paved', set: { hideUnpaved: true, hideUnsure: false } },
  { label: 'Hide maybe-gravel too (surface not recorded)', chip: 'Paved only', set: { hideUnpaved: true, hideUnsure: true } },
];
const surfaceOf = s => s.hideUnsure ? 2 : s.hideUnpaved ? 1 : 0;

// Settings that change which roads a generated ride is built from.
const ROAD_FILTERS = ['mode', 'roadType', 'minSpeed', 'minHills', 'hideUnpaved', 'hideUnsure', 'classes', 'rampTiers'];

function setSetting(patch) {
  if (gen.running && !gen.locating && ROAD_FILTERS.some(k => k in patch && JSON.stringify(patch[k]) !== JSON.stringify(settings[k]))) {
    stopGenerating('Stopped: the filters changed. Generate again for rides on the roads they show.');
  }
  Object.assign(settings, patch);
  saveSettings();
  applySettings();
  loadView();
  renderSoon();
}

// ---------- your places ----------

// Home, Work and the like: kept with the settings, so they follow your account (locked, like everything you save) and
// come first in search, in Plan a ride's start and end, and in the map's menu.
const MAX_PLACES = 30, SAME_PLACE_KM = 0.05;
const myPlaces = () => settings.places || [];
const placeIcon = name => (/^home$/i.test(name) ? icon.home : icon.pin);
const savedAt = at => myPlaces().find(p => km(p.at, at) < SAME_PLACE_KM);
function savePlace(name, at) {
  name = String(name).trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!name) return toast('Give the place a name first.');
  const rest = myPlaces().filter(p => p.name.toLowerCase() !== name.toLowerCase() && km(p.at, at) >= SAME_PLACE_KM);
  naming = false;
  if (place && km(place.at, at) < SAME_PLACE_KM) place = { ...place, label: name, sub: 'Your place' };
  setSetting({ places: [...rest, { name, at: [+at[0].toFixed(5), +at[1].toFixed(5)] }].slice(-MAX_PLACES) });
  if (view === 'place' && place) go('place', place);
  toast(`Saved as ${name}.`);
}
function forgetPlace(p) {
  const was = myPlaces();
  setSetting({ places: was.filter(x => x !== p) });
  toast(`${p.name} removed.`, { label: 'Undo', run: () => setSetting({ places: was }) });
}
// Two lists of places as one (signing in on a device that has its own): by name, the account's copy first.
const mergePlaces = (account, here) => [...account, ...here.filter(p => !account.some(a => a.name.toLowerCase() === p.name.toLowerCase()))].slice(-MAX_PLACES);
// One-tap buttons for your places (Plan a ride's start and end).
const placeButtons = use => myPlaces().length
  ? h('div.btn-row.my-places', {}, myPlaces().map(p => h('button.btn', { onclick: () => use(p) }, iconEl(placeIcon(p.name)), p.name)))
  : '';

// ---------- trip ----------

// A shared ride in the address, opened and then taken out of the address: true for a long link (#r=, the ride is in
// it), 'short' for a short one (#s=, fetched from the account service, so it opens a moment later), false for none.
// pasted: into the open app (it says so, with Undo); otherwise the app is starting. A long link cut short when it was
// copied says so and opens nothing.
function openLink(pasted = false) {
  const fromLink = location.hash.match(/^#(?:r|trip)=([\w-]+)/);  // #trip= is the older, longer link
  const shortLink = location.hash.match(/^#s=([\w-]+)/);
  const deviceKey = location.hash.match(/^#k=([\w-]+)/);
  if (deviceKey) {
    history.replaceState(null, '', location.pathname + location.search);
    void addDevice(deviceKey[1]);  // says what went wrong itself
    return false;
  }
  if (shortLink) {
    history.replaceState(null, '', location.pathname + location.search);
    void openSharedRide(shortLink[1]);  // says what went wrong itself
    return 'short';
  }
  if (!fromLink) return false;
  history.replaceState(null, '', location.pathname + location.search);
  let t;
  try {
    t = T.decodeTrip(fromLink[1]);
  } catch (e) {
    console.warn('Could not open the link', e);
    toast('That link didn’t open a ride. It may have been cut short when it was copied.');
    return false;
  }
  // Someone else's ride: changes to it don't go into a ride of yours.
  replaceRide(t, { msg: pasted && 'Opened the shared ride.' });
  return true;
}

// A link pasted into the address bar of the open app only changes what's after the #, so the page doesn't reload:
// open it here. The ride you had comes back with Undo.
function onLinkPasted() {
  if (ride || fly) return;  // not in the middle of riding or a fly-through
  openLink(true);
}

function loadSavedTrip() {
  // While a short link's ride is on its way, the ride saved here shows (and stays if the link doesn't open).
  if (openLink() === true) return;
  try {
    const saved = localStorage.getItem(TRIP_KEY) || localStorage.getItem('ride-finder-trip');  // the old app's key
    if (saved) trip = T.decodeTrip(saved);
  } catch (e) {
    console.warn('Could not load trip', e);
  }
  tripChanged();
}

// The ride on screen has a token, and replacing it (opening another, a shared link, New ride, Undo) makes a new one.
// Anything still on its way for the ride that was there checks it before touching the ride: onScreen() at the start,
// then still() after each wait (a ride open or a Save to your rides on its way does too). leaveRide also stops what's
// running for it right away: Generate (and its listed loops), a pick on the map, a route or a doubling-back fix
// being worked out.
let rideToken = 0;
const onScreen = () => { const t = rideToken; return () => t === rideToken; };
function leaveRide() {
  rideToken++;
  stopGenerating('');
  stopPicking();
  cancelRoute();
  fixing = '';
}

// The ride on screen, for an Undo once another replaces it: restore() puts it back with its listed loops, and with its
// saved ride if that's still yours to save to.
function rideOnScreen() {
  const t = trip, id = A.rideId(), listed = !gen.running && gen.options.length ? gen : null;
  // A ride this device doesn't know how it stands (it was selected before a reload) is taken as saved as it is, as it
  // is when the app starts: putting it back doesn't send this copy over changes made on another device.
  const restore = () => {
    leaveRide();
    trip = t;
    A.selectRide(id, { check: true, trip: id && !A.knowsRide(id) ? T.encodeTrip(t) : null });
    if (listed) gen = listed;
    tripChanged();
  };
  return { empty: !t.items.length && !listed && !id, restore };
}

// Ride t in place of the one on screen, as saved ride id (just opened, so saved as it is) or as no saved ride. msg:
// what the toast says, with Undo when there was a ride (or listed loops) to go back to. show: open its page and fit
// the map to it (New ride stays where it is).
function replaceRide(t, { msg = '', id = null, show = true } = {}) {
  if (!check(t && Array.isArray(t.items), 'replaceRide: a trip with stops')) return;
  const was = rideOnScreen();
  leaveRide();
  trip = t;
  A.selectRide(id, { trip: id && T.encodeTrip(t) });
  tripChanged();
  if (show) {
    go('trip');
    const pts = trip.items.flatMap(it => it.pts);
    if (pts.length) mapView.fit(boundsOf(pts), 12);
  }
  if (msg) toast(msg, !was.empty ? { label: 'Undo', run: () => { was.restore(); if (show) go('trip'); } } : undefined);
}

// Opening rides from the account service takes a moment, and the last one asked for wins: one that comes after a newer
// open was asked for, or after the ride on screen was replaced meanwhile, is dropped.
let opening = 0;
function opener() {
  const mine = ++opening, still = onScreen();
  return () => mine === opening && still();
}

// An "add a device" link (#k=): this device keeps the account's key, so it can read your rides once signed in.
async function addDevice(k) {
  try {
    await A.addKey(k);
    go('account');
    toast(A.signedIn() ? (A.account.locked ? 'That link is for a different account.' : 'This device can read your rides now.')
      : 'This device has your key. Sign in to see your rides.');
  } catch (e) {
    toast(e.message);
  }
}

// A short link (#s=): the ride is kept by the account service, so it's fetched first.
async function openSharedRide(id) {
  const ok = opener();
  toast('Opening the shared ride…');
  try {
    const t = T.decodeTrip(await A.openLink(id));
    if (ok()) replaceRide(t, { msg: 'Opened the shared ride.' });
  } catch (e) {
    if (ok()) toast(e.status === 404 ? e.message : 'Couldn’t open that ride. Check your signal and open the link again.');
  }
}

// Open a ride from your account in place of the one on screen (Undo puts that one back).
async function openSavedRide(id) {
  const ok = opener();
  try {
    const r = await A.getRide(id);
    if (ok()) replaceRide(T.decodeTrip(r.trip), { msg: `Opened ${r.name}`, id });
  } catch (e) {
    if (ok()) toast(e.message);
  }
}

// Keep the ride on this device, and in the selected saved ride (it keeps up with its changes).
function saveTrip() {
  const packed = T.encodeTrip(trip);
  save(TRIP_KEY, packed);
  if (trip.items.length) A.rideChanged(packed);
}

let routeTimer = null, routeSeq = 0;
// A route being worked out (or about to be) for the ride as it was is dropped when it comes.
function cancelRoute() {
  routeSeq++;
  clearTimeout(routeTimer);
}

function tripChanged({ reroute = true } = {}) {
  saveTrip();
  mapView.setStops(trip.items.map((it, i) => ({ p: it.pts[0], label: it.label, n: i + 1, index: i })), dropStop);
  mapView.showTripRoads(trip.items.flatMap(it => it.ids || []));
  showGoogleParts = false;
  if (reroute) {
    cancelRoute();  // at once: a route (or doubling-back fix) for the ride as it was is dropped when it comes
    routeTimer = setTimeout(computeRoute, 350);
  }
  renderSoon();
}

async function computeRoute() {
  const seq = ++routeSeq, pts = T.routablePoints(trip);
  if (pts.length < 2) return setRoute(null);
  info = { loading: true };
  renderSoon();
  const r = await fetchRoute(pts, +trip.pref);
  if (seq !== routeSeq) return;
  if (!r) {
    info = { error: routerTrouble() };
    return renderSoon();
  }
  setRoute(r);
}

function setRoute(r) {
  route = r;
  clearFocus();
  const labels = (r && r.maneuvers || []).filter(m => m.km >= 1 && routeRefs(m).length)
    .map(m => ({ geom: r.path.slice(m.at, m.end + 1), ref: routeRefs(m).slice(0, 2).join(' / ') }));
  mapView.setRoute(r, labels);
  refreshInfo(true);
}

// Curvy miles, blind crests, fuel and the elevation profile along the route.
function refreshInfo(withProfile) {
  if (!route) {
    info = null;
    mapView.setRouteStations([]);
    mapView.setRetrace([]);
    mapView.setLights([]);
    return renderSoon();
  }
  loadTiles(boundsOf(route.path));
  const r = route, fuel = P.planFuel(r.path, store.fuel, tankRange(), minOctane(), tankLeft());
  info = {
    ...(withProfile ? {} : { profile: info && info.profile }),
    curvy: P.curvyMetersOn(r.path, store.roads), highway: P.highwayMetersOn(r.path, store.roads),
    blind: P.blindCrestsOn(r.path, store.roads).length, fuel,
    back: P.retrace(r.path), turns: P.turnarounds(r.path, store.roads), lights: P.stoplightsOn(r.path, store.signals),
  };
  if (!store.signals) loadSignals().then(() => { if (route === r && info) { info.lights = P.stoplightsOn(r.path, store.signals); mapView.setLights(info.lights); renderSoon(); } });
  mapView.setRetrace(info.back.lines);
  mapView.setLights(info.lights);
  mapView.setRouteStations(fuel.along.map(a => ({ k: a.item.k, status: a.item.status, pick: fuel.picks.includes(a) })));
  if (withProfile) profile(r.path).then(p => { if (route === r && info) { info.profile = p; renderSoon(); } })
    .catch(() => { /* no elevation: the ride shows without its profile */ });
  renderSoon();
}

// Added where it fits best in the ride, entered from the end that makes sense; the toast offers
// the other end.
function addRoad(g, extra) {
  const it = trip.items[T.insertRoad(trip, g)];
  tripChanged();
  roadToast(it, 'Added', extra);
  return it;
}

// A stop dropped on a colored road rides that road end to end; the toast can make it just a stop.
function addStopOn(at, g) {
  const it = addRoad(g, { label: 'Just a stop', run: () => {
    const i = trip.items.indexOf(it);
    if (i >= 0) T.removeStop(trip, i);
    T.addPoint(trip, at, 'Stop');
    tripChanged();
  } });
}

// A stop pin dropped on the map. A stop moves there; a road stop dropped on another colored road becomes that road,
// and anywhere else goes back (it rides its whole road, so there's no "there" to move it to).
function dropStop(i, p) {
  const it = trip.items[i], at = [+p[0].toFixed(5), +p[1].toFixed(5)];
  if (it.type === 'point') {
    it.pts[0] = at;
    return tripChanged();
  }
  const g = desiredRoadAt(at);
  if (g && !(it.ids || []).some(id => g.ids.includes(id))) {
    const was = it.label, now = T.replaceWithRoad(trip, i, g);
    tripChanged();
    return toast(`Swapped ${was} for ${now.label}`, [{ label: 'Undo', run: () => { trip.items[i] = it; tripChanged(); } }]);
  }
  tripChanged();  // puts the pin back
  toast(g ? `Still ${it.label}` : 'Drop a road stop on another colored road to swap it for that road');
}

// The stretch of colored road (as the map shows it now) a spot is on, or null.
function desiredRoadAt(at) {
  const f = filters();
  const r = roadNear(store.roads, at, r => (r.cls >= 0 || r.rampTier >= 0) && visible(r, f));
  return r && stretchOf(store.roads, r, f);
}

function roadToast(it, verb, extra) {
  const i = trip.items.indexOf(it);
  if (i < 0) return;
  const where = it.oneway ? '' : `, in at the ${T.ends(it).entry} end`;
  toast(`${verb} ${it.label} as stop ${i + 1}${where}`, [
    it.oneway ? null : { label: 'Switch ends', run: () => flipRoad(it) },
    view === 'trip' ? null : { label: 'View ride', run: () => go('trip') },
    extra,
  ].filter(Boolean));
}

// A pinned stop that sits on a colored road becomes that road, ridden end to end.
function stopToRoad(i, g) {
  const it = T.replaceWithRoad(trip, i, g);
  tripChanged();
  roadToast(it, 'Riding');
}

function flipRoad(it) {
  const i = trip.items.indexOf(it);
  if (i < 0) return;
  T.flipStop(trip, i);
  tripChanged();
  roadToast(it, 'Riding');
}

// Make this road a must-include and open the planner.
function planAround(g) {
  const inTrip = trip.items.some(it => it.ids && it.ids.some(id => g.ids.includes(id)) && !it.gen);
  if (!inTrip) {
    newRideFromSaved();
    T.addRoad(trip, g);
    tripChanged();
  }
  stopGenerating(T.startOf(trip) ? '' : 'Now set a start: your location or a spot on the map.');
  go('plan');
}

// A place as the ride's stop, then Plan a ride, to generate loops through it (as Plan a loop with this road does).
function planThrough(p) {
  const at = [+p.at[0].toFixed(5), +p.at[1].toFixed(5)];
  if (!trip.items.some(it => it.type === 'point' && it.pts[0][0] === at[0] && it.pts[0][1] === at[1])) {
    newRideFromSaved();
    addPlace(at, p.brk ? `Break: ${p.brk.name}` : p.label, p.label);
    // Kept: never taken for the start (first in an empty ride). A break spot from the map goes in as a kept break: its
    // links, and loops named for it.
    const it = trip.items.find(x => x.type === 'point' && x.pts[0][0] === at[0] && x.pts[0][1] === at[1]);
    if (it) { Object.assign(it, { keep: true }, p.brk ? { brk: p.brk } : {}); tripChanged(); }
  }
  stopGenerating(T.startOf(trip) ? '' : 'Now set a start: your location or a spot on the map.');
  go('plan');
}

// A point as a stop where the route passes it (else last), never after the end of a one-way ride.
function addPlace(p, label, name = label) {
  const stop = { type: 'point', label, pts: [[+p[0].toFixed(5), +p[1].toFixed(5)]] }, last = trip.items.length - (T.endOf(trip) ? 1 : 0);
  const at = Math.min(last, route ? T.indexAlongRoute(trip, stop.pts[0], route.path) : last);
  trip.items.splice(at, 0, stop);
  tripChanged();
  toast(`Added ${name} as stop ${at + 1}`);
}

const addStation = s => addPlace([s.lat, s.lon], `Gas: ${s.name}`, s.name);

// A saved ride is selected only by picking it from your rides (or saving it); planning never changes it. Anything that
// plans (Plan a ride, Start here / End here, Plan a loop with this road, Generate) first steps off the selected ride:
// what's on screen carries on as a new, unsaved ride, and the saved one stays in your rides as it was. Each step off
// happens right before the trip changes, so a planner that changes nothing (a Generate that stops early) leaves the
// ride selected.
const keptAsItWas = name => `New ride. ${name} stays in your rides as it was.`;
let plannings = 0;  // each time planning starts a new ride: a Save to your rides on its way then doesn't select it
function newRideFromSaved() {
  plannings++;
  const name = A.selectedRide();
  if (!name) return;
  A.selectRide(null);
  toast(keptAsItWas(name));
}

// Your location as the start of the ride on screen, unless another ride replaced it while the fix was on its way.
async function startFromMe(opts) {
  const still = onScreen();
  try {
    const p = await locate();
    if (still()) setStartAt(p, 'Start: my location', opts);
  } catch (e) {
    if (still()) locationError(e);
  }
}

// keep: an edit made on the ride's own page (Start from me), which does go into the selected ride.
function setStartAt(p, label, { keep = false } = {}) {
  if (!keep) newRideFromSaved();
  T.setStart(trip, p, label);
  tripChanged();
}

// Where a one-way ride finishes; the planner switches to one way.
function setEndAt(p, label) {
  newRideFromSaved();
  T.setEnd(trip, p, label);
  if (settings.genShape !== 'oneway') setSetting({ genShape: 'oneway' });
  tripChanged();
}

// A quick, rough fix first (or a recent one the phone already has); if that fails for any
// reason other than permission, try once more for a precise GPS fix.
function locate() {
  if (!window.isSecureContext) return Promise.reject({ code: 'insecure' });
  if (!navigator.geolocation) return Promise.reject({ code: 'unsupported' });
  const get = opts => new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(p => resolve([p.coords.latitude, p.coords.longitude]), reject, opts));
  return get({ enableHighAccuracy: false, maximumAge: 5 * 60000, timeout: 10000 })
    .catch(e => e.code === 1 ? Promise.reject(e) : get({ enableHighAccuracy: true, maximumAge: 0, timeout: 20000 }));
}

function locationError(e) {
  const iphone = /iPhone|iPad/.test(navigator.userAgent);
  const messages = {
    insecure: 'Location only works on the https site (nosv1.github.io), not a local address.',
    unsupported: 'This browser can’t share your location. Pick your start on the map instead.',
    1: iphone
      ? 'Location is blocked. On iPhone: Settings › Privacy & Security › Location Services › Safari Websites › While Using, then reload.'
      : 'Location is blocked for this site. Tap the lock or settings icon by the address bar, allow Location, then reload.',
    2: 'Your phone couldn’t find a location. Check that Location / GPS is on, then try again.',
    3: 'Finding your location took too long. Try again, or pick your start on the map.',
  };
  toast(messages[e && e.code] || 'Couldn’t get your location. Pick your start on the map instead.');
}

// Ride each road the other way in turn, keeping a flip when it cuts the doubling back without
// making the ride much longer.
// The flips are tried on a copy: the ride itself changes only at the end, so a ride changed or replaced meanwhile
// (and put back with Undo) is never left with a road half flipped.
let fixRuns = 0;
async function fixDoubleBack() {
  const items = trip.items, work = { ...trip, items: items.map(it => ({ ...it, pts: [...it.pts] })) };
  const roads = work.items.map((it, i) => i).filter(i => work.items[i].type === 'road' && !work.items[i].oneway);
  let best = { r: route, back: info.back.meters };
  const flipped = [];
  let failed = false;
  cancelRoute();
  const seq = routeSeq, run = ++fixRuns;
  for (const i of roads) {
    const it = work.items[i];
    it.pts.reverse();
    fixing = `Trying ${it.label} the other way…`;
    renderSoon();
    const r = await fetchRoute(T.routablePoints(work), +trip.pref);
    if (seq !== routeSeq) {  // the ride changed or was replaced meanwhile; a newer fix may be running
      if (run === fixRuns) fixing = '';
      return renderSoon();
    }
    if (!r) failed = true;
    const back = r && !r.fallback ? P.retrace(r.path).meters : Infinity;
    if (back < best.back - 200 && r.meters < best.r.meters * 1.15) {
      best = { r, back };
      flipped.push(i);
    } else {
      it.pts.reverse();
    }
  }
  fixing = '';
  if (!flipped.length) {
    toast(failed ? routerTrouble() : 'Riding the roads the other way doesn’t help. Try dragging the stops into another order.');
    return renderSoon();
  }
  for (const i of flipped) items[i].pts.reverse();
  tripChanged({ reroute: false });
  setRoute(best.r);
  toast(`Flipped ${flipped.map(i => items[i].label).join(', ')}. ${best.back >= 400 ? `Still ${miles(best.back)} mi doubled back.` : 'No more doubling back.'}`);
}

// ---------- generator ----------

// Routes asked for while generating, by their points: loops heading different ways often come out
// the same, and so do their fixes.
let genRoutes = new Map();

// Each run has a number; stopping bumps it, and a run that sees another number gives up at its next step.
let genRun = 0;
const STOPPED = new Error('stopped');
function stopGenerating(status = 'Stopped.') {
  genRun++;
  gen = genState(status);
  renderSoon();
}

async function generate() {
  if (gen.running) return stopGenerating();
  const run = ++genRun;
  countUse('generate');
  revealGen();
  try {
    await generateRun(run);
  } catch (e) {
    if (e === STOPPED) return;
    console.error('Generate failed', e);
    if (run === genRun) gen = genState('Something went wrong building rides. Try again.');
    renderSoon();
  }
  if (run === genRun) revealGen();
}

// Plan a ride opens at the top, and what Generate says (or finds) is at the bottom: scroll to it, so a
// quick "nothing close enough" isn't missed.
function revealGen() {
  setTimeout(() => {
    if (view !== 'plan') return;
    // The message (and Try +30 min) mid-sheet; ways found, from the first one down.
    const msg = document.querySelector('#sheetBody .gen-status'), cards = document.querySelector('#sheetBody .cards');
    if (msg) msg.scrollIntoView({ block: 'center', behavior: 'smooth' });
    else if (cards) cards.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, 80);
}

// One way, nothing worth it in that extra time: the next longer choice, to try in one tap.
const EXTRAS = [0.25, 0.5, 1, 1.5, 2, 3, 4];
const nextExtra = () => EXTRAS.find(t => t > settings.genExtra) || null;

async function generateRun(run) {
  const live = () => { if (run !== genRun) throw STOPPED; };
  const oneWay = settings.genShape === 'oneway';
  let hours = settings.genHours;
  genRoutes = new Map();
  // One way needs an end: checked before finding your location, which sets a start (and so steps off a saved ride),
  // and again once it's found, in case the end was moved or taken off meanwhile.
  const endOf = () => oneWay ? T.endOf(trip) : null, noEnd = () => {
    gen = genState('Set where you’re headed first: Pick on map, or right-click (long-press) a spot and choose “End a ride here”.');
    renderSoon();
  };
  let end = endOf();
  if (oneWay && !end) return noEnd();
  let start = T.startOf(trip);
  if (!start) {
    // Running from here on: Stop stops it, and an Undo doesn't bring back this run's planner. Not reading roads yet, so
    // a filter change doesn't stop it.
    gen = genState('Finding your location for the start…', { running: true, locating: true });
    renderSoon();
    let here;
    try {
      here = await locate();
    } catch (e) {
      live();  // stopped meanwhile (or the ride was replaced): nothing to say
      locationError(e);
      gen = genState('Set a start first: use your location or pick a spot on the map.');
      return renderSoon();
    }
    live();
    end = endOf();
    if (oneWay && !end) return noEnd();
    if (!T.startOf(trip)) setStartAt(here, 'Start: my location');  // a start picked meanwhile is the one to use
    start = T.startOf(trip);
  }
  const required = ownStops(), s = start.pts[0], e = end && end.pts[0];
  const kind = oneWay ? 'ways there' : 'loops';
  gen = genState(required.length ? `Building ${kind} through ${required.map(r => r.label).join(', ')}…` : oneWay ? 'Finding the straight way there…' : 'Loading roads around your start…', { running: true });
  renderSoon();
  // One way: the time is the straight way there plus the extra the rider will spend on fun roads, and a
  // way there has to come in near that extra (+15 min is +8 to +24, not 80–120% of the whole ride).
  // The straight way is an option too: Fastest, the one the others are measured against.
  /** @type {any} */
  let fastest = null;
  let win = { lo: hours * GEN.under, hi: hours * GEN.overrun };
  if (oneWay) {
    const direct = await fetchRoute([{ p: s, via: false }, { p: e, via: false }], +trip.pref);
    live();
    if (!direct) {
      gen = genState(routerTrouble());
      return renderSoon();
    }
    const d = direct.seconds / 3600, x = settings.genExtra;
    hours = d + x;
    win = { lo: Math.max(d + x * GEN.extraUnder, hours * GEN.under), hi: Math.min(d + x * GEN.extraOver, hours * GEN.overrun) };
    fastest = { route: direct, way: 'fastest', oneWay: true, items: [start, end].map(it => ({ ...it, pts: it.pts.map(p => [...p]) })) };
  }
  // One way, roads are picked by the rough estimate, which can be off the router's straight way by more than
  // +15 min, and fun roads route about twice as slow as it guesses: half the extra on top of its own straight way
  // (never less than the time itself, as it was before +15 min).
  const planHours = fastest ? Math.max(hours, P.estimate(s, [], e).hours + settings.genExtra * GEN.extraPlan) : hours;
  // Roads within reach: around the start, or one way, in an oval around the start and end.
  const reach = P.reachKm(planHours), c = e ? [(s[0] + e[0]) / 2, (s[1] + e[1]) / 2] : s;
  const dLat = reach / 111, dLon = reach / (111 * Math.cos(c[0] * Math.PI / 180));
  loadTiles([c[0] - dLat, c[1] - dLon, c[0] + dLat, c[1] + dLon]);
  await Promise.all([tilesSettled(), loadSignals()]);  // the lights, to rank loops by stoplights
  live();
  // The fastest way, rated like the others now that the roads along it are loaded.
  if (fastest) {
    const r = rate(fastest.route);
    Object.assign(fastest, r, { turns: r.turns.length, lights: r.lights.length, lefts: r.lefts.length });
  }
  // The roads the map shows, by road type: curvy roads, highway sweeps or both (ramps aren't stops, yet).
  // Not the roller coasters: they're shown to be aware of, not to build rides on.
  // Not roads you tagged Don't ride; your other tags rank a road lower (Rough, Gravel, Busy) or higher (Great).
  const f = filters(), avoid = avoidedIds();
  const worthy = r => !r.roller && !avoid.has(r.id) && visible(r, { ...f, mode: f.mode === 'curvy' ? 'curvy' : 'ride' }) && (!r.oneway || r.highway);
  const groups = P.candidateGroups(store.roads, s, reach, worthy, e);
  for (const g of groups) g.score *= weightOf(g.ids);
  /** @type {any[]} */
  const options = await genOptions({ groups, s, e, hours: planHours, required, reach });
  live();
  if (!options.length) {
    gen = noOptions(oneWay);
    return renderSoon();
  }
  options.forEach(o => { o.oneWay = oneWay; });
  // Two at a time: about twice as fast, and still gentle on the public router.
  let next = 0, done = 0;
  const progress = () => { gen.status = `Routing ${kind}: ${done} of ${options.length} done…`; renderSoon(); };
  const worker = async () => {
    while (next < options.length) {
      await routeOption(options[next++], { start, hours, end, live, win });
      live();
      done++;
      progress();
    }
  };
  progress();
  await Promise.all([worker(), worker()]);
  live();
  if (!options.some(o => o.route)) {
    gen = genState(routerTrouble());
    return renderSoon();
  }
  // Only loops within 80–120% of the chosen time (ways there: near the extra chosen); if none came out that close, the nearest.
  const worth = o => o.route ? o.worth : -1, twice = o => o.route && o.back > GEN.hideBack * o.route.meters;
  const target = hours * 3600, fits = o => o.route && o.route.seconds >= win.lo * 3600 && o.route.seconds <= win.hi * 3600;
  let shown = options.filter(fits), status = '';
  if (!shown.length && options.some(o => o.route)) {
    const off = o => Math.abs(Math.log(o.route.seconds / target));
    shown = options.filter(o => o.route).sort((a, b) => off(a) - off(b)).slice(0, 3);
    status = oneWay ? `Couldn’t fit a way there close to ${extraLabel(settings.genExtra)}, so these are the nearest. Try another extra time or loosen the filters.`
      : `Couldn’t fit a loop close to ${hours === 1.5 ? '1½' : hours} h here, so these are the nearest. Try another time or loosen the filters.`;
  }
  // One way: a way there has to be more fun than the fastest one, or the extra time is for nothing.
  if (fastest) {
    const better = shown.filter(o => o.route && o.worth > fastest.worth);
    if (!better.length) status = 'The fastest way is as good as it gets here: no fun roads near enough for that much extra time. Try more extra time, or loosen the filters.';
    shown = better;
  }
  // The same ride can come out of two options: keep one.
  shown = P.onePerRide(shown);
  // Leave out loops that ride a fifth of the way twice, when there are a couple without.
  const clean = shown.filter(o => !twice(o));
  if (clean.length >= 2) shown = clean;
  // Say which ways have nothing, so an all-north list doesn't look like a bug.
  const empty = emptySides(shown, oneWay || required.length > 0 || settings.genBreak !== 'none');
  if (empty) status = status ? `${status} ${empty}` : empty;
  // Best first; one way, the fastest way last, to compare with ("+14 min" on each of the others).
  const list = fastest ? shown : shown.length ? shown : options;
  list.sort((a, b) => worth(b) - worth(a));
  if (fastest) list.forEach(o => { o.vsFastest = o.route && o.route.seconds - fastest.route.seconds; });
  gen = genState(status, { options: fastest ? [...list, fastest] : list, next: fastest && !list.length ? nextExtra() : null });
  if (gen.options[0].route) selectOption(0);
  else renderSoon();
}

// "No loops to the south or west: …" when some sides of the start have no loop shown. Not when the loops head where
// they must (quiet: one way, the rider's stops, a break spot).
function emptySides(shown, quiet) {
  const sides = ['north', 'east', 'south', 'west'], has = new Set(shown.filter(o => o.route).map(o => Math.floor(((o.dir + 45) % 360) / 90)));
  const none = sides.filter((_, q) => !has.has(q));
  if (quiet || !shown.length || !none.length || none.length === 4) return '';
  return `No loops to the ${none.join(none.length > 2 ? ', ' : ' or ').replace(/, (\w+)$/, ', or $1')}: not enough good roads that way with your filters.`;
}

// The options to route: loops (or ways there) through the rider's stops, or, for a loop with a break, one through each
// break spot pickBreaks finds about halfway (the best the generator builds through it and the rider's stops).
async function genOptions({ groups, s, e, hours, required, reach }) {
  if (e || settings.genBreak === 'none' || required.some(it => it.brk)) return P.buildOptions(groups, s, hours, required, e);  // a kept break is the break
  await loadBreaks();
  const skip = new Set(settings.skipBreaks || []), open = (store.breaks || []).filter(b => !skip.has(spotKey(b.at)));
  const stopAt = b => {
    const brk = { kind: b.kind, name: b.name || BREAK_KINDS[b.kind], detail: b.detail };
    return { type: 'point', label: `Break: ${brk.name}`, pts: [b.at], brk };
  };
  return P.pickBreaks(open, { start: s, reach, groups, kind: settings.genBreak }).flatMap(b => {
    const stops = [b, ...(b.food ? [b.food] : [])].map(stopAt);  // Both: the walk, and the food beside it
    const best = P.buildOptions(groups, s, hours, [...required, ...stops])[0];
    return best ? [{ ...best, brk: stops[0].brk }] : [];
  });
}

// What Generate says when it has nothing to route.
function noOptions(oneWay) {
  if (oneWay) {
    return genState(`No good roads close enough to the way there for ${extraLabel(settings.genExtra)}. Try more extra time, or loosen the filters.`,
      { next: nextExtra() });
  }
  return genState(settings.genBreak === 'none' ? 'No good roads within reach. Try a longer ride, or loosen the filters.'
    : 'No break spots about halfway out with good roads around them. Try another ride time or kind of break, or loosen the filters.');
}

// Where a routed loop's breaks come (one, or two with Both), in the order ridden: each stop, and the miles (m) and
// riding time (s) from the start to the route's nearest point to it.
function breaksAt(o) {
  if (!o.route) return [];
  const cum = cumulative(o.route.path), times = W.timesAlong(o.route);
  return o.items.filter(it => it.brk).map(stop => {
    const i = nearestIndex(o.route.path, stop.pts[0]);
    return { stop, m: cum[i], s: times[i] };
  }).sort((a, b) => a.m - b.m);
}

// How good a routed loop is: miles on curvy roads plus highway sweeps and fast ramps, scaled by the
// share of the ride they make up, cut by the share it rides twice (10% doubled back costs 40%, 20% nearly two thirds),
// by each turnaround (off the highway, round through the lights, back on: 40% each) and by each
// stoplight (3%, a left turn at one twice that: getting stopped is the lame part). Best first.
function rate(r) {
  if (!r) return null;
  const curvy = P.curvyMetersOn(r.path, store.roads), highway = P.highwayMetersOn(r.path, store.roads);
  const back = P.retrace(r.path).meters, turns = P.turnarounds(r.path, store.roads), fun = curvy + highway;
  const lights = P.stoplightsOn(r.path, store.signals), lefts = lights.filter(l => l.turn === 'left');
  return { route: r, curvy, highway, back, turns, lights, lefts, blind: P.blindCrestsOn(r.path, store.roads).length,
    worth: fun * fun / r.meters * Math.exp(-GEN.backCost * back / r.meters) * GEN.turnKeep ** turns.length
      * GEN.lightKeep ** (lights.length + lefts.length) };
}

// Route a loop for real: fit it to the time, ride less of it twice, then polish it (turnarounds, roads it rides
// right past). Each step keeps a change only if the loop ranks higher and stays in the time window (80–120% of the
// time; one way, near the extra chosen). One way (with an end), the same, riding on to the end instead of home.
// plan: the Generate run's { start, hours, end, live, win }.
async function routeOption(opt, plan) {
  const { start: origin, end = null, win } = plan;
  if (!check(Array.isArray(opt.stops) && win.lo <= win.hi, 'a loop to route has stops and a time window')) return;
  /** @type {LoopWork} */
  const w = { opt, origin, end, win, hours: plan.hours, live: plan.live, at: origin.pts[0], e: end && end.pts[0],
    items: [origin, ...opt.stops], best: null };
  await fitTime(w);
  await fixDoublingBack(w);
  await dropTrouble(w);
  await addOnTheWay(w);
  const { best } = w;
  Object.assign(opt, { items: finishOf(w, w.items), route: best && best.route }, best ? ratedFields(best) : {});
}

// What a card shows of a routed loop (rate's result, as counts).
const ratedFields = best => ({ route: best.route, curvy: best.curvy, highway: best.highway, blind: best.blind, back: best.back,
  turns: best.turns.length, lights: best.lights.length, lefts: best.lefts.length, worth: best.worth });

// A generated loop the other way round (its card's Reverse): routed again, its numbers redone. Picked, the ride is too.
async function reverseOption(i) {
  const o = gen.options[i];
  if (!o || !o.route || o.oneWay || o.reversing) return;
  o.reversing = true;
  renderSoon();
  const items = T.reverseLoop(copyStops(o.items));
  const r = await fetchRoute(T.routablePoints({ ...trip, items, loop: true }), +trip.pref);
  o.reversing = false;
  if (gen.options[i] !== o) return;  // generated again meanwhile
  if (!r) { toast(routerTrouble()); return renderSoon(); }
  Object.assign(o, { items, reversed: !o.reversed, focus: undefined }, ratedFields(rate(r)));
  if (gen.index === i) selectOption(i);
  renderSoon();
}

// A loop card's Reverse (not on a one-way card). Tapping it doesn't pick the card.
const reverseButton = (o, i) => o.oneWay ? '' : h('button.btn.small.reverse', { title: 'The same loop the other way round', disabled: !!o.reversing,
  onclick: e => { e.stopPropagation(); void reverseOption(i); } }, iconEl(icon.swap), o.reversing ? 'Reversing…' : 'Reverse');

// The ride on its page the other way round (a loop: its start stays first), routed again. An edit on the ride's own
// page, so it goes into the selected saved ride.
function reverseRide() {
  trip.items = T.reverseLoop(trip.items);
  tripChanged();
  toast('Reversed: the same loop, the other way round.');
}

// One loop being routed (routeOption): the option, its start (origin, at its point `at`) and end (`e` its point; null
// for a loop), the time window, the Generate run's hours and live check, the stops so far, and the best routing of
// them, rated (rate).
/** @typedef {{ opt: any, origin: any, end: any, win: { lo: number, hi: number }, hours: number, live: () => void, at: number[], e: number[] | null, items: any[], best: any }} LoopWork */

const copyStops = list => list.map(it => ({ ...it, pts: it.pts.map(p => [...p]) }));
const finishOf = (w, list) => w.end ? [...list, w.end] : list;
const estHours = (w, list) => P.estimate(w.at, list.slice(1), w.e).hours;
const inWindow = (w, rated) => rated.route.seconds >= w.win.lo * 3600 && rated.route.seconds <= w.win.hi * 3600;
const ridesTwice = rated => rated && rated.back > GEN.maxBack * rated.route.meters;

// The stops with road g added where it fits best, marked as the generator's.
function withRoad(w, list, g) {
  const t = { items: finishOf(w, copyStops(list)), loop: !w.end };
  t.items[T.insertRoad(t, g)].gen = true;
  return w.end ? t.items.slice(0, -1) : t.items;
}

// The route of these stops (each asked for once a Generate: loops heading different ways often come out the same).
function routeOf(w, list) {
  w.live();  // stopped: no more requests for this run
  P.orientStops(w.at, list.slice(1), !w.end, w.e);
  const pts = T.routablePoints({ ...trip, items: finishOf(w, list), loop: !w.end }), key = JSON.stringify([pts, trip.pref]);
  if (!genRoutes.has(key)) genRoutes.set(key, fetchRoute(pts, +trip.pref));
  return genRoutes.get(key);
}

// Under the time window, fill the loop again aiming that much longer (the estimate ran fast), up to twice; over it,
// drop its weakest generated road, up to twice. The routing it ends with is the best so far.
async function fitTime(w) {
  const { opt, win } = w;
  let r = await routeOf(w, w.items);
  for (let tries = 0; r && r.seconds < win.lo * 3600 && tries < 2; tries++) {
    const more = P.fillLoop(w.at, opt.pool, opt.dir, w.hours * estHours(w, w.items) / (r.seconds / 3600), opt.chosen, opt.maxRoads + 2, w.e);
    if (more.chosen.length === opt.chosen.length) break;  // nothing more fits this way
    opt.chosen = more.chosen;
    w.items = [w.origin, ...more.stops];
    r = await routeOf(w, w.items);
  }
  for (let tries = 0; r && r.seconds > win.hi * 3600 && tries < 2; tries++) {
    const added = w.items.filter(it => it.gen);
    if (!added.length) break;  // only the rider's own stops left: keep them even if it runs long
    w.items.splice(w.items.indexOf(added.reduce((a, b) => b.score < a.score ? b : a)), 1);
    r = await routeOf(w, w.items);
  }
  w.best = rate(r);
}

// While the loop rides more than maxBack of itself twice (up to backTries rounds), the best of the ways to ride
// less of it twice (backAttempts) that ranks higher and stays in the window. A spot to ride through instead is
// tried only when another way home and dropping a road don't help: it rarely beats them (1 in 44 tries, 2026-11-20).
async function fixDoublingBack(w) {
  for (let tries = 0; tries < GEN.backTries && ridesTwice(w.best); tries++) {
    const ways = backAttempts(w);
    const better = await bestOf(w, ways.first) || await bestOf(w, ways.detours);
    if (!better) break;
    w.items = better.list;
    w.best = better.other;
  }
}

// Ways to ride less of the loop twice. First: another way home (the best road near the stretch ridden twice, short
// ones too, that fits the time left) and the loop without the generated road most to blame. Then (detours): a spot off
// to either side of that stretch to ride through instead, so the second pass is on another road.
function backAttempts(w) {
  const { best, items } = w, twice = P.retrace(best.route.path), first = [], detours = [];
  const hrs = best.route.seconds / 3600, scale = hrs / estHours(w, items), room = w.win.hi - hrs;
  for (const g of P.wayHomeRoads(w.opt.free, items, twice.lines)) {
    const more = withRoad(w, items, g);
    if ((estHours(w, more) - estHours(w, items)) * scale <= room) { first.push(more); break; }
  }
  const blame = mostToBlame(items, twice.lines.flat());
  if (blame) first.push(copyStops(items.filter(it => it !== blame)));
  for (const d of P.detours(twice)) {
    const list = copyStops(items);
    list.splice(P.stopIndexAt(best.route.path, items, d.m), 0, { type: 'point', label: w.end ? 'Another way' : 'Another way back', pts: [d.p], gen: true });
    detours.push(list);
  }
  return { first, detours };
}

// The generated road most to blame for the spots ridden twice: the one they're on (like a lake road that dead-ends),
// or else the one nearest them. Null when there's none to drop.
function mostToBlame(items, twice) {
  const added = items.filter(it => it.gen);
  if (!added.length || items.length <= 2) return null;
  const geoms = it => (it.ids || []).map(id => store.byId.get(id)).filter(Boolean).map(x => x.geom);
  const onIt = it => twice.filter(q => geoms(it).some(g => g.some(p => km(p, q) < 0.15))).length;
  const near = it => Math.min(...it.pts.flatMap(p => twice.map(q => km(p, q))));
  return added.map(it => ({ it, on: onIt(it), near: near(it) })).sort((a, b) => b.on - a.on || a.near - b.near)[0].it;
}

// Whether these stops are likely to route in the window: their estimate, scaled by how far off the estimate was for
// the best routing so far, is within fitMargin of it. Routing one that isn't is a request spent on a loop that's then
// left out (about a third of the tries, 2026-11-20).
function likelyFits(w, list) {
  const { best } = w, hrs = estHours(w, list) * best.route.seconds / 3600 / estHours(w, w.items);
  return hrs >= w.win.lo * (1 - GEN.fitMargin) && hrs <= w.win.hi * (1 + GEN.fitMargin);
}

// Of these other stops, the one whose loop ranks highest, if that's higher than the best so far and in the window.
async function bestOf(w, attempts) {
  let better = null;
  for (const list of attempts) {
    if (!likelyFits(w, list)) continue;
    const other = rate(await routeOf(w, list));
    if (other && other.worth > (better || w.best).worth && inWindow(w, other)) better = { list, worth: other.worth, other };
  }
  return better;
}

// From here on a change is kept only if the loop ranks higher, stays in the window, and rides no more twice than it
// did (or maxBack of it), so a road picked up on the way doesn't undo the work above.
const keeps = (w, other) => !!other && other.worth > w.best.worth && inWindow(w, other)
  && other.back <= Math.max(w.best.back, GEN.maxBack * other.route.meters);

// Turnarounds and left turns at stoplights (up to 2 tries): without the generated road nearest the first of them.
// Usually a highway sweep: ridden away from home then back the other way, or left off the highway at the lights at
// its end.
async function dropTrouble(w) {
  const trouble = b => [...b.turns, ...b.lefts.map(l => l.p)];
  for (let tries = 0; tries < 2 && w.best && trouble(w.best).length; tries++) {
    const spot = trouble(w.best)[0], added = w.items.filter(it => it.gen);
    if (!added.length || w.items.length <= 2) break;
    const dist = it => Math.min(...it.pts.map(p => km(p, spot)));
    const blame = added.reduce((a, b) => dist(b) < dist(a) ? b : a);
    const list = copyStops(w.items.filter(it => it !== blame));
    if (!likelyFits(w, list)) break;
    const other = rate(await routeOf(w, list));
    if (!keeps(w, other)) break;
    w.items = list;
    w.best = other;
  }
}

// Roads the loop rides right past (up to 2 tries): ridden, if that's kept.
async function addOnTheWay(w) {
  const tried = new Set();
  for (let tries = 0; tries < 2 && w.best; tries++) {
    const { best, items } = w;
    const g = P.onTheWay(w.opt.free, items, best.route.path).find(x => !tried.has(x));
    if (!g) break;
    tried.add(g);
    const more = withRoad(w, items, g);
    if (!likelyFits(w, more)) continue;
    const other = rate(await routeOf(w, more));
    if (keeps(w, other)) {
      w.items = more;
      w.best = other;
    }
  }
}

function selectOption(i) {
  const opt = gen.options[i];
  newRideFromSaved();  // the loops it found are a new ride, never the saved one
  gen.index = i;
  trip.items = opt.items.map(it => ({ ...it, pts: it.pts.map(p => [...p]) }));
  trip.loop = !opt.oneWay;
  cancelRoute();
  tripChanged({ reroute: false });
  setRoute(opt.route);
  mapView.setPreview(null);
  mapView.fit(boundsOf(opt.route.path), 12);
}

// ---------- map interactions ----------

// A tap on the map: a tag right there with the road's name and speed limit. Roads the map isn't coloring
// (MO 7, a highway) come from that spot's speed-limit tile, loaded for the tap, with a tag saying so while
// it loads. Zoomed out past 10 only roads already loaded count: one tile is up to a few MB.
let speedTap = 0, tagTimer = null;
function showTag(at, text, ms = 5000) {
  clearTimeout(tagTimer);
  mapView.setTapTag(at && text ? at : null, text);
  if (at && ms) tagTimer = setTimeout(() => mapView.setTapTag(null), ms);
}

function speedText(r) {
  const name = (r.ref || r.name || 'Unnamed road').replace(/;/g, ' / ');
  // The estimate is a rule of thumb for ordinary roads (30 in town): none on highways or ramps.
  const guess = /^(motorway|trunk)|_link$/.test(r.hw) ? null : r.estMph;
  if (r.myMph != null) return `${name} · ${r.myMph} mph (yours)`;
  return r.mph != null ? `${name} · ${r.mph} mph` : guess != null ? `${name} · about ${guess} mph (not posted)` : `${name} · no posted limit`;
}

// Your speed limits (tags.js) on the roads loaded. True if any changed, so the map needs the roads again.
function applySpeedFixes() {
  const fixes = speedFixes();
  let changed = false;
  for (const r of store.roads) changed = setMyMph(r, fixes.get(r.id)) || changed;
  return changed;
}

// OpenStreetMap's editor on this road (or, for a road the app made up, like a highway sweep, on this spot), to fix
// its speed limit or road type for everyone.
const OSM_EDIT = 'https://www.openstreetmap.org/edit';
const osmEditAt = ([lat, lon], zoom = 18) => `${OSM_EDIT}#map=${zoom}/${lat.toFixed(5)}/${lon.toFixed(5)}`;
const osmEditUrl = (r, at) => r.id > 0 ? `${OSM_EDIT}?way=${r.id}` : osmEditAt(at);

async function speedAt(at) {
  const z = mapView.zoom(), tap = ++speedTap;
  if (z >= 10) {
    loadTiles([at[0], at[1], at[0], at[1]], { speed: true });
    if (loadingCount()) {
      showTag(at, 'Checking the speed limit…', 0);
      await tilesSettled(20000);
      if (tap !== speedTap || fly) return;
    }
  }
  // About 14 px of the screen either side of the finger. Highway sweeps repeat pieces of the speed tiles, so
  // they're only a fallback for when those aren't loaded.
  const reach = Math.min(400, Math.max(20, 14 * 78272 * Math.cos(at[0] * Math.PI / 180) / 2 ** z));
  const r = roadNear(store.roads, at, x => !x.highway, reach) || roadNear(store.roads, at, () => true, reach);
  showTag(at, r && speedText(r));
}

function onRoadTap(id, at) {
  if (usePick(at, id)) return;
  const piece = store.byId.get(id);
  speedTap++;
  showTag(at, speedText(piece));
  select(stretchOf(store.roads, piece, filters()), piece, at);
}

function select(group, piece, at, fit = false) {
  selected = { group, piece, at };
  mapView.highlight(group.ids);
  if (fit) mapView.fit(group.bounds);
  go('road');
}

function selectGroup(g) {
  const piece = g.roads.reduce((a, b) => b.length > a.length ? b : a);
  select(g, piece, piece.geom[Math.floor(piece.geom.length / 2)], true);
}

function clearSelection() {
  selected = null;
  mapView.highlight(null);
  if (view === 'road' || view === 'station' || view === 'place' || view === 'spot') go('home');
}

function onHover(id) {
  if (id == null) return mapView.highlight(selected && selected.group.ids);
  const r = store.byId.get(id);
  if (r) mapView.highlight(stretchOf(store.roads, r, filters()).ids);
}

function spotMenu(at, pt) {
  const sv = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${at[0].toFixed(6)},${at[1].toFixed(6)}`;
  const g = desiredRoadAt(at);
  menu([
    { heading: `${at[0].toFixed(4)}, ${at[1].toFixed(4)}` },
    { label: 'Start a ride here', icon: icon.pin, run: () => { setStartAt(at, 'Start'); go('plan'); } },
    { label: 'End a ride here', icon: icon.flag, run: () => { setEndAt(at, 'End'); go('plan'); } },
    g ? { label: `Ride ${g.key} end to end`, icon: icon.route, run: () => addRoad(g) } : null,
    { label: 'Add a stop here', icon: icon.plus, run: () => { T.addPoint(trip, at, 'Stop'); tripChanged(); toast('Stop added. Drag its pin to adjust.'); } },
    { label: 'Mark a spot here (a bump, a pothole)', icon: icon.warn, run: () => go('spot', addSpot(at).id) },
    savedAt(at) ? { label: `Your place: ${savedAt(at).name}`, icon: placeIcon(savedAt(at).name), run: () => openPlace(savedAt(at)) }
      : { label: 'Save this place', icon: icon.home, run: () => { openPlace({ name: '', at }); naming = true; renderSoon(); } },
    { label: 'Street View here', icon: icon.person, run: () => window.open(sv, '_blank', 'noopener') },
    { label: 'Edit OpenStreetMap here', icon: icon.edit, run: () => window.open(osmEditAt(at), '_blank', 'noopener') },
  ].filter(Boolean), { x: pt.x, y: pt.y });
}

// While picking a spot for the start or a stop, or a road, the next map tap is used for that.
function usePick(at, roadId = null) {
  if (!picking || !at) return false;
  if (picking === 'road' && roadId == null) {
    toast('Tap one of the colored roads to add it.');
    return true;
  }
  const kind = picking;
  stopPicking();
  if (kind === 'start') setStartAt(at, 'Start');
  else if (kind === 'end') setEndAt(at, 'End');
  else if (roadId != null) {
    const g = stretchOf(store.roads, store.byId.get(roadId), filters());
    kind === 'road' ? addRoad(g) : addStopOn(at, g);
  } else { T.addPoint(trip, at, 'Stop'); tripChanged(); }
  renderSoon();
  return true;
}

const PICK_PROMPTS = { start: 'Tap the map to set your start', end: 'Tap the map where you’re headed', stop: 'Tap the map to add a stop', road: 'Tap a road to add it to your ride' };
function startPicking(kind) {
  picking = kind;
  const banner = $('#pickBanner');
  banner.replaceChildren(h('span', {}, PICK_PROMPTS[kind]), h('button', { onclick: stopPicking }, 'Cancel'));
  banner.hidden = false;
  if (!Sheet.wide()) sheet.set('peek');
}

function stopPicking() {
  picking = null;
  $('#pickBanner').hidden = true;
}

// ---------- views ----------

function go(v, arg = null) {
  const changed = v !== view;
  if (changed) clearFocus();
  if (v !== 'place' || arg !== viewArg) naming = false;  // another view, or another place
  view = v;
  viewArg = arg;
  if (v === 'station' || v === 'place' || v === 'spot') selected = null;
  if (v === 'home' || v === 'station' || v === 'place') mapView.highlight(selected && v === 'home' ? selected.group.ids : null);
  render();
  if (changed) $('#sheetBody').scrollTop = 0;
  if (!Sheet.wide() && sheet.snap === 'peek') sheet.set('half');
}

let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => { renderQueued = false; render(); });
}

function render() {
  if (dragging) return;
  // Typing in the sheet (a ride's name, a tag's note): wait until it's done, or the box would be redrawn under you.
  if (document.activeElement && document.activeElement.matches('#sheetBody input[type=text]')) return;
  const views = { home: homeView, road: roadView, station: stationView, place: placeView, plan: planView, trip: tripView, about: aboutView, account: accountView,
    spot: spotView, spots: spotsView };
  $('#sheetBody').replaceChildren(...[(views[view] || homeView)(), footLinks()].flat(Infinity).filter(Boolean));
}

const iconEl = (svg, cls = 'i') => h(`span.${cls}`, { html: svg });
const backBar = (title, sub, action) => h('div.view-head', {},
  h('button.icon-btn', { title: 'Back', onclick: () => go('home'), html: icon.back }),
  h('div', {}, h('h2', {}, title), sub ? h('div.muted', {}, sub) : ''), action || '');
const cap = s => s[0].toUpperCase() + s.slice(1);
const stat = (value, label) => h('div.stat', {}, h('b', {}, value), h('span', {}, label));
const hillWord = hill => hill == null ? null : HILLS[Math.max(0, HILLS.reduce((l, c, i) => hill >= c.min ? i : l, 0))].label;

function homeView() {
  const speedMode = settings.mode === 'speed';
  const groups = speedMode || !store.roads.length || mapView.zoom() < LOAD_ZOOM ? [] : bestInView(store.roads, mapView.view(), filters());
  return [
    route ? rideBar() : null,
    h('div.section-head', {}, h('h2', {}, speedMode ? 'Posted speed limits' : highwaysOnly() ? 'Fast ramps and highways in view' : 'Best roads in view'),
      loadingCount() ? h('span.muted', {}, 'Loading…') : ''),
    legend(),
    speedMode
      ? h('p.muted', {}, mapView.zoom() < SPEED_ZOOM ? 'Zoom in to see speed limits.' : 'From OpenStreetMap. County roads and side streets appear as you zoom in.')
      : groups.length
        ? h('div.cards', {}, groups.map(roadCard))
        : h('p.empty', {}, !store.roads.length || mapView.zoom() < LOAD_ZOOM ? "Zoom in to see roads. They're in the shaded states."
          : highwaysOnly() ? 'No fast ramps or highway sweeps here. Try a big interchange, like where I-435 meets I-470.' : 'Nothing matches here. Pan around or loosen the filters.'),
    rollerList(),
    yourRides(3),
    spotsLink(),
    h('button.cta.sticky', { onclick: () => go('plan') }, iconEl(icon.route), 'Plan a ride'),
    h('p.fineprint', {}, 'Road data © OpenStreetMap contributors. Many rural speed limits are estimated. Always check conditions before you ride.'),
  ];
}

// At the bottom of every page: your account, About, Install and Update, and the version (not the page you're on).
function footLinks() {
  return [
    h('div.foot-links', {},
      view === 'account' ? '' : h('button.link', { onclick: () => go('account') }, iconEl(icon.person), A.signedIn() ? 'Your rides, bikes and account' : 'Your bikes, and signing in'),
      view === 'about' ? '' : h('button.link', { onclick: () => go('about') }, 'About, credits and riding safe'),
      canInstall() ? h('button.link', { onclick: install }, iconEl(icon.download), 'Install app') : '',
      updateTo ? h('button.link.update', { onclick: applyUpdate }, `Update to ${updateTo}`) : ''),
    h('p.fineprint.version', {}, `Version ${APP_VERSION}`),
  ];
}

// ---------- about & installing ----------

// Chrome, Edge and Android offer an install prompt (beforeinstallprompt), kept for the Install button; iPhones
// have none, only Share → Add to Home Screen. Installed and opened from the icon, there's nothing to offer.
let installPrompt = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const iPhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canInstall = () => !standalone() && (!!installPrompt || iPhone());
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; renderSoon(); });
addEventListener('appinstalled', () => { installPrompt = null; toast('Installed. Open Ride Finder from its icon from now on.'); renderSoon(); });

async function install() {
  if (!installPrompt) return toast('On iPhone: tap Share (the square with the arrow), then Add to Home Screen.');
  const p = installPrompt;
  installPrompt = null;  // a prompt can only be shown once
  await p.prompt();
  renderSoon();
}

function aboutView() {
  const link = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
  const credit = (what, ...who) => h('li', {}, h('b', {}, what), ': ', ...who);
  return [
    backBar('About Ride Finder'),
    h('p', {}, 'A map for finding motorcycle roads worth riding (curvy roads, fast sweepers and hills) and planning a ride on them for the time you have. Free, with no ads, and no account needed.'),
    h('div.section', {}, h('h3', {}, iconEl(icon.warn), 'Ride safe'),
      h('p.small', {}, 'Everything here comes from open map data and free services, and it can be wrong or out of date. Roads close, surfaces change, gravel and leaves wash onto curves, and many of the rural speed limits shown are estimates, not posted limits. A road marked Twisty is a description, not a dare.'),
      h('p.small', {}, h('b', {}, 'Always check conditions before you ride'), ', go by the posted signs and limits, and ride within your ability. Plan before you leave, not on the move. How and where you ride is up to you.')),
    canInstall() || standalone() ? h('div.section', {}, h('h3', {}, iconEl(icon.download), 'Install it'),
      standalone() ? h('p.small', {}, 'Installed. It opens full screen from its icon and works offline on the roads you’ve looked at.')
        : [h('p.small', {}, 'Put it on your home screen or apps list to open it like an app, full screen, and to use it offline on roads you’ve looked at.'),
          h('button.btn', { onclick: install }, iconEl(icon.download), installPrompt ? 'Install Ride Finder' : 'How to install on iPhone')]) : '',
    h('div.section', {}, h('h3', {}, iconEl(icon.globe), 'Credits'),
      h('ul.credits', {},
        credit('Road data', '© ', link('https://www.openstreetmap.org/copyright', 'OpenStreetMap contributors'), ', under the Open Database License'),
        credit('Basemap and imagery', '© Esri and its data providers'),
        credit('Elevation and 3D terrain', link('https://registry.opendata.aws/terrain-tiles/', 'AWS Terrain Tiles'), ', from USGS and other public sources'),
        credit('Routing', link('https://valhalla.github.io/valhalla/', 'Valhalla'), ' on the free ', link('https://www.fossgis.de/', 'FOSSGIS'), ' server, then ', link('https://stadiamaps.com/', 'Stadia Maps'), ' when it’s busy, with ', link('https://project-osrm.org/', 'OSRM'), '’s demo server as a last resort'),
        credit('Place search', link('https://photon.komoot.io/', 'Photon'), ' by Komoot'),
        credit('Weather', link('https://open-meteo.com/', 'Weather data by Open-Meteo.com'), ' (CC BY 4.0)'),
        credit('State outlines', link('https://www.census.gov/geographies/mapping-files/time-series/geo/cartographic-boundary.html', 'US Census Bureau'), ' cartographic boundaries'),
        credit('Map', link('https://maplibre.org/', 'MapLibre GL JS'), ', with fonts from ', link('https://openfreemap.org/', 'OpenFreeMap')))),
    h('div.section', {}, h('h3', {}, iconEl(icon.person), 'Your data'),
      h('p.small', {}, 'No tracking. The app counts how often things happen (opens, Generates, Ride mode, which route server answered), never who. Without signing in, your rides, tags and settings are saved in this browser only. Some things do get sent out to work: your stops, to the route planner; what you type in search, to the place search; and spots along your ride, to the weather service. Your location is only used when you tap My location, or when you generate a ride without picking a start.'),
      h('p.small', {}, 'If you sign in (optional), your saved rides, road tags and settings are kept in your account on Cloudflare, so they’re the same on every device. They’re locked on your own devices before they’re sent, with a key that stays on them, so nobody else can read them: not other riders, not Cloudflare, not whoever runs Ride Finder. The account keeps your Google account’s id, not your email or name. A short share link is locked the same way, and the key is in the link itself, so only people you give it to can open the ride. If the service doesn’t answer, Share makes a long link with the whole ride in it instead, kept nowhere. You can take a link down, or delete your account and everything in it, from ',
        h('button.link', { onclick: () => go('account') }, 'your account'), '.')),
    h('p.fineprint', {}, 'Ride Finder is open source: ', link('https://github.com/nosv1/claudes-ride-finder', 'github.com/nosv1/claudes-ride-finder'), '.'),
  ];
}

// ---------- your rides & account ----------

const ago = ms => {
  const min = (Date.now() - ms) / 60000;
  if (min < 1) return 'just now';
  if (min < 60) return `${Math.round(min)} min ago`;
  if (min < 24 * 60) return `${Math.round(min / 60)} h ago`;
  if (min < 48 * 60) return 'yesterday';
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

function rideCard(r, { remove = false } = {}) {
  const here = r.id === A.rideId();
  return h(`div.card${here ? '.here' : ''}`, { onclick: () => here ? go('trip') : openSavedRide(r.id) },
    iconEl(icon.route),
    h('div.card-main', {}, h('div.card-title', {}, r.name), h('div.card-sub', {}, here ? 'On the map now' : `Saved ${ago(r.updated)}`)),
    remove ? h('button.icon-btn', { title: 'Delete this ride', html: icon.trash, onclick: e => { e.stopPropagation(); void removeRide(r); } }) : '');
}

// Signed in: your latest rides on the home list; the rest are on the account page.
function yourRides(n) {
  const rides = A.signedIn() && !A.account.locked && A.account.rides;
  if (!rides || !rides.length) return null;
  return h('div.section', {},
    h('div.section-head', {}, h('h3', {}, 'Your rides'),
      rides.length > n ? h('button.link', { onclick: () => go('account') }, `All ${rides.length}`) : ''),
    h('div.cards', {}, rides.slice(0, n).map(r => rideCard(r))));
}

async function removeRide(r) {
  try {
    const gone = await A.deleteRide(r.id);
    toast(`Deleted ${r.name}`, { label: 'Undo', run: () => A.saveRide(gone.name, gone.trip).catch(e => toast(e.message)) });
  } catch (e) { toast(e.message); }
}

// On the ride page: save it to your rides, or, once it's there, its name and whether its changes are saved.
let savingNew = null;  // a Save to your rides on its way: still() of the ride it's for
function saveRow() {
  if (!A.signedIn()) {
    return h('button.link.save-link', { onclick: () => go('account') }, iconEl(icon.person), 'Sign in to keep this ride on every device');
  }
  if (A.account.locked) {
    return h('button.link.save-link', { onclick: () => go('account') }, iconEl(icon.lock), 'Your rides are locked on this device: unlock them');
  }
  const id = A.rideId();
  if (!id) {
    const busy = !!(savingNew && savingNew());
    return h('button.btn.wide.save-btn', { disabled: busy, onclick: async () => {
      // The ride as it was when Save was tapped is saved. Still on screen when that's done, it's selected (and any edit
      // made meanwhile saves to it). If planning made it a new ride (a loop picked, Start here), it's just in your
      // rides, and the toast says so; if another ride replaced it, the toast (with that ride's Undo) stays. A failed
      // save says so either way.
      if (savingNew && savingNew()) return;
      const still = savingNew = onScreen(), packed = T.encodeTrip(trip), plans = plannings;
      renderSoon();
      try {
        const saved = await A.saveRide(P.tripName(trip).replace(/^Ride: /, ''), packed);
        if (!still()) return;  // replaced meanwhile
        if (plans !== plannings) return toast('Saved to your rides as it was when you tapped Save. This is a new ride.');
        A.selectRide(saved, { trip: packed });
        saveTrip();
        // Signed out meanwhile: it's in the account, but not selected, so changes don't save.
        toast(A.rideId() === saved ? 'Saved to your rides. Changes save as you go.' : 'Saved to your rides.');
      } catch (e) {
        toast(e.message);
      } finally {
        if (savingNew === still) savingNew = null;
        renderSoon();
      }
    } }, iconEl(icon.plus), busy ? 'Saving…' : 'Save to your rides');
  }
  return h('div.saved-ride', {},
    h('input.ride-name', { type: 'text', value: A.rideName(), maxlength: 120, 'aria-label': 'Ride name',
      onkeydown: e => { if (e.key === 'Enter') e.target.blur(); },
      onchange: e => {
        if (!e.target.value.trim()) return renderSoon();
        A.renameRide(id, e.target.value).catch(err => toast(err.message));
      } }),
    h('div.muted.small', {}, A.account.saving ? 'Saving…' : A.account.error ? A.account.error : 'In your rides. Changes save as you go.'));
}

// The share sheet where there is one, else the clipboard, else a box to copy from.
async function sendLink(url, title, copied) {
  try {
    if (navigator.share) await navigator.share({ title, url });
    else { await navigator.clipboard.writeText(url); toast(copied); }
  } catch (e) {
    if (e.name !== 'AbortError') prompt('Copy this link:', url);
  }
}

// Tap once, then again within 5 s: deletes the account and everything in it.
let confirmDelete = 0;
function deleteButton(label, done) {
  const confirming = Date.now() - confirmDelete < 5000;
  return h(`button.btn${confirming ? '.danger' : ''}`, { onclick: async () => {
    if (!confirming) {
      confirmDelete = Date.now();
      setTimeout(renderSoon, 5100);
      return render();
    }
    try {
      await A.deleteAccount();
      toast(done);
      go('home');
    } catch (e) { toast(e.message); }
  } }, iconEl(icon.trash), confirming ? 'Tap again to delete everything' : label);
}

function accountView() {
  const acct = A.account;
  if (!A.signedIn()) {
    const box = h('div.gsi');
    if (!acct.signingIn) void A.signInButton(box);  // shows what went wrong in the box
    return [
      backBar('Your rides on every device'),
      h('p', {}, 'Sign in to keep your rides, road tags and settings in your account, the same on your phone and your PC. Shared rides get short links, too.'),
      acct.signingIn ? h('p.muted', {}, 'Signing in…') : box,
      acct.error ? h('p.error', {}, acct.error) : '',
      h('p.muted.small', {}, 'Optional. Without it everything works as it does now, kept on this device. Everything in your account is locked on your own devices before it’s sent, so nobody else can read it, not even whoever runs Ride Finder. You can delete it all from here any time.'),
      bikesSection(),
    ];
  }
  const u = A.user(), base = location.href.split('#')[0];
  if (acct.locked) {
    return [
      backBar('Unlock your rides', u.email || u.name),
      h('p', {}, 'Your rides, tags and settings are locked so only your own devices can read them, and this one doesn’t have the key yet.'),
      h('p', {}, 'On a phone or PC where Ride Finder already shows your rides, open ', h('b', {}, 'Your rides, bikes and account'), ' and tap ',
        h('b', {}, 'Send the link to another device'), '. Open that link here, and this device can read them too.'),
      h('div.section', {}, h('h3', {}, iconEl(icon.warn), 'Lost the link and your other devices?'),
        h('p.small.muted', {}, 'Then nobody can unlock what’s in the account, us included. You can start over: that deletes everything in it, and the next sign-in starts a new, empty account.'),
        h('div.btn-row', {},
          h('button.btn', { onclick: async () => { await A.signOut(); go('home'); } }, 'Sign out'),
          deleteButton('Start over', 'Everything in the account is deleted. Sign in again to start fresh.'))),
    ];
  }
  return [
    backBar('Your rides', u.email || u.name),
    acct.rides == null ? h('p.muted', {}, acct.error || 'Loading your rides…')
      : acct.rides.length ? h('div.cards', {}, acct.rides.map(r => rideCard(r, { remove: true })))
        : h('p.muted', {}, 'No saved rides yet. Plan one, then tap Save to your rides on its page.'),
    bikesSection(),
    acct.links.length ? h('div.section', {}, h('h3', {}, iconEl(icon.share), 'Rides you’ve shared'),
      h('p.muted.small', {}, 'Anyone with one of these links can open the ride. Take one down and it stops working.'),
      h('div.cards', {}, acct.links.map(l => h('div.card.link-card', {},
        h('div.card-main', {}, h('div.card-title', {}, l.name || 'A ride'), h('div.card-sub', {}, `Shared ${ago(l.created)}`)),
        h('button.btn.small', { onclick: () => sendLink(`${base}#s=${l.code}`, l.name || 'A ride', 'Link copied.') }, 'Copy'),
        h('button.btn.small', { onclick: () => A.deleteLink(l.id).then(() => toast('Link taken down. It won’t open any more.'), e => toast(e.message)) }, 'Take down'))))) : '',
    h('div.section', {}, h('h3', {}, iconEl(icon.lock), 'Your other devices'),
      h('p.small.muted', {}, 'Everything in your account is locked with a key that stays on your devices, so only they can read it. To add your phone or another PC, send yourself this link, open it there and sign in.'),
      h('button.btn.wide', { onclick: () => sendLink(A.deviceLink(base), 'Ride Finder: add this device', 'Link copied. Open it on your other device.') },
        iconEl(icon.share), 'Send the link to another device'),
      h('p.small.muted', {}, h('b', {}, 'Keep it somewhere safe too'), ', like your notes or an email to yourself. It’s the only way back in if you lose your devices: without it or one of them, nobody can unlock your rides, us included. Anyone with it and your Google sign-in could read them.')),
    h('div.section', {}, h('h3', {}, iconEl(icon.person), 'Account'),
      h('p.small.muted', {}, `Signed in with Google${u.name ? ` as ${u.name}` : ''}. Your rides, road tags and settings are kept in your account, locked, and show up on each device you add.`),
      h('div.btn-row', {},
        h('button.btn', { onclick: async () => { await A.signOut(); toast('Signed out. Your rides are still in your account.'); go('home'); } }, 'Sign out'),
        deleteButton('Delete account', 'Account deleted, with its rides, share links, tags and settings. This device keeps its own copy.'))),
  ];
}

// With the Roller coasters chip on: the ones in view, the most up and down first.
function rollerList() {
  if (!settings.rollers || settings.mode === 'speed' || highwaysOnly() || mapView.zoom() < LOAD_ZOOM) return null;
  const groups = rollersInView(store.roads, mapView.view(), filters());
  return h('div.section', {}, h('h3', {}, h('span.swatch', { style: `background:${ROLLER.color}` }), 'Roller coasters in view'),
    groups.length ? h('div.cards', {}, groups.map(roadCard))
      : h('p.muted.small', {}, 'None here. They’re mostly in the Ozarks and the river bluffs.'));
}

// The map key: tap a class to hide or show it; "What's this?" explains what puts a road in each.
function legend() {
  if (settings.mode === 'speed') {
    return h('div.legend', {}, SPEED_BINS.map((b, i) => legendChip(b, settings.speedBins.includes(i), () => toggleIn('speedBins', i))));
  }
  // Highways: the ramp and highway tiers. All roads: the curve classes, plus one chip for every highway and ramp.
  const ramps = highwaysOnly(), classes = ramps ? RAMP_TIERS : CURVE_CLASSES;
  const on = ramps ? settings.rampTiers : settings.classes, allTiers = RAMP_TIERS.map((_, i) => i);
  const anyHighways = tiersFor('all', settings.rampTiers).length > 0;
  return [
    h('div.legend', {},
      classes.map((c, i) => legendChip(c, on.includes(i), () => toggleIn(ramps ? 'rampTiers' : 'classes', i))),
      settings.roadType === 'all' ? legendChip(HIGHWAYS, anyHighways, () => setSetting({ rampTiers: anyHighways ? [] : allTiers })) : null,
      ramps ? null : legendChip(ROLLER, settings.rollers, () => setSetting({ rollers: !settings.rollers })),
      h(`button.legend-chip.key-btn${showKey ? '.on' : ''}`, { title: 'What do these mean?', 'aria-expanded': showKey ? 'true' : 'false',
        onclick: () => { showKey = !showKey; render(); } }, iconEl(icon.help), showKey ? 'Hide' : 'What’s this?')),
    showKey ? keyHelp(classes, ramps, settings.roadType === 'all') : null,
  ];
}

function keyHelp(classes, ramps, withHighways) {
  const row = (swatch, label, about) => h('div.key-row', {}, swatch, h('div', {}, h('b', {}, label), ' ', about));
  const sw = color => h('span.swatch', { style: `background:${color}` });
  return h('div.key-help', {},
    h('p', {}, ramps ? RAMP_ABOUT : CORNER_ABOUT),
    classes.map(c => row(sw(c.color), c.label, c.about)),
    withHighways ? row(sw(HIGHWAYS.color), HIGHWAYS.label, HIGHWAYS.about) : '',
    ramps ? '' : row(sw(ROLLER.color), ROLLER.label, `${ROLLER.about} Off unless you turn them on; loops aren’t built around them.`),
    ramps ? '' : [
      row(h('span.swatch.dashed'), 'Dashed', 'Surface not recorded, so it could be gravel.'),
      row(h('span.key-icon', {}, '⚠'), 'Blind crest', 'A tight turn at or just past the top of a rise, so you can’t see through it.'),
      row(iconEl(icon.mountain, 'key-icon'), 'Hills', `Feet of up and down per mile: ${HILLS.slice(1).map(l => `${l.label.toLowerCase()} ${l.ft}+`).join(', ')}. Around KC is about 95, the Ozarks about 160.`),
    ]);
}
const groupColor = g => g.rampTier >= 0 ? (highwaysOnly() ? RAMP_TIERS[g.rampTier].color : HIGHWAYS.color) : g.roller ? ROLLER.color : CURVE_CLASSES[Math.max(0, g.cls)].color;
const legendChip = (c, on, onclick) => h(`button.legend-chip${on ? '' : '.off'}`, {
  onclick, title: `${c.about ? `${c.label}: ${c.about}\n` : ''}Tap to ${on ? 'hide' : 'show'} these`,
}, h('span.swatch', { style: `background:${c.color}` }), c.label);
function toggleIn(key, v) {
  const list = settings[key] || RAMP_TIERS.map((_, i) => i);
  setSetting({ [key]: list.includes(v) ? list.filter(x => x !== v) : [...list, v] });
}

function roadCard(g) {
  const hill = hillWord(g.hill);
  return h('div.card.road-card', {
    onclick: () => selectGroup(g),
    onmouseenter: () => mapView.highlight(g.ids),
    onmouseleave: () => mapView.highlight(selected && selected.group.ids),
  },
  h('span.bar', { style: `background:${groupColor(g)}` }),
  h('div.card-main', {},
    h('div.card-title', {}, g.key, tagMark(g.ids)),
    g.oneway ? h('div.card-sub', {}, rampFacts(g).join(' · ')) : h('div.card-sub', {}, g.roller ? `${miles(g.length)} mi, straight` : `${miles(g.curvy)} mi of curves`, hill && hill !== 'Flat' ? ` · ${hill.toLowerCase()}` : '',
      g.blind ? h('span.warn', {}, ` · ⚠ ${g.blind}`) : '')),
  h('button.icon-btn.add', { title: 'Add to ride', onclick: e => { e.stopPropagation(); addRoad(g); }, html: icon.plus }));
}

// A road's tags as a small colored mark after its name.
function tagMark(ids) {
  const t = tagOf(ids);
  return t && t.tags.length ? h('span.tag-mark', { style: `--c:${TAGS.find(x => x.k === t.tags[0]).color}` }, tagWords(t)) : '';
}

// Tag a road for yourself: Rough, Don't ride... Great and the bad ones don't go together: picking one clears the other.
const CLASHES = { great: ['avoid', 'rough'], avoid: ['great'], rough: ['great'] };
const withTag = (tags, k) => [...new Set([...tags, k])].filter(x => !(CLASHES[k] || []).includes(x));

function tagSection(g) {
  const t = tagOf(g.ids), on = t ? t.tags : [], note = t ? t.note : '';
  const toggle = k => setTags(g, on.includes(k) ? on.filter(x => x !== k) : withTag(on, k), note);
  return h('div.section.tags-section', {},
    h('h3', {}, iconEl(icon.tag), 'Your tags'),
    h('div.tag-picks', {}, TAGS.map(x => h(`button.tag-pick${on.includes(x.k) ? '.on' : ''}`, { style: `--c:${x.color}`, onclick: () => toggle(x.k) }, x.label))),
    h('input.tag-note', { type: 'text', placeholder: 'A note, like “potholes past the bridge”', value: note, maxlength: 200,
      onchange: e => setTags(g, on, e.target.value) }),
    h('p.fineprint', {}, 'Kept on this device. Loops made for you leave out roads tagged Don’t ride, and rank Rough, Gravel and Busy ones lower and Great ones higher. In Ride mode, Tag road tags the mile or so of road around you.'));
}

// Why the map guessed the limit it did, for a road with none posted (build_tiles.py's estimate_mph).
function guessWhy(r) {
  if (r.estMph === 30) return 'lots of side streets nearby, so it’s taken to be in town';
  if (r.estMph === 65) return 'the Oklahoma default for numbered highways outside town';
  if (r.estMph >= 60) return 'the Texas default outside town';
  if (r.estMph === 45 && r.hw !== 'unclassified') return 'lots of side streets nearby, but few meet it, so it’s taken to be the edge of town';
  return r.hw === 'unclassified' ? 'the default for county roads' : 'the default for main roads outside town';
}

// Your own speed limit for a road, when the map's is missing or wrong. It counts in Best rides' speed chip, the
// Speed limits mode and Ride mode, on the whole stretch, and follows your account.
const MY_SPEEDS = [15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75];
function speedSection(g, r) {
  const t = tagOf(g.ids), mine = t && t.mph != null ? t.mph : null;
  const map = r.mph != null ? `${r.mph} mph` : `~${r.estMph} mph`;
  return h('div.section.speed-section', {},
    h('h3', {}, iconEl(icon.edit), 'Speed limit'),
    h('p.muted.small', {}, r.mph != null ? `Posted ${r.mph} mph on the map.` : `None posted on the map, so it’s guessed at ${r.estMph} mph: ${guessWhy(r)}.`),
    h('div.speed-row', {},
      h('label', { for: 'my-speed' }, 'Your limit'),
      h('select', { id: 'my-speed', onchange: e => {
        const v = e.target.value ? +e.target.value : null;
        setSpeed(g, v);
        mapView.setTapTag(null);  // it showed the old limit
        toast(v != null ? `${g.key} set to ${v} mph` : `${g.key} back to the map’s ${map}`);
      } },
      h('option', { value: '', selected: mine == null }, `The map’s (${map})`),
      MY_SPEEDS.map(v => h('option', { value: v, selected: mine === v }, `${v} mph`)))),
    h('p.fineprint', {}, 'Yours, for the whole stretch (kept in your account). To fix it for everyone, tap Edit in OpenStreetMap below and set Speed Limit to what the signs say, like “45 mph”. It opens the piece you tapped; long roads are often in several pieces. The app gets OpenStreetMap edits when its map is rebuilt.'));
}

// Ride mode's Tag road: the road under you, about a mile either way (a rough patch, not all 20 miles of the road). Its
// name, or null if there's no mapped road there.
function tagHere(k, p, heading) {
  const x = (heading != null && roadAlong(store.roads, p, heading, 30)) || roadNear(store.roads, p, () => true, 30);
  if (!x) return null;
  const near = pad([p[0], p[1], p[0], p[1]], 0.015);
  const g = { key: x.key || 'Unnamed road', roads: x.key ? store.roads.filter(r => r === x || (r.key === x.key && intersects(near, r.bounds))) : [x] };
  const t = tagOf(g.roads.map(r => r.id));
  setTags(g, withTag(t ? t.tags : [], k), t ? t.note : '');
  return g.key;
}

function rideBar() {
  const saved = A.selectedRide();
  return h('div.ride-bar', {},
    h('div', { onclick: () => go('trip'), style: 'cursor:pointer;flex:1' },
      h('div.muted', {}, saved ? h('b.ride-bar-name', {}, saved) : 'Your ride', saved ? ' · from your rides' : ' · not saved'),
      h('div.ride-stats', {}, `${miles(route.meters)} mi · ${fmtDuration(route.seconds)}`,
        info && info.curvy != null ? ` · ${miles(info.curvy)} curvy` : '', info && info.blind ? ` · ⚠ ${info.blind}` : '')),
    h('button.btn', { onclick: clearRide, title: 'Start a new, empty ride' }, iconEl(icon.plus), 'New'),
    h('button.btn.primary', { onclick: startRide }, iconEl(icon.go), 'Ride'));
}

// Sweep, lanes and speed for a ramp (posted only: the town estimate means nothing on a ramp).
function rampFacts(g) {
  const lanes = Math.max(0, ...g.roads.map(r => r.lanes || 0)), mph = g.roads.map(r => r.mph).find(v => v != null);
  return [`${miles(g.roads.reduce((s, r) => s + r.sweep, 0))} mi of sweep`, lanes ? `${lanes} lane${lanes > 1 ? 's' : ''}` : '',
    mph ? `${mph} mph` : ''].filter(Boolean);
}

function rampView(g, r, links) {
  const tier = RAMP_TIERS[Math.max(0, g.rampTier)], lanes = Math.max(0, ...g.roads.map(x => x.lanes || 0));
  const mph = g.roads.map(x => x.mph).find(v => v != null), highway = g.roads.some(x => x.highway);
  return [
    backBar(g.key, highway ? 'One direction of a 65+ mph highway' : 'One-way interchange ramp'),
    h('div.tag', { style: `--c:${tier.color}` }, tier.label),
    h('p.about', {}, tier.about),
    h('div.stats', {},
      stat(`${miles(g.roads.reduce((s, x) => s + x.sweep, 0))} mi`, 'of sweeping curve'),
      stat(lanes ? `${lanes}` : '—', lanes === 1 ? 'lane' : 'lanes'),
      stat(mph ? `${mph} mph` : '—', mph ? 'posted limit' : 'no posted limit'),
      stat(`${miles(g.roads.reduce((s, x) => s + x.length, 0))} mi`, 'long')),
    h('div.actions', {},
      h('button.btn.primary.wide', { onclick: () => addRoad(g) }, iconEl(icon.plus), 'Add to ride'),
      h('button.btn.wide', { onclick: () => planAround(g) }, iconEl(icon.route), highway ? 'Plan a loop with this highway' : 'Plan a loop with this ramp'),
      ...links),
    tagSection(g),
    h('p.fineprint', {}, `OSM way ${r.id} · ${r.hw.replace('_', ' ')}. Rides are routed the legal way round.`),
  ];
}

function roadView() {
  if (!selected) return homeView();
  const { group: g, piece: r, at } = selected;
  const spot = spotOnLine(r.geom, at), [lat, lon] = spot.p.map(v => +v.toFixed(6));
  const gm = 'https://www.google.com/maps/@?api=1&map_action=';
  // Street View faces the way the ride goes here when the route uses this road; otherwise the way
  // the road is drawn in OSM (the direction of travel on a ramp, arbitrary on a two-way road),
  // with a button for the other way.
  const heading = (route && headingOnPath(route.path, spot.p)) ?? spot.heading;
  const sv = hd => `${gm}pano&viewpoint=${lat},${lon}&heading=${Math.round((hd + 360) % 360)}`;
  const links = [
    h('div.sv-pair', {},
      h('a.btn.grow', { href: sv(heading), target: '_blank', rel: 'noopener' }, iconEl(icon.person), 'Street View'),
      g.oneway ? '' : h('a.btn', { href: sv(heading + 180), target: '_blank', rel: 'noopener', title: 'Street View facing the other way',
        'aria-label': 'Street View facing the other way', html: icon.swap })),
    h('a.btn', { href: `${gm}map&center=${lat},${lon}&zoom=17&basemap=satellite`, target: '_blank', rel: 'noopener' }, iconEl(icon.globe), 'Satellite'),
    h('a.btn.wide.osm-edit', { href: osmEditUrl(r, [lat, lon]), target: '_blank', rel: 'noopener',
      title: 'Fix its speed limit or road type in OpenStreetMap, for everyone' }, iconEl(icon.edit), 'Edit in OpenStreetMap'),
  ];
  if (g.oneway) return rampView(g, r, links);
  const cls = CURVE_CLASSES[Math.max(0, g.cls)];
  const prof = h('div.profile-slot', {}, h('div.muted.small', {}, 'Loading elevation…'));
  profile(r.geom, 160).then(p => prof.replaceChildren(p
    ? h('div', {}, h('div.chart-head', {}, h('span', {}, 'Elevation · this section'), h('span', {}, `${Math.round(p.lo).toLocaleString()}–${Math.round(p.hi).toLocaleString()} ft`)),
      elevationChart(p, s => mapView.setDot(s && s.p)))
    : h('div.muted.small', {}, 'Elevation unavailable right now.')))
    .catch(() => prof.replaceChildren(h('div.muted.small', {}, 'Elevation unavailable right now.')));
  return [
    backBar(g.key, r.name && r.name !== g.key ? r.name : (r.ref && r.ref !== g.key ? r.ref : null)),
    h('div.tag', { style: `--c:${g.roller ? ROLLER.color : cls.color}` }, g.cls >= 0 ? cls.label : g.roller ? 'Roller coaster' : 'Mostly straight'),
    g.cls >= 0 ? h('p.about', {}, cls.about) : g.roller ? h('p.about', {}, ROLLER.about) : '',
    h('div.stats', {},
      g.roller ? stat(`${miles(g.length)} mi`, 'long, straight') : stat(`${miles(g.curvy)} mi`, 'of curves'),
      stat(hillWord(g.hill) || '—', g.hill != null ? `${Math.round(g.hill * 5.28)} ft/mi up & down` : 'hills'),
      stat(r.myMph != null ? `${r.myMph} mph` : r.mph != null ? `${r.mph} mph` : `~${r.estMph} mph`,
        r.myMph != null ? 'your limit' : r.mph != null ? 'posted limit' : 'estimated limit'),
      stat(g.blind ? `⚠ ${g.blind}` : 'None', 'blind crest corners')),
    h('div.surface', { class: r.surface ? 'surface warn' : 'surface' }, `Surface: ${SURFACE[r.surface]}`),
    tagSection(g),
    speedSection(g, r),
    prof,
    h('div.actions', {},
      h('button.btn.primary.wide', { onclick: () => addRoad(g) }, iconEl(icon.plus), 'Add to ride'),
      h('button.btn.wide', { onclick: () => planAround(g) }, iconEl(icon.route), 'Plan a loop with this road'),
      ...links),
    h('p.fineprint', {}, `OSM way ${r.id} · ${r.hw.replace('_', ' ')} road`),
  ];
}

function stationView() {
  const s = viewArg;
  if (!s) return homeView();
  const st = FUEL_STATUS[s.status];
  return [
    backBar(s.name, s.city || null),
    h('div.tag', { style: `--c:${st.color}` }, st.label),
    s.hours ? h('p.muted', {}, `Hours: ${s.hours}`) : '',
    s.status === 1 ? h('p.muted.small', {}, '“Likely” is a guess from the brand; few stations list their grades.') : '',
    h('div.actions', {},
      h('button.btn.primary.wide', { onclick: () => addStation(s) }, iconEl(icon.plus), 'Add to ride'),
      h('a.btn', { href: `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}`, target: '_blank', rel: 'noopener' }, iconEl(icon.go), 'Directions')),
  ];
}

// ---------- your spots ----------
// A bump or a pothole: one point, not a road. Marked in Ride mode with one tap (labelled after the ride), or from the
// map's long-press menu. Ride mode shows the ones on a ride coming up and says "Bump ahead".

const spotWhen = s => new Date(s.made || s.at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const openSpot = s => { mapView.flyTo(s.spot, Math.max(mapView.zoom(), 15)); go('spot', s.id); };
const spotPicks = (s, keep) => h('div.tag-picks', {}, SPOT_KINDS.map(x => h(`button.tag-pick${s.kind === x.k ? '.on' : ''}`,
  { style: `--c:${x.color}`, onclick: () => setSpot(s.id, { kind: keep && s.kind === x.k ? null : x.k }) }, x.label)));

function spotsLink() {
  const all = spots(), todo = all.filter(s => !s.kind).length;
  return all.length ? h('button.link.spots-link', { onclick: () => go('spots') }, iconEl(icon.warn),
    `Your spots (${all.length}${todo ? `, ${todo} to label` : ''})`) : '';
}

function spotView() {
  const s = spotById(viewArg);
  if (!s) return homeView();
  const k = spotKind(s), [lat, lon] = s.spot;
  return [
    backBar(k.label, `Marked ${spotWhen(s)}`),
    h('div.section.tags-section', {},
      h('h3', {}, iconEl(icon.tag), 'What’s here'),
      spotPicks(s, true),
      h('input.tag-note', { type: 'text', placeholder: 'A note, like “dip at the bridge, stay left”', value: s.note || '', maxlength: 200,
        onchange: e => setSpot(s.id, { note: e.target.value.trim() }) })),
    h('div.actions', {},
      h('a.btn', { href: `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lon}`, target: '_blank', rel: 'noopener' }, iconEl(icon.person), 'Street View'),
      h('button.btn', { onclick: () => {
        const was = removeSpot(s.id);
        go(spots().length ? 'spots' : 'home');
        toast('Spot removed.', { label: 'Undo', run: () => restoreTags(was) });
      } }, iconEl(icon.trash), 'Remove'),
      h('button.btn', { onclick: () => go('spots') }, iconEl(icon.warn), 'All your spots')),
    h('p.fineprint', {}, 'Kept with your road tags (in your account if you’re signed in). On a ride that passes it, Ride mode shows it coming up and says “Bump ahead” (not for Nice view). In Ride mode, Mark spot drops one where you are.'),
  ];
}

// Newest first: after a ride, the ones just marked are on top, each with its labels to tap.
function spotsView() {
  const list = spots().slice().sort((a, b) => (b.made || b.at) - (a.made || a.at)), todo = list.filter(s => !s.kind).length;
  return [
    backBar('Your spots', list.length ? (todo ? `${todo} to label: tap what each one was` : `${list.length} marked`) : null),
    list.length ? h('div.cards', {}, list.map(s => {
      const k = spotKind(s);
      return h('div.card.spot-card', {},
        h('div.spot-head', { onclick: () => openSpot(s), title: 'Show it on the map' },
          h('span.spot-dot', { style: `--c:${k.color}` }), h('b', {}, k.label), h('span.muted.small.push', {}, spotWhen(s))),
        s.note ? h('div.muted.small', {}, s.note) : '',
        s.kind ? '' : spotPicks(s, false));
    })) : h('p.muted', {}, 'None yet. In Ride mode, tap Mark spot where there’s a bump or a pothole, or long-press a spot on the map and choose Mark a spot here.'),
  ];
}

// A place found in search: ride to it, from it, or through it.
function placeView() {
  const p = viewArg;
  if (!p) return homeView();
  const [lat, lon] = p.at.map(v => +v.toFixed(6)), gm = 'https://www.google.com/maps/';
  return [
    backBar(p.label, p.sub || null),
    h('div.actions', {},
      h('button.btn.primary.wide', { onclick: () => addPlace(p.at, p.label) }, iconEl(icon.plus), 'Add to ride as a stop'),
      h('button.btn.wide', { onclick: () => planThrough(p) }, iconEl(icon.route), 'Plan a loop through here'),
      h('button.btn', { onclick: () => { setStartAt(p.at, `Start: ${p.label}`); go('plan'); } }, iconEl(icon.pin), 'Start here'),
      h('button.btn', { onclick: () => { setEndAt(p.at, `End: ${p.label}`); go('plan'); } }, iconEl(icon.flag), 'End here'),
      h('a.btn', { href: `${gm}@?api=1&map_action=pano&viewpoint=${lat},${lon}`, target: '_blank', rel: 'noopener' }, iconEl(icon.person), 'Street View'),
      h('a.btn', { href: `${gm}dir/?api=1&destination=${lat},${lon}`, target: '_blank', rel: 'noopener' }, iconEl(icon.go), 'Directions')),
    p.brk ? h('p.small.break-line', {}, breakLinks(p.brk, p.at)) : '',
    savePlaceBox(p),
    h('p.muted.small', {}, 'Start here or End here opens Plan a ride: with an end, it finds fun ways there.'),
  ];
}

// A saved place, or a spot on the map, opened as a place card.
function openPlace(p) {
  place = p.name ? { label: p.name, sub: 'Your place', at: p.at } : { label: 'Spot on the map', sub: `${p.at[0].toFixed(4)}, ${p.at[1].toFixed(4)}`, at: p.at };
  mapView.setPin(p.at);
  mapView.flyTo(p.at, Math.max(mapView.zoom(), 13));
  go('place', place);
}

// Save place on a place card: Home, Work or a name of your own; or, once saved, its name and Remove.
function savePlaceBox(p) {
  const mine = savedAt(p.at);
  if (mine) {
    return h('div.saved-place', {}, iconEl(placeIcon(mine.name)), h('span.grow', {}, `Saved as ${mine.name}`),
      h('button.btn.small', { onclick: () => forgetPlace(mine) }, iconEl(icon.trash), 'Remove'));
  }
  if (!naming) return h('button.btn.wide.save-place-btn', { onclick: () => { naming = true; renderSoon(); } }, iconEl(icon.home), 'Save place');
  const taken = new Set(myPlaces().map(x => x.name.toLowerCase()));
  const other = h('input', { type: 'text', placeholder: 'Or a name, like “Mom’s”', maxlength: 40, 'aria-label': 'Name for this place',
    onkeydown: e => { if (e.key === 'Enter') savePlace(e.target.value, p.at); } });
  return h('div.field.save-place', {}, h('label', {}, 'Save as'),
    h('div.btn-row', {}, ['Home', 'Work'].map(n => h('button.btn', { onclick: () => savePlace(n, p.at) },
      iconEl(placeIcon(n)), taken.has(n.toLowerCase()) ? `${n} (move here)` : n))),
    h('div.start-row', {}, other, h('button.btn.primary', { onclick: () => savePlace(other.value, p.at) }, 'Save')),
    h('p.fineprint', {}, 'Kept with your settings: signed in, on all your devices, locked so only you can read it.'));
}

function planView() {
  const start = T.startOf(trip), oneWay = settings.genShape === 'oneway', end = oneWay && T.endOf(trip);
  const place = it => it ? it.label.replace(/^(Start|End):?\s*/, '') || 'Pinned on the map' : 'Not set yet', saved = A.selectedRide();
  return [
    backBar('Plan a ride', oneWay ? 'From your start to where you’re headed, the fun way' : 'A loop from your start through the best roads'),
    saved ? h('p.small.plan-new', {}, 'Planning here makes a new ride. ', h('b', {}, saved), ' stays in your rides as it is.') : '',
    h('div.seg.shape', {}, [['loop', 'Loop'], ['oneway', 'One way']].map(([v, l]) =>
      h(`button${settings.genShape === v ? '.on' : ''}`, { onclick: () => setSetting({ genShape: v }) }, l))),
    h('div.field', {}, h('label', {}, 'Start'),
      h('div.start-row', {}, iconEl(icon.pin), h('span.grow', {}, place(start)))),
    h('div.btn-row', {},
      h('button.btn', { onclick: () => startFromMe() }, iconEl(icon.locate), 'My location'),
      h('button.btn', { onclick: () => startPicking('start') }, iconEl(icon.pin), 'Pick on map')),
    placeButtons(p => setStartAt(p.at, `Start: ${p.name}`)),
    oneWay ? h('div.field', {}, h('label', {}, 'End'),
      h('div.start-row', {}, iconEl(icon.flag), h('span.grow', {}, place(end))),
      h('div.btn-row', {}, h('button.btn', { onclick: () => startPicking('end') }, iconEl(icon.pin), 'Pick on map')),
      placeButtons(p => setEndAt(p.at, `End: ${p.name}`))) : '',
    mustInclude(),
    oneWay ? extraTime() : rideTime(),
    breakChoice(oneWay),
    h('button.cta', { onclick: generate }, iconEl(icon.route), gen.running ? 'Stop' : oneWay ? 'Find fun ways there' : 'Generate loops'),
    gen.status ? h('p.muted.gen-status', {}, gen.status,
      !gen.running && gen.next ? h('button.btn.small.try-next', { onclick: () => { setSetting({ genExtra: gen.next }); void generate(); } }, `Try ${extraLabel(gen.next)}`) : '') : '',
    gen.options.length ? h('div.cards', {}, gen.options.map(optionCard)) : '',
    gen.index >= 0 ? h('button.btn.primary.wide.sticky', { onclick: () => go('trip') }, gen.options[gen.index] && gen.options[gen.index].oneWay ? 'Ride this way →' : 'Ride this loop →') : '',
    h('p.fineprint', {}, 'Uses the filters at the top (speed, hills, paved). Riding time doesn’t include stops. Or build your own: tap roads on the map and Add to ride.'),
  ];
}

const rideTime = (label = 'Ride time') => h('div.field', {}, h('label', {}, label),
  h('div.seg', {}, [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12].map(t => h(`button${settings.genHours === t ? '.on' : ''}`,
    { onclick: () => setSetting({ genHours: t }) }, t === 1.5 ? '1½ h' : `${t} h`))));

// Loops: a stop about halfway, somewhere to eat or walk around (BACKLOG.md, Adventures).
const BREAK_CHOICES = { none: 'No break', food: 'Food', walk: 'Walk around', both: 'Both', any: 'Either' };
const breakChoice = oneWay => oneWay ? '' : h('div.field', {}, h('label', {}, 'Stop for a break'),
  h('div.seg.break', {}, Object.entries(BREAK_CHOICES).map(([k, l]) => h(`button${settings.genBreak === k ? '.on' : ''}`,
    { onclick: () => setSetting({ genBreak: k }) }, l))),
  settings.genBreak === 'none' ? ''
    : h('p.muted.small', {}, settings.genBreak === 'both'
      ? 'Somewhere about halfway: a park, lookout, waterfall or historic spot with local food (no chains) within a kilometer of it. A bar only where there\u2019s no other food that close, and it says so.'
      : 'Somewhere about halfway: local food (no chains), or a park, lookout, waterfall or historic spot. A bar only where there\u2019s nothing else that way, and it says so.'));

// One way: how much longer than the straight way there to spend on fun roads.
const extraLabel = t => t < 1 ? `+${Math.round(t * 60)} min` : t === 1.5 ? '+1½ h' : `+${t} h`;
const extraTime = (label = 'Extra time for fun roads') => h('div.field', {}, h('label', {}, label),
  h('div.seg.extra-time', {}, EXTRAS.map(t => h(`button${settings.genExtra === t ? '.on' : ''}`,
    { onclick: () => setSetting({ genExtra: t }) }, extraLabel(t)))),
  h('p.muted.small', {}, 'On top of the fastest way there, which is listed too, to compare.'));

// The rider's own stops: every generated loop goes through them. A break from a picked loop isn't one (the next
// Generate picks its own) unless the rider kept it.
const ownStops = () => trip.items.filter((it, i) => !(i === 0 && T.startOf(trip)) && !it.gen && !(it.brk && !it.keep) && !it.end);

// A Must include row: tap it to see it on the map; ✕ takes it out of the ride.
const mustRow = it => h('div.start-row.must', {},
  iconEl(it.type === 'road' ? icon.route : icon.pin),
  h('span.grow.must-name', { onclick: () => mapView.fit(boundsOf(it.pts), 14) }, it.label,
    it.type === 'road' && it.curvy ? h('span.muted.small', {}, ` · ${miles(it.curvy)} mi of curves`) : ''),
  h('button.icon-btn', { title: 'Remove', html: icon.x, onclick: () => { newRideFromSaved(); T.removeStop(trip, trip.items.indexOf(it)); tripChanged(); } }));

// The ride's break, from the loop picked: Include keeps it, so the next loops go there too.
const breakToKeep = it => h('div.start-row.must.offer', {}, iconEl(icon.pin),
  h('span.grow.must-name', { onclick: () => mapView.fit(boundsOf(it.pts), 14) }, it.label, h('span.muted.small', {}, ' · this ride\u2019s break')),
  h('button.btn.small', { onclick: () => { newRideFromSaved(); it.keep = true; tripChanged(); renderSoon(); } }, iconEl(icon.plus), 'Include'));

// Your places, one tap each into Must include: not the start, the end, or one that's in already.
function placesToInclude() {
  const taken = trip.items.map(it => it.pts[0]);
  const left = myPlaces().filter(p => !taken.some(at => km(at, p.at) < SAME_PLACE_KM));
  return left.length ? h('div.btn-row.my-places.include-places', {}, left.map(p => h('button.btn', { title: `Loops go through ${p.name}`,
    onclick: () => { newRideFromSaved(); addPlace(p.at, p.name); } }, iconEl(icon.plus), p.name))) : '';
}

function mustInclude() {
  const own = ownStops(), offer = trip.items.filter(it => it.brk && !it.keep);
  return h('div.field', {}, h('label', {}, 'Must include'),
    own.length ? h('div', {}, own.map(mustRow)) : '',
    offer.map(breakToKeep),
    placesToInclude(),
    h('p.muted.small', {}, own.length ? 'Loops will go through these and fill the rest of your time with the best roads nearby. Tap one to see it.'
      : 'Nothing yet. Tap one of your places above, tap a road on the map and choose \u201cPlan a loop with this road\u201d, or search a place and choose \u201cPlan a loop through here\u201d.'));
}

// "Northeast", or one way: "North side", "Near the straight way", "Best roads, any side", "Fastest way".
function optionName(o) {
  if (o.way === 'fastest') return 'Fastest way';
  const title = P.breakTitle(o.items) || (o.brk ? `To ${o.brk.name}` : '');  // picked for this loop, or kept by the rider
  if (title) return title;
  const compass = P.heading(o.dir)[0].toUpperCase() + P.heading(o.dir).slice(1);
  return o.way === 'near' ? 'Near the straight way' : o.way === 'any' ? 'Best roads, any side' : o.way ? `${compass} side` : compass;
}

// How much longer a way there is than the fastest way: "+14 min", or "same time".
const vsFastest = s => Math.abs(s) < 90 ? 'same time' : `${s > 0 ? '+' : '−'}${fmtDuration(Math.abs(s))}`;

function optionCard(o, i) {
  if (!o.route) return h('div.card.option.failed', {}, `${optionName(o)}: couldn’t route right now`);
  const pct = Math.round(100 * o.curvy / o.route.meters);
  return h(`div.card.option${i === gen.index ? '.on' : ''}`, {
    onclick: () => selectOption(i),
    onmouseenter: () => mapView.setPreview(o.route.path),
    onmouseleave: () => mapView.setPreview(null),
  },
  h('div.option-head', {}, h('span.num', {}, i + 1), h('b', {}, optionName(o)),
    reverseButton(o, i),
    o.vsFastest != null ? h('span.extra', {}, vsFastest(o.vsFastest)) : '',
    h(`span.muted${o.vsFastest != null ? '' : '.push'}`, {}, fmtDuration(o.route.seconds))),
  h('div.option-stats', {}, `${miles(o.route.meters)} mi · `, h('b', {}, `${miles(o.curvy)} mi curvy`), ` (${pct}%)`,
    o.highway >= 200 ? ` · ${miles(o.highway)} mi highway sweeps` : '',
    o.blind ? h('span.warn', {}, ` · ⚠ ${o.blind}`) : '', o.back >= 400 ? h('span.warn', {}, ` · ↩ ${miles(o.back)} mi twice`) : '',
    o.turns ? h('span.warn', {}, ` · ↺ turns around${o.turns > 1 ? ` ${o.turns}×` : ''}`) : '',
    o.lights ? ` · 🚦 ${o.lights}${o.lefts ? ` (${o.lefts} left)` : ''}` : ''),
  (o.focus ??= P.rideFocus(P.rideMix(o.route.path, store.roads))).length
    ? h('div.focus', {}, o.focus.map(f => h('span.tag.sm', { style: `--c:${f.color}` }, f.label))) : '',
  breaksAt(o).map(breakLine),
  h('div.muted.small', {}, o.items.slice(1).filter(it => !it.end && !it.brk).flatMap((it, k) => [k ? ', ' : '', it.gen ? it.label : h('b.own', {}, it.label)])));
}

// "Break: Wagon Works BBQ (barbecue) · mile 48, 1 h 05 min in", on a card with a break: at, one of breaksAt.
function breakLine(at) {
  const { name, detail, kind } = at.stop.brk, word = BREAK_KINDS[kind].toLowerCase();
  // A bar always says so ("bar, mexican"): never ridden to blindly.
  const what = kind === 'bar' ? [word, detail].filter(Boolean).join(', ') : detail || (name === BREAK_KINDS[kind] ? '' : word);
  return h('div.small.break-line', {}, h('b', {}, `Break: ${name}`), what ? ` (${what})` : '',
    ` · mile ${Math.round(at.m / 1609.34)}, ${fmtDuration(at.s)} in`, h('div', {}, breakLinks(at.stop.brk, at.stop.pts[0])));
}

// A break spot on Google Maps (its page: photos, hours, reviews, website) and in Street View, or skipped. Opening one
// doesn't pick the card it's on. A spot with no name (a park) is looked up by where it is.
function breakLinks(brk, at) {
  const [lat, lon] = at, gm = 'https://www.google.com/maps/', ll = `${+lat.toFixed(6)},${+lon.toFixed(6)}`;
  const maps = brk.name !== BREAK_KINDS[brk.kind] ? `${gm}search/${encodeURIComponent(brk.name)}/@${ll},17z` : `${gm}search/?api=1&query=${ll}`;
  const link = (href, label) => h('a', { href, target: '_blank', rel: 'noopener', onclick: e => e.stopPropagation() }, label);
  const skip = h('a.skip-break', { href: '#', onclick: e => { e.preventDefault(); e.stopPropagation(); skipBreak(brk, at); } }, 'Skip this place');
  return h('span.break-links', {}, link(maps, 'Google Maps'), ' · ', link(`${gm}@?api=1&map_action=pano&viewpoint=${ll}`, 'Street View'), ' · ', skip);
}

// The Food and Sights chips' choices: what of the break spots they put on the map (kinds: none for the first).
const FOOD_CHOICES = { none: { label: 'No food', kinds: [] }, food: { label: 'Local food', kinds: ['food'] },
  all: { label: 'Local food and bars', kinds: ['food', 'bar'] } };
const SIGHT_CHOICES = { none: { label: 'No sights', kinds: [] }, all: { label: 'All sights', kinds: WALK_KINDS },
  park: { label: 'Parks', kinds: ['park'] }, view: { label: 'Lookouts', kinds: ['view'] },
  falls: { label: 'Waterfalls', kinds: ['falls'] }, history: { label: 'Historic sites', kinds: ['history'] } };
const shownKinds = s => [...(FOOD_CHOICES[s.mapFood] || FOOD_CHOICES.none).kinds, ...(SIGHT_CHOICES[s.mapSights] || SIGHT_CHOICES.none).kinds];
// A menu item's dots: the colors its kinds are on the map.
const kindDots = kinds => kinds.map(k => `<i class="kind-dot" style="background:${BREAK_COLORS[k]}"></i>`).join('');

// Break spots on the map (the Food and Sights chips), but the skipped ones. The file loads the first time they're
// turned on; the map's copy is redone only when what's skipped changed (60,000 spots: not on every setting).
let breaksShown = null;
function showBreakSpots() {
  const kinds = shownKinds(settings);
  mapView.showBreaks(kinds);
  if (!kinds.length) return;
  void loadBreaks().then(() => {  // loadBreaks never fails: without the file there are none
    const skipped = (settings.skipBreaks || []).join('|');
    if (breaksShown === skipped) return;
    breaksShown = skipped;
    const skip = new Set(settings.skipBreaks || []);
    mapView.setBreaks((store.breaks || []).map((b, k) => ({ ...b, k })).filter(b => !skip.has(spotKey(b.at))));
  });
}

// A break spot tapped on the map: its card, as a searched place's, with Google Maps and Skip.
function openBreakSpot(b) {
  const word = BREAK_KINDS[b.kind];
  place = { label: b.name || word, sub: [b.name && b.name !== word ? word : '', b.detail].filter(Boolean).join(' · ') || word,
    at: b.at, brk: { kind: b.kind, name: b.name || word, detail: b.detail || '' } };
  mapView.setPin(b.at);
  go('place', place);
}

// Where a break spot is, to about 10 m: the same spot from tiles/breaks.js and from a saved ride (kept to 1e-5°).
const spotKey = ([lat, lon]) => `${lat.toFixed(4)},${lon.toFixed(4)}`;

// Closed, or not the rider's kind of place: never picked again (kept in settings, so on every device signed in). If
// it's closed, an OpenStreetMap note there gets the map fixed for everyone (no account needed).
function skipBreak(brk, at) {
  if (!check(Array.isArray(at) && at.length === 2, 'skipBreak: a spot')) return;
  setSetting({ skipBreaks: [...new Set([...(settings.skipBreaks || []), spotKey(at)])] });  // and off the map
  if (view === 'place') go('home');
  const note = `https://www.openstreetmap.org/note/new#map=19/${at[0].toFixed(5)}/${at[1].toFixed(5)}`;
  toast(`${brk.name} won't be picked again. Generate again for another place.`,
    { label: 'Closed? Tell OpenStreetMap', run: () => window.open(note, '_blank', 'noopener') });
}

function tripView() {
  if (!trip.items.length) {
    return [
      backBar('Your ride'),
      h('p.muted', {}, 'Nothing planned yet. Generate a loop, or tap roads on the map and Add to ride.'),
      h('div.btn-row', {},
        h('button.btn.primary', { onclick: () => go('plan') }, iconEl(icon.route), 'Plan a ride'),
        h('button.btn', { onclick: () => startPicking('start') }, iconEl(icon.pin), 'Pick a start')),
      yourRides(5),
    ];
  }
  // Stops first: nothing above them changes height as the route is worked out again, so after
  // removing one, the next ✕ is under the same finger.
  return [
    // Share at the top: the ride page has grown, and it's what you do once a ride looks right.
    backBar('Your ride', P.tripName(trip).replace(/^Ride: /, ''), h('button.btn.head-btn', { onclick: shareTrip }, iconEl(icon.share), 'Share')),
    h('div.section-head', {}, h('h3', {}, `Stops (${trip.items.length})`),
      trip.loop && T.startOf(trip) && trip.items.length > 2
        ? h('button.btn.small.reverse', { title: 'The same loop the other way round', onclick: reverseRide }, iconEl(icon.swap), 'Reverse') : '',
      h('button.btn.small', { onclick: clearRide }, iconEl(icon.plus), 'New ride')),
    stopList(),
    h('div.btn-row', {},
      h('button.btn', { onclick: () => startPicking('road') }, iconEl(icon.route), 'Add road'),
      h('button.btn', { onclick: () => startPicking('stop') }, iconEl(icon.plus), 'Add stop'),
      h('button.btn', { onclick: () => startFromMe({ keep: true }) }, iconEl(icon.locate), 'Start from me')),
    saveRow(),
    h('div.section', {}, routeSummary()),
    weatherSection(),
    // A ride with an end gets ways there (extra time on top of the fastest way); otherwise loops.
    h('div.section', {}, ...(() => {
      const there = !!T.endOf(trip), shape = there ? 'oneway' : 'loop';
      const run = () => {
        if (!gen.running) {
          if (settings.genShape !== shape) setSetting({ genShape: shape });
          go('plan');
        }
        void generate();
      };
      const roads = { all: 'roads nearby, sweeping highways included', back: 'back roads nearby', highway: 'highway sweeps nearby' }[settings.roadType] || 'roads nearby';
      return there ? [
        extraTime('Find a more fun way there'),
        h('button.btn.primary.wide', { onclick: run }, iconEl(icon.route), gen.running ? 'Stop' : ownStops().length ? 'Find fun ways there through these stops' : 'Find fun ways there'),
        h('p.muted.small', {}, `Keeps your own stops and spends the extra time on the best ${roads}. The road type on the map decides which.`),
      ] : [
        rideTime('Generate a loop'),
        h('button.btn.primary.wide', { onclick: run }, iconEl(icon.route), gen.running ? 'Stop' : ownStops().length ? 'Generate loops through these stops' : 'Generate loops from this start'),
        h('p.muted.small', {}, `Keeps your own stops and fills the time with the best ${roads}. The road type on the map decides which.`),
      ];
    })()),
    // A loop rides back to the start after the last stop; one way finishes at the last stop.
    h('div.field', {}, h('label', {}, 'Ride ends'),
      h('div.seg.ride-ends', {}, (/** @type {[boolean, string][]} */ ([[true, 'Back at the start'], [false, 'At the last stop']])).map(([loop, l]) =>
        h(`button${trip.loop === loop ? '.on' : ''}`, { onclick: () => { if (trip.loop !== loop) { trip.loop = loop; tripChanged(); } } }, l)))),
    h('div.field', {}, h('label', {}, 'Between roads'),
      h('div.seg', {}, [['1', 'Fastest'], ['0.5', 'Balanced'], ['0', 'Back roads']].map(([v, l]) =>
        h(`button${trip.pref === v ? '.on' : ''}`, { onclick: () => { trip.pref = v; tripChanged(); } }, l)))),
    fuelSection(),
    exportSection(),
  ];
}

// No "are you sure": an Undo in the toast instead.
// A saved ride stays as it was in your rides: clearing starts a new one.
function clearRide() {
  const name = A.selectedRide();
  replaceRide({ ...trip, items: [] }, { msg: name ? keptAsItWas(name) : 'New ride', show: false });
}

// What a ride is made of, kept per route and filters (filters can change after routing, and render runs often).
let mixMemo = null;
function mixFor(r) {
  const key = JSON.stringify(settings);
  if (!mixMemo || mixMemo.route !== r || mixMemo.key !== key || mixMemo.n !== store.roads.length) {
    // As the generator reads them: Speed limits mode still plans rides.
    const f = { ...filters(), mode: settings.mode === 'curvy' ? 'curvy' : 'ride' };
    mixMemo = { route: r, key, n: store.roads.length, mix: P.rideMix(r.path, store.roads, road => visible(road, f)) };
  }
  return mixMemo.mix;
}

// The filters as the chips say them, for "fits your filters".
function filterWords() {
  const s = settings, out = [];
  if (s.roadType !== 'all') out.push(ROAD_TYPES[s.roadType]);
  if (s.roadType !== 'highway') {
    if (s.classes.length < CURVE_CLASSES.length) out.push(s.classes.slice().sort().map(c => CURVE_CLASSES[c].label).join(', '));
    if (s.mode !== 'curvy') out.push(`${s.minSpeed}+ mph`);
    if (s.minHills) out.push(`${HILLS[s.minHills].label}+`);
  }
  if (s.hideUnpaved) out.push(SURFACE_CHOICES[surfaceOf(s)].chip);
  return out.join(' · ');
}

// Why a road on the ride doesn't fit the filters, in the chips' words.
function missesBy(r) {
  const s = settings, out = [];
  if (r.roller) return 'roller coaster';
  if (s.roadType === 'highway') return 'not a highway sweep';
  if (r.cls >= 0 && !s.classes.includes(r.cls)) out.push(CURVE_CLASSES[r.cls].label.toLowerCase());
  if (s.minHills && r.hillLevel < s.minHills) out.push(r.hillLevel >= 0 ? HILLS[r.hillLevel].label.toLowerCase() : 'hills not measured');
  if (s.mode !== 'curvy' && r.speed < s.minSpeed) out.push(`${r.speed} mph`);
  if (s.hideUnpaved && r.surface === 1) out.push('gravel or dirt');
  if (s.hideUnsure && r.surface === 2) out.push('surface not recorded');
  return out.join(', ') || 'not shown';
}

// A touchscreen picks a pin up with a press and hold (see MapView.setStops).
const PIN_HINT = matchMedia('(pointer: coarse)').matches ? 'hold its pin to move it' : 'drag its pin to move';

const kindColor = k => k === -1 ? HIGHWAYS.color : k === -2 ? ROLLER.color : CURVE_CLASSES[k].color;
const kindLabel = k => k === -1 ? 'Highway sweep' : k === -2 ? 'Roller coaster' : CURVE_CLASSES[k].label;

// Lighting up parts of the ride from its summary: hovering a tag, a bar segment or a road shows its parts of the
// route on the map; a tap (or click) keeps them lit until tapped again, which is how it works on a phone.
let focusPin = null;  // { id, pick, route }
const pinned = () => focusPin && focusPin.route === route ? focusPin : null;
function showFocus(pick) { mapView.setFocus(pick && route ? mixFor(route).pieces.filter(pick).map(p => p.pts) : null); }
function clearFocus() { focusPin = null; mapView.setFocus(null); }
// A summary element that lights up its parts: tag is the h() tag, picks the pieces.
function lightUp(tag, id, pick, ...children) {
  const on = pinned() && pinned().id === id;
  return h(`${tag}.lights${on ? '.lit' : ''}`, {
    onmouseenter: () => showFocus(pick),
    onmouseleave: () => showFocus(pinned() && pinned().pick),
    onclick: e => { e.stopPropagation(); focusPin = on ? null : { id, pick, route }; showFocus(focusPin && pick); renderSoon(); },
  }, ...children);
}

// The focus tags, a bar of the whole ride by kind of road, and the roads on it that fit the filters.
// The roads you tagged that this ride uses, and how much of each.
let tagMemo = null;
function tagsOnRide(r) {
  const list = allTags();
  if (!tagMemo || tagMemo.route !== r || tagMemo.list !== list) {
    const hits = list.filter(t => t.tags.length).map(t => {
      const roads = t.pieces.map(x => ({ geom: x.g, bounds: boundsOf(x.g) }));
      return { t, m: P.metersOn(r.path, roads, () => true) };
    }).filter(x => x.m >= 200);
    tagMemo = { route: r, list, hits };
  }
  if (!tagMemo.hits.length) return '';
  const bad = tagMemo.hits.some(x => x.t.tags.includes('avoid') || x.t.tags.includes('rough'));
  return h(`p.small.tags-on-ride${bad ? '.warn' : ''}`, {}, h('b', {}, 'Your tags on this ride: '),
    tagMemo.hits.map(({ t, m }) => `${t.key} (${tagWords(t)}, ${miles(m)} mi)`).join(' · '));
}

function rideMixView(mix) {
  const focus = P.rideFocus(mix), total = mix.meters || 1;
  const parts = [...mix.byClass.map((m, k) => [k, m]), [-1, mix.highway], [-2, mix.roller]].filter(([, m]) => m > 0);
  const fit = mix.roads.filter(g => g.fitM >= 160), outside = mix.roads.filter(g => g.m - g.fitM >= 400 && g.cls >= 0);
  const words = filterWords();
  return h('div.ride-mix', {},
    focus.length ? h('div.focus', {}, focus.map(f => {
      const el = lightUp('span.tag.sm', `tag:${f.label}`, f.pick, f.label);
      el.style.setProperty('--c', f.color);
      return el;
    })) : '',
    h('div.mixbar', { title: 'The whole ride by kind of road; the dark part connects them' },
      parts.map(([k, m]) => {
        const el = lightUp('span', `kind:${k}`, P.kindIs(k));
        el.style.cssText = `width:${100 * m / total}%;background:${kindColor(k)}`;
        el.title = `${kindLabel(k)}: ${miles(m)} mi`;
        return el;
      })),
    fit.length ? h('div', {},
      h('p.small', {}, h('b', {}, `${miles(mix.fits)} mi`), ` fits your filters${words ? ` (${words})` : ''}:`),
      fit.map(g => {
        const el = lightUp('div.fit-row', `road:${g.key}`, p => p.key === g.key,
          h('span.dot'), h('span', {}, g.key),
          h('span.muted.push', {}, [kindLabel(g.cls), g.hill != null && g.cls !== -1 ? HILLS[hillLevel(g.hill)].label : '', `${miles(g.fitM)} mi`].filter(Boolean).join(' · ')));
        el.style.setProperty('--c', kindColor(g.cls));
        return el;
      })) :
      h('p.muted.small', {}, `None of it fits your filters${words ? ` (${words})` : ''}.`),
    outside.length ? h('p.muted.small', {}, 'Outside your filters: ',
      outside.slice().sort((a, b) => (b.m - b.fitM) - (a.m - a.fitM)).slice(0, 5)
        .flatMap((g, i) => [i ? ', ' : '', lightUp('span', `road:${g.key}`, p => p.key === g.key, `${g.key} (${missesBy(g.road)})`)]),
      outside.length > 5 ? `, and ${outside.length - 5} more.` : '.') : '');
}

function routeSummary() {
  if (info && info.loading) return h('p.muted', {}, 'Finding a route…');
  if (info && info.error) return h('p.error', {}, info.error);
  if (!route) return h('p.muted', {}, 'Add a start and at least one more stop to get a route.');
  const p = info && info.profile;
  return h('div', {},
    h('div.stats', {},
      stat(`${miles(route.meters)} mi`, 'total'),
      stat(fmtDuration(route.seconds), 'riding'),
      stat(info && info.curvy != null ? `${miles(info.curvy)} mi` : '…', 'on curvy roads'),
      stat(info && info.blind != null ? (info.blind ? `⚠ ${info.blind}` : 'None') : '…', 'blind crests')),
    info && info.highway >= 200 ? h('p.muted.small', {}, `Plus ${miles(info.highway)} mi of highway sweeps and fast ramps.`) : '',
    info ? rideMixView(mixFor(route)) : '',
    tagsOnRide(route),
    info && info.lights && info.lights.length ? h('p.muted.small', {}, lightsNote(info.lights)) : '',
    route.fallback ? h('p.muted.small', {}, 'The back-roads router is busy, so this is the plain fastest route.') : '',
    doubleBack(),
    p ? h('div', {},
      h('div.chart-head', {}, h('span', {}, h('b', {}, `${Math.round(p.climbFt).toLocaleString()} ft`), ' of climbing'),
        h('span', {}, `${Math.round(p.lo).toLocaleString()}–${Math.round(p.hi).toLocaleString()} ft`)),
      elevationChart(p, s => mapView.setDot(s && s.p))) : '',
    h('button.btn.wide', { onclick: flyRide }, iconEl(icon.play), 'Fly through the ride in 3D'));
}

// The road under someone at p heading that way, for a fly-through or Ride mode: its route numbers, name and speed limit.
function roadAt(p, heading) {
  const x = roadAlong(store.roads, p, heading);
  // The estimate is a rule of thumb for ordinary roads (30 in town): none on highways or ramps.
  const guess = /^(motorway|trunk)|_link$/.test(x && x.hw) ? null : x && x.estMph;
  return x && { ref: (x.ref || '').replace(/;/g, ' / '), name: x.name, curvy: x.cls >= 0, limit: limitOf(x) ?? guess, posted: limitOf(x) != null };
}

// Turn by turn on this ride, in the app (ride.js): it follows the ride's line, so a skipped stop needs no removing.
function startRide() {
  if (!route || ride || fly) return;
  closeMenu();
  speedTap++;
  showTag(null);
  if (!navigator.geolocation) return toast('This browser can’t give your location, so it can’t guide you.', { label: 'Google Maps', run: openGoogle });
  const r = route;
  countUse('ride');
  loadTilesAlong(r.path, { speed: true });  // speed limits for every road on it, and roads to tag
  ride = new Ride(mapView, {
    route: r, loop: trip.loop, roadAt, tagRoad: tagHere, crests: P.blindCrestsOn(r.path, store.roads),
    spots: P.spotsOn(r.path, spots()), markSpot: p => addSpot(p),
    // Gas on the way (90+ only, if that's on), and your range: the bar counts it down and says when to stop.
    // The bike this ride is on: what's in its tank to start, and the miles ridden added to its trip meter as you go.
    gas: { range: tankRange(), used: tankUsed(), onTank: used => { const b = myBike(); if (complete(b)) setBike(b.id, { tankMiles: Math.round(used * 10) / 10 }); },
      stops: P.planFuel(r.path, store.fuel, tankRange(), minOctane()).ok.map(a => ({ m: a.mile * 1609.34, name: a.item.name, city: a.item.city, p: [a.item.lat, a.item.lon] })) },
    voice: load(VOICE_KEY) !== false, onVoice: on => save(VOICE_KEY, on),
    // The way back onto the ride: from where you are, the way you're going, onto it going its way. If the router
    // can't match that (it falls back to the plain one, which has no turns to call), without the way at the end.
    reroute: async (p, heading, to) => {
      const r = await fetchRoute([{ p, via: false, heading }, { p: to.p, via: false, heading: to.heading }], +trip.pref);
      return r && r.fallback ? (await fetchRoute([{ p, via: false, heading }, { p: to.p, via: false }], +trip.pref)) || r : r;
    },
    // Spots marked on the way: the list, to label them.
    onClose: () => {
      const marked = ride.marked.length;
      ride = null;
      mapView.updateInsets();
      mapView.fit(boundsOf(r.path));
      if (marked) go('spots');
      else renderSoon();
    },
  });
}

// Watch the ride from just behind the rider, at a multiple of its riding time.
function flyRide() {
  if (!route || fly) return;
  closeMenu();
  speedTap++;
  showTag(null);
  const r = route;
  mapView.setBasemap('satellite');  // the dark map is bleak from the seat
  loadTilesAlong(r.path, { speed: true });  // speed limits for every road on it, not just the curvy ones
  loadWeather();
  // The forecast at the weather point nearest m, for the hour you'd pass: leaving time + s.
  const weatherAt = (m, s) => {
    const w = weather && weather.route === r && weather.hourly ? weather : null;
    if (!w) return null;
    const i = w.points.reduce((best, x, k) => Math.abs(x.m - m) < Math.abs(w.points[best].m - m) ? k : best, 0);
    return W.atPassing([{ ...w.points[i], s }], [w.hourly[i]], leaveTime())[0];
  };
  fly = new Fly(mapView, { route: r, profile: info && info.profile, crests: P.blindCrestsOn(r.path, store.roads), roadAt, weatherAt,
    onClose: () => { fly = null; mapView.setBasemap(settings.basemap); mapView.updateInsets(); mapView.fit(boundsOf(r.path)); } });
}

function lightsNote(lights) {
  const lefts = lights.filter(l => l.turn === 'left').length;
  return `🚦 ${lights.length} stoplight${lights.length > 1 ? 's' : ''}${lefts ? `, ${lefts} of them turning left` : ''}.`;
}

function doubleBack() {
  const back = info && info.back, turns = info && info.turns ? info.turns.length : 0;
  const turnNote = turns ? h('p.warn.small', {}, `↺ Turns around ${turns === 1 ? 'once' : `${turns} times`} off the curvy roads: off the highway and back on the other way, or round a block.`) : '';
  if (!back || back.meters < 400) return turnNote;
  const canFlip = trip.items.some(it => it.type === 'road' && !it.oneway);
  return [h('div.back-note', {},
    h('div.grow', {}, h('b', {}, `↩ ${miles(back.meters)} mi doubled back`),
      h('div.muted.small', {}, fixing || 'Roads ridden twice are dashed orange on the map.')),
    canFlip ? h('button.btn.small', { onclick: fixDoubleBack, disabled: !!fixing }, fixing ? 'Working…' : 'Try fixing') : ''), turnNote];
}

// ---------- weather ----------

const QUARTER = 15 * 60000;
const leaveTime = () => leaveAt && leaveAt > Date.now() - QUARTER ? leaveAt : Math.ceil(Date.now() / QUARTER) * QUARTER;
const localInput = ms => { const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
function clock(ms) {
  const d = new Date(ms), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? t : `${d.toLocaleDateString([], { weekday: 'short' })} ${t}`;
}

// Fetched once per route (again after an hour, or a minute after failing); changing the leave
// time just reads other hours.
function loadWeather() {
  const fresh = w => w.loading || Date.now() - w.at < (w.error ? 60000 : 3600000);
  if (!route || (weather && weather.route === route && fresh(weather))) return;
  const r = route, points = W.weatherPoints(r);
  weather = { route: r, points, loading: true, at: Date.now() };
  W.fetchForecast(points)
    .then(hourly => { if (weather.route === r) weather = { ...weather, hourly, loading: false }; })
    .catch(e => { console.warn(e); if (weather.route === r) weather = { ...weather, loading: false, error: true, at: Date.now() }; })
    .finally(renderSoon);
}

function weatherSection() {
  if (!route) return '';
  setTimeout(loadWeather, 0);
  const leave = leaveTime(), w = weather && weather.route === route ? weather : null;
  const rows = w && w.hourly ? W.atPassing(w.points, w.hourly, leave) : null;
  const judged = rows && W.rideWeather(rows);
  const where = r => `mile ${Math.round(r.m / 1609.34)}, ${clock(r.when)}`;
  const dot = r => ({ onmouseenter: () => mapView.setDot(r.p), onmouseleave: () => mapView.setDot(null), onclick: () => mapView.setDot(r.p) });
  return h('div.section', {},
    h('h3', {}, iconEl(icon.cloud), 'Weather'),
    h('div.btn-row', {},
      h('label.inline', {}, 'Leaving ',
        h('input.leave', { type: 'datetime-local', value: localInput(leave), min: localInput(Date.now()), max: localInput(Date.now() + 6.5 * 86400000),
          onchange: e => { const t = new Date(e.target.value).getTime(); leaveAt = Number.isFinite(t) ? t : null; renderSoon(); } })),
      leaveAt ? h('button.btn.small', { onclick: () => { leaveAt = null; renderSoon(); } }, 'Now') : ''),
    !w || w.loading ? h('p.muted.small', {}, 'Getting the forecast…')
      : w.error ? h('p.muted.small', {}, 'Couldn’t get the forecast right now.')
      : !judged.summary ? h('p.muted.small', {}, 'That’s past the end of the forecast (about a week out).')
      : h('div', {},
          judged.warnings.length
            ? judged.warnings.map(x => h('p.warn.small.wx-warn', dot(x.at), `⚠ ${x.text}${x.sunset ? ` (sunset ${clock(x.sunset * 1000)})` : ''} around ${where(x.at)}`))
            : h('p.small.wx-ok', {}, `Looks good: ${judged.summary}.`),
          judged.warnings.length ? h('p.muted.small', {}, judged.summary[0].toUpperCase() + judged.summary.slice(1) + '.') : '',
          h('div.wx', {},
            h('div.wx-row.wx-head', {}, ['When', 'Mile', '', 'Temp', 'Rain', 'Gusts'].map(t => h('span', {}, t))),
            rows.map(r => r.none
              ? h('div.wx-row', dot(r), h('span', {}, clock(r.when)), h('span', {}, Math.round(r.m / 1609.34)), h('span.muted.wx-none', {}, 'past the forecast'))
              : h('div.wx-row', dot(r),
                  h('span', {}, clock(r.when)), h('span', {}, Math.round(r.m / 1609.34)),
                  h('span', { title: W.sky(r.code)[1] }, r.sun && r.sun.light === 'dark' && r.code <= 2 ? '🌙' : W.sky(r.code)[2]),
                  h('b', {}, `${Math.round(r.temp)}°`),
                  h(`span${r.rain >= WEATHER.rainPct ? '.warn' : ''}`, {}, r.rain == null ? '–' : `${r.rain}%`),
                  h(`span${r.gust >= WEATHER.gustMph ? '.warn' : ''}`, {}, `${Math.round(r.gust)} mph`)))),
          judged.partial ? h('p.muted.small', {}, 'The end of the ride is past the forecast.') : ''),
    h('p.fineprint', {}, 'Forecast from Open-Meteo for when you’ll pass each point (riding time, not counting stops). Tap a row to see where.'));
}

function stopList() {
  const list = h('ol.stops', {}, trip.items.map((it, i) => {
    const on = it.type === 'point' && i > 0 ? desiredRoadAt(it.pts[0]) : null;
    return h('li', {},
    h('span.grip', { html: icon.grip, title: 'Drag to reorder' }),
    h('span.num', {}, i + 1),
    h('div.grow', { onclick: () => mapView.fit(boundsOf(it.pts), 13) },
      h('div', {}, it.label),
      h('div.muted.small', {}, it.brk ? [`Your break${it.brk.kind === 'bar' ? ' (a bar)' : ''} · `, breakLinks(it.brk, it.pts[0])]
        : it.type !== 'road' ? `${on ? `Stop on ${on.key}` : 'Stop'} · ${PIN_HINT}`
        : `${it.oneway ? 'One way' : `${cap(T.ends(it).entry)} end → ${T.ends(it).exit} end`} · ${miles(it.curvy || 0)} mi of curves`)),
    it.type === 'road' && !it.oneway ? h('button.icon-btn', { title: 'Switch ends: ride it the other way', html: icon.swap,
      onclick: () => flipRoad(it) }) : '',
    on ? h('button.icon-btn', { title: `Ride ${on.key} end to end`, html: icon.route, onclick: () => stopToRoad(i, on) }) : '',
    h('button.icon-btn', { title: 'Remove', html: icon.x, onclick: () => { T.removeStop(trip, i); tripChanged(); } }));
  }));
  sortable(list, (from, to) => { T.moveStop(trip, from, to); tripChanged(); });
  return list;
}

// Drag rows by their grip to reorder (works with touch too). The move and the drop are watched
// on the whole window: moving the row in the list drops the grip's pointer capture, so the grip
// alone loses the drag after the first step.
function sortable(list, onMove) {
  list.addEventListener('pointerdown', e => {
    const grip = e.target.closest('.grip');
    if (!grip || e.button > 0) return;
    e.preventDefault();
    const item = grip.closest('li'), from = [...list.children].indexOf(item), body = $('#sheetBody');
    let y = e.clientY;
    dragging = true;
    item.classList.add('lifting');
    const place = () => {
      const before = [...list.children].find(o => o !== item && y < o.getBoundingClientRect().top + o.offsetHeight / 2) || null;
      if (before !== item.nextElementSibling) list.insertBefore(item, before);
    };
    // Held near the sheet's top or bottom edge, the list scrolls.
    const scroller = setInterval(() => {
      const box = body.getBoundingClientRect(), dy = y < box.top + 40 ? -8 : y > box.bottom - 40 ? 8 : 0;
      if (dy) { body.scrollTop += dy; place(); }
    }, 16);
    const move = ev => { if (ev.pointerId === e.pointerId) { y = ev.clientY; place(); } };
    const drop = ev => {
      if (ev.pointerId !== e.pointerId) return;
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', drop);
      removeEventListener('pointercancel', drop);
      clearInterval(scroller);
      item.classList.remove('lifting');
      dragging = false;
      const to = [...list.children].indexOf(item);
      if (to !== from) onMove(from, to);
      else renderSoon();
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', drop);
    addEventListener('pointercancel', drop);
  });
}

// Your bikes (see bikes.js): typed in on the account page; a ride uses your default one unless it picks another.
const bikes = () => settings.bikes || [];
const myBike = () => bikeFor(settings, trip);
const tankRange = () => rangeOf(myBike()) || trip.range;
const tankUsed = () => complete(myBike()) ? Math.max(0, +myBike().tankMiles || 0) : 0;
const tankLeft = () => Math.max(0, tankRange() - tankUsed());
const fuelChanged = () => { if (route) refreshInfo(false); renderSoon(); };
// The least octane a station has to sell for this ride: its bike's (a number), or 90 with "90+ only" and no bike.
const minOctane = () => myBike() ? octaneOf(myBike()) : trip.need90 ? 90 : 0;
const octWords = n => n > 87 ? `${n}+ ` : '';
function setBike(id, patch) {
  setSetting({ bikes: bikes().map(b => b.id === id ? { ...b, ...patch } : b) });
  fuelChanged();
}
const bikeName = b => b.name || 'Your bike';

// A number box (text, so typing in it isn't redrawn away): a number ≥ 0 is kept, anything else puts the old one back.
const doneOnEnter = e => { if (e.key === 'Enter') e.target.blur(); };
const numBox = (value, set, attrs = {}) => h('input.num', { type: 'text', inputmode: 'decimal', enterkeyhint: 'done', value: value ?? '', maxlength: 6, ...attrs,
  onkeydown: doneOnEnter,
  onchange: e => { const v = parseFloat(e.target.value); if (Number.isFinite(v) && v >= 0) set(v); else renderSoon(); } });

// The account page's Your bikes: each one's name, tank and mpg (its range), and which is the default. The trip meter is
// read off the bike when you're about to ride, so it's typed on the ride's page, not here.
function bikesSection() {
  const list = bikes(), def = bikeFor(settings, null);
  return h('div.section.bikes', {}, h('h3', {}, iconEl(icon.fuel), 'Your bikes'),
    list.length ? '' : h('p.muted.small', {}, 'Add your bike, and the ride page and Ride mode know how far a tank goes, what’s left in it, and when to get gas.'),
    list.map(b => h('div.bike-item', {},
      h('div.bike-row', {},
        h('input.bike-name', { type: 'text', placeholder: 'Its name, like “GSX-R”', value: b.name || '', maxlength: 40, 'aria-label': 'Bike name',
          enterkeyhint: 'done', onkeydown: doneOnEnter,
          onchange: e => setBike(b.id, { name: e.target.value.trim() }) }),
        b === def ? h('span.tag.sm.default', {}, 'Default')
          : h('button.btn.small', { onclick: () => { setSetting({ defaultBike: b.id }); fuelChanged(); } }, 'Make default'),
        h('button.icon-btn', { title: 'Remove', html: icon.trash, onclick: () => {
          const was = { bikes: list, defaultBike: settings.defaultBike };
          setSetting({ bikes: list.filter(x => x !== b), ...(b === def ? { defaultBike: (list.find(x => x !== b) || {}).id || null } : {}) });
          fuelChanged();
          toast(`${bikeName(b)} removed.`, { label: 'Undo', run: () => { setSetting(was); fuelChanged(); } });
        } })),
      h('div.bike-nums', {},
        h('label.inline', {}, 'Tank ', numBox(b.gal, v => setBike(b.id, { gal: v }), { 'aria-label': 'Tank, gallons', placeholder: '4.5' }), ' gal'),
        h('label.inline', {}, 'Gets ', numBox(b.mpg, v => setBike(b.id, { mpg: v }), { 'aria-label': 'Miles per gallon', placeholder: '40' }), ' mpg'),
        h('label.inline', {}, 'Octane ', h('select.bike-fuel', { 'aria-label': 'Least octane it takes', onchange: e => setBike(b.id, { octane: +e.target.value }) },
          OCTANES.map(n => h('option', { value: n, selected: octaneOf(b) === n }, `${n}`))))),
      h('p.muted.small', {}, complete(b) ? `About ${rangeOf(b)} mi on a full tank.` : 'Fill in the tank (gallons, from the manual) and the mpg it gets for its range.'))),
    h('button.btn.wide.add-bike', { onclick: () => {
      const b = { id: newBikeId(), name: '', gal: null, mpg: null, tankMiles: 0 };
      setSetting({ bikes: [...list, b], ...(list.length ? {} : { defaultBike: b.id }) });
      setTimeout(() => { const el = /** @type {HTMLElement | undefined} */ ([...document.querySelectorAll('.bike-name')].pop()); if (el) el.focus(); }, 50);
    } }, iconEl(icon.plus), list.length ? 'Add another bike' : 'Add your bike'),
    h('p.fineprint', {}, `Kept with your settings${A.signedIn() ? ', on all your devices' : ''}. A ride uses your default bike (its page can pick another), and that's where the trip meter goes, before you set off.`));
}

// The ride page's bike: which of yours (the default unless picked here), its trip meter (typed in sitting on the bike,
// just before Ride), and what that leaves in the tank.
function bikeLine() {
  const list = bikes(), b = myBike();
  if (!list.length) {
    return h('p.muted.small', {}, `Planned with a ${trip.range} mi range. `, h('button.link', { onclick: () => go('account') }, 'Add your bike'),
      ' (its tank and mpg) to plan from what’s in your tank.');
  }
  return h('div.bike-now', {},
    list.length > 1 ? h('div.field', {}, h('label', { for: 'bike-pick' }, 'Bike'),
      h('select', { id: 'bike-pick', onchange: e => { trip.bikeId = e.target.value; saveTrip(); fuelChanged(); } },
        list.map(x => h('option', { value: x.id, selected: x === b }, `${bikeName(x)}${x.id === bikeFor(settings, null).id ? ' (default)' : ''}`)))) : '',
    complete(b) ? h('div.bike-nums.trip-meter', {},
      h('label.inline', {}, 'Trip meter ', numBox(Math.round(+b.tankMiles || 0), v => setBike(b.id, { tankMiles: v }),
        { id: 'trip-meter', 'aria-label': 'Trip meter: miles since filling up' }), ' mi'),
      h('button.btn.small', { onclick: () => { setBike(b.id, { tankMiles: 0 }); toast('Full tank.'); } }, 'Just filled up')) : '',
    h('p.small.bike-left', {}, complete(b) ? `${bikeName(b)}: ≈ ${Math.round(tankLeft())} of ${tankRange()} mi left in the tank. `
      : `${bikeName(b)}: add its tank and mpg. `, h('button.link', { onclick: () => go('account') }, 'Edit bike')));
}

function fuelSection() {
  const f = info && info.fuel;
  return h('div.section', {},
    h('h3', {}, iconEl(icon.fuel), 'Fuel'),
    bikeLine(),
    h('div.btn-row', {},
      myBike() ? (minOctane() > 87 ? h('p.small.premium-only', {}, `Stations with ${minOctane()}+ only: ${bikeName(myBike())} takes ${minOctane()}.`) : '')
        : h('label.switch', {}, h('input', { type: 'checkbox', checked: trip.need90,
          onchange: e => { trip.need90 = e.target.checked; saveTrip(); fuelChanged(); } }), h('span', {}, '90+ only'))),
    !f ? h('p.muted.small', {}, 'Gas stops appear once there’s a route.') : h('div', {},
      h('p.muted.small', {}, `${f.ok.length} ${octWords(minOctane())}stations on the route · longest stretch without one: ${Math.round(f.longest)} mi`),
      f.gaps.map(([a, b]) => h('p.warn.small', {}, `⚠ No ${octWords(minOctane())}gas from mile ${Math.round(a)} to ${Math.round(b)}, more than ${complete(myBike()) && a < 1 ? 'what’s in the tank' : 'your range'}.`)),
      f.picks.length ? f.picks.map(a => h('div.fuel-stop', {},
        h('span.dot', { style: `background:${FUEL_STATUS[a.item.status].color}` }),
        h('div.grow', { onclick: () => mapView.flyTo([a.item.lat, a.item.lon], 14) },
          h('div', {}, `Mile ${Math.round(a.mile)} · ${a.item.name}`),
          h('div.muted.small', {}, [a.item.city, a.item.oct != null ? `up to ${a.item.oct} listed` : FUEL_STATUS[a.item.status].label].filter(Boolean).join(' · '))),
        h('button.icon-btn', { title: 'Add as a stop', html: icon.plus, onclick: () => addStation(a.item) })))
        : h('p.muted.small', {}, complete(myBike()) ? `No fuel stop needed: ≈ ${Math.round(tankLeft())} mi in the tank.` : `No fuel stop needed with a ${tankRange()} mi range.`)),
    h('p.fineprint', {}, 'The first stop is planned from what’s in the tank now. In Ride mode the bar counts it down (tap it when you fill up), says when to get gas, and adds the miles to the bike’s trip meter.'));
}

function exportSection() {
  if (!route) return '';
  const links = P.googleLinks(P.googlePoints(route, trip));
  return h('div.section', {},
    h('h3', {}, iconEl(icon.go), 'Ride it'),
    h('button.cta', { onclick: startRide }, iconEl(icon.go), 'Ride it here, turn by turn'),
    h('p.muted.small', {}, 'Follows the ride itself, not its stops: skip a part and it picks you up where you rejoin; leave it and it finds a way back on ahead. Keep the screen on and Ride Finder in front (phone mounted and charging).'),
    voiceField(),
    h('button.btn.wide', { onclick: openGoogle }, iconEl(icon.globe), links.length > 1 ? `Open in Google Maps (${links.length} parts)` : 'Open in Google Maps'),
    showGoogleParts && links.length > 1 ? h('div.parts', {}, links.map((l, i) =>
      h('a.btn', { href: l, target: '_blank', rel: 'noopener' }, `Part ${i + 1} of ${links.length}`))) : '',
    h('div.btn-row', {},
      h('button.btn', { onclick: downloadGpx }, iconEl(icon.download), 'GPX file'),
      h('button.btn', { onclick: shareTrip }, iconEl(icon.share), 'Share')),
    h('p.fineprint', {}, 'Google Maps gets extra stops just past key turns so it sticks to this route (skip one and it sends you back for it). GPX keeps the exact route for riding apps (OsmAnd is free).'));
}

// Ride mode's voice and how fast it talks, with a sample on each change (and Test). Recorded voices first: on iPhone
// they play over your music, where the phone's own voices stop it.
function voiceField() {
  const pick = voicePick(), phone = phoneVoices(), natural = !pick.phone && recorded().find(v => v.id === pick.id && v.speaker);
  if (natural) void loadNames([SAMPLE.name], pick);  // so Test says the road too (it never fails: no name, no clip)
  if (!pick.phone) void preload(pick);  // so Test plays at the volume picked (it catches its own failures)
  const set = patch => { const p = { ...voicePick(), ...patch }; setVoicePick(p); speak(SAMPLE, p); renderSoon(); };
  const choose = value => set(value.startsWith('rec:') ? { id: value.slice(4), phone: false } : { phone: true, uri: value.slice(6) });
  const now = pick.phone ? `phone:${pick.uri || ''}` : `rec:${pick.id}`;
  const opt = (value, label) => h('option', { value, selected: value === now }, label);
  return h('div.field.voice-field', {}, h('label', {}, 'Voice'),
    h('div.voice-row', {},
      h('select', { onchange: e => choose(e.target.value), 'aria-label': 'Voice' },
        recorded().length ? h('optgroup', { label: 'Keep your music playing' }, recorded().map(v => opt(`rec:${v.id}`, v.label))) : '',
        h('optgroup', { label: 'Your phone’s voices: say road names, stop music on iPhone' },
          opt('phone:', 'Phone’s default'),
          phone.map(v => opt(`phone:${v.voiceURI}`, v.lang === 'en-US' ? v.name : `${v.name} (${v.lang.slice(3) || v.lang})`)))),
      h('button.btn.small', { onclick: () => speak(SAMPLE) }, iconEl(icon.sound), 'Test')),
    h('div.seg', {}, RATES.map(([v, l]) => h(`button${String(pick.rate || '1') === v ? '.on' : ''}`, { onclick: () => set({ rate: v }) }, l))),
    voiceLevels(pick, set),
    h('p.fineprint', {}, pick.phone
      ? ['Your phone’s voices say road names, but on iPhone they stop your music. ',
        iPhone() ? 'More voices: Settings → Accessibility → Spoken Content → Voices → English (Enhanced or Premium ones sound best).' : '']
      : natural ? 'Plays over your music, at its volume: Loud and Loudest make the voice itself louder, to carry over it. Road names load when the ride starts, so start it with signal; the turns work without it.'
        : 'Recorded voices play over your music, at its volume (Loud and Loudest make the voice itself louder), and work without signal. They don’t say road names: the banner shows them.'));
}

// How loud, for a recorded voice (the phone's own can't be turned up). Loud by default.
/** @param {import('./voice.js').VoicePick} pick @param {(patch: object) => void} set */
function voiceLevels(pick, set) {
  if (pick.phone) return '';
  return h('div.seg.voice-level', { 'aria-label': 'Voice volume' },
    LEVELS.map(([v, l]) => h(`button${String(boostOf(pick)) === v ? '.on' : ''}`, { onclick: () => set({ boost: v }) }, l)));
}

function openGoogle() {
  const links = P.googleLinks(P.googlePoints(route, trip));
  if (links.length === 1) return window.open(links[0], '_blank', 'noopener');
  showGoogleParts = true;
  go('trip');
}

function downloadGpx() {
  const a = h('a', { href: URL.createObjectURL(new Blob([P.gpx(trip, route)], { type: 'application/gpx+xml' })),
    download: P.tripName(trip).replace(/[^\w ,-]+/g, '').trim().replace(/\s+/g, '-') + '.gpx' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// A short link (#s=) from the account service when it answers within a few seconds, else the long link with the
// whole ride in it (#r=). Waiting on the service can use up the tap that lets a page open the share sheet; then a
// toast offers the sheet again with a fresh tap.
let sharing = false;
async function shareTrip() {
  if (sharing) return;
  sharing = true;
  const packed = T.encodeTrip(trip), base = location.href.split('#')[0], title = P.tripName(trip);
  const code = await A.shortLink(packed, title.replace(/^Ride: /, ''));
  sharing = false;
  const url = code ? `${base}#s=${code}` : `${base}#r=${packed}`;
  const send = async () => {
    try {
      if (navigator.share) await navigator.share({ title, url });
      else { await navigator.clipboard.writeText(url); toast('Link copied. Anyone with it can open this ride.'); }
    } catch (e) {
      if (e.name === 'NotAllowedError') toast('Your link is ready', { label: navigator.share ? 'Share' : 'Copy', run: send });
      else if (e.name !== 'AbortError') prompt('Copy this link:', url);
    }
  };
  void send();  // it handles its own failures
}

// ---------- top bar: search & chips ----------

function renderChips() {
  /** @type {(label: any, opts?: { on?: boolean, menuItems?: any[], onclick?: (e: Event) => void, title?: string }) => HTMLElement} */
  const chip = (label, { on, menuItems, onclick, title } = {}) => h(`button.chip${on ? '.on' : ''}`, {
    title, onclick: menuItems ? e => menu(menuItems, e.currentTarget) : onclick,
  }, label, menuItems ? iconEl(icon.chevron, 'chev') : '');
  const s = settings, chips = [
    chip(MODES[s.mode], { menuItems: Object.entries(MODES).map(([k, l]) => ({ label: l, on: s.mode === k, run: () => setSetting({ mode: k }) })) }),
  ];
  if (s.mode !== 'speed') {
    chips.push(chip(ROAD_TYPES[s.roadType], { on: s.roadType !== 'all', menuItems: [{ heading: 'Road type' },
      ...Object.entries(ROAD_TYPES).map(([k, l]) => ({ label: l, on: s.roadType === k, run: () =>
        setSetting({ roadType: k, ...(k === 'highway' && !s.rampTiers.length ? { rampTiers: RAMP_TIERS.map((_, i) => i) } : {}) }) }))] }));
  }
  if (s.mode === 'ride' && s.roadType !== 'highway') {
    chips.push(chip(`${s.minSpeed}+ mph`, { menuItems: [{ heading: 'Speed limit at least' },
      ...[35, 40, 45, 50, 55].map(v => ({ label: `${v} mph`, on: s.minSpeed === v, run: () => setSetting({ minSpeed: v }) }))] }));
  }
  if ((s.mode === 'ride' || s.mode === 'curvy') && s.roadType !== 'highway') {
    chips.push(chip(s.minHills ? `${HILLS[s.minHills].label}+` : 'Any hills', { on: s.minHills > 0, menuItems: [{ heading: 'Hills' },
      ...['Any', 'Rolling or more', 'Hilly or more', 'Very hilly'].map((l, v) => ({
        label: v ? `${l} (${HILLS[v].ft}+ ft/mi)` : l, on: s.minHills === v, run: () => setSetting({ minHills: v }) }))] }));
  }
  chips.push(
    chip(SURFACE_CHOICES[surfaceOf(s)].chip, { on: s.hideUnpaved, menuItems: [{ heading: 'Road surface' },
      ...SURFACE_CHOICES.map((v, i) => ({ label: v.label, on: surfaceOf(s) === i, run: () => setSetting(v.set) }))] }),
    chip('⚠ Blind crests', { on: s.showBlind, title: 'Tight turns at the top of a rise', onclick: () => setSetting({ showBlind: !s.showBlind }) }),
    chip('Gas', { on: s.showFuel, title: 'Gas stations (green = 90+ octane)', onclick: () => setSetting({ showFuel: !s.showFuel }) }),
    chip(s.mapFood === 'all' ? 'Food & bars' : 'Food', { on: s.mapFood !== 'none', title: 'Local places to eat (no chains) on the map',
      menuItems: [{ heading: 'Food on the map' }, ...Object.entries(FOOD_CHOICES).map(([k, c]) => ({ label: c.label, icon: kindDots(c.kinds),
        on: s.mapFood === k, run: () => setSetting({ mapFood: k }) }))] }),
    chip(['none', 'all'].includes(s.mapSights) ? 'Sights' : SIGHT_CHOICES[s.mapSights].label, { on: s.mapSights !== 'none',
      title: 'Places to stop and walk around on the map', menuItems: [{ heading: 'Sights on the map' },
        ...Object.entries(SIGHT_CHOICES).map(([k, c]) => ({ label: c.label, icon: kindDots(c.kinds),
          on: s.mapSights === k, run: () => setSetting({ mapSights: k }) }))] }));
  $('#chips').replaceChildren(...chips);
}

const q = $('#q'), results = $('#results');
let searchSeq = 0, photonTimer = null, shown = [];

function runSearch(focused = document.activeElement === q) {
  const text = q.value.trim(), seq = ++searchSeq;
  clearTimeout(photonTimer);
  $('#qClear').hidden = !text;
  // Your places match from the first letter ("h" finds Home).
  const mine = myPlaces().filter(p => normWords(text).every(w => normWords(p.name).some(x => x.startsWith(w))))
    .map(p => ({ kind: 'mine', label: p.name, sub: 'Your place', at: p.at }));
  if (!text) {
    if (mine.length && focused) showResults(mine, false);
    else results.hidden = true;
    return;
  }
  const local = [...mine, ...localResults(text, store.search, mapView.center())];
  showResults(local, text.length >= 3);
  if (text.length < 3) return;
  photonTimer = setTimeout(async () => {
    try {
      const remote = await photonResults(text, mapView.center(), store.index ? coverageBox() : '');
      if (seq === searchSeq) showResults([...local, ...remote].slice(0, 12), false);
    } catch (e) {
      if (seq === searchSeq && !local.length) showResults([], false);
    }
  }, 350);
}

function showResults(list, waiting) {
  shown = list;
  results.hidden = false;
  results.replaceChildren(...(list.length ? list.map((r, i) => h(`div.result${i === 0 ? '.active' : ''}`, { onclick: () => pickResult(r) },
    iconEl(r.kind === 'road' ? icon.route : r.kind === 'mine' ? placeIcon(r.label) : icon.pin),
    h('div.grow', {}, h('div', {}, r.label), h('div.muted.small', {}, r.sub)),
    r.at ? h('button.btn.small', { onclick: e => { e.stopPropagation(); closeSearch(); setStartAt(r.at, `Start: ${r.label}`); mapView.flyTo(r.at, 11); go('plan'); } }, 'Start') : ''))
    : [h('div.result.muted', {}, waiting ? 'Searching…' : 'No matches.')]));
}

// Also drops online results still on their way, so they don't reopen the list.
function closeSearch() {
  searchSeq++;
  clearTimeout(photonTimer);
  results.hidden = true;
  q.blur();
}

async function pickResult(r) {
  closeSearch();
  q.value = r.label;
  $('#qClear').hidden = false;
  if (r.at) {
    place = { label: r.label, sub: r.sub, at: r.at };
    mapView.setPin(r.at);
    mapView.flyTo(r.at, r.kind === 'town' ? 12 : 14);
    go('place', place);
    return;
  }
  place = null;
  mapView.setPin(null);
  mapView.fit(r.bounds);
  loadTiles(pad(r.bounds, 0.05));
  await tilesSettled();
  const pieces = store.roads.filter(x => x.key === r.key && x.cls >= 0 && intersects(pad(r.bounds, 0.02), x.bounds));
  if (!pieces.length) return;
  const g = summarize(clusterRoads(pieces).sort((a, b) => b.roads.length - a.roads.length)[0], r.key);
  const piece = g.roads.reduce((a, b) => b.length > a.length ? b : a);
  select(g, piece, piece.geom[Math.floor(piece.geom.length / 2)]);
}

q.addEventListener('input', () => runSearch());
q.addEventListener('focus', () => runSearch(true));  // empty, it lists your places
// ...until you leave the box (after a moment, so tapping one of them still works).
q.addEventListener('blur', () => setTimeout(() => { if (!q.value.trim() && document.activeElement !== q) results.hidden = true; }, 250));
q.addEventListener('keydown', e => {
  if (e.key === 'Escape') { q.value = ''; runSearch(); q.blur(); }
  if (e.key === 'Enter' && shown.length) void pickResult(shown[0]);
});
$('#qClear').addEventListener('click', () => {
  q.value = '';
  runSearch();
  place = null;
  mapView.setPin(null);
  if (view === 'place') go('home');
  q.focus();
});
$('#sheetBody').addEventListener('focusout', e => { if (e.target.matches('input[type=text]')) setTimeout(renderSoon); });
document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement !== q) { e.preventDefault(); q.focus(); }
  if (e.key === 'Escape') closeMenu();
});
document.addEventListener('pointerdown', e => { if (!(/** @type {Element} */ (e.target)).closest('#topbar')) results.hidden = true; });

// ---------- map buttons ----------

$('#locateBtn').addEventListener('click', async () => {
  try { mapView.flyTo(await locate(), 11); } catch (e) { locationError(e); }
});
$('#tiltBtn').addEventListener('click', () => {
  tilted = !tilted;
  mapView.set3D(tilted);
  document.body.classList.toggle('tilted', tilted);
  $('#tiltBtn').classList.toggle('on', tilted);
  if (tilted) toast('3D terrain on. Drag with two fingers (or right-click drag) to tilt and turn.');
});
$('#layersBtn').addEventListener('click', e => menu([
  { heading: 'Map' },
  { label: 'Dark', on: settings.basemap === 'dark', run: () => setSetting({ basemap: 'dark' }) },
  { label: 'Satellite', on: settings.basemap === 'satellite', run: () => setSetting({ basemap: 'satellite' }) },
  { heading: 'Show' },
  { label: 'Terrain shading', on: settings.hillshade, run: () => setSetting({ hillshade: !settings.hillshade }) },
], e.currentTarget));
$('#q').placeholder = matchMedia('(hover: hover)').matches ? 'Search roads, towns, places   ( / )' : 'Search roads, towns, places';

start().catch(e => console.error('The app didn’t start', e));
