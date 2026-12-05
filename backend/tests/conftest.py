"""Shared pytest fixtures: an isolated file store per test."""
from __future__ import annotations

import os

import pytest

# the suite calls the API without signing in; test_auth.py turns sign-in on for itself
os.environ.setdefault("ECU_AUTH", "0")

from app.services.project_service import ProjectService
from app.store.file_store import FileStore


@pytest.fixture(autouse=True)
def _isolated_kstack_workspace(tmp_path, monkeypatch):
    """Point the K-Stack workspace at a per-test temp dir so tests NEVER write
    into the engineer's real workspace (e.g. D:/AI ECU/KStack)."""
    ws = tmp_path / "kstack_ws"
    ws.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("KSTACK_WORKSPACE", str(ws))
    return ws


@pytest.fixture()
def tmp_store(tmp_path):
    return FileStore(data_dir=tmp_path / "projects")


@pytest.fixture()
def service(tmp_store):
    return ProjectService(store=tmp_store)
