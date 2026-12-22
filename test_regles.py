import unittest

import app


def cell(origin, gap):
    return next(p for p in sorted(app.CELLS) if app.distance(origin, p) == gap and p[1] > origin[1]
                and app.terrain(GAME, p) == "plain")


GAME = app.new_bundle(0, 0, 0, "bases", (app.DEFERLANTS, app.EXILES))["game"]
CENTRE = app.pos_from_coord("K9")


class RulesTest(unittest.TestCase):
    def start(self, factions, active=0):
        app.st.session_state.clear()
        self.bundle = app.new_bundle(0, 0, 0, "bases", factions)
        g = self.bundle["game"]
        g.update(phase="move", active=active, ready=[], passed=[])
        g["entities"] = [e for e in g["entities"] if e["kind"] == "base"]
        app.add_unit(g, 1 - active, "Dragon", app.pos_from_coord("V5"))
        return g

    def play(self, fn, *args):
        app.game_action(self.bundle, fn, *args)

    def unit(self, uid):
        return next((e for e in self.bundle["game"]["entities"] if e["id"] == uid), None)


class RampantTests(RulesTest):
    def fight(self, target_name="Tigre des forêts", gap=3):
        g = self.start((app.DEFERLANTS, app.EXILES))
        rampant = app.add_unit(g, 0, app.RAMPANT, CENTRE)
        target = app.add_unit(g, 1, target_name, cell(CENTRE, gap))
        return g, rampant["id"], target["id"], tuple(target["pos"])

    def test_unplanted_rampant_wins_in_melee_and_takes_the_cell(self):
        g, rampant, target, where = self.fight()
        self.assertIn(where, app.attack_map_preview(g, [self.unit(rampant)])[1])
        self.play(app.attack, [rampant], target, rampant, {rampant: 2.0})
        self.assertIsNone(self.unit(target))
        self.assertEqual((tuple(self.unit(rampant)["pos"]), self.unit(rampant)["pf"]), (where, 2.0))

    def test_planted_rampant_shoots_but_does_not_melee(self):
        g, rampant, target, _ = self.fight(gap=1)
        self.unit(rampant)["planted"] = True
        with self.assertRaises(ValueError):
            self.play(app.attack, [rampant], target, rampant, {rampant: 2.0})
        self.play(app.ranged_attack, rampant, target)
        self.assertIsNone(self.unit(target))
        self.assertEqual(self.unit(rampant)["pf"], 4.0)

    def test_unplanted_rampant_cannot_shoot_or_hit_flyers(self):
        g, rampant, target, _ = self.fight()
        with self.assertRaises(ValueError):
            self.play(app.ranged_attack, rampant, target)
        g, rampant, flyer, _ = self.fight("Dragon")
        if app.is_flying(self.unit(flyer)):
            with self.assertRaises(ValueError):
                self.play(app.attack, [rampant], flyer, rampant, {rampant: 3.0})


class HellCatapultTests(RulesTest):
    def setUp(self):
        g = self.start((app.DERNIERS_NES, app.EXILES))
        self.cat = app.add_unit(g, 0, app.HELL_CATAPULT, CENTRE)["id"]
        self.target = app.add_unit(g, 1, "Mammouth dompté", cell(CENTRE, 4))["id"]

    def next_turn(self):
        g = self.bundle["game"]
        app.end_round(g)
        g.update(phase="move", active=0, ready=[], passed=[])

    def test_one_turn_to_establish_then_shoot_then_one_turn_to_move(self):
        with self.assertRaises(ValueError):
            self.play(app.ranged_attack, self.cat, self.target)
        self.play(app.establish_catapult, self.cat)
        self.bundle["game"]["active"] = 0
        with self.assertRaises(ValueError):
            self.play(app.ranged_attack, self.cat, self.target)
        self.next_turn()
        self.assertEqual(app.move_preview(self.bundle["game"], self.unit(self.cat)), ({}, {}))
        self.play(app.ranged_attack, self.cat, self.target)
        self.assertEqual(self.unit(self.target)["pf"], 4.0)
        self.next_turn()
        self.play(app.mobilize_catapult, self.cat)
        self.bundle["game"]["active"] = 0
        self.assertFalse(app.move_preview(self.bundle["game"], self.unit(self.cat))[0])
        self.next_turn()
        self.assertTrue(app.move_preview(self.bundle["game"], self.unit(self.cat))[0])

    def test_cannot_establish_after_moving(self):
        destination = min(app.move_preview(self.bundle["game"], self.unit(self.cat))[0].items(), key=lambda x: x[1])[0]
        self.play(app.move_unit, self.cat, destination)
        with self.assertRaises(ValueError):
            self.play(app.establish_catapult, self.cat)

    def test_never_fires_automatically(self):
        g = self.bundle["game"]
        g["players"][0]["upgrades"].append("Trébuchet")
        with self.assertRaises(ValueError):
            self.play(app.transform_siege, self.cat)
        # Ancienne sauvegarde : Catapulte de l'enfer déjà changée en Trébuchet.
        self.unit(self.cat).update(name=app.TREBUCHET, siege_origin=app.HELL_CATAPULT)
        mover = self.unit(self.target)
        app.trebuchet_auto_fire(g, mover, [mover["pos"], mover["pos"]])
        self.assertEqual(mover["pf"], 10.0)
        self.unit(self.cat)["siege_origin"] = app.CATAPULT
        app.trebuchet_auto_fire(g, mover, [mover["pos"], mover["pos"]])
        self.assertEqual(mover["pf"], 6.0)

    def test_ai_establishes_then_fires(self):
        for level in ("intermediaire", "expert"):
            with self.subTest(level=level):
                self.setUp()
                self.assertTrue(app.ai_move_step(self.bundle, 0, level))
                self.assertTrue(self.unit(self.cat)["established"])
                self.next_turn()
                app.ai_move_step(self.bundle, 0, level)
                self.assertEqual(self.unit(self.target)["pf"], 4.0)


class PfColourTests(RulesTest):
    def test_each_side_gets_its_own_colour(self):
        g = self.start((app.DEFERLANTS, app.EXILES))
        attacker = app.add_unit(g, 0, "Déferlant", CENTRE)["id"]
        ally = {"id": 900, "name": "Mare", "owner": 0, "damage": 3.0, "left": 1.0, "pos": [0, 0]}
        entry = {"owner": 0, "kind": "melee", "actor_ids": [attacker]}
        enemy = {"id": 901, "owner": 1, "damage": 1.0}
        self.assertEqual(app.fx_hit_source(entry, enemy), 0)
        self.assertEqual(app.fx_hit_source(entry, {"id": attacker, "owner": 0, "damage": 1.0}), 1)
        self.assertEqual(app.fx_hit_source(entry, ally), 0)
        self.assertEqual(app.fx_hit_source({**entry, "kind": "move"}, ally), 1)

    def test_journal_line_uses_both_faction_colours(self):
        g = self.start((app.DEFERLANTS, app.EXILES))
        attacker = app.add_unit(g, 0, "Molosse", CENTRE)["id"]
        target = app.add_unit(g, 1, "Tigre des forêts", cell(CENTRE, 1))["id"]
        losses = app.combat_values([self.unit(attacker)], self.unit(target))["losses"]
        self.play(app.attack, [attacker], target, attacker, {attacker: losses})
        html = app.fx_color_hits(self.bundle["game"], self.bundle["game"]["journal"][-1])
        green, blue = app.FX_FACTION_COLORS[app.DEFERLANTS], app.FX_FACTION_COLORS[app.EXILES]
        self.assertIn(f"{green}\">−2 PF", html)
        self.assertIn(f"{blue}\">−{losses:g} PF", html)


if __name__ == "__main__":
    unittest.main()
