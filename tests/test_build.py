"""Tests for build_tiles.py: road scoring, speed/surface rules, fuel, elevation, search index.

Run from the repo root:  python -m unittest discover tests
"""
import glob
import json
import math
import os
import sys
import unittest
from collections import defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import build_tiles as bt  # noqa: E402

LAT0, LON0 = 38.5, -93.0
KX, KY = 111320 * math.cos(math.radians(LAT0)), 110540


def to_latlon(xy: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Local metres (x east, y north) around a fixed point -> (lat, lon)."""
    return [(LAT0 + y / KY, LON0 + x / KX) for x, y in xy]


def line(x0: float, y0: float, x1: float, y1: float, step: float = 5) -> list[tuple[float, float]]:
    n = max(1, int(math.hypot(x1 - x0, y1 - y0) / step))
    return [(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n) for i in range(n + 1)]


def arc(cx, cy, r, a0, a1, step=5):
    n = max(2, int(abs(a1 - a0) * r / step))
    return [(cx + r * math.cos(a0 + (a1 - a0) * i / n), cy + r * math.sin(a0 + (a1 - a0) * i / n)) for i in range(n + 1)]


def hairpins(r=40, count=6):
    """A road of alternating semicircles of radius r heading north."""
    pts = []
    for k in range(count):
        cy = k * 2 * r
        a0, a1 = (-math.pi / 2, math.pi / 2) if k % 2 == 0 else (3 * math.pi / 2, math.pi / 2)
        pts += arc(0, cy + r, r, a0, a1)[1 if pts else 0:]
    return pts


class FakeElevation:
    """Stands in for bt.Elevation: elevation from a function of local metres."""

    def __init__(self, fn):
        self.fn = fn

    def at(self, lat, lon):
        return self.fn((lon - LON0) * KX, (lat - LAT0) * KY)


class TestCurvature(unittest.TestCase):
    def test_straight_road_scores_nothing(self):
        length, score, curvy, sweep = bt.analyze(to_latlon(line(0, 0, 0, 2000)))
        self.assertAlmostEqual(length, 2000, delta=5)
        self.assertEqual((score, curvy, sweep), (0, 0, 0))

    def test_hairpins_score_as_curvy(self):
        length, score, curvy, _ = bt.analyze(to_latlon(hairpins()))
        self.assertGreaterEqual(score, bt.MIN_SCORE)
        self.assertGreater(score / length, 0.9, "tight hairpins should reach the Twisty bin")

    def test_wide_curve_is_a_sweeper_not_a_twisty(self):
        # 500 m straight, a 90° bend of radius 300 m, 500 m straight.
        pts = line(0, 0, 0, 500) + arc(300, 500, 300, math.pi, math.pi / 2)[1:] + line(300, 800, 800, 800)[1:]
        _, score, _, sweep = bt.analyze(to_latlon(pts))
        self.assertEqual(score, 0, "a 300 m radius is too wide for the tight-curve score")
        self.assertGreaterEqual(sweep, bt.MIN_SWEEP)

    def test_radius_weights(self):
        self.assertEqual(bt.radius_weight(20), 2.0)
        self.assertEqual(bt.radius_weight(50), 1.6)
        self.assertEqual(bt.radius_weight(80), 1.3)
        self.assertEqual(bt.radius_weight(150), 1.0)
        self.assertEqual(bt.radius_weight(500), 0.0)


class TestRamps(unittest.TestCase):
    def test_wide_flyover_counts_but_a_cloverleaf_loop_is_tight(self):
        flyover = line(0, 0, 0, 300) + arc(800, 300, 800, math.pi, math.pi * 0.75)[1:]  # 800 m radius, ~630 m of curve
        self.assertGreaterEqual(bt.ramp_sweep(to_latlon(flyover)), bt.MIN_SWEEP)
        self.assertEqual(bt.analyze(to_latlon(flyover))[3], 0, "too wide for the back-road sweeper range")
        loop = arc(0, 60, 60, -math.pi / 2, math.pi)  # 270° cloverleaf loop, radius 60 m
        _, _, tight, _ = bt.analyze(to_latlon(loop))
        self.assertGreater(tight, 0.5 * bt.ramp_sweep(to_latlon(loop)), "the app's rule: mostly tight means not a fast ramp")


    def joined(self, signals=(), crossing=None):
        """Two ramp pieces meeting at node 11; the ids of the rows they become."""
        h = bt.Roads(defaultdict(list), set(), defaultdict(int), {}, {}, {10, 11, 12})
        tags = {"highway": "motorway_link"}
        h.ramp_ways = {1: (10, 11, to_latlon(line(0, 0, 0, 200)), tags, 45),
                       2: (11, 12, to_latlon(line(0, 200, 0, 400)), tags, 45)}
        h.signals = set(signals)
        h.crossing.update(crossing or {})
        h.finish_ramps()
        return sorted(row[0] for rows in h.tiles.values() for row in rows)

    def test_pieces_join_where_nothing_else_meets(self):
        self.assertEqual(self.joined(), [1])

    def test_not_joined_across_a_stop_light_or_a_crossroad(self):
        # MO-291 at MO-150: the off-ramp and on-ramp met at the signalled crossroad and became one "fast ramp".
        self.assertEqual(self.joined(signals={11}), [1, 2])
        self.assertEqual(self.joined(crossing={11: 2}), [1, 2])

    def test_joined_past_a_road_that_only_forks_off(self):
        # US 63 at MO 763 (Columbia): MO 763 starts where the ramp carries on.
        self.assertEqual(self.joined(crossing={11: 1}), [1])


class TestNamedRoads(unittest.TestCase):
    """A road OSM splits into short pieces is judged as one (Old US 40 by Grain Valley is in 0.8 and 1 mile pieces)."""

    def test_name_key_drops_the_direction_and_spells_out_abbreviations(self) -> None:
        self.assertEqual(bt.name_key({"name": "East Old US Hwy 40"}), bt.name_key({"name": "Old US Highway 40"}))
        self.assertEqual(bt.name_key({"name": "N. Main St."}), "main street")
        self.assertEqual(bt.name_key({"name": "East"}), "east", "a one-word name is the name, not a direction")
        self.assertEqual(bt.name_key({"ref": "MO J;MO K"}), "mo j")
        self.assertIsNone(bt.name_key({}))

    def test_groups_join_end_to_end_either_way_round_but_not_at_forks(self) -> None:
        groups = sorted(sorted(g) for g in bt.road_groups([(1, 2), (3, 2), (3, 4), (4, 5), (4, 6)]))
        self.assertEqual(groups, [[0, 1, 2], [3], [4]], "three pieces meet at node 4: a fork, left apart")

    def pieces(self, name: str = "Old Highway 40", limit: int | None = None) -> bt.Roads:
        """Three pieces of one road end to end, each with 40% of the curve score it needs on its own. With a posted
        limit they're kept (as speed-only roads) before finish_named(); without, they wait in Piece.later."""
        h = bt.Roads(defaultdict(list), set(), defaultdict(int), {}, {}, set())
        score = bt.MIN_SCORE * 0.4
        for k in range(3):
            coords = to_latlon(line(0, 300 * k, 0, 300 * (k + 1), step=100))
            nodes = [*range(10 * k, 10 * k + len(coords) - 1), 10 * (k + 1)]
            tags = {"highway": "tertiary", "name": name}
            spec = ("tertiary", tags, limit, coords, (300, 0, 50, 0), nodes)
            row = h.keep_road(k, spec) if limit else None
            later = None if row else ("tertiary", tags, None, coords, (300, score, 50, 0), nodes)
            key = bt.name_key(tags)
            if key is None:
                raise ValueError("a named road has a key")
            h.named[key].append(bt.Piece(k, (nodes[0], nodes[-1]), score, 0, row, later))
        return h

    def test_pieces_under_the_cut_count_as_one_curvy_road(self) -> None:
        h = self.pieces()
        self.assertEqual(h.finish_named(), 3)
        rows = [r for rows in h.tiles.values() for r in rows]
        self.assertEqual(sorted(r[0] for r in rows), [0, 1, 2])
        self.assertTrue(all(bt.is_curvy_row(r) for r in rows))
        self.assertEqual(h.named, {}, "emptied for the next file")

    def test_a_kept_piece_gets_its_score_back(self) -> None:
        h = self.pieces(limit=45)
        self.assertFalse(any(bt.is_curvy_row(r) for rows in h.tiles.values() for r in rows))
        h.finish_named()
        self.assertTrue(all(bt.is_curvy_row(r) for rows in h.tiles.values() for r in rows))

    def test_one_piece_alone_is_still_judged_alone(self) -> None:
        h = bt.Roads(defaultdict(list), set(), defaultdict(int), {}, {}, set())
        h.named["lone road"].append(bt.Piece(1, (1, 2), bt.MIN_SCORE - 1, 0, None, ("tertiary", {}, None, [], (0, 0, 0, 0), [])))
        self.assertEqual(h.finish_named(), 0)
        self.assertEqual(dict(h.tiles), {})


class TestHighwaySweeps(unittest.TestCase):
    """Interstate pieces joined into one line per direction, with the sweeping stretches cut out of it."""

    @staticmethod
    def bend():
        """1 km north, a 90-degree right curve of 900 m radius (~1.4 km), 1 km east: in local metres."""
        return line(0, 0, 0, 1000) + arc(900, 1000, 900, math.pi, math.pi / 2)[1:] + line(900, 1900, 1900, 1900)[1:]

    @staticmethod
    def rows(pts, hw="motorway", mph=70, lanes=3, first_id=100, pieces=3):
        """A highway drawn as several OSM pieces end to end, as finished tile rows."""
        ll = to_latlon(pts)
        cut = [round(i * (len(ll) - 1) / pieces) for i in range(pieces + 1)]
        return [[first_id + k, hw, "", "I 435", mph, None, 0, 0, 0, 0, 0, bt.encode(ll[a:b + 1]), None, [], lanes]
                for k, (a, b) in enumerate(zip(cut, cut[1:]))]

    def sweeps(self, *row_lists):
        tiles = defaultdict(list)
        for rows in row_lists:
            tiles["0_0"] += rows
        bt.highway_sweeps(tiles)
        return [r for rs in tiles.values() for r in rs if r[0] < 0]

    def test_the_bend_across_pieces_is_one_sweep(self):
        (row,) = self.sweeps(self.rows(self.bend()))
        self.assertGreaterEqual(row[9], 1200)
        self.assertEqual((row[1], row[3], row[4], row[14], row[12], row[13]), ("motorway", "I 435", 70, 3, None, []))
        self.assertEqual(row[0], -100, "named after its first piece, negated so it never clashes with a way")
        start, end = bt.decode(row[11])[0], bt.decode(row[11])[-1]
        self.assertLess(start[0], to_latlon([(0, 1000)])[0][0], "starts on the straight before the curve")
        self.assertGreater(end[1], to_latlon([(900, 1900)])[0][1], "ends on the straight after it")

    def test_too_slow_or_too_straight_is_left_out(self):
        self.assertEqual(self.sweeps(self.rows(self.bend(), mph=60)), [])
        self.assertEqual(self.sweeps(self.rows(line(0, 0, 0, 5000))), [])

    def test_a_trunk_counts_only_when_divided(self):
        self.assertEqual(self.sweeps(self.rows(self.bend(), hw="trunk")), [], "a two-way road isn't one direction")
        # The other carriageway, 30 m outside the curve and drawn the other way.
        other = [(x - 30, y) for x, y in line(0, 0, 0, 1000)] + arc(900, 1000, 930, math.pi, math.pi / 2)[1:] \
            + [(x, y + 30) for x, y in line(900, 1900, 1900, 1900)[1:]]
        found = self.sweeps(self.rows(self.bend(), hw="trunk"), self.rows(other[::-1], hw="trunk", first_id=200))
        self.assertEqual(sorted(r[0] for r in found), [-200, -100])


class TestSignals(unittest.TestCase):
    def test_signals_file_round_trips(self):
        import tempfile
        out, bt.OUT_DIR = bt.OUT_DIR, tempfile.mkdtemp()
        try:
            n = bt.write_signals([(38.91234, -94.51234), (38.5, -94.0), (38.912341, -94.512339)])
            self.assertEqual(n, 2, "the same light twice is one")
            with open(os.path.join(bt.OUT_DIR, "signals.js"), encoding="utf-8") as f:
                text = f.read()
            self.assertTrue(text.startswith("window.SIGNALS = "))
            self.assertEqual(bt.decode(json.loads(text[text.index("=") + 1:text.rindex(";")])), [(38.5, -94.0), (38.91234, -94.51234)])
        finally:
            bt.OUT_DIR = out


class TestSpeedAndSurface(unittest.TestCase):
    def test_parse_mph(self):
        self.assertEqual(bt.parse_mph("45 mph"), 45)
        self.assertEqual(bt.parse_mph("45"), 45, "bare numbers are mph in US data")
        self.assertEqual(bt.parse_mph("80 km/h"), 50)
        self.assertEqual(bt.parse_mph("55 mph;45 mph"), 55)
        self.assertIsNone(bt.parse_mph("signals"))
        self.assertIsNone(bt.parse_mph(None))

    def test_speed_falls_back_to_directional_limits(self):
        self.assertEqual(bt.speed_of({"maxspeed:forward": "45 mph", "maxspeed:backward": "35 mph"}), 45)
        self.assertIsNone(bt.speed_of({"highway": "tertiary"}))

    def test_surface(self):
        self.assertEqual(bt.surface_of({"highway": "tertiary", "surface": "asphalt"}), 0)
        self.assertEqual(bt.surface_of({"highway": "unclassified", "surface": "gravel"}), 1)
        self.assertEqual(bt.surface_of({"highway": "unclassified", "tracktype": "grade3"}), 1)
        self.assertEqual(bt.surface_of({"highway": "unclassified"}), 2, "county road, surface unknown")
        self.assertEqual(bt.surface_of({"highway": "secondary"}), 0, "state routes are assumed paved")

    def test_estimated_limits(self):
        residential = defaultdict(int)
        town = (39.0, -94.4)
        residential[bt.cell_of(*town)] = bt.URBAN_STREETS
        self.assertEqual(bt.estimate_mph([0, "tertiary", "", "", town, "missouri"], residential), 30)
        self.assertEqual(bt.estimate_mph([0, "tertiary", "", "MO Y", (38.0, -92.0), "missouri"], residential), 55)
        self.assertEqual(bt.estimate_mph([0, "unclassified", "", "", (38.0, -92.0), "missouri"], residential), 45)
        # Texas defaults: 70 on numbered highways, 60 on the rest, towns still 30.
        self.assertEqual(bt.estimate_mph([0, "tertiary", "", "RM 337", (30.0, -99.5), "texas"], residential), 70)
        self.assertEqual(bt.estimate_mph([0, "unclassified", "", "", (30.0, -99.5), "texas"], residential), 60)
        self.assertEqual(bt.estimate_mph([0, "unclassified", "", "CR 123", (30.0, -99.5), "texas"], residential), 60)
        self.assertEqual(bt.estimate_mph([0, "tertiary", "", "FM 1431", town, "texas"], residential), 30)
        # Oklahoma: numbered highways 65, county roads 55.
        self.assertEqual(bt.estimate_mph([0, "secondary", "", "SH 10", (36.0, -95.0), "oklahoma"], residential), 65)
        self.assertEqual(bt.estimate_mph([0, "unclassified", "", "", (36.0, -95.0), "oklahoma"], residential), 55)

    def test_edge_of_town(self):
        """Among subdivisions, only roads that streets actually meet often are town. NE Strother Rd (Lee's Summit):
        2.4 km with 2 residential streets and 4 of any kind meeting it, so the edge of town, 45, not 30."""
        residential = defaultdict(int)
        town = (38.97, -94.37)
        residential[bt.cell_of(*town)] = bt.URBAN_STREETS
        row = lambda wid, hw, length, region="missouri", ref="": [wid, hw, "", ref, None, None, 2, 0, 0, 0, length, "", town, region]
        j = {1: (2, 4), 2: (8, 15), 3: (8, 12), 4: (0, 8), 5: (2, 4), 6: (2, 4)}
        self.assertEqual(bt.estimate_mph(row(1, "tertiary", 2420), residential, j), 45, "Strother")
        self.assertEqual(bt.estimate_mph(row(2, "secondary", 3520), residential, j), 45, "Scherer: 2.3 and 4.3 per km")
        self.assertEqual(bt.estimate_mph(row(3, "tertiary", 1000), residential, j), 30, "a street every block")
        self.assertEqual(bt.estimate_mph(row(4, "unclassified", 830), residential, j), 30, "a mall road: entrances")
        self.assertEqual(bt.estimate_mph(row(5, "tertiary", 2420, "texas", "FM 1431"), residential, j), 45)
        self.assertEqual(bt.estimate_mph(row(9, "tertiary_link", 400), residential, j), 30, "not counted: town as before")
        self.assertEqual(bt.estimate_mph([6, "tertiary", "", "", None, None, 2, 0, 0, 0, 2420, "", (38.0, -92.0), "missouri"],
                                         residential, j), 55, "out of town: junctions don't matter")


class TestFuel(unittest.TestCase):
    def test_octane_status(self):
        self.assertEqual(bt.octane_status({"fuel:octane_91": "yes"}), bt.FUEL_YES)
        self.assertEqual(bt.octane_status({"fuel:premium": "yes"}), bt.FUEL_YES)
        self.assertEqual(bt.octane_status({"fuel:octane_91": "no", "brand": "Shell"}), bt.FUEL_NO)
        self.assertEqual(bt.octane_status({"brand": "Casey's General Store"}), bt.FUEL_LIKELY)
        self.assertEqual(bt.octane_status({"fuel:octane_98": "no", "brand": "BP"}), bt.FUEL_LIKELY,
                         "European grades marked 'no' don't mean no premium")
        self.assertEqual(bt.octane_status({"name": "Joe's Gas"}), bt.FUEL_UNKNOWN)
        # The highest octane mapped as sold, for a bike that takes a given number.
        self.assertEqual(bt.top_octane({"fuel:octane_87": "yes", "fuel:octane_93": "yes", "fuel:octane_91": "no"}), 93)
        self.assertEqual(bt.top_octane({"fuel:octane_91": "no"}), None)
        self.assertEqual(bt.top_octane({"brand": "Casey's"}), None)

    def test_diesel_islands_are_not_gas_stations(self):
        self.assertTrue(bt.is_gas_station({"amenity": "fuel", "name": "Casey's"}))
        self.assertFalse(bt.is_gas_station({"amenity": "fuel", "name": "BreakTime Diesel Pumps"}))

    def test_bars_are_their_own_kind_of_break_spot(self):
        kind = lambda name, cuisine="": bt.break_kind({"amenity": "restaurant", "name": name, **({"cuisine": cuisine} if cuisine else {})})[0]
        for name in ("Rookies Bar & Grill", "Camperos Grill & Bar", "Tavern on Main", "Ole Wolfhound Pub", "Knockouts Sports Bar",
                     "Bricktown Brewery", "Brick and Forge Taproom", "Red Lion Lounge"):
            self.assertEqual(kind(name), "bar", name)
        self.assertEqual(kind("The Grove", "bar_and_grill"), "bar")
        for name in ("Reyna's Bar-B-Q", "Joe's Oyster Bar", "Mikoto Ramen Bar", "Wagon Works BBQ", "Bellino Ristorante & Bar"):
            self.assertEqual(kind(name), "food", name)
        self.assertFalse(bt.is_gas_station({"amenity": "fuel", "fuel:octane_87": "no"}))
        self.assertFalse(bt.is_gas_station({"amenity": "parking"}))

    def test_station_label_includes_brand_once(self):
        self.assertEqual(bt.fuel_row({"name": "Hwy 6 Stop", "brand": "Amoco"}, 38, -93)[2], "Hwy 6 Stop (Amoco)")
        self.assertEqual(bt.fuel_row({"name": "Casey's", "brand": "Casey's"}, 38, -93)[2], "Casey's")
        self.assertEqual(bt.fuel_row({}, 38, -93)[2], "Gas station")


class TestElevation(unittest.TestCase):
    def test_flat_road(self):
        hill, blind = bt.hills_and_blind(to_latlon(line(0, 0, 0, 2000)), FakeElevation(lambda x, y: 250))
        self.assertEqual(hill, 0)
        self.assertEqual(blind, [])

    def test_rolling_road_reads_as_hilly(self):
        roller = FakeElevation(lambda x, y: 250 + 10 * math.sin(y / 400 * 2 * math.pi))
        hill, _ = bt.hills_and_blind(to_latlon(line(0, 0, 0, 2000)), roller)
        self.assertGreater(hill, 22)

    def test_tight_turn_on_a_crest_is_blind(self):
        # North 300 m, a 90° right turn of radius 40 m, east 300 m; the hilltop is at the turn.
        pts = line(0, 0, 0, 300) + arc(40, 300, 40, math.pi, math.pi / 2)[1:] + line(40, 340, 340, 340)[1:]
        hump = FakeElevation(lambda x, y: 250 + 12 * math.exp(-(x ** 2 + (y - 320) ** 2) / 120 ** 2))
        _, blind = bt.hills_and_blind(to_latlon(pts), hump)
        self.assertEqual(len(blind), 2, "one crest, one flag (a lat/lon pair)")

    def test_crest_on_a_straight_is_not_a_blind_corner(self):
        hump = FakeElevation(lambda x, y: 250 + 12 * math.exp(-((y - 300) ** 2) / 120 ** 2))
        _, blind = bt.hills_and_blind(to_latlon(line(0, 0, 0, 600)), hump)
        self.assertEqual(blind, [])

    def test_missing_elevation_gives_no_rating(self):
        hill, blind = bt.hills_and_blind(to_latlon(line(0, 0, 0, 600)), FakeElevation(lambda x, y: None))
        self.assertIsNone(hill)
        self.assertEqual(blind, [])


class TestRollerCoasters(unittest.TestCase):
    @staticmethod
    def row(hw="secondary", score=0, sweep=0, length=2000, hill=None):
        # [id, highway, name, ref, mph, estMph, surface, score, curvy, sweep, length, coords, hill, blind, lanes]
        return [1, hw, "", "", None, 55, 0, score, 0, sweep, length, [], hill, [], None]

    def test_a_long_straight_back_road_that_goes_up_and_down(self):
        self.assertTrue(bt.is_roller(self.row(hill=30)))
        self.assertFalse(bt.is_roller(self.row(hill=15)), "rolling isn't enough")
        self.assertFalse(bt.is_roller(self.row(hill=None)), "not measured")
        self.assertFalse(bt.is_roller(self.row(hill=30, length=600)), "too short: mostly bridges and corners")
        self.assertFalse(bt.is_roller(self.row(hill=30, score=400)), "curvy roads are already on the map")
        self.assertFalse(bt.is_roller(self.row(hill=30, hw="motorway")), "only back roads")
        self.assertFalse(bt.is_roller(self.row(hill=30, hw="residential")))

    def test_rolling_road_from_the_elevation_is_one(self):
        roller = FakeElevation(lambda x, y: 250 + 10 * math.sin(y / 400 * 2 * math.pi))
        r = self.row()
        r[12], r[13] = bt.hills_and_blind(to_latlon(line(0, 0, 0, 2000)), roller, straight=True)
        self.assertTrue(bt.is_roller(r))

    def test_one_long_grade_is_not_one(self):
        # 60 m down over 1.3 km, like the Red Route in Branson: hilly as a curvy road would read it, but no ups.
        grade = FakeElevation(lambda x, y: 300 - y * 0.046)
        self.assertGreater(bt.hills_and_blind(to_latlon(line(0, 0, 0, 1300)), grade)[0], 22)
        r = self.row(length=1300)
        r[12], r[13] = bt.hills_and_blind(to_latlon(line(0, 0, 0, 1300)), grade, straight=True)
        self.assertFalse(bt.is_roller(r))

    def test_steeper_than_a_road_is_the_hillside_not_the_road(self):
        # 30 m up and down every 250 m: the bluff beside MO 39 by Shell Knob, not grades a highway has.
        bluff = FakeElevation(lambda x, y: 400 + 15 * math.sin(y / 250 * 2 * math.pi))
        hill, _ = bt.hills_and_blind(to_latlon(line(0, 0, 0, 2000)), bluff, straight=True)
        self.assertIsNone(hill)

    def test_roller_coasters_go_in_the_main_tile(self):
        import tempfile
        out = bt.OUT_DIR
        with tempfile.TemporaryDirectory() as tmp:
            bt.OUT_DIR = os.path.join(tmp, "tiles")
            try:
                bt.write_tiles({"0_0": [self.row(hill=30), self.row(hill=5)]}, [])
                main, speed = (json.loads((s := open(os.path.join(bt.OUT_DIR, f), encoding="utf-8").read())[s.index(",") + 1:s.rindex(")")])
                               for f in ("0_0.js", "0_0.s.js"))
            finally:
                bt.OUT_DIR = out
        self.assertEqual([r[12] for r in main], [30])
        self.assertEqual([r[12] for r in speed], [5])


class TestEncoding(unittest.TestCase):
    def test_round_trip(self):
        coords = [(38.12345, -93.54321), (38.12401, -93.54011), (38.2, -93.5)]
        self.assertEqual(bt.decode(bt.encode(coords)), coords)


class TestSearchIndex(unittest.TestCase):
    @staticmethod
    def row(ref, name, xy, curvy=2000):
        # Only the fields road_index reads: name, ref, score, curvy, sweep, coords.
        r = [0] * 14
        r[2], r[3], r[7], r[8], r[9], r[11] = name, ref, 500, curvy, 0, bt.encode(to_latlon(xy))
        return r

    def test_same_ref_far_apart_is_two_stretches(self):
        tiles = {"t": [self.row("MO Y", "", line(0, 0, 0, 1000)), self.row("MO Y", "", line(50000, 0, 50000, 1000))]}
        self.assertEqual(len(bt.road_index(tiles, [])), 2)

    def test_nearby_pieces_join_and_name_nearest_town(self):
        places = [["Roach", LAT0, LON0, "village"], ["Far Town", LAT0 + 1, LON0, "town"]]
        tiles = {"t": [self.row("MO Y", "Lake Road", line(0, 0, 0, 1000)),
                       self.row("MO Y", "Lake Road", line(0, 1500, 0, 2500))]}
        (entry,) = bt.road_index(tiles, places)
        key, name, *_, curves, town = entry
        self.assertEqual((key, name, curves, town), ("MO Y", "Lake Road", 4000, "Roach"))

    def test_short_stretches_are_left_out(self):
        tiles = {"t": [self.row("MO Z", "", line(0, 0, 0, 500), curvy=300)]}
        self.assertEqual(bt.road_index(tiles, []), [])


TILES = os.path.join(ROOT, "tiles")


@unittest.skipUnless(os.path.exists(os.path.join(TILES, "index.js")), "no built tiles; run build_tiles.py")
class TestBuiltData(unittest.TestCase):
    @staticmethod
    def load(path, start, end):
        s = open(path, encoding="utf-8").read()
        return json.loads(s[s.index(start):s.rindex(end) + 1])

    @staticmethod
    def load_tile(key):
        s = open(os.path.join(TILES, f"{key}.js"), encoding="utf-8").read()  # addTile("key", rows);
        return json.loads(s[s.index(",") + 1:s.rindex(")")])

    def test_index_matches_tile_files(self):
        index = self.load(os.path.join(TILES, "index.js"), "{", "}")
        names = {os.path.basename(p)[:-3] for p in glob.glob(os.path.join(TILES, "*_*.js"))}
        self.assertEqual(set(index["tiles"]), {n for n in names if not n.endswith(".s")})
        self.assertEqual(set(index["speed"]), {n[:-2] for n in names if n.endswith(".s")})

    def test_curvy_and_speed_only_roads_are_in_separate_files(self):
        # The ride modes load only the curvy files; the speed-only ones are most of the data.
        main = [r for k in ("-189_77", "-194_65") for r in self.load_tile(k)]
        speed = [r for k in ("-189_77.s", "-194_65.s") for r in self.load_tile(k)]
        self.assertTrue(all(r[7] or r[9] or bt.is_roller(r) for r in main))
        self.assertFalse(any(r[7] or r[9] or bt.is_roller(r) for r in speed))
        self.assertGreater(len(speed), len(main))

    def test_rows_have_the_expected_shape(self):
        rows = self.load_tile("-189_77")
        for r in rows[:200]:
            self.assertEqual(len(r), 15)
            self.assertIn(r[6], (0, 1, 2))
            self.assertTrue(r[4] is not None or r[5] is not None, "every road has a posted or estimated limit")

    def test_mo150_east_of_lees_summit_is_a_fast_sweeper(self):
        # The rider's reference road: 55 mph sweepers that the first curve score missed entirely.
        rows = self.load_tile("-189_77")
        (mo150,) = [r for r in rows if r[0] == 18518688]
        self.assertEqual(mo150[3], "MO 150")
        self.assertGreaterEqual(mo150[9], 800, "must pass the app's sweeper rule")
        self.assertEqual(mo150[4] if mo150[4] is not None else mo150[5], 55)

    def test_highway_sweeps_are_in_the_curvy_files(self):
        rows = self.load_tile("-190_77")
        sweeps = [r for r in rows if r[1] in bt.HIGHWAY_TYPES and r[9]]
        self.assertTrue(any(r[3].startswith("I 435") for r in sweeps))
        self.assertTrue(all(r[0] < 0 and r[4] >= bt.HIGHWAY_MIN_MPH and r[9] >= bt.HIGHWAY_MIN_SWEEP for r in sweeps))

    def test_roller_coasters_are_in_the_curvy_files(self):
        # Measured from the elevation (tools/add_hills.py or a full build): south and east of Springfield there are dozens.
        rollers = [r for r in self.load_tile("-187_74") if bt.is_roller(r)]
        self.assertGreater(len(rollers), 20)
        self.assertTrue(all(r[1] in bt.ROLLER_TYPES and not (r[7] or r[9]) for r in rollers))

    def test_fuel_and_search_files(self):
        fuel = self.load(os.path.join(TILES, "fuel.js"), "[", "]")
        self.assertGreater(len(fuel), 1000)
        self.assertFalse(any("diesel" in f[2].lower() for f in fuel))
        search = self.load(os.path.join(TILES, "search.js"), "{", "}")
        self.assertTrue(any(p[0] == "Camdenton" for p in search["places"]))
        self.assertTrue(any(r[0] == "MO 150" for r in search["roads"]))


if __name__ == "__main__":
    unittest.main()


class TestStateOutlines(unittest.TestCase):
    """map/states.json (tools/make_states.py): the map shades the states with roads by matching names."""

    def test_simplify_keeps_the_ends_and_the_corners_that_matter(self):
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import make_states as ms
        line = [(0, 0), (1, 0.0001), (2, 0), (2, 1), (3, 1)]
        self.assertEqual(ms.simplify(line, 0.003), [(0, 0), (2, 0), (2, 1), (3, 1)])

    def test_outer_rings_counterclockwise_holes_kept_small_islands_dropped(self):
        sys.path.insert(0, os.path.join(ROOT, "tools"))
        import make_states as ms
        outer = [(0, 0), (0, 1), (1, 1), (1, 0), (0, 0)]                      # clockwise, as shapefiles store it
        hole = [(0.2, 0.2), (0.8, 0.2), (0.8, 0.8), (0.2, 0.8), (0.2, 0.2)]   # counterclockwise
        islet = [(5, 5), (5, 5.01), (5.01, 5.01), (5.01, 5), (5, 5)]
        polys = ms.polygons_of([outer, hole, islet])
        self.assertEqual(len(polys), 1, "the islet is dropped")
        self.assertEqual(len(polys[0]), 2, "the hole stays with its outer ring")
        self.assertGreater(ms.signed_area(polys[0][0]), 0, "GeoJSON outer rings run counterclockwise")
        self.assertLess(ms.signed_area(polys[0][1]), 0)

    @unittest.skipUnless(os.path.exists(os.path.join(TILES, "index.js")), "no built tiles; run build_tiles.py")
    def test_every_region_with_roads_has_an_outline(self):
        index = TestBuiltData.load(os.path.join(TILES, "index.js"), "{", "}")
        states = json.load(open(os.path.join(ROOT, "map", "states.json"), encoding="utf-8"))
        ids = {f["properties"]["id"] for f in states["features"]}
        self.assertEqual(len(ids), 49, "the lower 48 and DC")
        self.assertEqual(set(index["regions"]) - ids, set(), "a region the map can't shade: check its name")
