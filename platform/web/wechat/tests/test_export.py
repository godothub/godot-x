"""Export a fresh project offline, test updates and boot the actual WASM/PCK with Node."""

import argparse
import json
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
PROJECT = """config_version=5
[application]
config/name="Mini Game Export Test"
config/use_custom_user_dir=true
config/custom_user_dir_name="test-user"
run/main_scene="res://main.tscn"
[rendering]
renderer/rendering_method="gl_compatibility"
"""
SCENE = """[gd_scene format=3]

[ext_resource type="Script" path="res://main.gd" id="1"]
[node name="MiniGame" type="Node"]
script = ExtResource("1")
"""
SCRIPT = """extends Node

func _ready():
\tif FileAccess.file_exists("user://renamed.txt"):
\t\tprint("WX_RESTART=", FileAccess.get_file_as_string("user://renamed.txt"))
\t\tget_tree().quit()
\t\treturn
\tprint("WX_READY ", OS.has_feature("wechat"), " ", OS.has_feature("web"))
\tvar file = FileAccess.open("user://test.txt", FileAccess.WRITE)
\tfile.store_string("Hell")
\tfile.store_string("o from Godot")
\tfile.store_string("!")
\tfile.close()
\tprint("WX_RESULT=", FileAccess.get_file_as_string("user://test.txt"))
\tDirAccess.rename_absolute("user://test.txt", "user://renamed.txt")
\tprint("WX_RENAME=", FileAccess.get_file_as_string("user://renamed.txt"))
\tvar obj = JavaScriptBridge.get_interface("GameGlobal")
\tobj.test_integer = -4294967297
\tprint("WX_JS=", obj.test_integer, " ", obj.GODOTSDK != null)
\tget_tree().quit()
"""
PRESET = """[preset.0]
name="WeChat"
platform="小游戏"
runnable=false
include_filter=""
exclude_filter=""
export_filter="all_resources"
export_path="../mini/empty-tips.bin"
script_export_mode=1

[preset.0.options]
"微信小游戏/游戏_AppID"="touristappid"
"微信小游戏/小游戏项目名"="离线小游戏"
"微信小游戏/游戏方向"="landscape"
"音频设置/长音频原生播放阈值（秒）"=4.5
"音频设置/原生音频缓存上限（MiB）"=12
"资源信息/启动封面logo"="res://test.png"
"""


def run(command, *, should_fail=False):
    result = subprocess.run(
        command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, encoding="utf-8", errors="replace", timeout=240
    )
    if bool(result.returncode) != should_fail:
        raise RuntimeError(f"Unexpected exit code {result.returncode} from {command}\n{result.stdout[-4096:]}")
    return result.stdout


def check_export(root, editor, variant):
    project = root / "project"
    project.mkdir()
    output = root / "mini"
    output.mkdir()
    for name, data in (("project.godot", PROJECT), ("main.tscn", SCENE), ("main.gd", SCRIPT)):
        (project / name).write_text(data, encoding="utf-8")
    shutil.copyfile(HERE.parents[3] / "misc/logo/icon.png", project / "test.png")
    preset = project / "export_presets.cfg"
    preset.write_text(PRESET, encoding="utf-8")
    command = [editor, "--headless", "--path", project]
    run([*command, "--import"])
    export = [*command, f"--export-{variant}", "WeChat"]
    run(export)

    def read(name):
        return (output / name).read_text(encoding="utf-8")

    config = json.loads(read("game-config.js").removeprefix("module.exports = ").rstrip(";\n"))
    assert config["audioSeconds"] == 4.5 and config["audioBytes"] == 12 * 1024 * 1024
    assert (output / config["logo"]).read_bytes() == (project / "test.png").read_bytes()
    game = json.loads(read("game.json"))
    assert game["deviceOrientation"] == "landscape"
    assert game["iOSHighPerformance"] and game["iOSHighPerformance+"]
    assert game["subpackages"] == [{"name": "engine", "root": "engine/"}]
    settings = json.loads(read("project.config.json"))
    assert settings["compileType"] == "game" and settings["isGameTourist"] is True
    assert settings["setting"]["es6"] is False and settings["setting"]["enhance"] is False
    assert not (output / "app.json").exists()
    assert settings["appid"] == "touristappid" and settings["projectname"] == "离线小游戏"
    with ZipFile(editor.parent / f"wechat_{variant}.zip") as template:
        for name in template.namelist():
            if name not in (
                "wechat.version",
                "project.config.json",
                "project.private.config.json",
                "game.json",
                "images/logo.png",
            ):
                assert template.read(name) == (output / name).read_bytes(), name

    game["subpackages"].append({"name": "levels", "root": "levels/"})
    assert "12582912" in read("native-audio-config.js") and "4.5" in read("native-audio-config.js")
    assert (output / "images/background.jpg").is_file()
    assert not json.loads(read("native-audio-manifest.json"))["assets"]
    for path in ("game.js", "engine/game.js", "glx-config.js"):
        (output / path).write_text(read(path) + "\n// Keep custom script\n", encoding="utf-8")
    game["custom"] = True
    settings["setting"]["urlCheck"] = False
    settings["setting"]["customOption"] = "keep"
    (output / "game.json").write_text(json.dumps(game), encoding="utf-8")
    legacy = dict(settings, setting={"es6": True, "enhance": True, "urlCheck": False, "customOption": "keep"})
    (output / "project.config.json").write_text(json.dumps(legacy), encoding="utf-8")
    private = json.loads(read("project.private.config.json"))
    private.update(compileType="miniprogram", custom=True)
    private["setting"].update(es6=True, enhance=True)
    (output / "project.private.config.json").write_text(json.dumps(private), encoding="utf-8")
    private["setting"].update(es6=False, enhance=False)
    # Change from tourist mode to a dummy offline AppID. A private Mini
    # Program override must not change the product selected in the editor.
    app_id = "wx0000000000000000"
    # Route the second export through a local custom template.
    template_path = (editor.parent / f"wechat_{variant}.zip").as_posix()
    preset.write_text(
        PRESET.replace("landscape", "portrait").replace("touristappid", app_id)
        + f'custom_template/{variant}="{template_path}"\n',
        encoding="utf-8",
    )
    run(export)
    assert json.loads(read("game.json")) == dict(game, deviceOrientation="portrait")
    assert json.loads(read("project.config.json")) == dict(settings, appid=app_id, isGameTourist=False)
    assert json.loads(read("project.private.config.json")) == dict(private, compileType="game")
    assert not (output / "app.json").exists() and (output / "game.js").is_file()
    for path in ("game.js", "engine/game.js", "glx-config.js"):
        assert read(path).endswith("// Keep custom script\n")

    # An explicit override is authoritative, even if a valid adjacent ZIP exists.
    before = {file: file.read_bytes() for file in output.rglob("*") if file.is_file()}
    invalid = root / "invalid.zip"
    preset.write_text(PRESET + f'custom_template/{variant}="{invalid.as_posix()}"\n', encoding="utf-8")
    run(export, should_fail=True)
    with ZipFile(invalid, "w") as archive:
        archive.writestr("wechat.version", "1:0.0:template_release:0")
    run(export, should_fail=True)
    assert before == {file: file.read_bytes() for file in output.rglob("*") if file.is_file()}

    log = run(["node", HERE / "boot.js", output])
    for marker in (
        "WX_READY true true",
        "WX_RESULT=Hello from Godot!",
        "WX_RENAME=Hello from Godot!",
        "WX_JS=-4294967297 true",
        "WX_EXIT",
    ):
        assert marker in log, log[-4096:]
    restart = run(["node", HERE / "boot.js", output])
    assert "WX_RESTART=Hello from Godot!" in restart and "WX_EXIT" in restart, restart[-1024:]
    print(f"Offline {variant} export, update and WASM boot passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("editor", type=Path, help="Path to the desktop editor with adjacent WeChat ZIPs")
    parser.add_argument("--variant", choices=("release", "debug", "both"), default="both")
    args = parser.parse_args()
    for variant in ("release", "debug") if args.variant == "both" else (args.variant,):
        with tempfile.TemporaryDirectory() as directory:
            check_export(Path(directory), args.editor.resolve(), variant)
