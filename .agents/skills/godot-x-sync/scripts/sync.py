"""Inspect a Godot merge and optionally prepare it in a separate worktree."""

import argparse
import subprocess
from pathlib import Path

WATCH = (
    "platform/web/",
    "editor/export/",
    "servers/audio/",
    "scene/resources/audio/",
    "scene/gui/line_edit",
    "scene/gui/text_edit",
    "servers/rendering/renderer_canvas_cull",
    "drivers/gles3/storage/utilities",
    "core/extension/gdextension_manager",
    "modules/raycast/",
    "modules/mp3/",
    "thirdparty/dr_libs/dr_mp3.h",
    "core/io/pck_",
    "core/variant/variant_parser",
    "SConstruct",
    "version.py",
    ".github/workflows/web_builds.yml",
)


def git(*args, cwd=None):
    return subprocess.check_output(["git", *args], cwd=cwd, encoding="utf-8").strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", default="upstream/main", help="Godot-X remote/branch")
    parser.add_argument("--source", default="origin/master", help="Official Godot remote/branch")
    parser.add_argument("--fetch", action="store_true", help="Refresh the two remote-tracking branches")
    parser.add_argument("--prepare", type=Path, metavar="DIR", help="Create a new review branch and worktree")
    args = parser.parse_args()
    root = Path(git("rev-parse", "--show-toplevel"))
    if not (root / "platform/web/SCsub").is_file():
        parser.error("Run inside a Godot source checkout.")
    refs = []
    for label in (args.base, args.source):
        remote, sep, branch = label.partition("/")
        if not sep or remote.startswith("-") or remote not in git("remote").splitlines():
            parser.error(f"Expected remote/branch, got {label}. Check git remote -v.")
        git("check-ref-format", "refs/heads/" + branch)
        ref = f"refs/remotes/{label}"
        if args.fetch:
            git("fetch", "--no-tags", remote, f"refs/heads/{branch}:{ref}")
        commit = git("rev-parse", "--verify", ref + "^{commit}")
        print(label, commit)
        refs.append(commit)

    base, source = refs
    common = git("merge-base", base, source)
    print("Merge base", common)
    print("Incoming commits", git("rev-list", "--count", f"{base}..{source}"))
    if common == source:
        print("Already up to date.")
        return 0

    def changed(commit):
        return set(git("diff", "--name-only", "--no-renames", common, commit).splitlines())

    local = changed(base)
    for name in sorted(changed(source)):
        if name in local or name.startswith(WATCH):
            print("both    " if name in local else "inspect ", name)

    if not args.prepare:
        # merge-tree writes temporary Git objects but never touches the checkout.
        result = subprocess.run(
            ["git", "merge-tree", "--write-tree", "--name-only", base, source],
            stdout=subprocess.PIPE,
            encoding="utf-8",
        )
        if result.returncode:
            print(result.stdout)
        else:
            print("Trial merge clean. Review API changes even when Git reports no conflict.")
        return result.returncode

    directory = args.prepare.resolve()
    if directory.exists() or directory.is_relative_to(root):
        parser.error("Choose a new sibling directory outside the checkout.")
    name = f"sync/godot-{source[:12]}"
    git("worktree", "add", "-b", name, str(directory), base)
    print(f"Review {name} in {directory}", flush=True)
    # Keep the merge pending for inspection, tests and any manual fixes.
    result = subprocess.run(["git", "merge", "--no-ff", "--no-commit", source], cwd=directory)
    print(git("status", "--short", "--branch", cwd=directory).splitlines()[0])
    conflicts = git("diff", "--name-only", "--diff-filter=U", cwd=directory)
    if conflicts:
        print("Unresolved files\n" + conflicts)
    return result.returncode


if __name__ == "__main__":
    raise SystemExit(main())
