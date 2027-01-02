"""Compare paired 4.7.0.8 and Godot-X exports. Does not certify a physical device."""

import argparse
import hashlib
import json
import re
import struct
import zipfile
from pathlib import Path

import brotli

TPZ = "6e9938ec4f8de0cd9b693a1d851a6b361a7397d6f3ee6a6de4909b053bac8a23"
GLX = "c70b6255285aa4e5b987f18cf24d59d56227c67d44d60b734755f33f6a8ab33a"
SHELL = (
    "engine/godot-sdk.js",
    "weapp-adapter.js",
    "godot-loader.js",
    "glx-config.js",
    "images/background.jpg",
    "images/logo.png",
    "images/background.jpg.import",
    "images/logo.png.import",
    ".eslintrc.js",
    "使用前阅读.md",
    "小游戏工程说明.md",
)
ANCHORS = (
    "TextServerAdvanced",
    "GLTFDocument",
    "JoltPhysicsServer3D",
    "NavigationServer3D",
    "NavigationMesh",
    "CSGBox3D",
    "BasisUniversal",
    "CompressedTexture2D",
    "Skeleton3D",
    "GDScript",
    "AudioStreamMP3",
    "AudioStreamOggVorbis",
    "RegEx",
    "GridMap",
    "WebXRInterface",
    "WebSocketPeer",
    "HTTPRequest",
    "GodotPhysicsServer3D",
    "Wechat GLX Lib",
)
MARKERS = (
    "WX_UPDATE_CONFIRMED",
    "WX_PACKAGE engine",
    "WASM /engine/godot.wasm.br",
    "PARITY_READY true true",
    "PARITY_FILE Godot 中文",
    "PARITY_AUDIO true",
    "WX_PACKAGE subpack",
    "PARITY_PACK true true",
    "PARITY_SECOND_SCENE",
    "HOST_PASS",
)


def check(ok, detail):
    if not ok:
        raise ValueError(str(detail))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def inspect_wasm(data):
    wasm = brotli.decompress(data)
    check(wasm.startswith(b"\0asm\1\0\0\0"), "Invalid WASM")
    for name in ANCHORS:
        check(name.encode() in wasm, f"Missing engine capability marker {name}")
    return {"bytes": len(wasm), "brotli_bytes": len(data), "sha256": digest(wasm)}


def pck_directory(pck):
    # PCK v4. Searching raw bytes also finds resource references and the
    # protected-file list, which can legitimately mention the same path.
    magic, version, _, _, _, flags, base, cursor = struct.unpack_from("<4sIIIIIQQ", pck)
    check(magic == b"GDPC" and version == 4 and not (flags & 1), "Unexpected PCK format")
    count = struct.unpack_from("<I", pck, cursor)[0]
    cursor += 4
    items = {}
    for _ in range(count):
        size = struct.unpack_from("<I", pck, cursor)[0]
        cursor += 4
        name = pck[cursor : cursor + size].rstrip(b"\0").decode()
        cursor += size
        offset, length, _, _ = struct.unpack_from("<QQ16sI", pck, cursor)
        cursor += 36
        check(name not in items and base + offset + length <= len(pck), ("Duplicate or invalid PCK resource", name))
        items[name] = pck[base + offset : base + offset + length]
    return items


def check_pack(game, data):
    path = game / data["wechat_pack_path"].lstrip("/")
    payload = path.read_bytes()
    check(payload[:4] == b"GDPC", path)
    check(len(payload) == data["size_bytes"] and digest(payload) == data["sha256"], path)
    return {k: v for k, v in data.items() if k not in ("size_bytes", "sha256")}


def check_pair(root, oldroot, template, baseline, audio):
    new = root / "game"
    old = oldroot / "game"
    inputs = read(oldroot / "inputs.json")
    check(inputs and read(root / "inputs.json") == inputs, "Different project inputs")
    for name in SHELL:
        check(
            (new / name).read_bytes() == (old / name).read_bytes() == baseline.read(name) == template.read(name), name
        )
    for name in ("engine/game.js", "game.js", "engine/godot.js", "engine/godot.wasm.br"):
        check(template.read(name) == (new / name).read_bytes(), f"Stale exported runtime: {name}")
    check(read(new / "game.json") == read(old / "game.json"), "Different game.json")
    check(read(new / ".godot-subpack-managed.json") == read(old / ".godot-subpack-managed.json"), "Package ownership")
    check(not (new / "app.json").exists() and not (new / "app.js").exists(), "Unexpected Mini Program entry")
    settings = read(new / "project.config.json")
    check(
        settings["compileType"] == "game" and settings["appid"] == "touristappid" and settings["isGameTourist"] is True,
        "Expected a Mini Game tourist project",
    )
    check(read(new / "project.private.config.json").get("compileType", "game") == "game", "Private project override")
    legacy_settings = read(old / "project.config.json")
    for field in ("compileType", "libVersion", "appid", "packOptions"):
        check(settings[field] == legacy_settings[field], field)
    # Stable 2.01.2510290 injects unresolvable helpers when converting
    # engine/godot.js to ES5. All other compiler options must match the TPZ.
    check(settings["setting"] == dict(legacy_settings["setting"], es6=False, enhance=False), "DevTools settings")
    check(
        read(new / "project.private.config.json") == read(old / "project.private.config.json"),
        "Private defaults differ",
    )
    short_samples = []
    for directory in (oldroot, root):
        log = (directory / "host.log").read_text(encoding="utf8")
        for key in MARKERS:
            check(key in log, (directory, key))
        check(("WX_NATIVE_PLAY native_audio/" in log) == audio, (directory, "native audio route"))
        check("ERROR:" not in log and "SCRIPT ERROR" not in log, (directory, "host errors"))
        samples = re.findall(r"WX_SHORT_SAMPLE (\d+) (\d+) (\d+)", log)
        check(len(samples) == 2, (directory, "Expected two short effects", samples))
        short_samples.append(samples)
    check(short_samples[0] == short_samples[1], ("Short sample rate, frame count or channels", short_samples))
    for log in ("import.log", "export.log"):
        check("ERROR:" not in (root / log).read_text(encoding="utf8"), (root, log))
    manifests = []
    for game in (old, new):
        m = read(game / "subpacks/subpack_manifest.json")
        m["main_pack"] = check_pack(game, m["main_pack"])
        m["packs"] = [check_pack(game, p) for p in m["packs"]]
        check(m["mode"] == "minigame" and m["packs"][0]["name"] == "subpack", game)
        m.pop("generated_at")
        # Class scanning and the editor class cache can both protect one file.
        m["main_pack_policy"] = sorted(set(item["path"] for item in m["main_pack_policy"]["protected_files"]))
        manifests.append(m)
    check(manifests[0] == manifests[1], f"Manifest mismatch in {root}")
    pck = (new / "engine/empty-tips.bin").read_bytes()
    inventory = []
    for game in (old, new):
        main_dir = pck_directory((game / "engine/empty-tips.bin").read_bytes())
        sub_dir = pck_directory((game / "subpackages/subpack/subpack.bin").read_bytes())
        embedded = json.loads(main_dir["subpacks/subpack_manifest.json"])
        check(
            embedded["mode"] == "minigame"
            and embedded["packs"][0]["wechat_pack_path"] == "/subpackages/subpack/subpack.bin",
            "Runtime manifest",
        )
        check("subpack/second.tscn.remap" in sub_dir and "subpack/second.tscn.remap" not in main_dir, "Pack ownership")
        check(
            set(main_dir).intersection(sub_dir) == {"subpack/second.gdc", "subpack/second.gd.remap"},
            "Preload script compatibility",
        )

        placeholder = None
        if audio:
            remap = main_dir["bgm.mp3.import"]
            check(b'type="AudioStreamWAV"' in remap, "Missing WAV placeholder remap")
            target = re.search(rb'path="res://([^"]+)"', remap)
            check(target, "Missing native audio resource path")
            placeholder = target.group(1).decode()
            check(b"_godot_minigame_native_audio" in main_dir[placeholder], "Missing native audio metadata")

        def normalize(name):
            if name.startswith("addons/godot_subpack/") or name == ".godot/extension_list.cfg":
                return None
            if name == placeholder:
                return "bgm placeholder"
            return re.sub(r"^\.godot/exported/\d+/", ".godot/exported/", name)

        inventory.append(({normalize(k) for k in main_dir if normalize(k)}, set(sub_dir)))
    check(inventory[0] == inventory[1], "Resource inventories differ")
    check((b"_godot_minigame_native_audio" in pck) == audio, "Audio placeholder")
    native = read(new / "native-audio-manifest.json")
    check(bool(native["assets"]) == audio, "Unexpected native audio payload")
    check(
        json.loads((new / "native-audio-manifest.js").read_text(encoding="utf8").split("=", 1)[1].strip().rstrip(";"))
        == native,
        "Audio JS vs JSON",
    )
    if audio:
        legacy = read(old / "native-audio-manifest.json")
        check(native == legacy, "Native audio metadata, alias or duration mismatch")
        for key, asset in native["assets"].items():
            payload = (new / asset["src"]).read_bytes()
            check(digest(payload) == key and len(payload) == asset["size_bytes"], key)
            check(
                payload == (old / asset["src"]).read_bytes() and payload not in pck, "Audio was changed or duplicated"
            )
    return {
        "input_count": len(inputs),
        "input_manifest_sha256": digest((root / "inputs.json").read_bytes()),
        "main_bytes": len(pck),
        "subpack_bytes": (new / "subpackages/subpack/subpack.bin").stat().st_size,
        "old_main_bytes": (old / "engine/empty-tips.bin").stat().st_size,
        "short_sample_rate_frames_channels": [int(n) for n in short_samples[1][0]],
        "native_assets": native["assets"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("baseline", "glx", "editor", "pairs", "report"):
        parser.add_argument("--" + arg, type=Path, required=True)
    args = parser.parse_args()
    check(digest(args.baseline.read_bytes()) == TPZ, "Wrong TPZ")
    check(digest(args.glx.read_bytes()) == GLX, "Wrong EmscriptenGLX library")
    results = {
        "reference": TPZ,
        "editor_sha256": digest(args.editor.read_bytes()),
        "glx_library": GLX,
        "device_acceptance": "separate evidence required",
        "templates": {},
    }
    with zipfile.ZipFile(args.baseline) as baseline:
        check(baseline.testzip() is None, "Damaged TPZ")
        results["original"] = inspect_wasm(baseline.read("engine/godot.wasm.br"))
        results["shell"] = {k: digest(baseline.read(k)) for k in SHELL}
        for variant in ("release", "debug"):
            path = args.editor.parent / f"wechat_{variant}.zip"
            with zipfile.ZipFile(path) as template:
                check(
                    template.testzip() is None and len(set(template.namelist())) == len(template.namelist()),
                    "Damaged or duplicate ZIP members",
                )
                version = template.read("wechat.version").decode()
                check(re.fullmatch(rf"2:\d+\.\d+:template_{variant}:glx-4\.7\.0\.8", version), version)
                check(not any(name.endswith(".bin") for name in template.namelist()), "Bundled demo pack")
                for key in (
                    "WXMEMFS",
                    "_glxInitBufferDataAndGlState",
                    "_glxUpdateContextId",
                    "_glxCommandBufferFlush",
                    "GameGlobal.nowPolyfill",
                    "wx.exitMiniProgram",
                ):
                    check(key.encode() in template.read("engine/godot.js"), key)
                info = inspect_wasm(template.read("engine/godot.wasm.br"))
                info.update(version=version, zip_sha256=digest(path.read_bytes()))
                for name in ("clean", "audio"):
                    base = args.pairs / name
                    info[name] = check_pair(
                        base / ("new" if variant == "release" else "debug"),
                        base / "old",
                        template,
                        baseline,
                        name == "audio",
                    )
                check(
                    info["clean"]["input_manifest_sha256"] == info["audio"]["input_manifest_sha256"],
                    "Different audio project inputs",
                )
                results["templates"][variant] = info
    args.report.write_text(json.dumps(results, indent=2, ensure_ascii=False) + "\n", encoding="utf8")
    print("Local comparison passed. Check WeChat DevTools and physical device evidence separately.")


if __name__ == "__main__":
    main()
