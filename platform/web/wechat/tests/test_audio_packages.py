"""Run the released and native packers with a lossless WAV and an Ogg subpackage fixture."""

import argparse
import hashlib
import json
import shutil
import subprocess
import wave
from pathlib import Path

from compare_release import export, prepare
from test_export import run


def verify(args):
    root = args.output.resolve()
    old = root / "old"
    new = root / "new"
    for case in (old, new):
        prepare(args.project, case, case == old, True)
    src = old / "project/subpack"
    wav = src / "silent.wav"
    ogg = src / "sound.ogg"
    with wave.open(str(wav), "wb") as stream:
        stream.setparams((1, 2, 24000, 0, "NONE", ""))
        stream.writeframes(bytes(24000 * 2 * 5))
    subprocess.run(["ffmpeg", "-v", "error", "-i", wav, "-c:a", "libvorbis", ogg], check=True)
    export(args.editor47.resolve(), old, args.baseline)
    for file in (wav, ogg):
        for path in (file, file.with_suffix(file.suffix + ".import")):
            shutil.copyfile(path, new / "project/subpack" / path.name)
    export(args.editor.resolve(), new, None)
    original, actual = [
        json.loads((case / "game/native-audio-manifest.json").read_text(encoding="utf8")) for case in (old, new)
    ]
    assert actual == original, (actual, original)
    for name, codec in (("silent.wav", "wav"), ("sound.ogg", "mp3")):
        key = actual["aliases"]["res://subpack/" + name]
        item = actual["assets"][key]
        assert item["codec"] == codec and item["subpackage"] == "subpack" and item["duration_seconds"] == 5
        payload = (new / "game" / item["src"]).read_bytes()
        assert payload == (old / "game" / item["src"]).read_bytes() and hashlib.sha256(payload).hexdigest() == key
        if name == "silent.wav":
            assert payload == wav.read_bytes()
    preset = new / "project/export_presets.cfg"
    settings = preset.read_text(encoding="utf8")
    preset.write_text(settings + '\nsubpack/wechat_ffmpeg_path="unavailable-test-ffmpeg"\n', encoding="utf8")
    before = {p: p.read_bytes() for p in (new / "game").rglob("*") if p.is_file()}
    try:
        run(
            [
                args.editor.resolve(),
                "--headless",
                "--path",
                new / "project",
                "--export-release",
                "WeChat",
                new / "game/empty-tips.bin",
            ],
            should_fail=True,
        )
    finally:
        preset.write_text(settings, encoding="utf8")
    assert before == {p: p.read_bytes() for p in (new / "game").rglob("*") if p.is_file()}
    print("Subpackage WAV, Ogg conversion, aliases and missing-FFmpeg rollback passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("project", "output", "baseline", "editor47", "editor"):
        parser.add_argument("--" + name, type=Path, required=True)
    verify(parser.parse_args())
