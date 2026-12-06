"""Copy the shareable part of upes-twin into a git clone of the team repo (krrishikataneja02/capstone).

    python tools/export_to_repo.py [<clone dir>]        default: ~/repos/capstone

Mirrors the project layout into the clone (backend/ replaces the repo's backend/, the twin sits beside it) and
removes files that were deleted here. It then leaves the git work - review, commit, push - to you.

Never copied (see EXCLUDE_*): campus photos (blueprint/blocks, inbox, places, reference and the maps and page drawn
from them: they show people and are ~140 MB), agent notes (CLAUDE.md, PROGRESS.md), temp files and screenshots,
the SRS folder (the team's documents already live in the repo root), virtualenvs, caches, local databases, .env.
Refuses to run if a file it would copy contains a key/token, the local demo password, or this machine's home path.
Those private values are read at run time and are never written into this file.
"""
from __future__ import annotations

import filecmp
import os
import re
import shutil
import sys
from pathlib import Path

SRC = Path(__file__).resolve().parent.parent
DEST = Path(sys.argv[1]) if len(sys.argv) > 1 else Path.home() / "repos" / "capstone"

EXCLUDE_DIRS = {
    ".tmp", "temporary screenshots", "srs", "node_modules", "__pycache__", ".pytest_cache", ".venv", "venv",
    "blueprint/blocks", "blueprint/inbox", "blueprint/places", "blueprint/reference", "blueprint/maps",
}
EXCLUDE_FILES = {"CLAUDE.md", "PROGRESS.md", "blueprint/index.html", "backend/.env",
                 ".gitignore", "README.md"}   # the repo keeps its own .gitignore and README
EXCLUDE_SUFFIX = {".pyc", ".db", ".sqlite3", ".log", ".tmp"}
TEXT_SUFFIX = {".py", ".js", ".mjs", ".md", ".json", ".csv", ".html", ".css", ".txt", ".cmd", ".ini", ".yml", ".example", ".sql"}
# files in the repo that aren't ours to delete: git itself and the team's documents at the root
KEEP_IN_DEST = re.compile(r"^(\.git(/|$)|[^/]+\.(docx|pptx|pdf)$)")


def secret_pattern() -> re.Pattern:
    """Key and token shapes, plus this machine's private values, read at run time."""
    parts = [r"BEGIN (RSA|OPENSSH) PRIVATE KEY", r"ghp_[A-Za-z0-9]{20}", r"github_pat_[A-Za-z0-9_]{20}", r"@gmail\.com"]
    logins = Path(os.environ.get("LOCALAPPDATA", "")) / "upes-twin" / "seed-logins.txt"
    if logins.exists():
        m = re.search(r"password:\s*(\S+)", logins.read_text(encoding="utf-8"))
        if m:
            parts.append(re.escape(m.group(1)))
    home = str(Path.home())
    parts.append(re.escape(home).replace(re.escape("\\"), r"[\\/]+"))
    name = Path.home().name
    if len(name) >= 4:
        parts.append(r"[\\/]" + re.escape(name) + r"[\\/]")
    return re.compile("|".join(f"(?:{x})" for x in parts), re.I)


def excluded(rel: str) -> bool:
    parts = rel.split("/")
    for i in range(1, len(parts) + 1):
        if "/".join(parts[:i]) in EXCLUDE_DIRS or parts[i - 1] in EXCLUDE_DIRS:
            return True
    return rel in EXCLUDE_FILES or Path(rel).suffix.lower() in EXCLUDE_SUFFIX


def main() -> None:
    if not (DEST / ".git").exists():
        sys.exit(f"{DEST} is not a git clone. Clone the repo there first.")
    files = sorted(p for p in SRC.rglob("*") if p.is_file() and not excluded(p.relative_to(SRC).as_posix()))

    secret = secret_pattern()
    leaks = []
    for p in files:
        if p.suffix.lower() in TEXT_SUFFIX:
            for n, line in enumerate(p.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
                if secret.search(line):
                    leaks.append(f"{p.relative_to(SRC).as_posix()}:{n}")
    if leaks:
        print("Refusing to export: these lines look like secrets or personal paths (values not shown):")
        print("\n".join(f"  {x}" for x in leaks))
        sys.exit(1)

    copied, wanted = 0, set()
    for p in files:
        rel = p.relative_to(SRC).as_posix()
        wanted.add(rel)
        out = DEST / rel
        if out.exists() and filecmp.cmp(p, out, shallow=False):
            continue
        out.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(p, out)
        copied += 1
    removed = 0
    for q in sorted(DEST.rglob("*"), reverse=True):
        rel = q.relative_to(DEST).as_posix()
        if KEEP_IN_DEST.match(rel) or rel in (".gitignore", "README.md"):
            continue
        if q.is_file() and rel not in wanted and not excluded(rel):
            q.unlink()
            removed += 1
        elif q.is_dir() and not any(q.iterdir()):
            q.rmdir()
    print(f"Exported {len(files)} files to {DEST} ({copied} new or changed, {removed} removed).")
    print("Next: review with `git status` / `git diff` in that folder, then commit and push.")


if __name__ == "__main__":
    main()
