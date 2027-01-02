"""Export the original empty-tips4.7 project into isolated 4.7 and Godot-X directories."""

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

BASELINE = "6e9938ec4f8de0cd9b693a1d851a6b361a7397d6f3ee6a6de4909b053bac8a23"
PROBE = """
	if OS.has_feature("web"):
		var host = JavaScriptBridge.get_interface("GameGlobal")
		if host != null and host.__godotXAudit == true:
			_run_export_probe.call_deferred()
"""
METHOD = """
func _run_export_probe() -> void:
	print("PARITY_READY ", OS.has_feature("wechat"), " ", OS.has_feature("web"))
	var f := FileAccess.open("user://parity.txt", FileAccess.WRITE)
	f.store_string("Godot 中文")
	f.close()
	print("PARITY_FILE ", FileAccess.get_file_as_string("user://parity.txt"))
	_on_short_button_pressed()
	_on_play_button_pressed()
	await get_tree().create_timer(0.25).timeout
	_on_puase_button_pressed()
	_on_short_button_pressed()
	print("PARITY_AUDIO ", effect_audio.playing)
	var loaded := await subpack_runtime.ensure_subpack_with_dependencies("subpack")
	print("PARITY_PACK ", loaded, " ", ResourceLoader.exists("res://subpack/second.tscn"))
	if loaded:
		get_tree().change_scene_to_file("res://subpack/second.tscn")
"""


def prepare_retry_fixture(target):
    # Send two invalid requests through the real SDK before retrying the
    # original one. Do not fake wx responses or change the callback logic.
    path = target / "addons/godot_subpack_runtime/subpack_runtime.gd"
    text = path.read_text(encoding="utf8")
    signature = "func _ensure_wechat_subpackage_pack(pack_name: String) -> String:"
    call = "\tsdk.load_pack(package_name, js_pack_path, progress_callback, done_callback)"
    if text.count(signature) != 1 or text.count(call) != 1:
        raise ValueError("Unexpected subpack runtime in the fixture")
    text = text.replace(signature, "var _parity_attempt := 0\n\n\n" + signature)
    attempts = """\t_parity_attempt += 1
	if _parity_attempt == 1:
		package_name = "parity_missing"
		js_pack_path = "/subpackages/parity_missing/parity_missing.bin"
	elif _parity_attempt == 2:
		js_pack_path = "/subpackages/subpack/parity_missing.bin"
	print("PARITY_ATTEMPT ", _parity_attempt)
"""
    path.write_text(text.replace(call, attempts + call).rstrip() + "\n", encoding="utf8", newline="\n")


def prepare(project, root, legacy, audio=False, keep_manifest=False, scene_probe=True, retry_probe=False):
    target = root / "project"
    if target.exists():
        raise ValueError("Use a new output folder for each comparison")
    root.mkdir(parents=True, exist_ok=True)
    for file in project.rglob("*"):
        name = file.relative_to(project)
        if not file.is_file() or name.parts[0] in (".godot", ".git", "dist", "wxgame", ".gdignore"):
            continue
        if (
            name.parts[0] == "addons"
            and name.parts[1] != "godot_subpack_runtime"
            and not (legacy and name.parts[1] == "godot_subpack")
        ):
            continue
        # An old, generated non-minigame manifest shadows the 4.7 plugin's
        # injected entry in all_resources mode. Rebuild it from the same profile.
        if name.as_posix() == "subpacks/subpack_manifest.json" and not keep_manifest:
            continue
        dest = target / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(file, dest)
    settings = target / "project.godot"
    text = settings.read_text(encoding="utf8")
    a = text.index("[editor_plugins]")
    b = text.index("[rendering]", a)
    text = (
        text[:a]
        + ('[editor_plugins]\nenabled=PackedStringArray("res://addons/godot_subpack/plugin.cfg")\n\n' if legacy else "")
        + text[b:]
    )
    settings.write_text(text, encoding="utf8")
    if scene_probe:
        src = target / "main.gd"
        body = src.read_text(encoding="utf8")
        assert "setting.save()" in body
        src.write_text(body.replace("setting.save()", "setting.save()" + PROBE, 1) + METHOD, encoding="utf8")
        scene = target / "subpack/second.gd"
        script = scene.read_text(encoding="utf8")
        if "func _ready()" in script:
            line = next(line for line in script.splitlines() if line.startswith("func _ready()"))
            script = script.replace(line, line + '\n\tprint("PARITY_SECOND_SCENE")', 1)
        else:
            script += '\nfunc _ready():\n\tprint("PARITY_SECOND_SCENE")\n'
        scene.write_text(script, encoding="utf8")
    if retry_probe:
        prepare_retry_fixture(target)
    preset = target / "export_presets.cfg"
    if legacy:
        lines = preset.read_text(encoding="utf8").splitlines()
        lines = [
            s
            if not s.startswith("subpack/minigame_template_path=")
            else 'subpack/minigame_template_path="' + (root / "game").as_posix() + '"'
            for s in lines
        ]
        preset.write_text("\n".join(lines) + "\n", encoding="utf8")
    else:
        preset.write_text(
            """[preset.0]
name="WeChat"
platform="小游戏"
export_filter="all_resources"
include_filter=""
exclude_filter=""
script_export_mode=2
export_path="../game/engine/empty-tips.bin"
[preset.0.options]
"微信小游戏/游戏_AppID"="touristappid"
"微信小游戏/小游戏项目名"="minigame4.7"
"微信小游戏/游戏方向"="portrait"
subpack/enabled=true
subpack/wechat_native_audio_enabled=false
""",
            encoding="utf8",
        )
    if audio:
        preset.write_text(
            preset.read_text(encoding="utf8").replace(
                "subpack/wechat_native_audio_enabled=false", "subpack/wechat_native_audio_enabled=true"
            ),
            encoding="utf8",
        )
    hashes = {}
    for file in sorted(target.rglob("*")):
        rel = file.relative_to(target)
        if (
            file.is_file()
            and rel.name not in ("project.godot", "export_presets.cfg")
            and rel.parts[:2] != ("addons", "godot_subpack")
        ):
            hashes[rel.as_posix()] = hashlib.sha256(file.read_bytes()).hexdigest()
    (root / "inputs.json").write_text(json.dumps(hashes, indent=2), encoding="utf8")


def run(cmd, log):
    result = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=240)
    log.write_bytes(result.stdout)
    if result.returncode:
        raise RuntimeError(f"Command failed, see {log}")


def export(editor, root, release, debug=False):
    game = root / "game"
    game.mkdir(exist_ok=True)
    if release:
        if hashlib.sha256(release.read_bytes()).hexdigest() != BASELINE:
            raise ValueError("Expected the unmodified minigame4.7.0.8.tpz")
        with zipfile.ZipFile(release) as package:
            package.extractall(game)
        settings = game / "project.config.json"
        data = json.loads(settings.read_text(encoding="utf8"))
        data["appid"] = "touristappid"
        data["isGameTourist"] = True
        settings.write_text(json.dumps(data), encoding="utf8")
        for rel in ["engine/empty-tips.bin", "subpackages/subpack/subpack.bin"]:
            (game / rel).unlink()
    cmd = [editor, "--headless", "--path", root / "project"]
    run([*cmd, "--import"], root / "import.log")
    if release:
        dest = root / "project/dist"
        dest.mkdir(exist_ok=True)
        run([*cmd, "--export-pack", "Web", dest / "empty-tips.pck"], root / "export.log")
    else:
        run(
            [*cmd, "--export-debug" if debug else "--export-release", "WeChat", game / "empty-tips.bin"],
            root / "export.log",
        )
    for rel in ["engine/empty-tips.bin", "subpackages/subpack/subpack.bin", "subpacks/subpack_manifest.json"]:
        assert (game / rel).is_file(), f"Missing {rel}, inspect {root}/export.log"
    print("Export OK", root)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("project", "output", "baseline", "editor47", "editor"):
        parser.add_argument("--" + name, type=Path, required=True)
    parser.add_argument("--only", choices=("old", "new", "debug"))
    parser.add_argument("--audio", action="store_true")
    parser.add_argument("--debug", action="store_true")
    parser.add_argument("--keep-manifest", action="store_true")
    parser.add_argument(
        "--no-scene-probe",
        action="store_true",
        help="Leave the original GDScript untouched for a separate manual DevTools run",
    )
    parser.add_argument(
        "--retry-probe",
        action="store_true",
        help="First request an unknown subpackage and a missing file, then retry the valid pair in DevTools",
    )
    parser.add_argument(
        "--matrix",
        action="store_true",
        help="Run both audio settings and the specified editor builds, then boot each export",
    )
    parser.add_argument("--chrome", help="Optional Chromium executable")
    args = parser.parse_args()
    if args.only == "debug" and not args.matrix:
        parser.error("--only debug requires --matrix")
    if args.retry_probe and (args.matrix or args.no_scene_probe):
        parser.error("Use --retry-probe in a separate copy with scene logging")
    if args.matrix:
        if args.keep_manifest or args.audio or args.debug or args.no_scene_probe:
            parser.error("Use --matrix without single-case overrides.")
        for case in ("clean", "audio"):
            for key in ("old", "new", "debug"):
                if args.only and key != args.only:
                    continue
                root = args.output.resolve() / case / key
                editor = args.editor47 if key == "old" else args.editor
                prepare(args.project, root, key == "old", case == "audio")
                export(editor.resolve(), root, args.baseline if key == "old" else None, key == "debug")
                cmd = [sys.executable, Path(__file__).with_name("boot_game.py"), root / "game"]
                if args.chrome:
                    cmd.extend(["--chrome", args.chrome])
                run(cmd, root / "host.log")
                print("Runtime OK", case, key, flush=True)
    else:
        for key, editor in (("old", args.editor47), ("new", args.editor)):
            if args.only and key != args.only:
                continue
            root = args.output.resolve() / key
            prepare(
                args.project,
                root,
                key == "old",
                args.audio,
                args.keep_manifest,
                scene_probe=not args.no_scene_probe,
                retry_probe=args.retry_probe,
            )
            export(editor.resolve(), root, args.baseline if key == "old" else None, args.debug)
        if not args.only:
            assert (args.output / "old/inputs.json").read_bytes() == (args.output / "new/inputs.json").read_bytes()
