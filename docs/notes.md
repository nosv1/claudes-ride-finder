# Notes

Session handoffs, newest first. What the app does: README.md and FEATURES.md; ideas: BACKLOG.md; manual checks: QA.md.

## Next session (written 2026-12-05 17:26, hub session from work)

**Started from:** he drove Old US 40 by Grain Valley (the bends by Grain Valley MX, share link `#s=U1usmpvVuY-liFNu`,
an A-to-B from 39.018, -94.170 to home) and asked why it isn't a curvy road.

**Why it wasn't on the map:** no corners (its tightest bends are 124–167 m radius, curve score about 100 of the 250
needed) and, as a sweeper, 700 m of sweep on a 1,681 m piece (42%), under the app's rule of 800 m or 400 m covering
50%. Stitching wouldn't have helped: the stretch is basically one OSM piece (way 209792430).

**Shipped (live, version 2026.12.05.2, b75a651):** the sweeper rule's share is 40% (`isSweeper`, js/roads.js). Measured
on the built tiles first: +2,301 sweeper pieces (+11%), Old 40 among them. Also measured and turned down: 600 m / 40%
(+8,937, mostly long straight highways: AR 16 is 6.6 km with 9% bend) and 700 m / 40% (+5,164). Logic test added with
Old 40's numbers; lint, types, logic and browser tests passed. Not checked: the live map on his phone.

**Parked, in BACKLOG.md (top three entries):**
- **Wrong-way turn calls** (he reported: "turn left" at a junction where the route goes right). Ruled out: the router's
  maneuver types pass through untouched, the recorded clips' words match their names, and `turnAngle` (nav.js, turns
  at a stop) has the right sign. Next: one real case from him (ride, junction, voice or screen, near a stop or not).
  Suspect: a call placed at the wrong junction, e.g. at a stop's point when the junction is just past it.
- **Bends per mile (his idea):** "it bends twice, not one long bend; frequency of bends outweighs long bend
  tremendously." The sweep score counts metres of curve, so one long bend and an S look alike. He hasn't defined "a
  bend" yet; ask him (does an S count twice, how close is close).
- **Named-road stitching**, on branch `claude/stitch-named-roads` (pushed, not merged; build_tiles.py `name_key`,
  `road_groups`, `Roads.finish_named`, 5 tests). A full build lit up ~10,000 single town corners: curvy pieces on the map
  +37% but curvy miles only +6% (median new piece 314 m: South Main Street 51 m, Liberty Lane). He was "confused" by
  the follow-up (split runs at straights over a quarter mile vs drop it) and paused it. His design point stands: a
  route should only need to ride enough of a road for the score, not the whole street (unless the route wants it).
  Related gap: Generate rides a stop from its two farthest curvy pieces, so a road curvy at both ends and straight in
  the middle gets ridden end to end.

**Gotchas from this session:**
- `npm run check` fails on Windows: `tools/check_baseline.py` can't start `npx` (needs `npx.cmd`). CI on Linux is fine.
  Workaround: `python tools/check_baseline.py tsc -- npx.cmd tsc -p tsconfig.json --pretty false`, then `npm run py`.
  Fix belongs in the hub's `standard/check_baseline.py` first, then copied here.
- `node tools/bump_version.mjs` changes `js/config.js` (APP_VERSION) as well as version.json: stage both.
- A full tile build takes about 36 minutes on the PC (10 states, terrain cached). It rewrites `tiles/` from scratch.
- Two commits from 12-05 (f4708d6 and the branch commit) have a byte-order mark at the start of the subject; pushed,
  left as is.
