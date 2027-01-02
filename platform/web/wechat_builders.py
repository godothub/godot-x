"""Build the self-contained Mini Game shell beside the desktop editor."""

import hashlib
import json
import sys
import zipfile
from pathlib import Path

from methods import print_error, print_info

# A release shell is a build input, never an editor or game dependency.
REFERENCE_SHA256 = "6e9938ec4f8de0cd9b693a1d851a6b361a7397d6f3ee6a6de4909b053bac8a23"
GLX_SHA256 = "c70b6255285aa4e5b987f18cf24d59d56227c67d44d60b734755f33f6a8ab33a"
SHELL = (
    "weapp-adapter.js",
    "godot-loader.js",
    "glx-config.js",
    "engine/godot-sdk.js",
    "images/background.jpg",
    "images/logo.png",
    "game.json",
    "project.config.json",
    "project.private.config.json",
    ".eslintrc.js",
    "使用前阅读.md",
    "小游戏工程说明.md",
    "images/background.jpg.import",
    "images/logo.png.import",
)


def configure_wechat(env):
    if env.editor_build or env["dlink_enabled"] or env["use_closure_compiler"] or not env["opengl3"]:
        print_error("wechat=yes requires a WebGL template without dynamic linking or Closure.")
        sys.exit(255)
    try:
        import brotli  # noqa: F401
    except ImportError:
        print_error("WeChat template compression requires Brotli. Run python -m pip install brotli.")
        sys.exit(255)

    # Do this before SConstruct selects the suffix, thread flags and modules.
    for option in ("threads", "proxy_to_pthread", "wasm_simd", "module_raycast_enabled"):
        if env.get(option):
            print_info(f"Disabling {option} for WeChat Mini Game.")
            env[option] = False
    env.extra_suffix += ".wechat"
    env.Append(CPPDEFINES=["WECHAT_ENABLED"])
    env.Append(LINKFLAGS=["-sDYNAMIC_EXECUTION=0", "-sWASM_BIGINT=0"])
    vendor = Path("bin/wechat-vendor")
    reference = Path(env["wechat_reference"] or vendor / "minigame4.7.0.8.tpz").resolve()
    if not reference.is_file() or hashlib.sha256(reference.read_bytes()).hexdigest() != REFERENCE_SHA256:
        print_error(f"Expected the unmodified minigame4.7.0.8.tpz at {reference}. Set wechat_reference=<path>.")
        sys.exit(255)
    env["wechat_reference"] = str(reference)
    archive = Path(env["wx_glx_lib"] or vendor / "libemscriptenglx_4.0.10.a").resolve()

    if (
        not archive.is_file()
        or archive.suffix != ".a"
        or hashlib.sha256(archive.read_bytes()).hexdigest() != GLX_SHA256
    ):
        print_error(f"Expected a matching EmscriptenGLX archive at {archive}.")
        sys.exit(255)
    env["wx_glx_lib"] = str(archive)
    env["disable_exceptions"] = False
    env.Append(CXXFLAGS=["-fexceptions"])
    env.Append(LINKFLAGS=["-fexceptions", "-sCHECK_NULL_WRITES=0", str(archive)])
    env.Append(CPPDEFINES=["WECHAT_GLX_EXPERIMENTAL"])
    env["EXPORTED_RUNTIME_METHODS"] += ["ccall", "stringToUTF8", "lengthBytesUTF8"]
    env["EXPORTED_FUNCTIONS"] += [
        "_glxInit",
        "_glxInitBufferDataAndGlState",
        "_glxUpdateContextId",
        "_glxCommandBufferFlush",
    ]


def build_template(target, source, env):
    import brotli

    import version

    js, wasm, reference, game, entry, license_file, *wrapper = source
    # Use the released SDK, adapter, loader and artwork verbatim. Never ship the
    # sample app ID, game scripts, subpackage payload or old engine from the TPZ.
    with (
        zipfile.ZipFile(reference.abspath) as original,
        zipfile.ZipFile(str(target[0]), "w", compression=zipfile.ZIP_DEFLATED) as package,
    ):
        for name in SHELL:
            data = original.read(name)
            if name == "game.json":
                settings = json.loads(data)
                settings["subpackages"] = [pkg for pkg in settings["subpackages"] if pkg["name"] == "engine"]
                data = json.dumps(settings, ensure_ascii=False, indent=2).encode("utf-8")
            elif name in ("project.config.json", "project.private.config.json"):
                settings = json.loads(data)
                for key in ("appid", "projectname", "isGameTourist"):
                    settings.pop(key, None)
                data = json.dumps(settings, ensure_ascii=False, indent=2).encode("utf-8")
            package.writestr(name, data)
        package.write(game.abspath, "game.js")
        package.write(entry.abspath, "engine/game.js")
        package.write(license_file.abspath, "godot-runtime-license.txt")
        # Assemble the classic Engine interface in the same scope as the modular
        # Emscripten factory, without searching or patching compiler output.
        # The released adapter reports performance.now() in seconds. Emscripten
        # expects milliseconds. Scope the SDK clock to this factory only.
        glue = b";(function(performance) {\n" + js.get_contents() + b"\n;(function(Godot) {\n"
        glue += b"\n".join(item.get_contents() for item in wrapper)
        package.writestr("engine/godot.js", glue + b"\n})(Godot);\n})({now: GameGlobal.nowPolyfill});\n")
        package.writestr(
            "engine/godot.wasm.br", brotli.compress(wasm.get_contents(), quality=9), compress_type=zipfile.ZIP_STORED
        )
        package.writestr("wechat.version", f"2:{version.major}.{version.minor}:{env['target']}:glx-4.7.0.8")


def add_template(env, build):
    assets = [env.File(env["wechat_reference"])]
    assets += [env.File("wechat/template/" + name) for name in ("game.js", "engine/game.js", "LICENSE")]
    assets += [env.File("js/engine/" + name) for name in ("features.js", "preloader.js", "config.js")]
    assets.append(env.File("wechat/template/engine/engine.js"))
    variant = env["target"].removeprefix("template_")
    env.Command(f"#bin/wechat_{variant}.zip", [*build, *assets], build_template)
