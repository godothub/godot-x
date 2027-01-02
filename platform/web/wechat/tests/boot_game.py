"""Run a compare_release.py export against a local WeChat host in Chromium."""

import argparse
import json
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import brotli
from playwright.sync_api import sync_playwright


def run(game, chrome):
    code = "const modules = {};\n"
    data = {}
    for file in game.rglob("*"):
        key = file.relative_to(game).as_posix()
        if file.suffix == ".js":
            body = re.sub(r"(?m)^import\s+(['\"].+?['\"]);?\s*$", r"require(\1);", file.read_text(encoding="utf8"))
            code += f"modules[{json.dumps(key[:-3])}] = function(module, exports, require) {{\n{body}\n}};\n"
        elif file.suffix in (".br", ".bin", ".png", ".jpg", ".mp3"):
            data[key] = brotli.decompress(file.read_bytes()) if file.suffix == ".br" else file.read_bytes()
    code += Path(__file__).with_name("wx_host.js").read_text(encoding="utf8")
    events = []
    errors = []

    def log(message):
        print(message[:470], flush=True)
        events.append(message)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/":
                body = b"<!doctype html><body></body>"
            elif self.path[1:] in data:
                body = data[self.path[1:]]
            else:
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Content-Type", "text/html" if self.path == "/" else "application/octet-stream")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, sync_playwright() as p:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/"
        browser = p.chromium.launch(
            headless=True,
            executable_path=chrome,
            args=[
                "--enable-unsafe-swiftshader",
                "--use-angle=swiftshader",
                "--disable-extensions",
                "--autoplay-policy=no-user-gesture-required",
            ],
        )
        page = browser.new_page(viewport={"width": 480, "height": 800})
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base) else route.abort())
        page.on("console", lambda msg: log(msg.text))

        def on_error(err):
            errors.append(str(err))
            log(err.stack or str(err))

        page.on("pageerror", on_error)
        page.goto(base)
        page.evaluate(
            """async files => {
            window.payloads = {};
            for(const key of files) window.payloads[key] = await (await fetch('/'+key)).arrayBuffer();
        }""",
            list(data),
        )
        page.evaluate("() => {\n" + code + "\n}")
        for _ in range(180):
            page.wait_for_timeout(200)
            if errors or any("PARITY_SECOND_SCENE" in m for m in events):
                break
        page.wait_for_timeout(300)
        browser.close()
        server.shutdown()
    assert not errors, errors
    for marker in (
        "WX_UPDATE_CONFIRMED",
        "WX_PACKAGE engine",
        "PARITY_READY",
        "PARITY_FILE Godot 中文",
        "PARITY_AUDIO true",
        "WX_PACKAGE subpack",
        "PARITY_PACK true true",
        "PARITY_SECOND_SCENE",
    ):
        assert any(marker in m for m in events), marker
    if (game / "native-audio-manifest.json").is_file() and json.loads(
        (game / "native-audio-manifest.json").read_text()
    )["assets"]:
        assert any("WX_NATIVE_PLAY" in m for m in events)
    print("HOST_PASS")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game", type=Path)
    parser.add_argument("--chrome")
    args = parser.parse_args()
    run(args.game, args.chrome)
