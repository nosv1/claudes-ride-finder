# QA checks

Run through this before calling a change done, on a desktop browser and on a phone (or the phone-sized
window). Each check is: do this → you should see that. ✱ marks checks that come from something a rider
actually hit.

The automated tests (`node --test tests/app/*.test.mjs`, with `RF_NETWORK=1` for routing) cover a lot of this,
but not what it feels like to use. These checks are for that.

## Everything on the map can be tapped

- ✱ Every kind of thing drawn on the map does something when tapped: colored roads (card), uncolored roads and
  the route line (speed tag), stop markers (the ride), gas stations (card), the search pin (place card).
  Blind-crest signs and stoplight icons act like the road they're on. Nothing should look tappable and do nothing.
- ✱ Things of the same kind offer the same actions. A searched place gets Add to ride / Start here / End here
  like a road or gas station does.
- ✱ Feedback shows up near the finger, not at the far edge of the screen (the speed tag at the tap).
- ✱ What lights up white when a road is tapped or hovered is only road drawn in color: no glow on pieces the
  filters hide (a slow end of the same road, say).
- A tap on empty map closes the open card and nothing else.
- Long-press (phone) and right-click (desktop) open the spot menu with Start / End / Add a stop / Street View.

## Road surface

- The Paved chip opens a menu: Any surface, Hide gravel and dirt (checked by default), Hide maybe-gravel too. With
  the last, the dashed roads leave the map and the chip says Paved only; Generate builds no loop on them. Back to
  Hide gravel and dirt, the dashed roads return. The menu fits on a phone.

## Search

- ✱ Picking a result puts its name in the search box.
- ✱ A place result drops a pin and opens its card; tapping the pin again reopens the card.
- A road result ("hwy 7") zooms to the road and opens its card with Add to ride.
- The ✕ clears the box, the pin and the place card.
- Enter picks the first result; Esc closes the list.
- A town outside KS / MO / TX still comes up (online results).

## Speed limits

- ✱ Tapping MO 7, an interstate, and a side street each show a tag at the tap with a limit, at zoom 10 to 16.
- ✱ The first tap in a new area says "Checking the speed limit…" and then answers (no silent wait).
- Tapping a colored road shows its speed tag and opens its card.
- The tag goes away on its own after about 5 seconds, and when a fly-through starts.
- On NE Strother Rd (Lee's Summit, guessed 30): All curvy roads, tap it, set Your limit to 45. Back in Best rides at
  45+ it shows; the tap tag says "45 mph (yours)"; The map's puts it back. Signed in, a second device gets it too.
- Edit in OpenStreetMap opens the editor on that road (selected), on a phone and a PC; Edit OpenStreetMap here in the
  map's menu opens it at that spot.

## Generating loops

For each of 1 h, 1½ h, 3 h and 6 h, from Lee's Summit and from somewhere rural:

- ✱ No loop shown rides more than about a fifth of the way twice when there are cleaner ones. Orange dashes on
  the map show what's ridden twice; check they're on the map where the card says.
- ✱ Loops don't go out and back on the same highway to reach the curvy part.
- Loops come in near the chosen time (80–120%), and the cards say how long.
- Stop for a break, Food, 3 h: every card is "To <a place>" with "Break: … · mile N, … in" near the middle of the
  ride; the places are local (no chain names), and the pin on the map is at the place. Walk around: parks, lookouts,
  waterfalls, historic spots, never a gas station. Generate again: the old break isn't kept as a Must include.
- Both, 3 h: every card is "To <somewhere to walk> & <food>", with two break lines; on the map the two pins are a
  short walk apart (within about 1 km). Google Maps on each shows a park, lookout, waterfall or historic spot, and a
  local place to eat.
- On the phone, a card's "Google Maps" opens that place (in the Google Maps app if it's installed) without picking the
  card; "Street View" opens the street in front of it. The same links are on the break in the ride's stop list.
- Skip this place: the message says it won't be picked again, and Generate again picks somewhere else. "Closed? Tell
  OpenStreetMap" opens a new note at the place. Reload the page: the break in the stop list still has its links.
- Food: bar & grills, pubs and breweries show up only now and then, always marked "(bar)".
- Pick a loop with a break and Save to your rides: it's saved as "To <the place>", and the ride page says so too.
- Then Plan a ride: the break is offered under Must include; Include it and Generate: every loop is "To <the place>".
  Tap a Must include row: the map goes to it. Search a place, Plan a loop through here: it's in Must include.
- Plan a ride with a few saved places: each but the start is a button under Must include; tap one and it's in.
- A place's card: Save place has a gap above it, like the buttons above.
- Reverse on a loop card: "Reversing…", then the card's numbers change and the map shows it the other way round
  (arrows). On the ride page, Reverse turns the stop list around; the start stays first.
- Food, Local food: orange dots around the Ozarks from zoom 9, names up close; Local food and bars adds gray ones.
  Sights, Waterfalls: just blue dots, and the chip says Waterfalls; All sights: green, purple, blue and tan. Tap a diner: its card has
  Google Maps, Street View, Skip. Plan a loop through here: Start stays "Not set yet", the diner is in Must include,
  Generate: loops "To <the diner>". Skip one: its dot goes.
- Scroll the home list partway: Plan a ride sits just above the panel's bottom edge, with no road card showing
  below it (desktop and phone).
- No two cards are the same ride (the same miles and roads on the map), though they may list different roads.
- There's a loop to each side of the start where there are good roads, and a note says which sides have none.
- The status line keeps moving while it works; a 6 h run finishes in under about 3 minutes.
- Tapping a card loads it; "Ride this loop →" (blue) opens the ride with the stops in order.
- Each card's tags read true to the loop (Sweepers on a sweeper loop, not Roller coasters on every card).
- Old US 40 by Grain Valley (the bends by Grain Valley MX) shows as a sweeper (cyan); the 40% sweeper rule, 12-05.
- While it works the button says Stop and stops it; changing a filter chip stops it too and says why.

## One way

- Setting an end (Pick on map, End here on a place, or End a ride here) switches Plan a ride to One way.
- The ways there all finish at the end, not back at the start, and come in near the straight-way time plus the
  extra chosen.
- Adding a stop to a one-way ride puts it before the end, never after.
- +15 min finds ways there about 15 min longer than the Fastest way (listed last); each card's "+N min" pill says
  how much longer, and picking Fastest loads just the start and the end. With nothing close enough it says so.
- The ride page of a ride with an end offers "Find a more fun way there" (+15 min and up), not Generate a loop.
- After Generate / Find fun ways there, the sheet scrolls to what it found or said (on a phone too); with nothing
  worth it, a "Try +30 min" button (the next extra time) runs again.
- Every page ends with the same links (account, About, Install, Update) and the version, minus the page you're on.
- Switching back to Loop generates loops again.

## Stoplights

- ✱ The 🚦 count on a card matches the icons on the route when that loop is shown.
- ✱ Lights marked as a left turn (orange ring) really are turns: look at a few on the map. A straight run
  through a light is not a left.
- A highway passing over a cross street with a light doesn't count that light.

## The ride

- Stops can be dragged into a new order (mouse and touch), removed, and New ride can be undone.
- On a phone: hold a stop pin until it lifts, drag it, let go; it moves and the ride reroutes. While held it sits
  just above the thumb (no jump), the map doesn't pan and the start/end/stop menu doesn't open. A road stop's pin dropped on another colored road swaps to that road (Undo in the toast).
- Under the stats: focus tags, the color bar, and the roads that fit your filters. Change a filter chip and the
  list follows. Share is at the top of the page.
- Hovering a tag (Some curves, Hilly…), a bar segment or a road in that list lights up just those parts of the route
  on the map; tapping keeps them lit, tapping again turns them off. Check on the phone too.
- "Try fixing" on a ride that doubles back either helps or says why not.
- Fuel stops are planned within the tank range.
- Weather: set Leaving so the ride runs past sunset: "After dark (sunset …)" at the first point after it, and 🌙 on
  clear rows after dark. Leaving so it ends 15 min before sunset: "Near sunset, when deer are out". Midday: neither.
  The sunset time matches a weather app's for that day.
- Open in Google Maps opens it with the stops in order; GPX downloads; Share gives a link that reopens the same ride (also pasted into the address bar of the app already open),
  including a one-way ride's end.
- Reloading the page keeps the ride and the settings.
- The fly-through plays, shows the road sign, speed limit and next turn, and Esc / ✕ ends it.
- ✱ A ride that takes a highway exit: Ride mode's banner (and the fly-through's turn) shows the exit number, the road
  with its direction (North/South/East/West) and where it's toward; a natural voice says "onto …, toward …".
- ✱ Over a bridge or a highway interchange the fly-through's view stays level instead of dipping into the gap under
  it and climbing back out, and the rider dot stays on the bridge (the blue line may still dip under it).
- ✱ The blue rider dot stays in sight the whole way, over hills and crests (the camera looks down more steeply
  for a moment rather than lose it behind one).

## Ride mode (on the phone, outside: it needs real GPS)

- Ride it here (or Ride on the ride bar) asks for location once, says "Starting your ride", and the screen doesn't
  dim. Heading-up map, blue arrow on the line, the next turn in the banner with its distance.
- Each turn: a heads-up about half a mile out at 45+, the call just before it. Through a helmet headset too.
- ✱ Voice Pandora (British, the default), Helena and Apollo sound natural, with no beep; Zira and David still beep first. Spotify keeps
  playing under them. Once the Worker has `/speak` (BACKLOG.md): Test says "…turn right. Onto Missouri D.", and on a
  ride the turns name the road; with no signal at the start, the turns still play, just without names.
- Skip a stop or a road on purpose: no "make a U-turn", no going back for it. Back on the line further along it says
  "Picking up your ride from here". Ride off the route: within a few seconds "off the ride", a purple way back, and
  it never sends you back to where you left. Skip ahead aims further on.
- Drag the map mid-ride: it moves and stays; Recenter brings it back. A tap on the map doesn't stop following.
- The voice, with music playing in another app: the recorded voice plays over it and the music keeps going. Pick
  another on the ride page (Test plays a sample); a phone voice says road names but stops the music. Start a ride,
  turn off data (airplane mode with Wi-Fi off): the calls still play. ✱ With the ring switch on silent, is it heard?
- Speed against the bike's speedometer at a steady 45: the GPS usually reads 1–3 mph lower (speedos read high).
- Tag road while riding (big buttons, gloves) tags about a mile of the road you're on; it shows on the map after.
- Speed and speed limit look right; miles left goes down; End needs two taps; the arrival says miles and time.
- Switch apps and back: it picks up where you are. ✱ How the battery holds up over a 2-hour ride, on a charger.

## Your places

- ✱ Long-press near home → Save this place → Home. Search box: tap it empty, Home is listed; Start on it opens Plan a
  ride from home. Plan a ride: the Home button under Start. Signed in, it's on the other device too.

## Your road tags

- A road's page: tap Don't ride, add a note; the road gets red dots on the map and "Don't ride" in the road list.
  Reload: still there. Generate near it: no loop uses it. Untag: the dots go.
- A ride over a tagged road says so under the ride summary.

## Your spots

- Long-press the map → Mark a spot here: its page opens; pick Gravel, and a sand-colored dot named Gravel shows there.
  Tap the dot: its page. Remove, then Undo: back.
- Account page → Your bikes: Add your bike, type name, tank, mpg (Enter closes each box): "About N mi on a full tank";
  it's Default; no trip meter there. Octane → 91: a ride's Fuel says "Stations with 91+ only" instead of the 90+ box,
  and its stops sell 91 or more. Add another, Make default. A ride's Fuel: a Bike picker (default first), the
  Trip meter box right above Ride it (type it, see "≈ N of M mi left"), Just filled up, Edit bike. After a ride, that
  bike's trip meter there has gone up by the miles ridden.
- Plan a ride, Loop: Ride time goes to 10 h and 12 h; a 12 h loop comes back in ~3 min with 10–13 h loops. A long ride with a
  short range: "Get gas at …" turns yellow and is said once before the last station in reach.
- In Ride mode (phone, outside): Mark spot is one tap, says "Spot marked.", and doesn't cover the warnings. After the
  ride, Your spots opens with it to label. On the next ride past it: the banner, then "Bump ahead." through the headset.

## Roller coasters

- Off by default: no tan roads until the Roller coasters chip in the key is on.
- On, around Branson or the Lake of the Ozarks: tan roads appear, "Roller coasters in view" lists up to 3, and a
  tapped one says Roller coaster with its length and hills. Its elevation chart should actually go up and down.
- They never show in Best roads in view, and Generate doesn't build loops around them.
- Spot-check a few on Street View or the 3D view: straight, and hilly? Not a bridge or a single long grade?

## Ready to share

- Under the home list: "About, credits and riding safe" opens the About page; Back returns home.
- The version shows under the home list and on the About page. After pushing an update (with the version bumped),
  the installed app on a phone offers "Update" when it's opened or switched back to, and shows the new version after.
- ✱ Right after a push (within 10 minutes), Update loads the new version on the first tap; no Ctrl+Shift+R needed.
- ✱ The gas stations on a planned ride are big pump pins on the map (green for 90+), easy to spot while riding.
- ✱ In Ride mode the gas line is a full-width button as tall as the ones under it: easy to hit with gloves on.
- ✱ In Ride mode, tap the gas line: Gas ahead lists the next stations; tap one and it routes you there (purple, turns
  called), says you're there and opens Filled up, then takes you back onto the ride. Cancel gas stop calls it off.
- ✱ Voice volume (Loud by default): with music playing, Test on Normal, Loud and Loudest: each is louder than the last,
  and Loudest doesn't crackle.
- The About page's links open in a new tab, and every service the app uses is credited.
- Chrome or Edge on a PC, or Chrome on Android: "Install app" shows under the home list; tapping it brings up the
  browser's install prompt. Opened from the installed icon, it doesn't show.
- iPhone Safari: "Install app" shows how (Share → Add to Home Screen).
- Paste the site's link into a text or Discord: the card shows the title, the line under it and the roads image.
  (Previews are cached, so a changed image can take a while to show.)
- On the live site, block only `valhalla1.openstreetmap.de` (DevTools → Network): a ride still routes, through
  `api.stadiamaps.com`, with no OSRM note. Stadia allows only the site's address, so a local copy can't check this.
- With the routers down or busy (block `valhalla1.openstreetmap.de`, `api.stadiamaps.com` and
  `router.project-osrm.org`), a ride says why it couldn't route, and so does Generate.

## Accounts

- Home list: "Sign in to keep rides on every device" opens the account page with Google's Sign in button. Sign in
  with your Google account: the page becomes Your rides, with your email under the title.
- On a ride: Save to your rides. The name box and "In your rides. Changes save as you go." show; rename it; add a
  stop: "Saving…", then saved.
- On the phone: sign in with the same account. It says Unlock your rides. On the PC, Your rides and account → Send
  the link to another device; open that link on the phone: Your rides shows, and the ride is under Your rides on the
  home list; tapping it opens it with the same stops. A setting changed on the PC (say 50+ mph) and a road tag show
  on the phone after reopening.
- Share a ride: the link is short (`…#s=` and 16 characters) and opens the ride in a private window, signed out.
  It's listed under Rides you’ve shared; Take down makes it stop opening.
- New ride: the saved ride stays as it was in Your rides; Undo brings it back on screen.
- With a saved ride selected (home bar names it): Plan a ride → Generate → pick a loop, or Start a ride here from the
  map: "New ride. X stays in your rides as it was.", the bar says "Your ride · not saved", and X in Your rides is
  unchanged when opened again. 90+ only on a saved ride is still ticked after opening it again. One way with no end
  set, Generate: it says to set an end and the ride is still selected. Generate, then open a saved ride while it
  routes (or while it's still finding your location): the saved ride stays on screen and is unchanged. Open a ride
  by mistake with loops listed, then Undo: the loops are back. Pick on map, then open a saved ride: the pick banner
  goes. Generate with no start, deny location after opening a saved ride: no location toast, the "Opened" Undo stays.
  Save to your rides on a slow connection, then open a saved ride at once: that ride stays selected, and the saved
  one is in Your rides.
- On a saved ride, DevTools → Network → Offline, add a stop: it says it couldn't reach your account. Reload with the
  network back on: the stop is there when the ride is opened on the other device. Add a stop and sign out at once:
  the stop is in the account (check from the other device). Offline on the PC, add a stop; then change the same
  ride on the phone; bring the PC back online and reload: the phone's change stays, and the PC says the ride was
  changed on another device. Offline, add a stop, back online, rename the ride: the stop still gets there.
  Offline, add three stops (one at a time, each saying it couldn't reach your account), back online, add another:
  all four get there, and the ride stays selected.
- Delete a ride on the PC, then switch to the app on the phone (after 30 s or so): it's gone from Your rides there.
- Sign out, then sign in again: everything's still there. Delete account (tap twice): you're signed out and the
  rides are gone from the other device too after it reopens.

## Usage page

- `usage/` with no key (a private window): says it's private and shows no numbers. With a wrong `#key=`: says
  the key didn't work.
- Open the app on the live site, use it (Generate once), switch away from the tab or app. `usage/#key=<yours>`
  then shows today's opens and Generates up by that much, and routes split by
  server. On a phone the table scrolls sideways inside its box, not the page.
- About → Your data says what's counted, with no link to the private page.

## Looks and layout

- Nothing wraps awkwardly or gets cut off in the side panel (buttons, chips, card text), on desktop or phone.
- Satellite and dark map both readable; route, icons and tags visible on both.
- 3D tilt works and flat returns to north-up.
- Zoom out on the phone: the roads fade away rather than leaving loaded patches, and the states with roads are shaded
  blue (others just have a gray border). Zoom back in: the shading fades and the roads come back.
- On a desktop, hovering roads zoomed in lights each one up without lag; zoomed out past zoom 7 (roads fading), nothing lights up.

## Data

- After a data rebuild: the map loads around KC, Austin and the Ozarks, and `tiles/signals.js` exists.
- The live site (after a merge to `main`) shows the change within a minute; a hard refresh isn't needed.
