"""Make the release file for the AWS server: deploy/release/karnex.tar.gz.

    python deploy/make_bundle.py

Takes the app from this folder without secrets (backend/.env), Python/Node
installs, project data or build tools, and adds the S32DS knowledge base and the
imported HSIS boards from the data folder so the server starts with them.
Upload the file to the S3 address the AWS stack shows (ReleaseUpload).
"""
from __future__ import annotations

import os
import re
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "deploy" / "release" / "karnex.tar.gz"

TOP = ["Dockerfile", ".dockerignore", "README.md", "backend", "frontend", "KStack", "shared", "deploy"]
SKIP_DIRS = {".venv", "venv", "node_modules", "__pycache__", ".pytest_cache", "dist", "release",
             ".git", ".mypy_cache", "build_tools", "projects", "data"}
SKIP_FILES = re.compile(r"(^\.env$|^\.env\.|\.pyc$|\.tsbuildinfo$|\.log$|^AI_ASSISTANT\.previous\.md$)", re.I)
# backend/data holds program data files (boards, catalogue); only backend/data/projects is user data
KEEP_DATA = {"backend/app/data"}


def data_dir() -> Path:
    """The data folder the backend on this PC uses (ECU_DATA_DIR in backend/.env)."""
    env = ROOT / "backend" / ".env"
    val = os.environ.get("ECU_DATA_DIR", "")
    if not val and env.is_file():
        for line in env.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.strip().startswith("ECU_DATA_DIR="):
                val = line.split("=", 1)[1].strip().strip('"').strip("'")
    if not val:
        return ROOT / "backend" / "data" / "projects"
    p = Path(val.replace("\\", "/")) if os.name != "nt" else Path(val)
    return p if p.is_absolute() else (ROOT / "backend" / p).resolve()


def _wanted(rel: str, is_dir: bool) -> bool:
    name = rel.rsplit("/", 1)[-1]
    if is_dir:
        if any(rel == k or rel.startswith(k + "/") for k in KEEP_DATA):
            return name not in {"__pycache__"}
        return name not in SKIP_DIRS
    return not SKIP_FILES.search(name)


def main() -> int:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with tarfile.open(OUT, "w:gz") as tar:
        for top in TOP:
            src = ROOT / top
            if not src.exists():
                continue
            if src.is_file():
                tar.add(src, arcname=top)
                count += 1
                continue
            for dirpath, dirnames, filenames in os.walk(src):
                rel_dir = Path(dirpath).relative_to(ROOT).as_posix()
                dirnames[:] = [d for d in dirnames if _wanted(f"{rel_dir}/{d}", True)]
                for f in filenames:
                    rel = f"{rel_dir}/{f}"
                    if _wanted(rel, False):
                        tar.add(Path(dirpath) / f, arcname=rel)
                        count += 1
        seed = 0
        d = data_dir()
        for sub in ("_ide", "_boards"):
            p = d / sub
            if p.is_dir():
                for f in p.rglob("*"):
                    if f.is_file() and not f.name.endswith((".lock", "-journal", "-wal", "-shm")):
                        tar.add(f, arcname=f"seed/{sub}/{f.relative_to(p).as_posix()}")
                        seed += 1
        if not seed:     # the image expects the folder
            info = tarfile.TarInfo("seed/README.txt")
            text = b"No knowledge base or boards were found on the PC that made this release.\n"
            info.size = len(text)
            import io
            tar.addfile(info, io.BytesIO(text))
    with tarfile.open(OUT) as tar:
        names = tar.getnames()
    bad = [n for n in names if n.rsplit("/", 1)[-1] == ".env" or "/.venv/" in n or "node_modules" in n]
    if bad:
        OUT.unlink()
        print("Stopped: the release would contain", bad[:5], file=sys.stderr)
        return 1
    mb = OUT.stat().st_size / 1e6
    print(f"{OUT}  {mb:.1f} MB  ({count} app files, {seed} knowledge/board files from {d})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
