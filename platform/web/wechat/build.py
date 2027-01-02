"""Build Godot-X and its adjacent offline WeChat templates from the same source tree."""

import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("-j", "--jobs", type=int, help="Parallel SCons jobs per build")
    parser.add_argument(
        "--editor-option", action="append", default=[], metavar="KEY=VALUE", help="Repeat for desktop options"
    )
    parser.add_argument(
        "--web-option", action="append", default=[], metavar="KEY=VALUE", help="Repeat for template options"
    )
    parser.add_argument("--dry-run", action="store_true", help="Print commands without compiling")
    args = parser.parse_args()
    common = [sys.executable, "-m", "SCons"]
    if args.jobs is not None:
        if args.jobs < 1:
            parser.error("Expected a positive job count.")
        common.append(f"-j{args.jobs}")

    def build(*options):
        command = [*common, *options]
        print(" ".join(command), flush=True)
        if not args.dry_run:
            subprocess.run(command, cwd=ROOT, check=True)

    # SCons writes shared generated headers and the signature database.
    # Sequential builds also leave generated headers configured for the editor.
    for variant in ("release", "debug"):
        build(*args.web_option, "platform=web", "wechat=yes", f"target=template_{variant}")
    build(*args.editor_option, "target=editor")


if __name__ == "__main__":
    main()
