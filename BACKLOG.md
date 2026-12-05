# Backlog

Ideas that came up, roughly in order of how much they'd help.

- **Turn called the wrong way (reported 2026-12-05):** at some junctions the call says left when the route goes right.
  Checked, not the cause: the router's left/right types are passed through as is (`routing.js`), the recorded clips'
  words match their names (`voice/phrases.json`), and the turn worked out at a stop (`turnAngle` in `nav.js`) uses
  compass bearings with right positive. Next: one real case (the ride, the junction, voice or screen, at a stop or
  between). Suspects left: a call made at a stop's point when the junction is just past it, or the call landing at the
  junction before or after the real turn.
- **Bends, not bend length (his idea, 2026-12-05):** Old US 40 by Grain Valley is fun because it bends twice in a mile
  (an S), not because of one long curve: "frequency of bends outweighs long bend tremendously." The sweep score counts
  metres of curve, so one long bend and two short ones look alike. Idea: count bends (and left-then-right changes) per
  mile. Measured 12-05: the sweeper rule at 800 m, or 400 m covering 40% (now 50%), would add 2,301 pieces (+11%),
  Old 40 among them; 600 m / 40% would add 8,937, mostly long straight highways (AR 16: 9% bend).
- **Named-road stitching (2026-12-05, paused, uncommitted code on branch `claude/stitch-named-roads`):** judging
  same-name pieces as one road lit up ~10,000 single town corners (+37% curvy pieces, +6% curvy miles). Options were
  splitting at straights over a quarter mile, or dropping it; his call, paused ("confused").

- **Esri basemap: keyless or keyed?** (the one open part of Ready to share; the About page, link preview, busy
  message and Install button are done). Checked 2026-11-04: the `server.arcgisonline.com` tiles load without a key,
  but no published Esri terms clearly allow keyless use in a public app. Esri forum answers say the keyless basemaps
  need an ArcGIS subscription or license; nothing official says otherwise. The keyed route is ArcGIS Location Platform's
  free tier: 2,000,000 basemap tiles a month free, then $0.15 per 1,000 (Esri's numbers; they say these change, so
  check location.arcgis.com/pricing). It needs an account and an API key in `js/mapview.js` (a key in a public site
  is normal for Esri; restrict it to the site's address). A key-free alternative is OpenFreeMap's vector styles
  (already used for the fonts), but they look different and have no satellite. Fine to leave as is while it's a
  handful of friends.
- **Accounts, what's left** (accounts shipped 2026-11-04: see FEATURES.md, Accounts). Sign in with Apple needs the
  $99/yr developer account, so it waits for the iPhone app. Saved rides edited on two devices at once: the last save
  wins (fine for one rider; a merge would be needed for sharing a ride to plan together). The Google consent screen
  has no logo on purpose: adding one means Google reviews the app first. A ride edited on one device while another
  has it open: the other's list updates when it comes back to the app, but the stops on its screen only change when
  the ride is opened again. Not yet confirmed by the rider (2026-11-06): a real Google sign-in on the live site, and
  adding the phone with the device link (the tests use made-up sign-ins against a local copy of the API).
- **Settings sync loses places** (found 2026-11-20, not fixed; the rider said some saved places were missing from Plan
  a ride, not yet confirmed which or from which device). Settings sync as one blob and the newer copy wins
  (`syncFrom`/`pushData` in `js/account.js`; places merge by name only on the first sync). A device open since before
  a place was saved elsewhere, changing any setting, replaces the account's copy without that place; road tags and
  skipped break spots too. Fix: merge places, tags and skips across devices, with removals remembered (tombstones) so
  a deleted place doesn't come back.
- **A proper app, still on PC**: one codebase for all three. Android: wrap the web app for the Play Store
  (Trusted Web Activity via Bubblewrap; $25 once). iPhone: Capacitor wrapper ($99/yr developer account,
  built on a Mac or a cloud build). PC keeps using the website or the installed web app. Worth it mainly for
  Ride mode: a native app can keep GPS and voice going with the screen off, which a browser can't. Less pressing
  since 2026-11-11: on a real ride the rider's iPhone kept the screen on the whole way (even in Low Power Mode) with
  little battery used, so screen-on Ride mode is fine for now.
- **Bottlenecks to fix before going national** (measured 2026-11-01): the site's map files are 68 MB for
  3 states (about 70% is the speed-limit layer), so the whole US would be near GitHub Pages' 1 GB limit (10 states,
  2026-11-20: 158 MB, 100 MB of it speed limits; the build took 38 min on the PC, most of it elevation downloads),
  and every rebuild adds to git history. Slim the speed-limit layer, then move tiles off git (e.g.
  Cloudflare R2).
- **Routing at scale, $0** (2026-11-20: Stadia Maps' free plan now backs up the public server; see FEATURES.md,
  Routing). Requests per Generate cut by about a quarter 2026-11-20 (532 → 412 over seven test Generates; FEATURES.md,
  Fewer requests). Checked and not worth doing: stopping an option that turns into the same loop as another (after
  the first fit every option works from the same roads, so its routes are already asked for: no requests saved).
  Still open there: a round of fixes where nothing helps costs 3–4 routes (seen 4 times in a 1.5 h run). Also open: a rider's own free Stadia key, pasted in Settings, for anyone who rides a lot; and asking Stadia whether a donate button
  keeps the free plan's "non-commercial" (no ads, no paid tier: should be fine, but ask). Ruled out by the rider:
  paying, and hosting on his PC. Routing in the browser would need no server, but older phones and iPhone memory
  limits make it risky.
- **Usage page, what's left** (shipped 2026-11-20, private behind a key): Stadia's credit total isn't on it (their account API is by
  request only; the dashboard has it). Counting unique riders would need an id per device: left out on purpose.
- **Rerouting while riding is only "Leave it"** (asks for a way back onto the ride). A full navigation app would
  reroute on its own; not decided whether that's the goal.
- **Speed limits next** (Your limit and Edit in OpenStreetMap went in 2026-11-06, for NE Strother Rd, SW Scherer Rd and
  Raytown Rd near Lee's Summit, all missing from Best rides at 45+):
  - (Done 2026-11-06: the better town guess, an edge-of-town 45 when few streets meet a road; FEATURES.md.)
  - **Raytown Rd as a sweeper**: each piece has 300–500 m of sweep (~1.9 km over the whole road) but is under the
    sweeper bar alone. Score sweep across a named stretch, not per piece (`isSweeper` in `js/roads.js`; sum in
    `summarize` or in the build).
  - **Hidden-road hint**: in Best rides, show roads hidden only by a guessed limit faintly, so they can be tapped and
    given Your limit without switching to All curvy roads.
  - OSM fixes by the rider reach the app after Geofabrik's next daily extract and a rebuild (fresh `.osm.pbf` in
    `raw/`, `python build_tiles.py`, bump, commit `tiles/`). A posted `maxspeed` replaces the guess.
- **Natural voice: road names are live** (2026-11-20: the Worker with `/speak` is deployed and the `clips` table is
  there; a test phrase came back 200). Still to hear on a real ride: names spoken in Helena or Apollo. More voices: add them to `make_voice.py` and
  `python tools/make_voice.py <id>` (~730 characters of the day's free allowance each; Thalia was next).
- **Ride mode next** (Ride mode is in, 2026-11-04; gas in the bar and "get gas at the next station" went in 2026-11-11,
  with the mini-map and spots): maybe noticing a stop at a station and asking "Filled up?", the ridden track
  saved (for Roads you've ridden; see Recording rides below), Valhalla avoiding roads tagged Don't ride between stops
  (`exclude_polygons` or `avoid_locations`), and screen-off guidance, which needs a native app (see the Play Store /
  iPhone entry).
- **"+15 min, more fun" offered mid-ride** (asked 2026-11-11): in Ride mode, on the way to a destination: "Add 15
  minutes by taking MO 7?" **Spoken, not a pop-up**: one tap accepts, doing nothing means no (no fiddling while
  riding). **Worked out when the ride is planned, not live**: each live check is more requests to the public
  Valhalla server (see Our own router), so the alternatives come with the plan and the offer plays as the rider
  nears the turn where the fun route splits off. Re-planning from where the rider is, after leaving the route, is
  the harder version. (+15 min on a one-way ride, with the Fastest way to compare, went in
  2026-11-11: see FEATURES.md, One way. The mid-ride offer can reuse its time window and Fastest.)
- **Recording rides, safely** (asked 2026-11-11): his first thought was safety. A GPS trail with times shows speed on
  every stretch, so a spirited ride on a phone, a synced account or a backup is evidence. Proposed: **save which
  roads were ridden and the date, not the trail**: no points, no times, no speeds. That's all Roads you've ridden
  needs. On the device by default; syncing opt-in. (It doesn't touch what the phone and carrier keep; the app just
  shouldn't keep a better record.) **Decided 2026-11-11: never record speeds** (nor anything they can be worked out
  from: no times per point). Still open, the rider's call: kept only in this browser (leaning that way, "shallow
  storage") or in the account too. A browser stops GPS with the
  screen off, so until the native app it records only while Ride mode keeps the screen on. (Which it does: the
  screen stayed on for a whole ride on 2026-11-11, Low Power Mode too, so recording in Ride mode works in the browser.)
- (Done 2026-11-11: spots, a tag on one point; Mark spot in Ride mode, one tap, labelled after the ride; see FEATURES.md.
  The rider's Cardo mic isn't good enough for voice commands, so no "say bump".)
- **Road tags with others**: tags are on the device now. With accounts (below), sync them across your devices, and
  maybe let riders share them ("12 riders say rough") so a bad road warns everyone.
- **Weather layer: ride or not, at a glance**. Not a weather app: only what decides a ride (wet roads, storms,
  wind, cold), shown on the map before there's a ride to plan. The ride weather already comes from Open-Meteo for
  points along a route; the layer (in the layers menu, off by default) would show the same over the whole map.
  - **Forecast at your leave time**: Open-Meteo takes many points in one request (the ride weather already does),
    so a coarse grid over the view (about every 25 km) gives rain chance, storms and gusts for any hour of the next
    7 days. Shade rain chance, mark storms, and let the Leaving time pick the hour. Open-Meteo counts each point as a
    request (free up to about 10,000 a day, non-commercial), so fetch only when the map moves well away, and reuse
    grid cells already loaded.
  - **Radar for right now**: live radar tiles with the last hour or two looping, for "is it raining out there and
    which way is it moving". RainViewer has free radar tiles (it cut back its free use in 2025; check what's left
    and the credit it wants). Only now, not later, so it goes with the forecast, not instead of it.
  - **One line on top** that answers the question: "Dry until 4 pm, gusts 30 after 2", for the area in view at the
    leave time.
  - With a ride, color its line by the rain chance when you'd pass (that data is already there).
- **Fly-through extras**: a chase camera that banks into corners; a "skip the boring parts" toggle that
  speeds through highways and town; curve callouts ("Tight curves next 2.1 mi", hairpins); gas stops as you
  pass them ("Casey's, 90+ likely, next gas 38 mi"); recording it as a video to share.
- **Interchange tours and roundabouts**: fast ramps and highway sweeps now show with the Highways road type.
  Roundabouts drawn as one closed way are now left off the curvy map; ones split into pieces still show as
  short Twisty arcs. Keep `junction=roundabout` in `build_tiles.py` to catch them all (and to map them).
  Next: roundabouts (`junction=roundabout`, like the double roundabouts on 87th St), and a
  generator for short interchange loops, e.g. west on I-470, US-71 north, I-435 north, the
  87th St roundabouts, and back through the Grandview Triangle.
- **Mixed rides: back roads plus interchanges**: a good loop can link curvy back roads with fun
  interchanges, as long as the highway parts sweep and aren't jammed.
  - **Highway sweeps**: done (Highways road type and All roads, 65+ mph, bonus for 3+ lanes). Two-lane trunk highways at
    65 (US 83 in western Kansas) aren't curvy candidates at all yet; scoring them as ordinary roads would add
    their sweepers to Best rides.
  - **Generator**: done for highway sweeps (candidates unless Back roads; sweep and fast-ramp miles count in a
    ride's score). Next: fast ramps as stops too, and routing between roads through the best interchanges
    instead of only the fastest or flattest way.
  - **Low traffic**: suggest when to go, since a fun interchange in rush hour isn't. Simplest is a rule of
    thumb (weekend mornings, weekdays outside 6–9 am and 3–7 pm). Better is typical traffic by hour, if a free
    source turns up (state DOT counts, e.g. KDOT and MoDOT, give daily volume per segment, not by hour). Put
    it on the leave-time picker: "I-435 is usually quiet now".
    TomTom's free tier looks like enough for one rider (checked 2026-11-03, from third-party price lists; TomTom
    reportedly changed pricing in July 2026, so confirm): ~50,000 map tiles a day covers a live traffic-flow
    overlay, and ~2,500 other requests a day covers expected traffic, by routing the highway parts with the
    leave time and comparing against the empty-road time. Google (~$10 per 1,000 after 5,000 a month) and HERE
    cost more; Mapbox traffic is quote-only. KC Scout has the I-435 sensors but no public feed found.
- **Generator avoids city traffic**: today loops through town only rank lower. Penalize
  connecting routes through built-up areas directly.
- **Roller coasters, next**: blind crests on straight roads (a hilltop you can't see over, no turn needed).
- **More states**: Missouri and all eight neighbors are in, plus Texas (2026-11-20). The five added that day (Iowa,
  Illinois, Kentucky, Tennessee, Nebraska) use the general guess for roads with no posted limit (55, 45 on minor roads):
  check each state's own defaults in `estimate_mph`, as Texas and Oklahoma have. Geofabrik moved each state into its
  own folder (`.../us/<state>/<state>-latest.osm.pbf`). More: download every state's `.osm.pbf` into `raw/` and rebuild.
- **Cameras layer: plate readers, speed and red-light cameras**: a map layer (off by default, like Gas) and a
  count on each ride, the way stoplights are counted. Plate readers (Flock Safety and others) are mapped in OSM as
  `man_made=surveillance` with `surveillance:type=ALPR` (plus `manufacturer`, `direction`), mostly by the DeFlock
  project; speed cameras as `highway=speed_camera`; red-light cameras as `enforcement` relations or
  `highway=traffic_signals` + `enforcement=traffic_signals`. All nodes, so `tools/add_signals.py`'s nodes-only pass can
  collect them too, into their own file. Show which way a camera faces when mapped. Coverage is whatever volunteers
  have mapped, so say so ("mapped cameras", not "all cameras").
- **Roads you've ridden**: import GPX from a ride (or record one in Ride mode) and mark those roads, so
  the map shows what's new to you and the generator can prefer it.
- **Adventures (make it a game)**: a reason to go ride, as "go see this, by these roads".
  - **The rider's take (2026-11-20), first version in this order:** "I want to ride somewhere, make a loop out of it. I
    don't know where. It's easier if I have a reason to go, and then stop too": loops have no natural break, and two
    hours straight is a lot. (1) **Break spots** layer: food that isn't a chain (no OSM `brand` / `brand:wikidata`:
    "a chain is no fun"; somewhere never been), and places to walk around (parks; lookouts, waterfalls, historic spots
    too unless he says parks only). **Not gas stations.** Nodes and park areas from the state files, a separate tool
    like `tools/add_signals.py`, no full rebuild. (2) **Generate with a break**: a break spot around halfway is the
    loop's required stop (the Must include path), out on curvy roads and back on others; the card names the break and
    when ("Break at Hermann, mile 48, 1 h 05 in"); places already visited rank lower. (3) **"I rode it"** on a ride:
    marks its roads ridden (by road, with the date; never the trail or speeds, per Recording rides) and its break spot
    visited. Then the map that fills in. **Decided 2026-11-20:** ridden roads stay on the device; syncing to the account
    is opt-in ("for progression's sake you need to know where you've been"). Leaning no date at all (a list of roads
    without dates says much less). Open, his to think through: proof of having been somewhere. Proof needs the record
    he doesn't want (GPS, time, this phone), and "I rode it" from another device proves nothing. Only matters if
    progress is shared or compared; for himself, the honor system is enough. **His approach (2026-11-20):** a ride done
    with Ride it is GPS verified (the phone is tracking anyway); "I rode it" without it counts too, with an asterisk
    when compared. Worry: a verified ride with a time is evidence if you "don't behave as you should". Proposed with it:
    keep the verdict, not the evidence: Ride mode checks on the phone that you reached the spot or rode most of the
    roads, and keeps only "verified" (no trail, times or speeds); shared, at most "verified, week of Nov 16", opt-in per
    item. A web app's "verified" is "probably" (a phone's location and the browser's storage can be faked): fine for
    friends and badges, not prizes; strong proof needs the native app.
    **Approved by the rider (2026-11-20)**, with "I'm overthinking it: there's no motivation to fake something if there's
    no proper reward" (badges and collectibles only). Build it with step (3), "I rode it".
  - **Destinations**: add places worth riding to from OSM in `build_tiles.py`, kept like `fuel.js`:
    viewpoints, waterfalls, peaks, historic sites, river crossings and ferries, old bridges, small-town diners
    and BBQ. Prefer ones off the beaten path, with good curvy roads nearby.
  - **Quests**: the generator picks a destination for the time you have, rides out on curvy roads and back on
    different ones. The card reads like a mission ("Reach Elephant Rocks by the curvy part of MO-21,
    3 h, 2 blind crests") and the fly-through plays as the briefing.
  - **Collections**: sets to finish, like every Flyover in KC, the Twisted Sisters, all lettered routes in
    a county, every Ozark river crossing, or the I-435 loop at dawn. Badges for the firsts (first 100 curvy miles,
    first very hilly road, first state line crossed).
  - **Map that fills in**: roads you've ridden glow and the rest stay dim, so new roads stand out
    (needs Roads you've ridden).
  - **Ride of the week**: one quest near you each week, the same for everyone in the area, so friends can
    ride the same one.
  - **Proof**: a quest counts as done when a GPX import (or Ride mode track) covers most of its roads.
    Kept on the device, no account.
  - **No speed or time scores.** Score roads and places, never how fast you got there: leaderboards for
    pace on public roads are how people get hurt (and how the app gets blamed).
- **Saved rides**: keep rides by name on the device (not just the last one), with the share link.
- **Group rides**: a share link with the leave time and meeting spot, so everyone sees the same plan.
- **Dead-end roads in the generator**: lake roads in the Ozarks often dead-end at the water, so a
  loop rides them out and back. The generator now drops them after routing; marking dead ends in
  `build_tiles.py` would skip them up front (and save routing requests).
