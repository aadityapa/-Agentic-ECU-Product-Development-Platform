"""Sign-in: accounts, sessions, and each engineer's own projects."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app
from app.services import auth_service as auth

PW = "correct-horse-9"


@pytest.fixture()
def site(tmp_path, monkeypatch):
    from app.store import file_store

    (tmp_path / "data").mkdir()
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(file_store.store, "data_dir", tmp_path / "data")
    monkeypatch.setenv("ECU_AUTH", "1")
    auth._fails.clear()
    return tmp_path / "data"


def _client() -> TestClient:
    return TestClient(app)


def test_first_visitor_creates_the_administrator_then_sign_in_is_needed(site):
    c = _client()
    assert c.get("/api/auth/status").json() == {"enabled": True, "setupNeeded": True, "signupOpen": True, "user": None}
    assert c.get("/api/projects").status_code == 401                       # nothing without signing in
    assert c.get("/api/health").status_code == 200
    assert c.post("/api/auth/setup", json={"username": "Pavan", "password": "short", "name": "Pavan", "email": "pavan@karnex.in"}).status_code == 400
    # registration asks for email, user name, first name and password
    assert c.post("/api/auth/setup", json={"username": "Pavan", "password": PW, "name": "Pavan"}).json()["detail"] == "Enter a valid email address."
    assert c.post("/api/auth/setup", json={"username": "Pavan", "password": PW, "email": "pavan@karnex.in"}).json()["detail"] == "Enter the first name."
    r = c.post("/api/auth/setup", json={"username": "Pavan", "password": PW, "name": "Pavan", "email": "Pavan@Karnex.in"})
    assert r.json() == {"username": "pavan", "name": "Pavan", "email": "pavan@karnex.in", "role": "admin"}
    assert "httponly" in r.headers["set-cookie"].lower()
    assert c.get("/api/auth/status").json()["user"]["role"] == "admin"
    assert c.get("/api/projects").status_code == 200
    # a second administrator cannot be made through setup
    assert _client().post("/api/auth/setup", json={"username": "evil", "password": PW, "name": "E", "email": "e@x.io"}).status_code == 400
    # the password itself is not stored
    stored = (site / "_auth" / "users.json").read_text()
    assert PW not in stored and '"hash"' in stored


def test_wrong_passwords_are_refused_and_slowed_down(site):
    auth.add_user("asha", PW, "Asha", email="asha@karnex.in")
    c = _client()
    for _ in range(5):
        assert c.post("/api/auth/login", json={"username": "asha", "password": "nope-nope"}).status_code == 401
    r = c.post("/api/auth/login", json={"username": "asha", "password": PW})     # locked for a minute
    assert r.status_code == 401 and "Too many" in r.json()["detail"]
    auth._fails.clear()
    assert c.post("/api/auth/login", json={"username": "ASHA", "password": PW}).status_code == 200
    assert _client().post("/api/auth/login", json={"username": "Asha@karnex.in", "password": PW}).status_code == 200   # or the email
    assert c.get("/api/projects").status_code == 200
    c.post("/api/auth/logout")
    assert c.get("/api/projects").status_code == 401
    # a forged or altered session is not accepted
    c.cookies.set(auth.COOKIE, auth.make_token("asha")[:-2] + "00")
    assert c.get("/api/projects").status_code == 401


def test_each_engineer_sees_only_their_own_projects(site):
    auth.create_admin("boss", PW, "Boss", "boss@karnex.in")
    auth.add_user("asha", PW, "Asha", email="asha@karnex.in")
    auth.add_user("ravi", PW, "Ravi", email="ravi@karnex.in")

    def signed(user):
        c = _client()
        assert c.post("/api/auth/login", json={"username": user, "password": PW}).status_code == 200
        return c

    asha, ravi, boss = signed("asha"), signed("ravi"), signed("boss")
    pid = asha.post("/api/projects", json={"name": "Asha BCM"}).json()["id"]
    ravi.post("/api/projects", json={"name": "Ravi ABS"})
    assert [p["name"] for p in asha.get("/api/projects").json()] == ["Asha BCM"]
    assert [p["name"] for p in ravi.get("/api/projects").json()] == ["Ravi ABS"]
    assert sorted(p["name"] for p in boss.get("/api/projects").json()) == ["Asha BCM", "Ravi ABS"]
    # another engineer's project does not exist for Ravi, on any route that names it
    assert asha.get(f"/api/projects/{pid}").status_code == 200
    assert ravi.get(f"/api/projects/{pid}").status_code == 404
    assert ravi.get(f"/api/projects/{pid}/applications").status_code == 404
    assert ravi.get(f"/api/chat?projectId={pid}").status_code == 404
    assert ravi.post("/api/chat", json={"projectId": pid, "question": "pins?"}).status_code == 404
    assert ravi.delete(f"/api/projects/{pid}").status_code == 404
    assert boss.get(f"/api/projects/{pid}").status_code == 200

    # only the administrator manages accounts; a removed account is signed out at once
    assert ravi.get("/api/auth/users").status_code == 403
    assert ravi.post("/api/auth/users", json={"username": "x1", "password": PW, "name": "X", "email": "x1@karnex.in"}).status_code == 403
    assert [u["username"] for u in boss.get("/api/auth/users").json()] == ["boss", "asha", "ravi"]
    assert boss.post("/api/auth/users", json={"username": "meera", "password": PW, "name": "Meera", "email": "meera@karnex.in"}).status_code == 200
    # one account per email address
    assert boss.post("/api/auth/users", json={"username": "meera2", "password": PW, "name": "M", "email": "meera@karnex.in"}).status_code == 400
    assert boss.delete("/api/auth/users/boss").status_code == 400
    assert boss.delete("/api/auth/users/ravi").status_code == 204
    assert ravi.get("/api/projects").status_code == 401

    # own password
    assert asha.post("/api/auth/password", json={"current": "wrong-wrong", "new": "another-pass-1"}).status_code == 400
    assert asha.post("/api/auth/password", json={"current": PW, "new": "another-pass-1"}).status_code == 204
    assert _client().post("/api/auth/login", json={"username": "asha", "password": "another-pass-1"}).status_code == 200


def test_sign_in_can_be_switched_off(site, monkeypatch):
    monkeypatch.setenv("ECU_AUTH", "0")
    c = _client()
    assert c.get("/api/auth/status").json()["enabled"] is False
    assert c.get("/api/projects").status_code == 200


def test_an_engineer_signs_up_and_sees_only_their_own_projects(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.core.config import settings
    from app.main import app
    from app.services import auth_service as auth

    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setenv("ECU_AUTH", "1")
    monkeypatch.setattr(auth, "_signups", {})
    c = TestClient(app)
    # nothing before the administrator exists
    r = c.post("/api/auth/signup", json={"username": "asha", "password": "long-enough-1", "name": "Asha", "email": "asha@example.com"})
    assert r.status_code == 400 and "administrator" in r.json()["detail"]
    auth.create_admin("boss", "long-enough-0", "Boss", "boss@example.com")
    assert c.get("/api/auth/status").json()["signupOpen"] is True
    r = c.post("/api/auth/signup", json={"username": "asha", "password": "long-enough-1", "name": "Asha", "email": "asha@example.com"})
    assert r.status_code == 200 and r.json()["role"] == "engineer"          # never an administrator
    assert c.get("/api/auth/status").json()["user"]["username"] == "asha"   # signed in at once
    # the same user name or email again is refused, and so is a weak password
    assert c.post("/api/auth/signup", json={"username": "asha", "password": "long-enough-2", "name": "A", "email": "a2@example.com"}).status_code == 400
    assert c.post("/api/auth/signup", json={"username": "ravi", "password": "short", "name": "Ravi", "email": "ravi@example.com"}).status_code == 400
    # turned off: only the administrator adds accounts
    monkeypatch.setenv("ECU_SIGNUP", "0")
    r = c.post("/api/auth/signup", json={"username": "ravi", "password": "long-enough-3", "name": "Ravi", "email": "ravi@example.com"})
    assert r.status_code == 400 and c.get("/api/auth/status").json()["signupOpen"] is False


def test_the_project_list_says_where_each_project_stands_and_whose_it_is(site):
    auth.create_admin("boss", PW, "Boss", "boss@karnex.in")
    auth.add_user("asha", PW, "Asha", email="asha@karnex.in")

    def signed(user):
        c = _client()
        assert c.post("/api/auth/login", json={"username": user, "password": PW}).status_code == 200
        return c

    asha, boss = signed("asha"), signed("boss")
    asha.post("/api/projects", json={"name": "Asha BCM"})
    row = asha.get("/api/projects").json()[0]
    assert row["stagesTotal"] > 0 and 0 <= row["stagesDone"] < row["stagesTotal"] and row["stage"]
    assert row["owner"] is None                       # an engineer is not told whose: they are all theirs
    row = boss.get("/api/projects").json()[0]
    assert (row["owner"], row["ownerName"]) == ("asha", "Asha")
