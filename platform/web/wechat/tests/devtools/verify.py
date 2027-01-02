"""Verify paired real Mini Game DevTools observations of the empty-tips4.7 fixture."""

import argparse
import csv
import hashlib
import json
import math
import re
from collections import defaultdict
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

FRAMES = ("first", "main", "dismissed", "text", "images", "keyboard", "second", "rotation")
SCENE_FRAMES = ("first", "main", "dismissed", "second", "rotation")
AUDIO_TAPS = ((195, 487), (195, 750), (195, 776), (195, 695), (195, 721), (195, 666))
POOL_FRAMES = tuple(f"short{i}" for i in range(2, 11))
ERRORS = (
    "error",
    "uncaught",
    "unhandledRejection",
    "package.fail",
    "inner.onError",
    "captureError",
    "noGL",
    "wrapError",
)
DISPLAY = (390, 844, 3)
SIZE = (1170, 2532)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_run(folder, csv_path, retry=False):
    lines = (folder / "events.jsonl").read_text(encoding="utf-8").splitlines()
    events = sorted(map(json.loads, lines), key=lambda e: e["i"])
    require(events and [e["i"] for e in events] == list(range(1, len(events) + 1)), "Missing or duplicate events")
    by = defaultdict(list)
    for event in events:
        by[event["type"]].append(event)
        if retry and event["type"] in ("error", "package.fail"):
            # Retry sessions validate the exact allowed diagnostics per tap.
            continue
        require(event["type"] not in ERRORS, f"Runtime failure at event {event['i']} ({event['type']})")
        require(not re.search(r"(?:SCRIPT )?ERROR:", event.get("text", "")), f"Error at {event['i']}")
    (host,) = by["host"]
    (surface,) = by["surface"]
    require(host["platform"] == "devtools", "Expected DevTools")
    require((host["width"], host["height"], host["dpr"]) == DISPLAY, "Use iPhone 12/13 (Pro), DPR 3")
    require((surface["width"], surface["height"]) == SIZE and surface["download"] == 1, "Wrong canvas or loader")
    require(not surface["glx"] and "WebGL 2" in surface["version"], "Expected DevTools WebGL2 fallback")
    require([e["count"] for e in by["frame"]] == [1, 2, 30, 60, 120, 300], "Frame delivery stalled")
    require(len(by["touch"]) == len(by["release"]) > 0, "Unbalanced touch events")
    require(by["frame"][-1]["i"] < by["touch"][0]["i"], "Wait for 300 frames before interacting")
    for i, (touch, release) in enumerate(zip(by["touch"], by["release"]), 1):
        require(touch["number"] == release["number"] == i and touch["i"] < release["i"], "Unmatched tap")
    require(not by["missing"] and not by["immutable"], "Incomplete DevTools probe")
    require(any(e["text"].startswith("Engine has started") for e in by["log"]), "Engine failed to start")
    packages = [e["name"] for e in by["package"]]
    require(packages and packages[0] == "engine", "Engine package not requested")
    if not retry:
        require([e["name"] for e in by["package.success"]] == packages, "Incomplete package loads")
    require(not any("PARITY_READY" in event["text"] for event in by["log"]), "Simulated-host driver activated")
    (version,) = [e["text"] for e in by["log"] if e["text"].startswith("Godot Engine")]
    (first,) = [e for e in by["capture"] if e["name"] == "first" and e["count"] == 1]
    require(0 < first["stamp"] <= first["t"] and first["t"] < by["touch"][0]["t"], "First frame timing")
    summary = {
        "session": folder.name,
        "engine": version,
        "device": host["model"],
        "sdk": host["sdk"],
        "crypto_manager": any(e["rng"] == "function" for e in by["wx.cryptoManager"]),
        "touches": len(by["touch"]),
        "webgl": surface["version"],
        "first_ms": first["stamp"],
        "engine_package_ms": by["package.success"][0]["t"] - by["package"][0]["t"],
        "events": len(events),
        "events_sha256": digest(folder / "events.jsonl"),
    }
    start = int(folder.name.split("-")[0])
    with csv_path.open(encoding="ascii") as stream:
        meter = [
            (int(row["utc_ms"]) - start, float(row["peak"]))
            for row in csv.DictReader(stream)
            if int(row["session_count"]) > 0 and start <= int(row["utc_ms"]) <= start + events[-1]["t"] + 4000
        ]
    require(meter and all(0 <= peak <= 1 for _, peak in meter), "Missing or invalid session meter samples")
    return by, meter, summary


def level(meter, label, start, end, audible=True):
    # Ignore pipeline tails between actions. A missing session is not evidence of silence.
    samples = [(t, v) for t, v in meter if start <= t < end]
    require(len(samples) >= 8, f"Too few samples for {label}")
    times = [start, *(t for t, _ in samples), end]
    require(max(b - a for a, b in zip(times, times[1:])) <= 500, f"Meter gap during {label}")
    peak = max(v for t, v in samples)
    if audible is not None:
        require((peak > 0.00001) if audible else (peak == 0), f"{label} peak {peak}")
    return {
        "start_ms": start,
        "end_ms": end,
        "samples": len(samples),
        "peak": peak,
        "nonzero": sum(v > 0.00001 for t, v in samples),
    }


def open_frame(folder, name):
    path = folder / (name + ".png")
    with Image.open(path) as frame:
        require(frame.size == SIZE and frame.format == "PNG", f"Invalid frame {path.name}")
        rgb = frame.convert("RGB")
    require(max(ImageStat.Stat(rgb).stddev) > 10, f"Blank frame {path.name}")
    return rgb


def compare_frames(baseline, candidate, names=FRAMES):
    # The background shader is time-dependent. Compare the dark intro panel
    # separately, then require exact full frames of the deterministic sub-scene.
    panel = (264, 1004, 907, 1520)
    result = {}
    for name in names:
        a, b = open_frame(baseline, name), open_frame(candidate, name)
        if name in ("second", "rotation"):
            require(ImageChops.difference(a, b).getbbox() is None, f"Pixel difference in {name}")
            result[name + "_identical"] = True
        if name == "images":
            # Compare each displayed image away from the translucent round
            # corners. SVG rasterization and PNG encoding may change upstream.
            result["preview_deltas"] = []
            for box in ((239, 803, 414, 962), (738, 794, 919, 945)):
                left, right = a.crop(box), b.crop(box)
                require(min(ImageStat.Stat(left).stddev) > 15, "Missing PNG preview")
                maximum = max(high for low, high in ImageChops.difference(left, right).getextrema())
                require(maximum <= 1, "PNG preview changed")
                result["preview_deltas"].append(maximum)
        if name == "first":
            diff = ImageChops.difference(a.crop(panel), b.crop(panel))
            maximum = max(high for low, high in diff.getextrema())
            require(maximum <= 5, f"Intro panel pixel difference {maximum}")
            result.update(panel=panel, max_channel_delta=maximum, mean_channel_delta=ImageStat.Stat(diff).mean)
    for folder in (baseline, candidate):
        require(
            ImageChops.difference(open_frame(folder, "second"), open_frame(folder, "rotation")).getbbox() is not None,
            "Static subpackage scene",
        )
        a, b = (open_frame(folder, n).crop(panel) for n in ("main", "dismissed"))
        require(max(ImageStat.Stat(ImageChops.difference(a, b)).mean) > 15, "Intro did not close")
    return result


def sample_details(by):
    starts = [e for e in by["web.start"] if e["duration"] < 1]
    require(starts, "Missing Web Audio output")
    results = set()
    rate = by["web.context"][0]["sampleRate"]
    for e in starts:
        require(e["state"] == "running" and e["peak"] > 0.01, "Silent or suspended Web Audio buffer")
        require(any(end["id"] == e["id"] and end["i"] > e["i"] for end in by["web.ended"]), "Short audio lost ended")
        require(e["rate"] == rate and e["channels"] == 2, "Unexpected rate or channel count")
        frames = e["frames"]
        require(rate != 48000 or frames == 30719, "Wrong gapless MP3 duration at 48 kHz")
        require(math.isclose(e["duration"] * rate, frames, abs_tol=0.00001), "Inconsistent short sample")
        results.add((rate, frames, round(e["peak"], 6)))
    require(len(results) == 1, "Changing sample content")
    require(all(len(e.get("checksums") or []) == 2 for e in starts), "Missing stereo checksums")
    require(len({tuple(e["checksums"]) for e in starts}) == 1, "Different decoded effects")
    rate, frames, peak = results.pop()
    effect = {"rate": rate, "frames": frames, "channels": 2, "peak": peak, "duration": frames / rate}
    effect["checksums"] = starts[0]["checksums"]
    return effect


def check_scene(by, result, retry=False):
    times = [event["t"] for event in by["touch"]]
    captures = {e["name"]: e for e in by["capture"]}
    logs = [event["text"] for event in by["log"]]
    require(abs(by["touch"][-1]["y"] - 48) < 17 and abs(by["touch"][-1]["x"] - 195) < 57, "No subpackage tap")
    expected = ["engine", "subpack", "subpack"] if retry else ["engine", "subpack"]
    require([e["name"] for e in by["package.success"]] == expected, "Incomplete package loads")
    success = by["package.success"][-1]
    require(times[-1] < success["t"] < captures["second"]["stamp"], "Unexpected subpackage order")
    progress = [
        int(n)
        for line in logs
        if "wechat_subpackage_progress" in line
        for n in re.findall(r'"progress":\s*(\d+)', line)
    ]
    # A cached package may be delivered immediately, with no progress callbacks.
    require(progress and (retry or progress[0] == 0) and progress[-1] == 100, "Incomplete subpackage progress")
    mounts = [e for e in by["log"] if '"pack_mounted"' in e["text"]]
    require(len(mounts) == 1 and "subpack.bin" in mounts[0]["text"], "Expected one subpackage mount")
    (scene,) = [e for e in by["log"] if e["text"] == "PARITY_SECOND_SCENE"]
    require(success["i"] < mounts[0]["i"] < scene["i"], "Scene started outside the successful request")
    require([captures[k]["count"] - scene["count"] for k in ("second", "rotation")] == [4, 22], "Wrong scene frames")
    result.update(progress=progress, subpack_ms=success["t"] - by["package"][-1]["t"], scene_ms=scene["t"] - times[-1])


def check_taps(touches, buttons):
    # Logical coordinates on the selected simulator, with room for human aim.
    require(len(touches) >= len(buttons) + 1, "Incomplete interaction sequence")
    for index, (x, y) in enumerate(buttons):
        touch = touches[index]
        require(abs(touch["x"] - x) < 50 and abs(touch["y"] - y) < 11, f"Unexpected touch {index + 1}")


def check_main(folder, csv_path, candidate):
    by, meter, result = load_run(folder, csv_path)
    captures = {e["name"]: e for e in by["capture"]}
    require(captures["main"]["count"] == 12, "Missing initial animation frame")
    require(tuple(captures) == FRAMES, "Missing main, interaction or second-scene screenshots")
    result["canvas_sha256"] = {name: digest(folder / (name + ".png")) for name in FRAMES}
    touches = by["touch"]
    buttons = (*AUDIO_TAPS, (198, 798), (162, 812), (112, 498), (273, 498), (195, 638))
    check_taps(touches, buttons)
    times = [event["t"] for event in touches]
    bgm, replay = by["inner.onPlay"]
    files = {e["file"] for e in by["inner.play"]}
    require(len(files) == 1 and re.fullmatch(r"[a-f0-9]{64}\.mp3", next(iter(files))), "Wrong BGM path")
    (stopped,) = by["inner.stop"]
    (start,) = by["web.start"]
    (ended,) = by["web.ended"]
    require(times[3] <= stopped["t"] < times[4] <= start["t"] < ended["t"] < times[5] <= replay["t"], "Audio order")
    result["levels"] = {
        "bgm": level(meter, "BGM", bgm["t"] + 650, times[1] - 40),
        "mute": level(meter, "mute", times[1] + 650, times[2] - 40, False),
        "restore": level(meter, "restore", times[2] + 650, stopped["t"] - 40),
        "stop": level(meter, "stop", stopped["t"] + 650, times[4] - 40, False),
        "short": level(meter, "short", start["t"], ended["t"] - 40),
        "ended": level(meter, "ended", ended["t"] + 650, times[5] - 40, False),
        "replay": level(meter, "replay", replay["t"] + 650, times[6] - 40),
        "master": level(meter, "master", times[6] + 650, times[7] - 40),
        "music": level(meter, "music", times[7] + 650, times[8] - 40),
    }
    volumes = []
    for index in (1, 2, 6, 7):
        clocks = [c for c in by["inner.clock"] if times[index] + 300 <= c["t"] < times[index + 1]]
        require(clocks and not clocks[-1]["paused"], f"Missing audio clock for touch {index + 1}")
        volumes.append(round(clocks[-1]["volume"], 4))
    require(volumes[:2] == [0, 0.1] and 0 < volumes[2] < 0.1 and volumes[3] > volumes[2], "Volume or mute failed")
    clocks = [
        c
        for c in by["inner.clock"]
        if c["id"] == replay["id"] and c["t"] >= replay["t"] and c["loop"] and not c["paused"]
    ]
    a, b = next(
        ((a, b) for a, b in zip(clocks, clocks[1:]) if a["time"] > a["duration"] - 4 and b["time"] < 4), (None, None)
    )
    require(a and b and a["duration"] > 150, "No natural BGM wrap")
    require(abs((b["t"] - a["t"]) / 1000 - (b["time"] + a["duration"] - a["time"])) < 0.5, "BGM loop stalled")
    result["bgm"] = {"duration": a["duration"], "file": files.pop(), "wrap": [a["time"], b["time"]], "volumes": volumes}
    result["levels"]["loop"] = level(meter, "loop", a["t"] - 500, b["t"] + 1000)
    result["effect"] = sample_details(by)
    logs = [event["text"] for event in by["log"]]
    values = re.findall(r"当前随机测试写入字符串(\d+)", "\n".join(logs))
    require(len(values) == 2 and values[0] == values[1], "Random text did not round-trip")
    require(sum("128x128" in line for line in logs) == 2, "Expected two successful PNG reads")
    (size,) = re.findall(r"FileAccess 读取数据完成,字节数: (\d+)", "\n".join(logs))
    result["png_bytes"] = int(size)
    require(result["png_bytes"] > 0, "Empty PNG file")
    require(by["keyboard.input"][-1]["length"] == by["keyboard.complete"][-1]["length"] == 9, "Input lost")
    require(all(by[name][-1]["expected"] for name in ("keyboard.input", "keyboard.complete")), "Wrong input")
    result["keyboard_shows"] = len(by["keyboard.show"])
    if candidate:
        require(result["keyboard_shows"] == 1 and len(by["keyboard.complete"]) == 1, "First tap dismissed keyboard")
        require(len(touches) == len(buttons) + 1, "Extra touch needed")
        require(
            times[10]
            <= by["keyboard.show"][0]["t"]
            < by["keyboard.input"][-1]["t"]
            <= by["keyboard.complete"][0]["t"]
            < times[-1],
            "Unexpected keyboard sequence",
        )
    check_scene(by, result)
    require(by["inner.onPause"][-1]["paused"] and by["inner.onPause"][-1]["t"] >= times[-1], "BGM survived exit")
    return result


def check_pools(folder, csv_path, _candidate):
    by, meter, result = load_run(folder, csv_path)
    touches = [event["t"] for event in by["touch"]]
    require([e["name"] for e in by["capture"]] == ["first", "main", "dismissed", *POOL_FRAMES], "Missing pool frames")
    result["canvas_sha256"] = {name: digest(folder / (name + ".png")) for name in POOL_FRAMES}
    require(len(touches) == 11, "Dismiss, open regression, run seven rows in order, reset, back")
    require(len(by["inner.play"]) == 2 and touches[1] <= by["inner.pause"][0]["t"] < touches[2], "BGM still playing")
    require(len(by["web.start"]) == len(by["web.ended"]) == 27, "Expected 3 x (1 + 8) Sample starts and ends")
    result["effect"] = sample_details(by)
    result["levels"] = {"before": level(meter, "before", touches[1] + 1000, touches[2] - 40, False)}
    for i, name in enumerate(("master", "master8", "static", "static8", "dynamic", "dynamic8", "stream8"), 2):
        start, end = touches[i : i + 2]
        lines = [e["text"] for e in by["log"] if start <= e["t"] < end and "[ShortAudioRegression]" in e["text"]]
        count = 8 if name.endswith("8") else 1
        bus = "StaticSFX -> Master" if "static" in name else "DynamicSFX -> Master" if i >= 6 else "Master -> Output"
        require(len(lines) == count and all(bus in line for line in lines), f"Missing {name} calls")
        require(len({line.split("player=")[1].split(" | ")[0] for line in lines}) == count, f"Lost {name} players")
        if count == 8:
            require(all(f"({j}/8)" in line for j, line in enumerate(lines, 1)), f"Wrong {name} sequence")
        if name == "stream8":
            transitions = [e["audible"] for e in by["web.output"] if start <= e["t"] < end]
            require(transitions and transitions[0] and not transitions[-1], "Missing Stream output or tail")
        else:
            require(sum(start <= e["t"] < end for e in by["web.start"]) == count, f"Missing {name} samples")
        result["levels"][name] = level(meter, name, start, end - 40)
        level(meter, name + " tail", end - 800, end - 40, False)
    require(any("已重置" in e["text"] for e in by["log"]), "Missing reset")
    result["levels"]["reset"] = level(meter, "reset", touches[9] + 650, touches[10] - 40, False)
    require(by["inner.play"][-1]["t"] >= touches[10], "Did not return to main")
    result["levels"]["back"] = level(meter, "back", by["inner.play"][-1]["t"] + 650, by["inner.play"][-1]["t"] + 3000)
    return result


def check_background(by, meter, result):
    (hidden,) = by["hide"]
    initial, returned = by["show"]
    taps = by["touch"]
    require(initial["t"] < hidden["t"] < returned["t"] < taps[0]["t"], "Unexpected background sequence")
    require(returned["t"] - hidden["t"] >= 5000, "Keep the game in the background for at least five seconds")
    require(taps[0]["count"] > returned["count"], "No game frames after returning")
    result["background_ms"] = returned["t"] - hidden["t"]
    result["levels"] = {
        "before": level(meter, "before hiding", hidden["t"] - 3500, hidden["t"] - 50),
        "hidden": level(meter, "hidden", hidden["t"] + 750, returned["t"] - 50, None),
        "after": level(meter, "upon return", returned["t"] + 750, taps[1]["t"] - 50),
    }
    return hidden["t"], returned["t"]


def check_lifecycle(folder, csv_path, _candidate):
    by, meter, result = load_run(folder, csv_path)
    check_background(by, meter, result)
    taps = by["touch"]
    require(len(taps) == 4, "Dismiss, stop, play one effect and run the network test")
    (stopped,) = by["inner.stop"]
    (started,) = by["web.start"]
    (ended,) = by["web.ended"]
    (status,) = by["http.status"]
    (request,) = by["http.result"]
    require(
        taps[1]["t"] <= stopped["t"] < taps[2]["t"] <= started["t"] < ended["t"] < taps[3]["t"], "Bad audio sequence"
    )
    require(taps[3]["t"] <= request["t"] <= status["t"], "Unexpected request timing")
    require(request["value"] == 0 and status["value"] == 200, "HTTPS request failed")
    (counter,) = by["save.counter"]
    require(isinstance(counter["value"], int), "Expected a previously saved demo counter")
    result["saved_counter"] = counter["value"]
    result["http"] = {"result": request["value"], "status": status["value"]}
    result["effect"] = sample_details(by)
    require(len(started["checksums"]) == 2, "Missing channel checksums")
    result["pcm_checksums"] = started["checksums"]
    result["levels"].update({
        "stop": level(meter, "stop", stopped["t"] + 650, started["t"] - 40, False),
        "effect": level(meter, "effect", started["t"], ended["t"] - 40),
        "tail": level(meter, "tail", ended["t"] + 650, taps[3]["t"] - 40, False),
    })
    return result


def check_embedded(folder, csv_path, _candidate):
    by, meter, result = load_run(folder, csv_path)
    taps = by["touch"]
    require(len(taps) == 7 and not by["inner.play"], "Expected embedded Web Audio and exactly seven taps")
    check_taps(taps, AUDIO_TAPS)
    hidden, returned = check_background(by, meter, result)
    require(result["levels"]["hidden"]["peak"] == 0, "Embedded BGM still audible in background")
    for a, b, state in ((hidden, returned, "suspended"), (returned, taps[1]["t"], "running")):
        clocks = [e for e in by["web.clock"] if a + 500 < e["t"] < b]
        require(clocks and all(e["state"] == state for e in clocks), f"Expected {state} Web Audio context")
    require([e["name"] for e in by["capture"]] == list(SCENE_FRAMES), "Incomplete embedded scene captures")
    result["canvas_sha256"] = {name: digest(folder / (name + ".png")) for name in SCENE_FRAMES}
    times = [e["t"] for e in taps]
    starts = by["web.start"]
    (effect,) = [e for e in starts if e["duration"] < 1]
    (end,) = [e for e in by["web.ended"] if e["id"] == effect["id"]]
    require(times[4] <= effect["t"] < end["t"] < times[5], "Isolated effect missing")
    result["effect"] = sample_details(by)
    require(len(effect["checksums"]) == 2, "Missing stereo checksums")
    result["pcm_checksums"] = effect["checksums"]

    # Older templates may re-create the source in onended. Newer templates
    # loop natively. Compare the decoded data and actual output across a full
    # period, not the number of sources or the Web Audio context clock alone.
    music = [e for e in starts if e is not effect]
    require(music and music[0]["t"] < hidden, "No autoplay")
    replay = next(e for e in music if e["t"] >= times[5])
    require(replay["t"] - times[5] < 2000 and replay["state"] == "running", "No BGM on replay")
    require(replay["rate"] == 48000 and replay["channels"] == 2 and replay["frames"] == 7543327, "Wrong BGM format")
    for e in music:
        for field in ("rate", "channels", "frames", "duration", "peak"):
            require(e[field] == replay[field], f"Changed BGM {field}")
    require(math.isclose(replay["duration"] * replay["rate"], replay["frames"]), "Inconsistent BGM duration")
    (pcm,) = [p for p in by["web.pcm"] if p["id"] == replay["id"]]
    require(
        len(pcm["checksums"]) == 2 and all(p["checksums"] == pcm["checksums"] for p in by["web.pcm"]),
        "BGM data changed",
    )
    result["bgm"] = {name: replay[name] for name in ("duration", "rate", "channels", "frames", "peak", "loop")}
    result["bgm"]["checksums"] = pcm["checksums"]
    replay_at = replay["t"]
    wrap = replay_at + round(1000 * replay["duration"])
    require(times[-1] > wrap + 8500, "Wait for the entire track and at least nine more seconds")
    result["levels"].update({
        "mute": level(meter, "mute", times[1] + 650, times[2] - 40, False),
        "restore": level(meter, "restore", times[2] + 650, times[3] - 40),
        "stop": level(meter, "stop", times[3] + 650, times[4] - 40, False),
        "effect": level(meter, "effect", effect["t"], end["t"] - 40),
        "tail": level(meter, "tail", end["t"] + 650, times[5] - 40, False),
        "replay": level(meter, "replay", replay_at + 650, replay_at + 8000),
        "loop": level(meter, "loop", wrap + 650, wrap + 8000),
    })
    require(
        math.isclose(result["levels"]["replay"]["peak"], result["levels"]["loop"]["peak"], rel_tol=0.1),
        "The same passage changed level on repeat",
    )
    if replay["loop"]:
        require(
            replay["loopStart"] == 0 and math.isclose(replay["loopEnd"], replay["duration"]), "Incorrect loop points"
        )
        require(not any(e["id"] == replay["id"] and e["t"] < times[-1] for e in by["web.ended"]), "BGM ended early")
    else:
        (ended,) = [e for e in by["web.ended"] if e["id"] == replay["id"]]
        require(abs(ended["time"] - replay["time"] - replay["duration"]) < 0.5, "Unexpected BGM end time")
        require(any(e["id"] != replay["id"] and abs(e["t"] - ended["t"]) < 500 for e in music), "BGM did not restart")
    check_scene(by, result)
    (scene,) = [e for e in by["log"] if e["text"] == "PARITY_SECOND_SCENE"]
    result["levels"]["exit"] = level(meter, "scene exit", scene["t"] + 1000, scene["t"] + 3000, False)
    return result


def check_timing(folder, csv_path, _candidate):
    by, meter, result = load_run(folder, csv_path)
    require(len(by["touch"]) == 2, "Timing run needs only dismiss and subpackage")
    check_taps(by["touch"], AUDIO_TAPS[:1])
    require([e["name"] for e in by["capture"]] == list(SCENE_FRAMES), "Missing timing frames")
    require(not by["hide"], "Timing run was interrupted")
    require(by["inner.onPause"][-1]["paused"], "Background audio not paused on exit")
    result["canvas_sha256"] = {name: digest(folder / (name + ".png")) for name in SCENE_FRAMES}
    result["saved_counter"] = by["save.counter"][0]["value"]
    result["frames_300_ms"] = by["frame"][-1]["t"] - result["first_ms"]
    result["levels"] = {"bgm": level(meter, "bgm", by["inner.onPlay"][0]["t"] + 650, by["touch"][-1]["t"] - 40)}
    check_scene(by, result)
    return result


def check_retry(folder, csv_path, candidate):
    by, meter, result = load_run(folder, csv_path, retry=True)
    taps = by["touch"]
    require(len(taps) == 4, "Dismiss and make three package requests")
    check_taps(taps, (AUDIO_TAPS[0], (195, 48), (195, 48)))
    require([e["name"] for e in by["package"]] == ["engine", "parity_missing", "subpack", "subpack"], "Wrong retries")
    (failed,) = by["package.fail"]
    require(
        failed["name"] == "parity_missing" and taps[1]["i"] < failed["i"] < taps[2]["i"], "Expected unknown package"
    )
    require([e["name"] for e in by["capture"]] == list(SCENE_FRAMES), "Incomplete retry frames")
    result["canvas_sha256"] = {name: digest(folder / (name + ".png")) for name in SCENE_FRAMES}
    for e in by["error"]:
        text = e["text"].strip()
        allowed = ["WARNING: SubpackRuntime has no local or remote pack path for: subpack", "at: push_warning ("]
        if not candidate:
            allowed += [
                "Error calling method load_pack on: error:",
                "WARNING: SubpackRuntime failed to load subpack pack file:",
            ]
        require(
            taps[1]["i"] < e["i"] < taps[3]["i"] and text.startswith(tuple(allowed)),
            "Unexpected error during retry: " + text,
        )
    result["attempts"] = []
    for i in range(1, 4):
        end = taps[i + 1]["i"] if i < 3 else result["events"] + 1
        lines = [e["text"] for e in by["log"] if taps[i]["i"] < e["i"] < end]
        require(lines.count(f"PARITY_ATTEMPT {i}") == 1, f"Missing attempt {i}")
        count = sum('"wechat_subpackage_load_complete"' in line for line in lines)
        errors = sum('"wechat_subpackage_load_failed"' in line for line in lines)
        mounted = sum('"pack_mounted"' in line for line in lines)
        result["attempts"].append({"success": count, "failure": errors, "mount": mounted})
        if i < 3:
            require(lines.count("分包加载失败") == 1 and not mounted, "Failed call did not return to the scene")
            if candidate:
                require(errors == 1 and not count, "Failed call reported success")
                require(not any('"progress": 100' in line for line in lines), "False 100% completion")
        else:
            require(lines.count("分包加载完成开始切换场景") == 1, "Duplicate or missing transition")
            require(count == mounted == 1 and not errors, "Retry did not mount once")
    require(by["inner.onPause"][-1]["t"] >= taps[-1]["t"], "Audio stopped before retry")
    result["levels"] = {"before_retry": level(meter, "BGM after failures", taps[2]["t"] + 750, taps[3]["t"] - 40)}
    check_scene(by, result, retry=True)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("old", "new", "old-meter", "new-meter", "report"):
        parser.add_argument("--" + name, type=Path, required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--retry", action="store_true", help="Verify the two failures and successful retry")
    mode.add_argument("--lifecycle", action="store_true", help="Compare a separate hide/show and network session")
    mode.add_argument("--embedded", action="store_true", help="Test the default embedded BGM, effect and subpackage")
    mode.add_argument("--timing", action="store_true", help="Measure one pair of uninterrupted game launches")
    mode.add_argument("--pools", action="store_true", help="Compare the separate ShortAudioRegression session")
    args = parser.parse_args()
    check = check_main
    if args.retry:
        check = check_retry
    elif args.lifecycle:
        check = check_lifecycle
    elif args.pools:
        check = check_pools
    elif args.embedded:
        check = check_embedded
    elif args.timing:
        check = check_timing
    legacy = check(args.old, args.old_meter, False)
    current = check(args.new, args.new_meter, True)
    require("v4.7.2.rc" in legacy["engine"] and legacy["engine"] != current["engine"], "Unexpected runtime pair")
    fields = ["sdk", "device", "webgl"]
    if not (args.timing or args.retry):
        fields.append("effect")
    for name in fields:
        require(legacy[name] == current[name], f"Different {name}: {legacy[name]} vs {current[name]}")
    report = {"old": legacy, "new": current}
    if args.timing or args.embedded or args.retry:
        report["images"] = compare_frames(args.old, args.new, SCENE_FRAMES)
    if args.timing or args.lifecycle:
        require(current["saved_counter"] == legacy["saved_counter"] + 1, "Persistent counter did not advance")
    if args.lifecycle or args.embedded:
        if args.embedded:
            for key in ("checksums", "frames", "channels", "rate", "duration"):
                require(legacy["bgm"][key] == current["bgm"][key], f"Different embedded BGM {key}")
        require(legacy["pcm_checksums"] == current["pcm_checksums"], "Decoded stereo sample changed")
        require(
            bool(legacy["levels"]["hidden"]["nonzero"]) == bool(current["levels"]["hidden"]["nonzero"]),
            "Background output behavior changed",
        )
    elif args.pools:
        for name in POOL_FRAMES:
            a, b = (open_frame(folder, name) for folder in (args.old, args.new))
            require(ImageChops.difference(a, b).getbbox() is None, f"Pool frame changed: {name}")
        report["identical_pool_frames"] = list(POOL_FRAMES)
    elif not (args.retry or args.timing):
        for name in ("file", "duration"):
            require(legacy["bgm"][name] == current["bgm"][name], f"Different BGM {name}")
        for a, b in zip(legacy["bgm"]["volumes"], current["bgm"]["volumes"]):
            require(abs(a - b) < 0.005, "Different volume response at the same slider positions")
        report["images"] = compare_frames(args.old, args.new)
    # Compare identical isolated passages, not peaks from differently timed
    # user interactions with the background music.
    if args.pools:
        passages = ("master", "master8", "static", "static8", "dynamic", "dynamic8", "stream8")
    elif args.lifecycle:
        passages = ("effect",)
    elif args.embedded:
        passages = ("effect", "replay", "loop")
    elif args.timing or args.retry:
        passages = ()
    else:
        passages = ("short",)
    for name in passages:
        require(
            math.isclose(legacy["levels"][name]["peak"], current["levels"][name]["peak"], rel_tol=0.10),
            f"Output level changed by more than 10% for {name}",
        )
    args.report.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print("Paired DevTools checks passed", args.report)


if __name__ == "__main__":
    main()
