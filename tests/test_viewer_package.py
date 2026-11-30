import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "panel"))
import role_package
import viewer_package
import viewer_workbench


class ViewerPackageTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parent)
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.model = "1" * 32 + ".bin3"
        self.moc = "2" * 32 + ".bin3"
        self.texture = "3" * 32 + ".bin3"
        self.motion = "4" * 32 + ".bin3"
        self.sound = "5" * 32 + ".bin3"
        self.config = {"fileId": "123456", "metaData": "test", "lpkFile": "123456.lpk", "title": "Workshop"}

    def make_lpk(self, path, mode="STD2_0", visual=None, encryption_flag="true"):
        model = {"Version": 3, "HitAreas": [{"Id": "Face", "Name": "Head", "Motion": "TapHead"}], "FileReferences": {
            "Moc": visual or self.moc, "Textures": [self.texture],
            "Motions": {"TapHead": [{"File": self.motion, "Sound": self.sound, "Text": "Hello"}],
                        "Ignored": [{"File": "script.cmd"}]},
        }}
        meta = {"type": mode, "id": "1234", "name": "Sample", "encrypt": encryption_flag,
                "list": [{"costume": [{"path": self.model}]}]}
        with ZipFile(path, "w") as archive:
            archive.writestr(viewer_package.META, json.dumps(meta))
            for name, data in ((self.model, json.dumps(model).encode()), (self.moc, b"MOC3example"),
                               (self.texture, b"\x89PNG\r\n\x1a\nexample"), (self.motion, b'{"Version": 3}'),
                               (self.sound, b"RIFF\0\0\0\0WAVE"), ("script.cmd", b"echo inert")):
                seed = "1234" + (self.config["fileId"] if mode == "STM_1_0" else "") + name
                if mode == "STM_1_0":
                    seed += self.config["metaData"]
                archive.writestr(name, viewer_package.decode_chunk(data, viewer_package.member_mask(seed)))

    def test_workbench_reuses_native_events_and_exported_audio(self):
        source = self.root / "workbench.lpk"
        self.make_lpk(source)
        output = self.root / "output"
        entry, _ = viewer_package.lpk_preview(source, output)
        descriptor = json.loads((output / "viewer.json").read_bytes())
        _, _, catalog, _, preview = role_package.inspect_plain_model(entry)
        model = descriptor["models"][descriptor["initial"]]
        model["expressions"].extend([{"Name": "smile", "File": "real"}, {"Name": "config", "File": "wrong"}])
        model["resources"].update(real="expression.json", wrong="display-info.json")
        (output / "expression.json").write_text('{"Type":"Live2D Expression","Parameters":[]}')
        (output / "display-info.json").write_text('{"Version":3,"Parameters":[{"Id":"P","Name":"Test"}]}')
        self.assertEqual(viewer_workbench.catalog_controls(descriptor, catalog, output), {1: preview})
        self.assertFalse(catalog["renderOnly"])
        costume, = catalog["costumes"]
        action, = costume["actions"]
        self.assertEqual(action["viewerEvent"], {"group": "TapHead", "index": 0})
        self.assertEqual(action["triggerTypes"], ["tap"])
        expression, = costume["expressions"]
        self.assertEqual((expression["name"], expression["fileType"]), ("smile", ".exp3.json"))
        voice, = catalog["voices"]
        self.assertEqual(voice["caption"], "Hello")
        self.assertTrue((output / voice["file"]).is_file())

    def test_workbench_distinguishes_shared_clip_triggers_by_event(self):
        source = self.root / "triggers.lpk"
        self.make_lpk(source)
        output = self.root / "triggers"
        entry, _ = viewer_package.lpk_preview(source, output)
        graph = json.loads((output / "viewer.json").read_bytes())
        _, _, catalog, _, _ = role_package.inspect_plain_model(entry)
        model = graph["models"][graph["initial"]]
        model["id"] = "actor"
        model["groups"]["Shared"] = [{"Name": name, "File": self.motion}
                                     for name in ("click", "rub", "move", "hold", "select", "parameter", "area", "manual")]
        model["groups"]["Menu"] = [{"Choices": [{"NextMtn": "Shared:select"}]}]
        model["dragParams"] = [
            {"Id": "rub", "HitArea": "Prop", "Type": 1, "MaxMtn": "Shared:rub"},
            {"Id": "move", "HitArea": "Prop", "MinMtn": "Shared:move", "EndMtn": "Shared:click"},
            {"Id": "hold", "HitArea": "Prop", "Type": 2, "EndMtn": "Shared:hold"},
        ]
        model["controllers"]["ParamTrigger"] = {"Items": [{"Id": "Param", "Items": [{"Value": 1, "Motion": "Shared:parameter"}]}]}
        model["controllers"]["AreaTrigger"] = {"Items": [
            {"TargetArea": "Move", "TriggerAreas": ["Prop"], "EnterMtn": "Shared:area"},
            {"Enabled": False, "TargetArea": "Move", "TriggerAreas": ["Prop"], "EnterMtn": "Shared:manual"},
        ]}
        graph["models"]["overlay"] = {
            "id": "actor_hits", "areas": [{"Id": "HitId", "Name": "Prop", "Motion": "tap_prop"}],
            "groups": {"tap_prop": [{"Command": "start_mtn actor Shared:click"}]},
        }
        viewer_workbench.catalog_controls(graph, catalog, output)
        actions = catalog["costumes"][0]["actions"]
        types = {item["name"]: item["triggerTypes"] for item in actions if item["viewerEvent"]["group"] == "Shared"}
        self.assertEqual(types, {"click": ["tap", "drag"], "rub": ["swipe"], "move": ["drag"],
                                 "hold": ["hold"], "select": ["menu"], "parameter": ["parameter"],
                                 "area": ["area"], "manual": []})

    def test_workbench_lists_authored_idle_variations_and_hides_native_schedules(self):
        source = self.root / "motion-groups.lpk"
        self.make_lpk(source)
        output = self.root / "motion-groups"
        entry, _ = viewer_package.lpk_preview(source, output)
        descriptor = json.loads((output / "viewer.json").read_bytes())
        _, _, catalog, _, _ = role_package.inspect_plain_model(entry)
        model = descriptor["models"][descriptor["initial"]]
        groups = ("Idle", "Idle#1", "Start", "Tick", "Tick2", "Leave30_10_20",
                  "idle1", "idle14", "Tick61", "leave2")
        for group in groups:
            model["groups"][group] = [{"File": self.motion}]
        viewer_workbench.catalog_controls(descriptor, catalog, output)
        self.assertEqual([row["viewerEvent"]["group"] for row in catalog["costumes"][0]["actions"]],
                         ["TapHead", "idle1", "idle14", "Tick61", "leave2"])
        self.assertTrue(viewer_workbench.automatic_motion_group("leave_30_10_20", modern=False))

    def test_standalone_lpk_keeps_declared_interactions(self):
        lpk = self.root / "sample.lpk"
        self.make_lpk(lpk)
        entry, name = viewer_package.lpk_preview(lpk, self.root / "output")
        _, role, _, assets, _ = role_package.inspect_plain_model(entry)
        self.assertTrue(role["renderOnly"])
        self.assertEqual(name, "Sample")
        refs = json.loads(entry.read_bytes())["FileReferences"]
        self.assertEqual(assets, {refs["Moc"], *refs["Textures"]})
        self.assertEqual((entry.parent / refs["Moc"]).read_bytes(), b"MOC3example")
        graph = json.loads((entry.parent / "viewer.json").read_bytes())
        model = graph["models"][graph["initial"]]
        self.assertEqual(model["areas"][0]["Motion"], "TapHead")
        self.assertEqual(set(model["resources"]), {self.motion, self.sound})
        self.assertTrue(model["resources"][self.sound].endswith(".wav"))
        self.assertFalse((entry.parent / "script.cmd").exists())

    def test_wpk_pairs_nested_model_and_config(self):
        lpk = self.root / "123456.lpk"
        self.make_lpk(lpk, "STM_1_0")
        with self.assertRaisesRegex(ValueError, "config.json"):
            viewer_package.lpk_preview(lpk, self.root / "missing")
        wpk = self.root / "sample.wpk"
        with ZipFile(wpk, "w") as archive:
            archive.writestr("export/config.json", json.dumps(self.config))
            archive.write(lpk, "export/" + lpk.name)
        entry, name = viewer_package.wpk_preview(wpk, self.root / "output")
        self.assertEqual(name, "Workshop")
        self.assertFalse((entry.parent / "embedded.lpk").exists())
        texture, = json.loads(entry.read_bytes())["FileReferences"]["Textures"]
        self.assertEqual((entry.parent / texture).read_bytes(), b"\x89PNG\r\n\x1a\nexample")

    def test_ex_studio_empty_encryption_flag_uses_standard_mask(self):
        lpk = self.root / "studio.lpk"
        self.make_lpk(lpk, encryption_flag="")
        wpk = self.root / "studio.wpk"
        with ZipFile(wpk, "w") as archive:
            archive.writestr("config.json", json.dumps({**self.config, "lpkFile": lpk.name}))
            archive.write(lpk, lpk.name)
        for source, load in ((lpk, viewer_package.lpk_preview), (wpk, viewer_package.wpk_preview)):
            with self.subTest(format=source.suffix):
                entry, _ = load(source, self.root / source.suffix[1:])
                moc = json.loads(entry.read_bytes())["FileReferences"]["Moc"]
                self.assertEqual((entry.parent / moc).read_bytes(), b"MOC3example")

    def test_lpk_ignores_invalid_optional_configuration_on_import_and_base_export(self):
        lpk = self.root / "sample.lpk"
        self.make_lpk(lpk)
        with ZipFile(lpk, "a") as archive:
            native = {name: archive.read(name) for name in archive.namelist()}
            archive.writestr("LovePetConfig/manifest.json", "{invalid")
            archive.writestr("LovePetConfig/../invalid.json", "{}")

        entry, name = viewer_package.lpk_preview(lpk, self.root / "output")
        texture, = json.loads(entry.read_bytes())["FileReferences"]["Textures"]
        self.assertEqual(name, "Sample")
        self.assertEqual((entry.parent / texture).read_bytes(), b"\x89PNG\r\n\x1a\nexample")

        clean = self.root / "native-only.lpk"
        viewer_package.write_lpk_export(lpk, clean, include_config=False)
        with ZipFile(clean) as archive:
            self.assertEqual({name: archive.read(name) for name in archive.namelist()}, native)

    def test_exports_root_layout_under_workshop_item_id(self):
        lpk = self.root / "123456.lpk"
        self.make_lpk(lpk, "STM_1_0")
        source = self.root / "root.wpk"
        native = {"config.json": json.dumps(self.config).encode(), lpk.name: lpk.read_bytes()}
        profile = {"LovePetConfig/profile/profile.json": b"{}"}
        with ZipFile(source, "w") as archive:
            for name, data in (native | profile).items():
                archive.writestr(name, data)
        for include in (False, True):
            target = self.root / f"export-{include}.wpk"
            viewer_package.write_workshop_export(source, target, include_config=include)
            with ZipFile(target) as archive:
                files = {name: archive.read(name) for name in archive.namelist()}
            self.assertEqual(files, {"123456/" + name: data for name, data in
                                     (native | (profile if include else {})).items()})
            self.assertEqual(viewer_package.wpk_preview(target, self.root / str(include))[1], "Workshop")

    def test_workshop_falls_back_when_optional_configuration_is_invalid(self):
        lpk = self.root / "123456.lpk"
        self.make_lpk(lpk, "STM_1_0")
        index = json.dumps(self.config).encode()
        optional = "LovePetConfig/"
        override = "assets/overrides/preview.png"
        original = b"\x89PNG\r\n\x1a\nexample"
        changed = b"\x89PNG\r\n\x1a\nreplacement"

        for case in ("valid", "invalid_json", "invalid_path", "invalid_override", "invalid_name"):
            with self.subTest(case=case):
                replacement = b"not a texture" if case == "invalid_override" else changed
                catalog = json.dumps({"name": [] if case == "invalid_name" else "Configured workshop",
                                      "overrides": {self.texture: override}}).encode()
                if case == "invalid_json":
                    catalog = b"{invalid"
                extras = {"catalog.json": catalog, override: replacement}
                manifest = {"format": "bandorilovepet-role", "version": 4,
                            "lpk_sha256": hashlib.sha256(lpk.read_bytes()).hexdigest(),
                            "config_sha256": hashlib.sha256(index).hexdigest(),
                            "files_sha256": {optional + name: hashlib.sha256(data).hexdigest()
                                             for name, data in extras.items()}}
                path = self.root / (case + ".wpk")
                with ZipFile(path, "w") as archive:
                    archive.writestr("export/config.json", index)
                    archive.write(lpk, "export/" + lpk.name)
                    archive.writestr("export/" + optional + "manifest.json", json.dumps(manifest))
                    for name, data in extras.items():
                        archive.writestr("export/" + optional + name, data)
                    if case == "invalid_path":
                        archive.writestr("export/" + optional + "../invalid/config.json", "{}")
                output = self.root / case
                entry, name = viewer_package.wpk_preview(path, output)
                valid = case == "valid"
                texture, = json.loads(entry.read_bytes())["FileReferences"]["Textures"]
                self.assertEqual((output / texture).read_bytes(), changed if valid else original)
                self.assertEqual(name, "Configured workshop" if valid else "Workshop")
                self.assertEqual((output / "lovepet-extension.json").exists(), valid)
                self.assertFalse(any(output.glob("lp-override-*")))
                if case == "invalid_path":
                    clean = self.root / "native-only.wpk"
                    viewer_package.write_workshop_export(path, clean, include_config=False)
                    with ZipFile(clean) as archive:
                        self.assertEqual(set(archive.namelist()), {"export/config.json", "export/" + lpk.name})
                        self.assertEqual(archive.read("export/" + lpk.name), lpk.read_bytes())

    def test_loose_json_keeps_interactions_and_resolves_child_assets(self):
        source = self.root / "parent.model3.json"
        child = self.root / "outfits"
        child.mkdir()
        (self.root / "base.moc3").write_bytes(b"MOC3example")
        (child / "base.moc3").write_bytes(b"MOC3child")
        (self.root / "base.png").write_bytes(b"\x89PNG\r\n\x1a\nexample")
        (child / "body.motion3.json").write_bytes(b'{"Version":3}')
        refs = {"Moc": "base.moc3", "Textures": ["base.png"]}
        source.write_text(json.dumps({"FileReferences": {
            **refs, "Motions": {"Start": [{"Command": r"add_submodel outfits/Child\ Outfit.model3.json"}]},
        }}), "utf-8")
        child_name = "outfits/Child Outfit.model3.json"
        (self.root / child_name).write_text(json.dumps({
            "HitAreas": [{"Id": "body", "Name": "Body", "Motion": "TapBody"}],
            "FileReferences": {**refs, "Motions": {"TapBody": [{"File": "body.motion3.json"}]}},
        }), "utf-8")

        entry = viewer_package.json_preview(source, self.root / "output")
        graph = json.loads((entry.parent / "viewer.json").read_bytes())
        parent = graph["models"][graph["root"]]
        self.assertEqual(parent["links"][child_name], child_name)
        costume = graph["models"][child_name]
        self.assertEqual(costume["areas"][0]["Motion"], "TapBody")
        self.assertEqual((entry.parent / costume["model"]["Moc"]).read_bytes(), b"MOC3child")
        self.assertTrue((entry.parent / costume["resources"]["body.motion3.json"]).is_file())

    def test_model_references_cannot_escape_the_archive(self):
        lpk = self.root / "traversal.lpk"
        self.make_lpk(lpk, visual="../outside.moc3")
        with self.assertRaisesRegex(ValueError, "无效的文件路径"):
            viewer_package.lpk_preview(lpk, self.root / "output")

    def test_spine_graph_preserves_animations_bones_and_atlas_pages(self):
        path = self.root / "spine.lpk"
        model = {"type": 9, "skeleton": "skeleton.bin",
                 "atlases": [{"atlas": "atlas.bin", "tex_names": ["page"], "textures": ["page.bin"]}],
                 "motions": {"idle#2": [{"file": "idle2"}]},
                 "hit_areas": [{"name": "face", "id": "face", "width": 2.0, "height": 2.0}]}
        metadata = {"type": "STD2_0", "encrypt": "false", "list": [{"costume": [{"path": "model.bin"}]}]}
        with ZipFile(path, "w") as archive:
            archive.writestr(viewer_package.META, json.dumps(metadata))
            archive.writestr("model.bin", json.dumps(model))
            archive.writestr("skeleton.bin", '{"skeleton":{"spine":"3.8.75"}}')
            archive.writestr("atlas.bin", "page.png\nsize: 20,20\n")
            archive.writestr("page.bin", b"\x89PNG\r\n\x1a\nexample")
        entry, _ = viewer_package.lpk_preview(path.resolve(), self.root.resolve() / "spine-out")
        _, _, catalog, assets, preview = role_package.inspect_plain_model(entry)
        self.assertTrue(catalog["costumes"][0]["spine"])
        self.assertEqual(preview["type"], 9)
        self.assertEqual({Path(asset).suffix for asset in assets}, {".json", ".atlas", ".png"})
        graph = json.loads((entry.parent / "viewer.json").read_bytes())
        record = graph["models"][graph["initial"]]
        self.assertEqual(record["groups"], model["motions"])
        self.assertEqual(record["areas"], model["hit_areas"])
        self.assertEqual(record["model"]["atlases"][0]["tex_names"], ["page"])

    def test_carrier_follows_named_startup_event_before_outfit_switches(self):
        groups = {
            "Start": [{"NextMtn": "Bootstrap:default"}],
            "Bootstrap": [
                {"Name": "other", "Command": "add_submodel alternate.model3.json"},
                {"Name": "default", "NextMtn": "Restore"},
            ],
            "Restore": [{"PostCommand": "add_submodel menu.model3.json; add_submodel outfit.model3.json"}],
            "carrier_switch_000": [{"Command": "add_submodel alternate.model3.json"}],
        }
        graph = {"root": {"id": "qa_l2d_carrier_sample", "groups": groups, "links": {}}}
        for name in ("outfit", "alternate", "menu"):
            file = name + ".model3.json"
            graph["root"]["links"][file] = file
            graph[file] = {"id": "qa_" + name, "modern": True, "model": {"Textures": ["asset.png"]}}
        self.assertEqual(viewer_package.carrier_initial("root", graph), "outfit.model3.json")
        groups["Restore"] = [{"NextMtn": "Start"}]
        self.assertEqual(viewer_package.carrier_initial("root", graph), "alternate.model3.json")


if __name__ == "__main__":
    unittest.main()
