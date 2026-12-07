"""Software releases marked with their System Engineering baseline (KARNEX, 2026-12-08)."""
from __future__ import annotations

import hashlib
import io
import json
import sys

import pytest

from app.services import ide_build
from app.services.baseline_service import BaselineService
from app.services.release_service import ReleaseError, ReleaseService, mark_for, release_sources, write_release_sources
from tests.test_baselines import _complete


@pytest.fixture()
def proj(tmp_path):
    _complete(tmp_path / "p1")
    bs = BaselineService(tmp_path)
    bs.default_milestones("p1")
    return tmp_path


def _baseline(bs: BaselineService, approve: bool = True, select: bool = True) -> dict:
    ms = bs.load("p1")["milestones"][1]["id"]                       # B-sample
    b = bs.create("p1", ms, "freeze", reviewer="Lead")
    if approve:
        bs.sign("p1", b["id"], "approved", None, "", "ok", "Lead")
    if select and approve:
        bs.select_stage("p1", "swdesign", b["id"], "")
    return b


def _build(data_dir, status="passed", mark=None, version="1.2.0"):
    """A finished build, recorded as the IDE build does (ide_build.start with a real command)."""
    code = "print('ok')" if status == "passed" else "import sys; print('error: x'); sys.exit(1)"
    run = ide_build.start(data_dir, "p1", [[sys.executable, "-c", code]], cwd=data_dir, proj=data_dir, gen_rel="",
                          out_dir=data_dir / "none", tc=None, size_exe="",
                          meta={"configuration": "Release", "baseline": mark if mark is not None else mark_for("p1", data_dir),
                                "swVersion": version, "outputRel": "out"}, wait=True)
    return run.id


def _outputs(tmp_path):
    out = tmp_path / "ideproj" / "out"
    out.mkdir(parents=True, exist_ok=True)
    (out / "VCU.hex").write_text(":00000001FF\n", encoding="ascii")
    (out / "VCU.elf").write_bytes(b"\x7fELF-binary")
    (out / "VCU.map").write_text("memory map", encoding="utf-8")
    (out / "notes.txt").write_text("not an artifact", encoding="utf-8")
    return out


def test_the_mark_and_the_release_sources(proj):
    m = mark_for("p1", proj)
    assert m["label"] == "No baseline" and m["traceable"] is False
    b = _baseline(BaselineService(proj))
    m = mark_for("p1", proj)
    assert (m["baselineId"], m["label"], m["milestone"], m["text"]) == (b["id"], "SYS-BL v1.0", "B-sample", "B-sample · SYS-BL v1.0")
    assert len(m["short"]) == 8 and m["fingerprint"].startswith(m["short"])
    h, c = release_sources(m, "1.2.0", "VCU")
    assert '#define KARNEX_SYS_BASELINE_STR  "SYS-BL v1.0"' in h and '#define KARNEX_MILESTONE_STR     "B-sample"' in h
    assert '#define KARNEX_SW_VERSION_STR    "1.2.0"' in h and f'#define KARNEX_FINGERPRINT_STR   "{m["short"]}"' in h
    assert "#define KARNEX_TRACEABLE         1" in h
    assert 'KARNEX_RELEASE_ID[]   = "VCU 1.2.0 B-sample SYS-BL v1.0 ' + m["short"] + '"' in c
    assert "const char KARNEX_SYS_BASELINE[] = KARNEX_SYS_BASELINE_STR;" in c
    files = write_release_sources(proj / "ideproj", m, "1.2.0", "VCU")
    assert files == ["src/karnex/Karnex_Release.h", "src/karnex/Karnex_Release.c"]
    assert (proj / "ideproj" / "src" / "karnex" / "Karnex_Release.c").read_text(encoding="utf-8") == c
    h0, _ = release_sources(mark_for("p2", proj), "0.1.0")
    assert "NOT TRACEABLE" in h0 and "#define KARNEX_TRACEABLE         0" in h0


def test_every_build_records_its_baseline_and_version(proj):
    _baseline(BaselineService(proj))
    bid = _build(proj)
    row = ide_build.history(proj, "p1")[0]
    assert row["id"] == bid and row["status"] == "passed" and row["swVersion"] == "1.2.0"
    assert row["baseline"]["label"] == "SYS-BL v1.0" and row["baseline"]["milestone"] == "B-sample"
    assert ide_build.result(proj, "p1", bid)["baseline"]["fingerprint"] == mark_for("p1", proj)["fingerprint"]


def test_a_release_needs_a_passed_build_from_an_approved_baseline(proj, tmp_path):
    svc = ReleaseService(proj)
    out = _outputs(tmp_path)
    no_bl = _build(proj)                                          # no baseline yet: not traceable
    with pytest.raises(ReleaseError, match="without a System Engineering baseline"):
        svc.create("p1", no_bl, out_dir=out)
    bs = BaselineService(proj)
    b = _baseline(bs, approve=False)
    in_review = _build(proj, mark={**mark_for("p1", proj), "baselineId": b["id"], "label": b["label"]})
    with pytest.raises(ReleaseError, match="not approved"):
        svc.create("p1", in_review, out_dir=out)
    bs.sign("p1", b["id"], "approved", None, "", "", "Lead")
    bs.select_stage("p1", "swdesign", b["id"], "")
    failed = _build(proj, status="failed")
    with pytest.raises(ReleaseError, match="did not pass"):
        svc.create("p1", failed, out_dir=out)
    ok = _build(proj)
    rel = svc.create("p1", ok, notes="First B-sample software", by="Asha", out_dir=out)
    assert rel["version"] == "1.2.0" and rel["baseline"]["label"] == "SYS-BL v1.0" and rel["signature"]["status"] == "valid"
    names = {f["name"]: f for f in rel["files"]}
    assert set(names) == {"VCU_1.2.0_SYS-BL-v1.0.hex", "VCU_1.2.0_SYS-BL-v1.0.elf", "VCU_1.2.0_SYS-BL-v1.0.map"}
    copy = svc.file_path("p1", rel["id"], "VCU_1.2.0_SYS-BL-v1.0.elf")
    assert copy.read_bytes() == b"\x7fELF-binary"
    assert names["VCU_1.2.0_SYS-BL-v1.0.elf"]["sha256"] == hashlib.sha256(b"\x7fELF-binary").hexdigest()
    # immutable: the same build, or the same version, never makes a second release; the files stay as released
    with pytest.raises(ReleaseError, match="from this build already|exists already"):
        svc.create("p1", ok, out_dir=out)
    (out / "VCU.elf").write_bytes(b"rebuilt")
    with pytest.raises(ReleaseError, match="Release 1.2.0 exists already"):
        svc.create("p1", _build(proj), out_dir=out)
    assert copy.read_bytes() == b"\x7fELF-binary"
    with pytest.raises(ReleaseError, match="exists already"):
        svc.set_next_version("p1", "1.2.0")
    with pytest.raises(ReleaseError, match="major"):
        svc.set_next_version("p1", "v2")
    with pytest.raises(ReleaseError):
        svc.file_path("p1", rel["id"], "../../baselines.json")


def test_release_notes_and_the_places_that_show_the_release(proj, tmp_path):
    from docx import Document

    from app.services import baseline_report
    from app.services.report_service import ReportService
    bs = BaselineService(proj)
    b = _baseline(bs)
    rel = ReleaseService(proj).create("p1", _build(proj), notes="Horn fix", by="Asha", out_dir=_outputs(tmp_path))
    names = {f["name"] for f in rel["notesFiles"]}
    assert names == {"Release_Notes_1.2.0_SYS-BL-v1.0.docx", "Release_Notes_1.2.0_SYS-BL-v1.0.pdf"}
    docx = ReleaseService(proj).file_path("p1", rel["id"], "Release_Notes_1.2.0_SYS-BL-v1.0.docx").read_bytes()
    d = Document(io.BytesIO(docx))
    text = "\n".join(p.text for p in d.paragraphs) + "\n".join(c.text for t in d.tables for r in t.rows for c in r.cells)
    for want in ("1.2.0", "SYS-BL v1.0", "B-sample", rel["baseline"]["fingerprint"], "Signature valid", "Horn fix",
                 "VCU_1.2.0_SYS-BL-v1.0.hex", "CR-001"):
        assert want in text, want
    pdf = ReleaseService(proj).file_path("p1", rel["id"], "Release_Notes_1.2.0_SYS-BL-v1.0.pdf").read_bytes()
    pypdf = pytest.importorskip("pypdf")
    assert "SYS-BL v1.0" in "".join(pg.extract_text() for pg in pypdf.PdfReader(io.BytesIO(pdf)).pages)
    # flashes are added to the release's own log, with its version and baseline
    rec = ReleaseService(proj).record_flash("p1", rel["id"], {"jobId": "J1", "state": "Succeeded"}, "Asha")
    assert (rec["release"], rec["baseline"], rec["milestone"]) == ("1.2.0", "SYS-BL v1.0", "B-sample")
    assert ReleaseService(proj).view("p1")["releases"][0]["flashes"][0]["jobId"] == "J1"
    # baseline export, milestones export and the delivery summary name the release
    blocks, _ = baseline_report.baseline_blocks(bs, "p1", b["id"])
    assert ("h", "Releases made from this baseline") in blocks
    assert any(bl[0] == "table" and any("1.2.0" in row for row in bl[2]) for bl in blocks)
    mblocks, _ = baseline_report.milestones_blocks(bs, "p1")
    assert any(bl[0] == "table" and any(row[:2] == [rel["id"], "1.2.0"] for row in bl[2]) for bl in mblocks)
    (proj / "p1" / "project.json").write_text(json.dumps({"id": "p1", "name": "VCU", "status": "draft",
                                                          "createdAt": "2026-12-08T00:00:00Z", "updatedAt": "2026-12-08T00:00:00Z"}),
                                              encoding="utf-8")
    (proj / "p1" / "requirements.json").write_text("[]", encoding="utf-8")     # the summary validates full records
    (proj / "p1" / "architecture.json").unlink()
    summary = ReportService(proj).summary("p1")
    assert "## Software releases" in summary and "1.2.0 (REL-001" in summary and "B-sample · SYS-BL v1.0" in summary


def test_api_releases(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.core.config import settings
    from app.main import app
    from app.store import file_store
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setattr(settings, "data_dir", data)
    monkeypatch.setattr(file_store.store, "data_dir", data)
    monkeypatch.setenv("ECU_AUTH", "0")
    c = TestClient(app)
    pid = c.post("/api/projects", json={"name": "VCU"}).json()["id"]
    st = c.get(f"/api/projects/{pid}/releases").json()
    assert st["nextVersion"] == "0.1.0" and st["releases"] == [] and st["mark"]["text"] == "No baseline"
    assert c.put(f"/api/projects/{pid}/releases/next-version", json={"version": "2.0.0"}).json()["nextVersion"] == "2.0.0"
    assert c.put(f"/api/projects/{pid}/releases/next-version", json={"version": "two"}).status_code == 409
    r = c.post(f"/api/projects/{pid}/releases", json={"buildId": "nope"})
    assert r.status_code == 409 and "Unknown build" in r.json()["detail"]
    assert c.get(f"/api/projects/{pid}/releases/REL-001/files/x.hex").status_code == 409
    assert c.get("/api/projects/missing/releases").status_code == 404


def test_a_release_without_the_ide_project_is_refused_clearly(proj):
    _baseline(BaselineService(proj))
    with pytest.raises(ReleaseError, match="cannot be found"):
        ReleaseService(proj).create("p1", _build(proj))
