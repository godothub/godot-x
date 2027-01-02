"""Stage instrumented copies of compare_release.py outputs for local Mini Game DevTools."""

import argparse
import base64
import hashlib
import json
import os
import re
import secrets
import shutil
import struct
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

PROBE = Path(__file__).with_name("probe.js")
SIDES = ("old", "new", "debug")


def stage(pairs, output, sides, endpoint, appid):
    if appid != "touristappid" and not re.fullmatch(r"wx[a-f0-9]{16}", appid):
        raise ValueError("Expected a Mini Game AppID or touristappid")
    reference = (pairs / "old/inputs.json").read_bytes()
    if not json.loads(reference):
        raise ValueError("Missing input hashes")
    probe = PROBE.read_text(encoding="utf-8")
    for side in sides:
        root = pairs / side
        if (root / "inputs.json").read_bytes() != reference:
            raise ValueError(f"{side}: mismatched fixture")
        src = root / "game"
        game = output / side
        if (src / "devtools-probe.js").exists() or (src / "app.json").exists() or (src / "app.js").exists():
            raise ValueError(f"{side}: expected an uninstrumented Mini Game")
        if json.loads((src / "game.json").read_bytes()) != json.loads((pairs / "old/game/game.json").read_bytes()):
            raise ValueError(f"{side}: mismatched game.json")
        shutil.copytree(src, game)
        for name in ("project.config.json", "project.private.config.json"):
            path = game / name
            cfg = json.loads(path.read_bytes())
            private = name.startswith("project.private.")
            if cfg.get("compileType", "game" if private else None) != "game":
                raise ValueError(f"{side}: {name} selects a Mini Program")
            if private:
                if "appid" in cfg or "isGameTourist" in cfg:
                    raise ValueError(f"{side}: private settings override the selected Mini Game identity")
            elif cfg.get("isGameTourist") is not (cfg.get("appid") == "touristappid"):
                raise ValueError(f"{side}: inconsistent Mini Game tourist flag")
            settings = cfg.setdefault("setting", {})
            for key in ("es6", "enhance"):
                if not private or key in settings:
                    if side != "old" and settings.get(key) is not False:
                        raise ValueError(f"{side}: exported {name} must disable {key}")
                    settings[key] = False
            if not private:
                cfg.update(appid=appid, isGameTourist=appid == "touristappid", projectname=f"WX-compare-{side}")
            path.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        # Run before the original entry point, retaining its module system.
        entry = game / "game.js"
        prefix = "import './devtools-probe'\n" if side == "old" else "require('./devtools-probe');\n"
        entry.write_bytes(prefix.encode() + entry.read_bytes())
        js = probe.replace("RECEIVER_URL", f"{endpoint}/{side}")
        (game / "devtools-probe.js").write_text(js, encoding="utf-8")
        print(f"Staged {game}", flush=True)
    (output / "inputs.sha256").write_text(hashlib.sha256(reference).hexdigest() + "\n", encoding="ascii")


class Receiver(BaseHTTPRequestHandler):
    # Do not log the random endpoint or the local request contents.
    def log_message(self, *args):
        pass

    def do_POST(self):
        match = self.server.route.fullmatch(self.path)
        if not match:
            return self.send_error(404)
        side, stamp, name = match.groups()
        try:
            size = int(self.headers["Content-Length"])
            png = name.endswith(".png")
            if not 0 < size <= (8_192_000 if png else 150_000):
                raise ValueError("Event batch or frame is too large")
            data = self.rfile.read(size)
            folder = self.server.output / f"{stamp}-{side}"
            folder.mkdir(exist_ok=True)
            if png:
                image = base64.b64decode(data, validate=True)
                if not image.startswith(b"\x89PNG\r\n\x1a\n") or len(image) < 100:
                    raise ValueError("Expected PNG")
                if not all(0 < n <= 4096 for n in struct.unpack(">II", image[16:24])):
                    raise ValueError("Unexpected frame size")
                if len(list(folder.glob("*.png"))) >= 32:
                    raise ValueError("Too many frames")
                (folder / name).write_bytes(image)
            else:
                events = json.loads(data)
                if not isinstance(events, list) or not 1 <= len(events) <= 100:
                    raise ValueError("Malformed event batch")
                if any(not isinstance(e, dict) or not isinstance(e.get("t"), int) or "i" not in e for e in events):
                    raise ValueError("Malformed event")
                with (folder / "events.jsonl").open("a", encoding="utf-8") as log:
                    for event in events:
                        print(json.dumps(event, ensure_ascii=False, separators=(",", ":")), file=log)
                        if event["type"] in ("capture", "error", "uncaught", "package.success", "package.fail"):
                            print(folder.name, event["type"], event.get("name", ""), flush=True)
        except (TypeError, ValueError, KeyError, OSError):
            return self.send_error(400)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b"{}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pairs", type=Path, required=True, help="audio or clean folder from compare_release.py")
    parser.add_argument("--output", type=Path, required=True, help="New disposable directory outside --pairs")
    parser.add_argument("--sides", choices=SIDES, nargs="+", default=["old", "new"])
    parser.add_argument("--seconds", type=int, default=3600)
    args = parser.parse_args()
    output, pairs = args.output.resolve(), args.pairs.resolve()
    if pairs == output or pairs in output.parents or args.seconds <= 0:
        parser.error("Use a fresh output outside the exports and a positive timeout")
    output.mkdir(parents=True)
    token = secrets.token_urlsafe(24)
    with HTTPServer(("127.0.0.1", 0), Receiver) as server:
        server.timeout = 1
        server.output = output / "observations"
        server.output.mkdir()
        server.route = re.compile(
            "/" + token + "/(" + "|".join(args.sides) + r")/(\d{13})/(events|[a-zA-Z0-9_]{1,26}\.png)"
        )
        endpoint = f"http://127.0.0.1:{server.server_port}/{token}"
        stage(pairs, output, args.sides, endpoint, os.getenv("WX_MINIGAME_APP_ID") or "touristappid")
        end = time.monotonic() + args.seconds
        print("Open one staged game at a time. Ctrl+C or create STOP in the output folder to finish.", flush=True)
        try:
            while time.monotonic() < end and not (output / "STOP").exists():
                server.handle_request()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
