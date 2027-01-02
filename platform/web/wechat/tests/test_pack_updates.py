"""Exercise an in-place Mini Game upgrade in a disposable copy of an A/B export."""

import argparse
import hashlib
import json
import shutil
import tempfile
from pathlib import Path

from test_export import run


def verify(editor, pair):
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        project = root / "project"
        game = root / "game"
        shutil.copytree(pair / "project", project)
        shutil.copytree(pair / "game", game)
        args = [editor, "--headless", "--path", project]

        def export(fail=False):
            return run([*args, "--export-release", "WeChat", game / "empty-tips.bin"], should_fail=fail)

        def snapshot():
            return {
                p.relative_to(game): hashlib.sha256(p.read_bytes()).hexdigest() for p in game.rglob("*") if p.is_file()
            }

        manual = game / "subpackages" / "manual"
        manual.mkdir()
        (manual / "game.js").write_text("// user file", encoding="utf8")
        settings = game / "game.json"
        conf = json.loads(settings.read_text(encoding="utf8"))
        conf["subpackages"].append({"name": "manual", "root": "subpackages/manual/"})
        conf["custom"] = {"keep": True}
        settings.write_text(json.dumps(conf), encoding="utf8")
        (game / "subpackages/subpack/game.js").write_text("// user subpackage", encoding="utf8")
        (game / "native_audio/custom.txt").write_text("keep", encoding="utf8")
        sub = game / "subpackages/subpack/subpack.bin"
        audio = next((game / "native_audio").glob("*.mp3"))
        profile = project / "subpacks/subpack_profile.tres"
        original = profile.read_text(encoding="utf8")
        before = snapshot()
        for key, replacement in (
            ('name = "subpack"', 'name = "manual"'),
            ('name = "subpack"', 'name = "../bad"'),
            ('name = "subpack"', 'name = "subpack"\ndependencies = PackedStringArray("subpack")'),
            ('res://subpack"', 'res://nonexistent"'),
        ):
            assert key in original
            profile.write_text(original.replace(key, replacement), encoding="utf8")
            export(True)
            assert snapshot() == before, "Failed export changed the installed game"
        profile.write_text(original, encoding="utf8")
        preset = project / "export_presets.cfg"
        preset.write_text(
            preset
            .read_text(encoding="utf8")
            .replace("subpack/enabled=true", "subpack/enabled=false")
            .replace("subpack/wechat_native_audio_enabled=true", "subpack/wechat_native_audio_enabled=false"),
            encoding="utf8",
        )
        export()
        assert not sub.exists() and not audio.exists()
        assert not (game / "subpacks/subpack_manifest.json").exists()
        assert not json.loads((game / "native-audio-manifest.json").read_text(encoding="utf8"))["assets"]
        assert (game / "native_audio/custom.txt").read_text() == "keep"
        assert (game / "subpackages/subpack/game.js").read_text() == "// user subpackage"
        assert (manual / "game.js").read_text() == "// user file"
        conf["subpackages"] = [p for p in conf["subpackages"] if p["name"] != "subpack"]
        assert json.loads(settings.read_text(encoding="utf8")) == conf
        print("Rejected unsafe, empty, conflicting and cyclic packs. Re-export cleanup preserved custom files.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("editor", type=Path)
    parser.add_argument("pair", type=Path, help="The audio/new directory created by compare_release.py --matrix")
    args = parser.parse_args()
    verify(args.editor.resolve(), args.pair)
