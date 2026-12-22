import copy
import json
import socket
import ssl
import time
import unittest
from unittest.mock import patch

import httpx
from azure.core.credentials import AccessToken
from azure.identity import CredentialUnavailableError

import app
import astra


class AstraIntegrationTests(unittest.TestCase):
    def setUp(self):
        app.st.session_state.clear()
        self.bundle = app.new_bundle(
            0, 0, 0, "bases", (app.EXILES, app.DEFERLANTS)
        )
        self.bundle["ai"] = {"seat": 0, "level": "astra"}

    def test_observation_excludes_private_opponent_data_and_invisible_units(self):
        game = self.bundle["game"]
        game["players"][1]["gold"] = 987654321
        game["players"][1]["private_marker"] = "PRIVATE_PLAYER"
        self.bundle["committed"] = {"secret_plan": "PRIVATE_PLAN"}
        invisible = copy.deepcopy(game["entities"][-1])
        invisible["id"] = 99999
        game["entities"].append(invisible)
        with patch.object(app, "visible_to_player", side_effect=lambda g, p, me: p["id"] != 99999):
            observation = app.astra_observation(self.bundle, 0)
        encoded = json.dumps(observation, ensure_ascii=False)
        self.assertNotIn("987654321", encoded)
        self.assertNotIn("PRIVATE_PLAYER", encoded)
        self.assertNotIn("PRIVATE_PLAN", encoded)
        self.assertNotIn("99999", encoded)

    def test_model_commits_a_real_production_plan(self):
        game = self.bundle["game"]
        source = app.ai_build_sources(game, 0)[0]
        action = None
        for pos in app.ai_build_positions(game, 0, source, "Petite grotte", app.ai_params("expert")):
            if app.ai_try(game, app.build, 0, source["id"], "Petite grotte", pos, False):
                action = {
                    "action": "build", "source": source["id"], "name": "Petite grotte",
                    "cell": app.coord(pos), "accelerated": False,
                }
                break
        self.assertIsNotNone(action)
        app.st.session_state.bundle = self.bundle
        with patch.object(astra, "choose_action", side_effect=[action, {"action": "commit"}]), \
                patch.object(app, "bump_ui"):
            app.astra_autoplay(self.bundle, self.bundle["ai"])
        result = app.st.session_state.bundle
        self.assertEqual(result["game"]["active"], 1)
        self.assertTrue(any(e["name"] == "Petite grotte" for e in result["committed"]["entities"]))
        self.assertFalse(app.st.session_state.get("astra_error"))

    def test_invalid_action_stops_without_passing_or_changing_game(self):
        app.st.session_state.bundle = self.bundle
        before = copy.deepcopy(self.bundle)
        with patch.object(astra, "choose_action", return_value={"action": "build", "source": -1}):
            app.astra_autoplay(self.bundle, self.bundle["ai"])
        self.assertEqual(app.st.session_state.bundle, before)
        self.assertTrue(app.st.session_state.get("astra_error"))

    def test_move_is_applied_by_the_game_engine(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        base = next(e for e in game["entities"] if e["owner"] == 0)
        position = next(
            pos for pos in app.neighbors(tuple(base["pos"]))
            if app.at(game, pos) is None and not app.blocked(game, pos)
        )
        unit = app.add_unit(game, 0, "Tigre des forêts", position)
        destinations, _ = app.move_preview(game, unit)
        destination = next(iter(destinations))
        app.astra_apply_action(
            self.bundle, 0,
            {"action": "move", "unit": unit["id"], "cell": app.coord(destination)},
        )
        self.assertEqual(tuple(app.entity(self.bundle["game"], unit["id"])["pos"]), destination)

    def test_target_must_be_visible(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        enemy = next(e for e in game["entities"] if e["owner"] == 1)
        own = next(e for e in game["entities"] if e["owner"] == 0)
        with patch.object(app, "visible_to_player", return_value=False):
            with self.assertRaisesRegex(ValueError, "visible"):
                app.astra_apply_action(
                    self.bundle, 0,
                    {"action": "ranged", "unit": own["id"], "target": enemy["id"]},
                )

    def test_astra_mutates_mage_in_production(self):
        game = self.bundle["game"]
        game["players"][0]["age"] = 2
        game["players"][0]["upgrades"].append(app.ARAMIL_UPGRADE)
        mage = app.add_unit(game, 0, app.MOUNTAIN_MAGE, app.pos_from_coord("M8"))
        app.astra_apply_action(self.bundle, 0, {"action": "mutate", "unit": mage["id"]})
        transformed = app.entity(self.bundle["draft"], mage["id"])
        self.assertEqual(transformed["name"], app.ARAMIL)
        self.assertEqual(transformed["wait"], 1)

    def test_astra_mutates_mage_during_movement(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        game["players"][0]["age"] = 2
        game["players"][0]["upgrades"].append(app.ARAMIL_UPGRADE)
        mage = app.add_unit(game, 0, app.MOUNTAIN_MAGE, app.pos_from_coord("M8"))
        app.add_unit(game, 1, "Déferlant", app.pos_from_coord("N8"))
        app.astra_apply_action(self.bundle, 0, {"action": "mutate", "unit": mage["id"]})
        self.assertEqual(mage["name"], app.ARAMIL)
        self.assertEqual(mage["wait"], 2)

    def test_mage_slow_reduces_movement_before_and_after_spending(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        mage = app.add_unit(game, 0, app.MOUNTAIN_MAGE, app.pos_from_coord("M8"))
        enemy = app.add_unit(game, 1, "Déferlant", app.pos_from_coord("M9"))
        app.astra_apply_action(
            self.bundle, 0,
            {"action": "mage_spell", "unit": mage["id"], "spell": "slow", "targets": [enemy["id"]]},
        )
        self.assertEqual(enemy["slow_until_turn"], game["turn"] + 1)
        observation = app.astra_observation(self.bundle, 0)
        self.assertEqual(
            next(piece for piece in observation["entities"] if piece["id"] == enemy["id"])["slow_until_turn"],
            game["turn"] + 1,
        )
        self.assertEqual(app.remaining_actions(game, enemy), app.UNITS[enemy["name"]]["move"] - 2)
        enemy["movement_spent_turn"] = game["turn"]
        enemy["movement_spent"] = 1
        self.assertEqual(app.remaining_actions(game, enemy), 0)
        enemy["movement_spent"] = 0
        game["turn"] = enemy["slow_until_turn"] + 1
        self.assertEqual(app.remaining_actions(game, enemy), app.UNITS[enemy["name"]]["move"])

    def test_mage_spell_cannot_target_hidden_units(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        mage = app.add_unit(game, 0, app.MOUNTAIN_MAGE, app.pos_from_coord("M8"))
        enemy = app.add_unit(game, 1, "Déferlant", app.pos_from_coord("M9"))
        with patch.object(app, "visible_to_player", return_value=False):
            with self.assertRaisesRegex(ValueError, "visible"):
                app.astra_apply_action(
                    self.bundle, 0,
                    {"action": "mage_spell", "unit": mage["id"], "spell": "damage", "targets": [enemy["id"]]},
                )
        self.assertFalse(mage["acted"])

    def test_mage_damage_respects_cooldown(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        mage = app.add_unit(game, 0, app.MOUNTAIN_MAGE, app.pos_from_coord("M8"))
        enemy = app.add_unit(game, 1, "Déferlant", app.pos_from_coord("M9"))
        enemy["pf"] = enemy["max_pf"] = 4
        spell = {"action": "mage_spell", "unit": mage["id"], "spell": "damage", "targets": [enemy["id"]]}
        app.astra_apply_action(self.bundle, 0, spell)
        self.assertEqual(enemy["pf"], 2)
        game["active"] = 0
        mage["acted"] = False
        with self.assertRaisesRegex(ValueError, "recharge"):
            app.astra_apply_action(self.bundle, 0, spell)

    def test_aramils_titan_and_dwarf_rally(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        aramil = app.add_unit(game, 0, app.ARAMIL, app.pos_from_coord("M8"))
        app.add_unit(game, 1, "Déferlant", app.pos_from_coord("N8"))
        titan_pos = next(pos for pos in app.titan_cells(game, aramil))
        app.astra_apply_action(
            self.bundle, 0, {"action": "summon_titan", "unit": aramil["id"], "cell": app.coord(titan_pos)}
        )
        self.assertTrue(any(e["name"] == app.TITAN for e in game["entities"]))
        self.assertEqual(aramil["next_spell_turn"], game["turn"] + 2)
        game["active"] = 0
        ally = app.add_unit(game, 0, app.TIGER, app.pos_from_coord("M10"))
        game["dwarf_rally"] = {"owner": 0, "ids": [ally["id"]], "turn": game["turn"]}
        self.assertEqual(app.astra_observation(self.bundle, 0)["dwarf_rally"], [ally["id"]])
        app.astra_apply_action(self.bundle, 0, {"action": "end_dwarf_rally"})
        self.assertNotIn("dwarf_rally", game)

    def test_aramils_burn_destroys_visible_enemy_building(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        aramil = app.add_unit(game, 0, app.ARAMIL, app.pos_from_coord("M8"))
        target = app.add_entity(game, 1, "Mare", "building", app.pos_from_coord("M9"), 3)
        app.add_unit(game, 1, "Déferlant", app.pos_from_coord("N8"))
        app.astra_apply_action(
            self.bundle, 0, {"action": "aramils_burn", "unit": aramil["id"], "targets": [target["id"]]}
        )
        self.assertNotIn(target, game["entities"])

    def test_goblin_can_deposit_loot_by_crossing_an_allied_base(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        game["terrain"] = {}
        home = app.pos_from_coord("M8")
        app.add_entity(game, 0, "Habitations", "base", home, 2)
        goblin = app.add_unit(game, 0, app.GOBLIN, app.pos_from_coord("M9"))
        goblin["loot"] = {"gold": 125, "mana": 1}
        app.add_unit(game, 1, "Déferlant", app.pos_from_coord("N10"))
        before = game["players"][0]["gold"]
        app.astra_apply_action(
            self.bundle, 0,
            {"action": "move_path", "unit": goblin["id"], "cells": ["M8", "L8"]},
        )
        self.assertEqual(game["players"][0]["gold"], before + 125)
        self.assertEqual(game["players"][0]["mana"], 1)
        self.assertNotIn("loot", goblin)

    def test_astra_observes_its_power_status_and_unit_abilities(self):
        game = self.bundle["game"]
        game["phase"] = "move"
        mage = app.add_unit(game, 0, app.ARAMIL, app.pos_from_coord("M8"))
        mage["next_spell_turn"] = 3
        goblin = app.add_unit(game, 0, app.GOBLIN, app.pos_from_coord("M9"))
        goblin["loot"] = {"gold": 125, "mana": 0}
        observation = app.astra_observation(self.bundle, 0)
        observed = {piece["id"]: piece for piece in observation["entities"]}
        self.assertEqual(observed[mage["id"]]["next_spell_turn"], 3)
        self.assertEqual(observed[goblin["id"]]["loot"]["gold"], 125)
        self.assertIn(app.ARAMIL, observation["units"])
        self.assertIn(app.GOBLIN, observation["unit_abilities"])


class AstraTransportTests(unittest.TestCase):
    env = {
        "LAST_WAR_AZURE_ENDPOINT": "https://example.services.ai.azure.com/openai/v1",
        "LAST_WAR_AZURE_DEPLOYMENT": "model",
    }

    def setUp(self):
        credential_patch = patch.object(astra, "AzureCliCredential")
        credential_class = credential_patch.start()
        self.addCleanup(credential_patch.stop)
        self.credential = credential_class.return_value.__enter__.return_value
        self.credential.get_token_info.return_value = AccessToken("test-token", int(time.time()) + 3600)
        env_patch = patch.dict("os.environ", self.env, clear=True)
        env_patch.start()
        self.addCleanup(env_patch.stop)

    def test_dns_failure_reports_the_problem_without_exposing_details(self):
        def fail(_client, request, **kwargs):
            try:
                raise socket.gaierror("private details")
            except socket.gaierror as exc:
                raise httpx.ConnectError("connection failed", request=request) from exc

        with patch.object(httpx.Client, "send", autospec=True, side_effect=fail):
            with self.assertRaisesRegex(astra.AstraError, "DNS") as error:
                astra.choose_action({})
            self.assertNotIn("private details", str(error.exception))

    def test_certificate_failure_is_reported_without_disabling_tls(self):
        def fail(_client, request, **kwargs):
            try:
                raise ssl.SSLCertVerificationError("private details")
            except ssl.SSLCertVerificationError as exc:
                raise httpx.ConnectError("connection failed", request=request) from exc

        with patch.object(httpx.Client, "send", autospec=True, side_effect=fail):
            with self.assertRaisesRegex(astra.AstraError, "certificat") as error:
                astra.choose_action({})
            self.assertNotIn("private details", str(error.exception))

    def test_only_azure_endpoint_is_accepted(self):
        with patch.dict("os.environ", {"LAST_WAR_AZURE_ENDPOINT": "https://example.com/openai/v1"}):
            with self.assertRaises(astra.AstraError):
                astra.choose_action({})
        self.credential.get_token_info.assert_not_called()

    def test_response_uses_cli_token_and_disables_storage(self):
        payload = {
            "output": [{"type": "message", "content": [
                {"type": "output_text", "text": '{"action":"commit"}'}
            ]}]
        }
        def respond(client, request, **kwargs):
            self.assertFalse(client.follow_redirects)
            self.assertTrue(client.trust_env)
            self.assertEqual(str(request.url), "https://example.services.ai.azure.com/openai/v1/responses")
            self.assertEqual(request.headers["authorization"], "Bearer test-token")
            self.assertNotIn("api-key", request.headers)
            body = json.loads(request.content)
            self.assertFalse(body["store"])
            self.assertEqual(body["model"], "model")
            self.assertEqual(json.loads(body["input"][1]["content"]), {"turn": 1})
            return httpx.Response(200, json=payload, request=request)

        with patch.object(httpx.Client, "send", autospec=True, side_effect=respond):
            self.assertEqual(astra.choose_action({"turn": 1}), {"action": "commit"})
        self.credential.get_token_info.assert_called_once()
        self.assertEqual(self.credential.get_token_info.call_args.args[0], "https://ai.azure.com/.default")

    def test_cli_authentication_failure_has_actionable_message(self):
        self.credential.get_token_info.side_effect = CredentialUnavailableError("private details")
        with patch.object(httpx.Client, "send", autospec=True) as send:
            with self.assertRaisesRegex(astra.AstraError, "az login") as error:
                astra.choose_action({})
        send.assert_not_called()
        self.assertNotIn("private details", str(error.exception))

    def test_redirect_is_not_followed(self):
        def redirect(_client, request, **kwargs):
            return httpx.Response(307, headers={"location": "https://example.com/"}, request=request)

        with patch.object(httpx.Client, "send", autospec=True, side_effect=redirect) as send:
            with self.assertRaisesRegex(astra.AstraError, "HTTP 307"):
                astra.choose_action({})
        self.assertEqual(send.call_count, 1)

    def test_oversized_response_is_rejected(self):
        def respond(_client, request, **kwargs):
            return httpx.Response(200, content=b"x" * (2 * 1024 * 1024 + 1), request=request)

        with patch.object(httpx.Client, "send", autospec=True, side_effect=respond):
            with self.assertRaisesRegex(astra.AstraError, "trop volumineuse"):
                astra.choose_action({})

    def test_interrupted_response_reports_network_failure(self):
        class InterruptedStream(httpx.SyncByteStream):
            def __iter__(self):
                raise httpx.ReadError("private details")
                yield b""

        def respond(_client, request, **kwargs):
            return httpx.Response(200, stream=InterruptedStream(), request=request)

        with patch.object(httpx.Client, "send", autospec=True, side_effect=respond):
            with self.assertRaisesRegex(astra.AstraError, "Impossible de joindre") as error:
                astra.choose_action({})
        self.assertNotIn("private details", str(error.exception))


if __name__ == "__main__":
    unittest.main()
