import pathlib
import tempfile
import unittest
from unittest.mock import patch

import app
import journal_parties


def partie_ia(factions=(app.EXILES, app.DEFERLANTS)):
    bundle = app.new_bundle(1, 0, 0, "bases", factions)
    bundle["ai"] = {"seat": 0, "level": "expert"}
    bundle["names"] = {"1": "Testeur"}
    return bundle


def journal_fini(gagnant, plan="A", coups=()):
    return {
        "infos": {"siege_ia": 0, "joueur": "Testeur", "factions": [1, 0], "plan": plan},
        "coups": list(coups), "positions": [], "fin": {"gagnant": gagnant, "tours": 9},
    }


class JournalTests(unittest.TestCase):
    def setUp(self):
        dossier = tempfile.TemporaryDirectory()
        self.addCleanup(dossier.cleanup)
        for nom, valeur in (("DOSSIER", pathlib.Path(dossier.name)), ("_suivi", {}), ("_lectures", {})):
            patcher = patch.object(journal_parties, nom, valeur)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.bundle = partie_ia()

    def coup(self, seq, texte="Attaque", **extra):
        g = self.bundle["game"]
        g["journal"] = [e for e in g.get("journal") or [] if e["seq"] < seq] + [
            {"seq": seq, "round": 1, "owner": 1, "phase": "move", "kind": "melee", "text": texte, **extra}
        ]
        g["fx_seq"] = seq

    def lire(self):
        return journal_parties.lire_toutes()[0]

    def test_each_move_is_written_once_even_after_a_restart(self):
        self.coup(1)
        app.journal_sync(self.bundle, "ia")
        app.journal_sync(self.bundle, "ia")
        journal_parties._suivi.clear()
        self.coup(2)
        app.journal_sync(self.bundle, "ia")
        self.assertEqual([c["seq"] for c in self.lire()["coups"]], [1, 2])
        self.assertEqual(len(journal_parties.lire_toutes()), 1)

    def test_undone_moves_are_removed_when_reading(self):
        self.coup(1, "gardé")
        self.coup(2, "annulé")
        app.journal_sync(self.bundle, "ia")
        self.bundle["game"]["journal"].pop()
        self.bundle["game"]["fx_seq"] = 1
        app.journal_sync(self.bundle, "ia")
        self.coup(2, "rejoué")
        app.journal_sync(self.bundle, "ia")
        self.assertEqual([c["text"] for c in self.lire()["coups"]], ["gardé", "rejoué"])

    def test_write_failure_never_blocks_the_game(self):
        with patch.object(journal_parties, "enregistrer", side_effect=OSError("disque plein")):
            app.journal_sync(self.bundle, "ia")
        self.assertIn("disque plein", app.st.session_state.get("journal_error"))

    def test_archive_can_be_imported_only_once(self):
        self.coup(1)
        app.journal_sync(self.bundle, "ia")
        archive = app.journal_archive()
        for fichier in journal_parties.DOSSIER.iterdir():
            fichier.unlink()
        self.assertEqual(app.journal_import(archive), 1)
        self.assertEqual(app.journal_import(archive), 0)


class LessonTests(unittest.TestCase):
    def test_a_plan_the_player_keeps_beating_is_dropped(self):
        resultats = {"A": [0, 8]}
        choix = [journal_parties.choisir_plan(["A", "B"], resultats, i) for i in range(100)]
        self.assertGreater(choix.count("B"), 80)
        neufs = [journal_parties.choisir_plan(["A", "B"], {}, i) for i in range(100)]
        self.assertGreater(neufs.count("A"), 50)

    def test_only_finished_games_with_the_same_player_and_factions_count(self):
        autre = journal_fini(1)
        autre["infos"]["joueur"] = "Autre"
        inachevee = journal_fini(1)
        inachevee["fin"] = None
        retenues = journal_parties.parties_contre([journal_fini(1), autre, inachevee], "Testeur", 1, 0)
        self.assertEqual(len(retenues), 1)
        self.assertEqual(journal_parties.parties_contre([journal_fini(1)], "Testeur", 1, 2), [])

    def test_units_are_weighted_by_what_they_earned(self):
        def frappe(camp, acteur, victime, proprietaire):
            return {"owner": camp, "kind": "melee", "actor_name": acteur,
                    "hits": [{"name": victime, "owner": proprietaire, "damage": 20.0}]}
        coups = [
            {"owner": 0, "kind": "recruit", "text": "Recrute Dragon (A1)"},
            {"owner": 0, "kind": "recruit", "text": "Recrute 2 × Tigre des forêts (A1, A2)"},
            frappe(0, "Dragon", "Déferlant", 1),
            frappe(1, "Déferlant", "Tigre des forêts", 0),
        ]
        unites = journal_parties.lecons([journal_fini(1, coups=coups)], lambda *_: 2000.0)["unites"]
        self.assertGreater(unites["Dragon"], 1.0)
        self.assertLess(unites["Tigre des forêts"], 1.0)


class MctsTests(unittest.TestCase):
    def test_simulated_turns_keep_what_the_ai_knows_about_the_player(self):
        bundle = partie_ia()
        bundle["ai"].update(mcts=True, memoire={"plan": "de rechange"})
        bundle["game"]["active"] = bundle["game"]["first"] = 0
        plans = []
        production = app.ai_production

        def espion(draft, me, level):
            plans.append((getattr(app._AI_MCTS, "inside", False), me, app.ai_memoire(me).get("plan")))
            return production(draft, me, level)

        with patch.object(app, "ai_production", espion), patch.object(app, "MCTS_MAX_ROLLOUTS", 4):
            app.ai_take_turn(bundle)
        self.assertIn((True, 0, "de rechange"), plans)    # dans les simulations
        self.assertIn((True, 1, None), plans)              # l'adversaire simulé, sans mémoire
        self.assertEqual(plans[-1], (False, 0, "de rechange"))  # production réelle


class TacticTests(unittest.TestCase):
    def setUp(self):
        self.bundle = partie_ia()
        g = self.g = self.bundle["game"]
        g["phase"], g["active"], g["ready"], g["passed"] = "move", 0, [], []
        g["entities"] = [e for e in g["entities"] if e["kind"] == "base"]

    def test_shooter_advances_then_shoots(self):
        archer = app.add_unit(self.g, 0, "Dragon", app.pos_from_coord("H8"))
        cible = app.add_unit(self.g, 1, "Tigre des forêts", app.pos_from_coord("H12"))
        gap = app.distance(tuple(archer["pos"]), tuple(cible["pos"]))
        self.assertGreater(gap, app.UNITS["Dragon"]["range"])
        self.assertTrue(app.ai_tactic_step(self.bundle, 0, "expert"))
        after = {e["id"]: e for e in self.bundle["game"]["entities"]}
        self.assertNotIn(cible["id"], after)
        self.assertEqual(after[archer["id"]]["pf"], archer["pf"])

    def test_passing_during_a_dwarf_rally_gives_the_turn_back(self):
        nain = app.add_unit(self.g, 0, "Nain des montagnes", app.pos_from_coord("H8"))
        app.add_unit(self.g, 1, "Tigre des forêts", app.pos_from_coord("H14"))
        self.g["dwarf_rally"] = {"owner": 0, "ids": [nain["id"]], "turn": self.g["turn"]}
        app.game_action(self.bundle, app.pass_turn)
        self.assertEqual(self.bundle["game"]["active"], 1)

    def test_fast_paths_respect_sea_and_mountains(self):
        for name in ("Tigre des forêts", "Dragon"):
            for start in ("E4", "K8", "T15"):
                unit = app.add_unit(self.g, 0, name, next(
                    p for p in app.neighbors(app.pos_from_coord(start))
                    if app.at(self.g, p) is None and not app.blocked(self.g, p)
                ))
                costs, routes = app.paths(self.g, unit)
                for pos, route in routes.items():
                    kinds = [app.terrain(self.g, p) for p in route[1:]]
                    if app.is_flying(unit):
                        self.assertEqual(costs[pos], len(kinds))
                    else:
                        self.assertNotIn("sea", kinds)
                        self.assertEqual(costs[pos], sum(2 if k == "mountain" else 1 for k in kinds))


if __name__ == "__main__":
    unittest.main()
