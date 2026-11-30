from pathlib import Path
from io import BytesIO
import json
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "panel"))
from desktop_library import portable_layers
from server import Handler, Studio


class PlaybackTests(unittest.TestCase):
    def setUp(self):
        timers = patch("server.threading.Timer")
        timers.start()
        self.addCleanup(timers.stop)
        profile = tempfile.TemporaryDirectory()
        self.addCleanup(profile.cleanup)
        outfits = [
            {
                "id": ident, "flag": f"outfit-{ident}", "name": f"Outfit {ident}",
                "actions": [{"id": ident * 10, "flag": f"motion-{ident}", "name": "Motion", "duration": 2}],
                "expressions": [{"id": ident * 10, "flag": f"face-{ident}", "name": "Face"}],
            }
            for ident in (1, 2)
        ]
        voices = [
            {"id": ident * 10, "flag": f"voice-{ident}", "name": "Voice", "duration": 1, "costumeIds": [ident]}
            for ident in (1, 2)
        ]
        self.studio = Studio()
        self.studio.saved = {"roles": {}}
        self.studio.state_path = Path(profile.name) / "state.json"
        self.studio.activate_role(Path(profile.name), {"id": "role"}, {
            "id": "role", "costumes": outfits, "voices": voices,
        })

    def make_due(self, *tracks):
        for track in tracks:
            self.studio.repeat_at[track] = (time.monotonic() - 1, self.studio.jobs[track])

    def test_indexed_role_preview_uses_the_source_lip_sync_group(self):
        catalog = self.studio.catalog("role")
        catalog["directory"] = "."
        costume = catalog["costumes"][0]
        costume.update(file="unzen.model3.json", actions=[], expressions=[])
        path = self.studio.root("role") / costume["file"]
        source = {
            "FileReferences": {"Moc": "unzen.moc3", "Textures": ["unzen.png"], "Motions": {"Start": [{}]}},
            "Groups": [{"Target": "Parameter", "Name": "LipSync", "Ids": ["ParamMouthOpenY2"]}],
            "Controllers": {"LipSync": {"Items": [{"Id": "ParamMouthOpenY"}]}},
        }
        path.write_text(json.dumps(source), encoding="utf-8")
        preview = self.studio.preview("role", costume["id"])
        self.assertEqual(preview["pageMouthIds"], ["ParamMouthOpenY2"])
        self.assertEqual(preview["Groups"], source["Groups"])
        del source["Groups"]
        path.write_text(json.dumps(source), encoding="utf-8")
        self.assertEqual(self.studio.preview("role", costume["id"])["pageMouthIds"], ["ParamMouthOpenY"])

    def test_indexed_role_preview_accepts_missing_start_and_partial_fades(self):
        catalog = self.studio.catalog("role")
        catalog.update(directory=".", motionFadePolicy="source")
        costume = catalog["costumes"][0]
        costume.update(file="unzen.model3.json", actions=[{"id": 2, "file": "touch.json", "fadeOut": 400}], expressions=[])
        path = self.studio.root("role") / costume["file"]
        source = {"FileReferences": {"Moc": "unzen.moc3", "Textures": ["unzen.png"],
                                     "Motions": {"idle": [{"File": "idle.json", "FadeInTime": 0.25}]}}}
        path.write_text(json.dumps(source), encoding="utf-8")
        preview = self.studio.preview("role", costume["id"])
        self.assertEqual(preview["FileReferences"]["Motions"], {
            "Idle": [{"File": "/assets/role/idle.json", "FadeInTime": 0.25}],
            "page_2": [{"File": "/assets/role/touch.json", "FadeOutTime": 0.4}],
        })

    def test_workshop_birthday_is_global_and_validated(self):
        for invalid in ("02-30", "2-09", "13-01", None):
            with self.assertRaises(ValueError):
                self.studio.preference("workshopBirthday", invalid)
        self.assertEqual(self.studio.preference("workshopBirthday", "02-29")["workshopBirthday"], "02-29")
        self.assertEqual(json.loads(self.studio.state_path.read_text(encoding="utf-8"))["workshopBirthday"], "02-29")
        self.assertNotIn("workshopBirthday", self.studio.settings())
        self.assertEqual(self.studio.preference("workshopBirthday", "")["workshopBirthday"], "")

    def test_workshop_birthday_route_accepts_empty_and_workshop_model_states(self):
        handler = SimpleNamespace(
            path="/api/preference",
            server=SimpleNamespace(studio=self.studio, server_port=0),
            respond=lambda status, body: (status, body),
        )
        original_role = self.studio.current
        for role, preview in ((None, None), (original_role, {})):
            with self.subTest(role=role):
                self.studio.current = role
                self.studio.plain_preview = preview
                data = json.dumps({"key": "workshopBirthday", "value": "02-29"}).encode()
                handler.headers = {"X-Studio-Request": "1", "Content-Length": str(len(data))}
                handler.rfile = BytesIO(data)
                status, body = Handler.do_POST(handler)
                self.assertEqual(status, 200)
                self.assertEqual(body["workshopBirthday"], "02-29")

    def test_due_tracks_use_the_new_outfit_even_if_action_timer_fires_first(self):
        studio = self.studio
        with studio.lock:
            for track in ("action", "expression", "voice", "costume"):
                studio.operate(track, loop=True, randomize=True)
            studio.events.clear()
            self.make_due("action", "expression", "voice", "costume")
            studio.repeat("action", studio.jobs["action"])
            events = [event for event in studio.events if event["type"] in ("selection", "play")]
            self.assertEqual([event["type"] for event in events], ["selection", "play", "play", "play"])
            self.assertEqual(events[0]["state"]["settings"]["costume"], 2)
            self.assertEqual([(event["data"]["kind"], event["data"]["item"]["id"]) for event in events[1:]],
                             [("voice", 20), ("expression", 20), ("action", 20)])
            self.assertTrue(all(studio.looping.values()))

    def test_action_loop_plays_the_configured_performances_in_order(self):
        studio = self.studio
        with studio.lock:
            studio.settings()["performanceEnabled"] = True
            studio.settings()["performanceGroups"]["outfit-1"] = [
                {"id": "face", "name": "First", "tracks": {"expression": "face-1"}},
                {"id": "motion", "name": "Second", "tracks": {"action": "motion-1"}},
            ]
            studio.operate("action", loop=True, randomize=True)
            self.make_due("action")
            studio.repeat("action", studio.jobs["action"])
            shows = [event["data"]["tracks"] for event in studio.events if event["type"] == "performance"]
            self.assertEqual([list(tracks) for tracks in shows], [["expression"], ["action"]])
            self.assertTrue(studio.looping["action"])


class SceneTests(unittest.TestCase):
    def test_old_scenes_default_to_upright_and_preserve_saved_rotation(self):
        common = {"opacity": 1, "visible": True, "scale": 1, "x": 0, "y": 0}
        scene = [
            {"id": "background", "kind": "background", **common},
            {"id": "character", "kind": "character", **common},
            {"id": "photo", "kind": "image", "media": "photo", "rotation": -49, **common},
        ]
        self.assertEqual([layer["rotation"] for layer in portable_layers(scene)], [0, 0, -49])


if __name__ == "__main__":
    unittest.main()
