"""BSW module licences (phase 2): Licensed, Evaluation (days left) or Not licensed.

Licences come from K-Stack's licence server. The studio never talks to that server itself: K-Stack's
local agent on the engineer's PC does, and answers GET /api/license with
{valid, status, headline, licensedTo, edition, expiry, remaining, machineId, message}
(docs/kstack-agent/Local_Agent_API.md). The page reads that (and, when K-Stack offers it, a per-module
list) and reports it here; this module turns the report into a state per module.

TODO(K-Stack): the agent documents one licence for the whole PC, not one per module. Per-module states
are taken from `report["modules"]` when K-Stack sends it ({"Adc": {"state": "evaluation", "daysLeft": 12}});
until then every module gets the PC licence's state. No licence-server URL is assumed here: replace
`license_client` with a real client once K-Stack names an endpoint for module licences.

A check counts while it is fresh. When the page cannot reach K-Stack (offline), the last good check stays
valid for a grace period (`licenseGraceHours` in app/data/ide_support.json, or KARNEX_LICENSE_GRACE_HOURS).
"""
from __future__ import annotations

import datetime as dt
import os
import re
from typing import Protocol

LICENSED, EVALUATION, NOT_LICENSED, UNKNOWN = "licensed", "evaluation", "not-licensed", "unknown"


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _iso(t: dt.datetime) -> str:
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse(s: str) -> dt.datetime | None:
    try:
        t = dt.datetime.fromisoformat((s or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def grace_hours(support: dict | None = None) -> float:
    try:
        return float(os.environ.get("KARNEX_LICENSE_GRACE_HOURS") or (support or {}).get("licenseGraceHours", 72))
    except ValueError:
        return 72.0


class LicenseClient(Protocol):
    def module_states(self, modules: list[str], report: dict) -> dict[str, dict]: ...


def _days_left(product: dict, now: dt.datetime) -> int | None:
    rem = product.get("remaining")
    if isinstance(rem, (int, float)):
        return int(rem)
    if isinstance(rem, str):
        m = re.search(r"(\d+)\s*d", rem) or re.fullmatch(r"\s*(\d+)\s*", rem)
        if m:
            return int(m.group(1))
    exp = _parse(str(product.get("expiry") or ""))
    return max(0, (exp - now).days) if exp else None


def _product_state(product: dict, now: dt.datetime) -> dict:
    if not product:
        return {"state": UNKNOWN, "daysLeft": None, "message": "K-Stack's licence was not read."}
    words = " ".join(str(product.get(k, "")) for k in ("status", "edition", "headline")).lower()
    if not product.get("valid"):
        return {"state": NOT_LICENSED, "daysLeft": None,
                "message": product.get("message") or product.get("headline") or "K-Stack has no valid licence on this PC."}
    if re.search(r"eval|trial|demo", words):
        return {"state": EVALUATION, "daysLeft": _days_left(product, now), "message": product.get("headline", "")}
    return {"state": LICENSED, "daysLeft": None, "message": product.get("headline", "")}


class ReportedLicenseClient:
    """The states the page read from K-Stack's agent. A per-module answer wins over the PC licence."""

    def __init__(self, now: dt.datetime | None = None):
        self.now = now or _now()

    def module_states(self, modules: list[str], report: dict) -> dict[str, dict]:
        base = _product_state(report.get("product") or {}, self.now)
        per = {k.lower(): v for k, v in (report.get("modules") or {}).items()}
        out = {}
        for m in modules:
            got = per.get(m.lower())
            if isinstance(got, dict) and got.get("state") in (LICENSED, EVALUATION, NOT_LICENSED):
                out[m] = {"state": got["state"], "daysLeft": got.get("daysLeft"), "message": got.get("message", "")}
            else:
                out[m] = dict(base)
        return out


license_client: LicenseClient = ReportedLicenseClient()      # tests and a future server client replace this


def record(previous: dict | None, report: dict, now: dt.datetime | None = None) -> dict:
    """A new check from the page. `report.reached` False = K-Stack / its licence server did not answer."""
    now = now or _now()
    prev = previous or {}
    entry = {"checkedAt": _iso(now), "reached": bool(report.get("reached", True)),
             "product": report.get("product") or {}, "modules": report.get("modules") or {},
             "lastGoodAt": prev.get("lastGoodAt", ""), "good": prev.get("good")}
    if entry["reached"]:
        entry["lastGoodAt"] = entry["checkedAt"]
        entry["good"] = {"product": entry["product"], "modules": entry["modules"]}
    return entry


def view(stored: dict | None, modules: list[str], support: dict | None = None,
         now: dt.datetime | None = None, client: LicenseClient | None = None) -> dict:
    """{server: {state, text, checkedAt, graceUntil}, modules: {name: {state, daysLeft, message}}}."""
    now = now or _now()
    client = client or license_client
    stored = stored or {}
    hours = grace_hours(support)
    good, last = stored.get("good"), _parse(stored.get("lastGoodAt", ""))
    if not stored:
        server = {"state": "unchecked", "text": "Not checked yet", "checkedAt": "", "graceUntil": ""}
        source = None
    elif stored.get("reached"):
        server = {"state": "online", "text": "Online", "checkedAt": stored["checkedAt"], "graceUntil": ""}
        source = good
    elif good and last and now - last <= dt.timedelta(hours=hours):
        until = last + dt.timedelta(hours=hours)
        server = {"state": "grace", "text": "Offline · last check counts until " + until.strftime("%d %b %H:%M"),
                  "checkedAt": stored.get("lastGoodAt", ""), "graceUntil": _iso(until)}
        source = good
    else:
        server = {"state": "offline", "text": "Offline · no recent check", "checkedAt": stored.get("lastGoodAt", ""),
                  "graceUntil": ""}
        source = None
    if source is None:
        states = {m: {"state": UNKNOWN, "daysLeft": None,
                      "message": "Licences have not been checked" + (" recently" if stored else "") + "."} for m in modules}
    else:
        states = client.module_states(modules, source)
    for st in states.values():
        if st["state"] == EVALUATION and st.get("daysLeft") is not None and st["daysLeft"] <= 0:
            st.update(state=NOT_LICENSED, message="The evaluation has ended.")
    server["graceHours"] = hours
    return {"server": server, "modules": states}
