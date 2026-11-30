import json
from pathlib import Path
import socket
import tempfile
import unittest
from unittest.mock import patch

from test_playback_and_scene import Studio
from server import PanelServer


class ModelSlotsTests(unittest.TestCase):
    def setUp(self):
        runtime = patch("server.live2d_runtime.require_runtime")
        runtime.start()
        self.addCleanup(runtime.stop)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.panel = PanelServer(0, Studio(self.folder / "profile"), primary=True)
        self.addCleanup(self.panel.server_close)
        self.addCleanup(self.panel.close_slots)
        self.addCleanup(lambda: self.panel.studio.active_package and self.panel.studio.active_package.cleanup())
        self.models = []
        for name in ("first", "second"):
            model = self.folder / name
            model.mkdir()
            (model / "mesh.moc3").write_bytes(b"MOC3example")
            (model / "color.png").write_bytes(b"\x89PNG\r\n\x1a\ntexture")
            entry = model / (name + ".model3.json")
            entry.write_text(json.dumps({"Version": 3,
                                         "FileReferences": {"Moc": "mesh.moc3", "Textures": ["color.png"]}}), "utf-8")
            self.models.append(entry)

    def test_replacing_a_slot_does_not_replace_other_models_or_applied_wallpapers(self):
        panel = self.panel
        panel.studio.import_selected_model(self.models[0])
        panel.set_slot(1, self.models[1])
        panel.set_slot(7, self.models[0])
        wallpaper = panel.open_wallpaper(5, None)
        self.addCleanup(panel.close_wallpaper, wallpaper["id"])
        applied = panel.wallpapers[wallpaper["id"]][1]
        panel.position_slot(1, {"x": -.3})
        panel.set_slot(1, None)
        self.assertEqual([row["slot"] for row in panel.model_slots()], [7])
        self.assertEqual([row["slot"] for row in applied.model_slots()], [1, 7])
        self.assertEqual(applied.model_slots()[0]["placement"]["x"], .27)
        self.assertEqual(panel.studio.model_record, applied.studio.model_record)

    def test_persistent_slots_restore_and_reject_bad_placements(self):
        panel = self.panel
        panel.set_slot(3, self.models[0])
        original = panel.model_slots()[0]["placement"]
        with self.assertRaises(ValueError):
            panel.position_slot(3, {"x": float("nan")})
        self.assertEqual(panel.model_slots()[0]["placement"], original)
        panel.position_slot(3, {"rotation": 90})
        panel.close_slots()
        panel.restore_slots()
        self.assertEqual(panel.model_slots()[0]["placement"]["rotation"], 90)

    def test_instances_never_share_a_fixed_port_on_windows(self):
        if not hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.skipTest("Windows binding semantics")
        with self.assertRaises(OSError):
            PanelServer(self.panel.server_port, self.panel.studio)

    def test_full_scene_capacity_and_slot_replacement(self):
        panel = self.panel
        panel.studio.import_selected_model(self.models[0])
        for slot in range(1, 8):
            panel.set_slot(slot, self.models[slot % 2])
        slots = panel.model_slots()
        self.assertEqual([row["slot"] for row in slots], list(range(1, 8)))
        self.assertEqual(len({row["port"] for row in slots}), 7)
        with self.assertRaises(ValueError):
            panel.set_slot(8, self.models[0])
        panel.set_slot(4, self.models[1])
        after = panel.model_slots()
        self.assertNotEqual(slots[3]["port"], after[3]["port"])
        self.assertEqual(slots[:3] + slots[4:], after[:3] + after[4:])


if __name__ == "__main__":
    unittest.main()
