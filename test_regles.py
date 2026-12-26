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

    def test_trebuchet_is_no_longer_a_unit(self):
        g = self.bundle["game"]
        g["players"][0]["upgrades"].append("Trébuchet")
        with self.assertRaises(ValueError):
            self.play(app.transform_siege, self.cat)
        # Ancienne sauvegarde : un Trébuchet redevient sa catapulte d'origine.
        self.unit(self.cat).update(name=app.TREBUCHET, siege_origin=app.HELL_CATAPULT, pf=5.0, max_pf=6.0)
        app.migrate_units(g)
        self.assertEqual((self.unit(self.cat)["name"], self.unit(self.cat)["pf"]), (app.HELL_CATAPULT, 5.0))

    def test_hits_one_cell_then_four_with_trebuchet(self):
        g = self.bundle["game"]
        cat, target = self.unit(self.cat), self.unit(self.target)
        self.assertEqual(list(app.siege_impact_cells(g, cat, target["pos"])), [tuple(target["pos"])])
        g["players"][0]["upgrades"].append("Trébuchet")
        cells = app.siege_impact_cells(g, cat, target["pos"])
        self.assertIn(tuple(target["pos"]), cells)
        self.assertEqual(len(cells), 1 + len(app.siege_side_cells(CENTRE, target["pos"]))
                         + (app.cell_behind(CENTRE, tuple(target["pos"])) is not None))
        self.assertGreaterEqual(len(cells), 3)


    def test_ai_establishes_then_fires(self):
        for level in ("intermediaire", "expert"):
            with self.subTest(level=level):
                self.setUp()
                self.assertTrue(app.ai_move_step(self.bundle, 0, level))
                self.assertTrue(self.unit(self.cat)["established"])
                self.next_turn()
                app.ai_move_step(self.bundle, 0, level)
                self.assertEqual(self.unit(self.target)["pf"], 4.0)


class CatapultTests(RulesTest):
    def fire(self, upgrade):
        g = self.start((app.DERNIERS_NES, app.EXILES))
        if upgrade:
            g["players"][0]["upgrades"].append("Trébuchet")
        cat = app.add_unit(g, 0, app.CATAPULT, CENTRE)["id"]
        target = app.add_unit(g, 1, "Mammouth dompté", cell(CENTRE, 4))
        flank = app.siege_side_cells(CENTRE, tuple(target["pos"]))[0]
        side = app.add_unit(g, 1, "Mammouth dompté", flank)["id"]
        self.play(app.ranged_attack, cat, target["id"])
        return self.unit(target["id"])["pf"], self.unit(side)["pf"]

    def test_catapult_hits_only_its_target_without_trebuchet(self):
        self.assertEqual(self.fire(False), (6.0, 10.0))

    def test_catapult_hits_three_cells_with_trebuchet(self):
        self.assertEqual(self.fire(True), (6.0, 8.0))


class TieShotTests(RulesTest):
    def shoot(self, shooter_pf, target_pf):
        g = self.start((app.DEFERLANTS, app.EXILES))
        elf = app.add_unit(g, 0, "Elfe", CENTRE)
        foe = app.add_unit(g, 1, "Elfe", cell(CENTRE, 3))
        elf["pf"], foe["pf"] = float(shooter_pf), float(target_pf)
        self.play(app.ranged_attack, elf["id"], foe["id"])
        return self.unit(elf["id"]), self.unit(foe["id"])

    def test_equal_pf_shooter_keeps_half_a_point(self):
        elf, foe = self.shoot(3, 3)
        self.assertIsNone(foe)
        self.assertEqual(elf["pf"], 0.5)

    def test_unequal_pf_unchanged(self):
        elf, foe = self.shoot(3, 2)
        self.assertIsNone(foe)
        self.assertEqual(elf["pf"], 1.0)
        elf, foe = self.shoot(2, 3)
        self.assertIsNone(elf)
        self.assertEqual(foe["pf"], 1.0)


class AiAgeCalendarTests(unittest.TestCase):
    def game(self, turn, gold):
        app.st.session_state.clear()
        g = app.new_bundle(0, 0, 0, "bases", (app.DERNIERS_NES, app.EXILES))["game"]
        g.update(phase="build", active=0, turn=turn)
        g["players"][0]["gold"] = gold
        return g

    def add_caserne(self, g):
        base = next(e for e in g["entities"] if e["owner"] == 0 and e["kind"] == "base")
        spot = next(p for p in app.neighbors(tuple(base["pos"])) if app.at(g, p) is None and app.terrain(g, p) == "plain")
        app.add_entity(g, 0, "Caserne", "building", spot, 3.0)["wait"] = 0

    def test_age_ii_paid_at_turn_four_even_with_a_small_army(self):
        g = self.game(4, 650)
        self.add_caserne(g)
        self.assertTrue(app.ai_army_behind(g, 0))
        g = app.ai_age_calendar(g, 0, "sanguinaire")
        self.assertEqual(g["players"][0]["age"], 2)

    def test_gold_is_kept_for_the_age_the_turn_before(self):
        g = self.game(3, 300)
        self.add_caserne(g)
        reserve = app.ai_age_reserve(g, 0)
        self.assertIsNotNone(reserve)
        income = app.ai_expected_income(g, 0)[0]
        self.assertEqual(reserve[0], max(0, 600 - income))

    def test_leftover_gold_is_spent(self):
        app.st.session_state.clear()
        g = app.new_bundle(0, 0, 0, "bases", (app.EXILES, app.VAGABONDS))["game"]
        g.update(phase="build", active=0, turn=1)
        g["players"][0]["gold"] = 3000
        g = app.ai_spend_everything(g, 0, "sanguinaire")
        self.assertLessEqual(g["players"][0]["gold"], 800)

    def test_beginner_keeps_its_slow_pace(self):
        self.assertNotIn("debutant", app.AI_AGE_CALENDAR_LEVELS)


class AiLessonTests(unittest.TestCase):
    """Leçons de la partie Exilés (joueur) contre Vagabonds (IA)."""

    def game(self, factions, turn):
        app.st.session_state.clear()
        g = app.new_bundle(0, 0, 0, "bases", factions)["game"]
        g.update(phase="build", active=0, turn=turn)
        return g

    def test_age_can_wait_only_when_outmatched_and_not_too_late(self):
        g = self.game((app.EXILES, app.DERNIERS_NES), 4)
        self.assertFalse(app.ai_age_can_wait(g, 0))
        base = next(e for e in g["entities"] if e["owner"] == 0 and e["kind"] == "base")
        spots = [p for p in app.neighbors(tuple(base["pos"])) if app.at(g, p) is None and app.terrain(g, p) == "plain"]
        for spot in spots[:4]:
            app.add_entity(g, 1, "Tigre", "unit", spot, 3.0)
        self.assertGreaterEqual(app.ai_army_value(g, 1, 0), app.AI_BEHIND_MIN_ENEMY)
        self.assertTrue(app.ai_age_can_wait(g, 0))
        g["turn"] = app.AI_AGE_DEADLINES[2] + app.AI_AGE_SLIP[2]
        self.assertFalse(app.ai_age_can_wait(g, 0))

    def test_mana_is_not_worth_a_gold_x3_cell_once_age_iii_is_paid(self):
        g = self.game((app.VAGABONDS, app.EXILES), 8)
        g["players"][0]["age"] = 3
        g["players"][0]["gold"] = 500
        self.assertLessEqual(app.ai_mana_rate(g, 0, True), app.AI_MANA_RATE_CAP)

    def test_hero_without_marker_lays_a_new_one(self):
        g = self.game((app.VAGABONDS, app.EXILES), 3)
        for h in g["entities"]:
            if h["owner"] == 0 and app.is_hero(h):
                h["marker"] = None
        g = app.ai_remark_heroes(g, 0)
        marked = [e for e in g["entities"] if e["owner"] == 0 and app.is_hero(e) and e.get("marker")]
        self.assertTrue(marked)


class AiStrategyTests(unittest.TestCase):
    def test_player_types(self):
        self.assertEqual(app.ai_player_type({}), "inconnu")
        self.assertEqual(app.ai_player_type({"parties": 2, "contact": 3}), "rusher")
        self.assertEqual(app.ai_player_type({"parties": 2, "contact": 5, "expansion": 2.5, "armee_t3": 1}), "bâtisseur")
        self.assertEqual(app.ai_player_type({"parties": 2, "contact": 7, "expansion": 0}), "tortue")
        self.assertEqual(app.ai_player_type({"parties": 2, "contact": 4.5, "expansion": 1}), "équilibré")

    def test_strategy_answers_the_player_type(self):
        self.assertEqual(app.ai_strategy_order(app.DERNIERS_NES, "rusher")[0], "économie")
        self.assertEqual(app.ai_strategy_order(app.DERNIERS_NES, "bâtisseur")[0], "rush")
        self.assertEqual(app.ai_strategy_order(app.DEFERLANTS, "inconnu")[0], "rush")
        self.assertEqual(sorted(app.ai_strategy_order(app.EXILES, "tortue")), sorted(app.AI_STRATEGIES))

    def test_greedy_opponent_gets_rushed(self):
        app.st.session_state.clear()
        g = app.new_bundle(0, 0, 0, "bases", (app.DERNIERS_NES, app.EXILES))["game"]
        g["turn"] = 3
        app.add_unit(g, 0, "Guerrier", CENTRE)
        for coord in ("K2", "N3", "R4"):
            app.add_entity(g, 1, "Habitations", "base", app.pos_from_coord(coord), 2.0)
        self.assertEqual(app.ai_strategy(g, 0), "rush")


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


class HeroProductionTests(unittest.TestCase):
    def setUp(self):
        app.st.session_state.clear()
        self.g = app.new_bundle(0, 0, 0, "bases", (app.VAGABONDS, app.EXILES))["game"]
        self.g.update(phase="build", active=0, ready=[], passed=[])
        self.g["players"][0]["gold"] = 5000
        self.hero = next(e for e in self.g["entities"] if app.is_hero(e) and e["owner"] == 0)
        if "Multitâches" not in self.g["players"][0]["upgrades"]:
            self.g["players"][0]["upgrades"].append("Multitâches")

    def far_cell(self):
        here = tuple(self.hero["pos"])
        return next(p for p in sorted(app.CELLS) if app.distance(here, p) == 2 and app.free_recruit_cell(self.g, p))

    def recruit_all(self, names):
        # Nouveau tour : on dégage les cases autour du héros.
        self.g["entities"] = [e for e in self.g["entities"] if e["kind"] != "unit" or e["owner"] != 0]
        for name in names:
            slot = app.recruitment_slots(self.g, self.hero, 1)[0]
            app.recruit(self.g, 0, self.hero["id"], name, [slot])

    def test_close_communication_allows_two_units_every_turn(self):
        self.g["players"][0]["upgrades"].append("Étroite communication I")
        for turn, names in ((1, ["Errant", "Errant"]), (2, ["Ravageur", "Errant"]), (3, ["Ravageur", "Ravageur"])):
            self.g["turn"] = turn
            self.recruit_all(names)
            self.assertEqual(app.hero_slots_used(self.g, self.hero), 2)
            self.assertFalse(app.hero_can_produce(self.g, self.hero, "Errant"))

    def test_close_communication_ii_allows_four_units_every_turn(self):
        self.g["players"][0]["upgrades"] += ["Étroite communication I", "Étroite communication II"]
        for turn in (1, 2):
            self.g["turn"] = turn
            self.recruit_all(["Errant", "Ravageur", "Errant", "Ravageur"])
            self.assertEqual(app.hero_slots_used(self.g, self.hero), 4)
            self.assertFalse(app.hero_can_produce(self.g, self.hero, "Errant"))

    def test_hero_produces_only_next_to_itself(self):
        slots = app.recruitment_slots(self.g, self.hero, 1)
        self.assertTrue(slots)
        self.assertTrue(all(app.distance(p, tuple(self.hero["pos"])) == 1 for p in slots))
        with self.assertRaises(ValueError):
            app.recruit(self.g, 0, self.hero["id"], "Errant", [self.far_cell()])

    def test_hero_cannot_move_after_producing_even_with_multitasking(self):
        app.recruit(self.g, 0, self.hero["id"], "Errant", [app.recruitment_slots(self.g, self.hero, 1)[0]])
        self.assertEqual(app.hero_destinations(self.g, self.hero), {})
        with self.assertRaises(ValueError):
            app.move_hero(self.g, 0, self.hero["id"], self.far_cell())

    def test_wulfoad_and_de_marbourg_cannot_attack(self):
        for name in ("Wulfoad", "De Marbourg"):
            hero = next(e for e in self.g["entities"] if e.get("name") == name and e["owner"] == 0)
            self.assertFalse(app.hero_can_attack(hero))
            self.assertEqual(app.hero_attack_plan(self.g, hero), {})

    def test_attacking_hero_heals_fully_and_keeps_it_after_reveal(self):
        bundle = app.new_bundle(0, 0, 0, "bases", (app.VAGABONDS, app.EXILES))
        g = bundle["game"]
        g.update(phase="build", active=0, ready=[], passed=[])
        sayn = next(e for e in g["entities"] if e.get("name") == "Sayn" and e["owner"] == 0)
        sayn["pf"] = sayn["max_pf"] - 2
        here = tuple(sayn["pos"])
        spot = next(p for p in app.neighbors(here) if app.free_recruit_cell(g, p))
        app.add_unit(g, 1, "Gobelin", spot)
        app.ensure_draft(bundle)
        draft = bundle["draft"]
        enemy = next(e for e in draft["entities"] if e["owner"] == 1 and tuple(e["pos"]) == spot)
        app.set_hero_attack(draft, 0, sayn["id"], enemy["id"])
        mine = next(e for e in draft["entities"] if e["id"] == sayn["id"])
        self.assertEqual(mine["pf"], mine["max_pf"])
        self.assertEqual(mine["healed_turn"], draft["turn"])
        app.commit_plan(bundle)          # siège 0 valide
        app.commit_plan(bundle)          # siège 1 valide : dévoilement
        self.assertEqual(bundle["game"]["phase"], "move")
        after = next(e for e in bundle["game"]["entities"] if e["id"] == sayn["id"])
        self.assertEqual(after["pf"], after["max_pf"])
        self.assertEqual(after.get("healed_turn"), bundle["game"]["turn"])

    def test_with_multitasking_hero_moves_then_produces(self):
        dest = sorted(app.hero_destinations(self.g, self.hero))[0]
        app.move_hero(self.g, 0, self.hero["id"], dest)
        cell = app.recruitment_slots(self.g, self.hero, 1)[0]
        app.recruit(self.g, 0, self.hero["id"], "Errant", [cell])
        self.assertEqual(app.distance(cell, tuple(self.hero["pos"])), 1)


if __name__ == "__main__":
    unittest.main()


class MageSelectionTests(RulesTest):
    def click(self, g, piece, event_id):
        app.st.session_state.ui_queued_board_event = None
        try:
            app.board_event({"type": "cell_click", "event_id": event_id, "pos": list(piece["pos"])}, g, g)
        except Exception as error:  # st.rerun() hors d'une vraie session
            if "Rerun" not in type(error).__name__:
                raise

    def test_clicking_the_mage_selects_it_alone(self):
        g = self.start((app.EXILES, app.DEFERLANTS))
        app.init_ui()
        mage = app.add_unit(g, 0, app.MOUNTAIN_MAGE, CENTRE)
        goblin = app.add_unit(g, 0, "Gobelin", app.pos_from_coord("C3"))
        tiger = app.add_unit(g, 0, "Tigre des forêts", app.pos_from_coord("E3"))
        self.click(g, goblin, "a")
        self.click(g, tiger, "b")
        self.assertEqual(app.st.session_state.ui_attacker_ids, [goblin["id"], tiger["id"]])
        self.click(g, mage, "c")
        self.assertEqual(app.st.session_state.ui_attacker_ids, [mage["id"]])
        self.click(g, goblin, "d")
        self.assertEqual(app.st.session_state.ui_attacker_ids, [goblin["id"]])


class TitanTests(RulesTest):
    def test_titan_stays_on_the_board_after_the_round(self):
        g = self.start((app.EXILES, app.DEFERLANTS))
        aramil = app.add_unit(g, 0, app.ARAMIL, CENTRE)
        cell_pos = app.titan_cells(g, aramil)[0]
        self.play(app.aramil_summon_titan, aramil["id"], cell_pos)
        titan = next(e for e in g["entities"] if e["name"] == app.TITAN)
        app.end_round(g)
        self.assertIn(titan, g["entities"])
        g.update(phase="move", active=0, passed=[], moving_unit_id=None)
        titan["acted"] = False
        self.assertTrue(app.can_move(g, titan))
