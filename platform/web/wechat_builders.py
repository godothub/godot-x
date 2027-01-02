"""Build the self-contained Mini Game shell beside the desktop editor."""

import sys
import zipfile
from pathlib import Path

from methods import print_error, print_info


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
    if env["wx_glx_lib"]:
        archive = Path(env["wx_glx_lib"]).resolve()
        if not archive.is_file() or archive.suffix != ".a":
            print_error(f"Expected a matching EmscriptenGLX archive at {archive}.")
            sys.exit(255)
        env["wx_glx_lib"] = str(archive)
        env["disable_exceptions"] = False
        env.Append(CXXFLAGS=["-fexceptions"])
        env.Append(LINKFLAGS=["-fexceptions", str(archive)])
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

    js, wasm, *assets = source
    with zipfile.ZipFile(str(target[0]), "w", compression=zipfile.ZIP_DEFLATED) as package:
        package.write(js.abspath, "engine/godot.js")
        package.writestr(
            "engine/godot.wasm.br", brotli.compress(wasm.get_contents(), quality=9), compress_type=zipfile.ZIP_STORED
        )
        for asset in assets:
            name = Path(asset.abspath).relative_to(Path(__file__).parent / "wechat" / "template").as_posix()
            package.write(asset.abspath, "godot-runtime-license.txt" if name == "LICENSE" else name)
        package.writestr(
            "wechat.version", f"1:{version.major}.{version.minor}:{env['target']}:{int(bool(env['wx_glx_lib']))}"
        )


def add_template(env, build):
    files = [
        "game.js",
        "godot-loader.js",
        "godot-sdk.js",
        "weapp-adapter.js",
        "engine/game.js",
        "LICENSE",
    ]
    variant = env["target"].removeprefix("template_")
    assets = [env.File("wechat/template/" + name) for name in files]
    env.Command(f"#bin/wechat_{variant}.zip", [*build, *assets], build_template)
