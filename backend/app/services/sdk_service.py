"""Controller SDK / CMSIS device-pack resolution.

Given the selected controller, determine which vendor SDK / Keil device family
pack (DFP) the project needs, whether it is already installed on this machine,
and — best-effort, offline-safe — whether it is available online (Keil pack
index) and at which version. The result is stamped into the generated IDE
project (<PackID> for Keil) and surfaced to the engineer with an actionable
note. Network access is short-timeout and never raises (same policy as the
datasheet fetch).
"""
from __future__ import annotations

import glob
import os
import re

from app.data.mcu_sdks import find_sdk
from app.models.sdk import SdkInfo

# Where Keil/CMSIS packs live on a Windows machine (Keil may be installed
# under Program Files, C:\Keil_v5 or %LOCALAPPDATA%\Keil_v5).
_PACK_ROOTS = (
    os.path.join(os.environ.get("LOCALAPPDATA", ""), "Arm", "Packs"),
    os.path.join(os.environ.get("LOCALAPPDATA", ""), "Keil_v5", "ARM", "PACK"),
    r"C:\Users\Public\Arm\Packs",
    r"C:\Keil_v5\ARM\PACK",
    r"C:\Keil\ARM\PACK",
)

_PIDX_URL = "https://www.keil.com/pack/index.pidx"


class SdkService:
    # ---- public ----
    def resolve(self, part: str, check_net: bool = True) -> SdkInfo:
        """Resolve the SDK/pack for a controller. Local check always runs; the
        online pack-index check is best-effort (offline-safe)."""
        entry = find_sdk(part)
        if not entry:
            return SdkInfo(part=part or "", note=(
                "No SDK mapping known for this controller — add the vendor SDK "
                "manually (device startup, headers, drivers)."))

        info = SdkInfo(
            part=part or "", vendor=entry["vendor"], sdkName=entry["sdk"],
            packId=entry.get("pack"), downloadUrl=entry.get("download"),
        )

        # 1) locally installed pack?
        if info.packId:
            local = self._find_local_pack(info.packId)
            if local:
                info.installedLocally = True
                info.localPath = local[0]
                info.packVersion = local[1]

        # 2) online availability / latest version (best-effort)
        if check_net and info.packId and not info.installedLocally:
            ver = self._net_pack_version(info.packId)
            if ver:
                info.netChecked = True
                info.packVersion = ver

        # 3) actionable note
        if info.installedLocally:
            info.note = (f"{info.sdkName} found locally "
                         f"({info.packId} {info.packVersion or ''}, {info.localPath}).")
        elif info.netChecked:
            info.note = (f"{info.sdkName} is available online: pack {info.packId} "
                         f"v{info.packVersion}. Install it via the Keil Pack Installer "
                         f"(or {info.downloadUrl}) for device startup/headers/flash "
                         "algorithms, then reload the project.")
        elif info.packId:
            info.note = (f"{info.sdkName}: install pack {info.packId} via the Keil "
                         f"Pack Installer (or {info.downloadUrl}). Could not verify "
                         "online availability (offline?).")
        else:
            info.note = (f"{info.sdkName}: download from {info.downloadUrl} and add "
                         "the device startup/drivers to the project.")
        return info

    # ---- helpers ----
    def _find_local_pack(self, pack_id: str) -> tuple[str, str] | None:
        """Locate an installed CMSIS pack '<Vendor>.<Name>' -> (path, version)."""
        try:
            vendor, _, name = pack_id.partition(".")
            if not vendor or not name:
                return None
            for root in _PACK_ROOTS:
                if not root or not os.path.isdir(root):
                    continue
                base = os.path.join(root, vendor, name)
                versions = sorted(glob.glob(os.path.join(base, "*")), reverse=True)
                for v in versions:
                    if os.path.isdir(v):
                        return v, os.path.basename(v)
        except Exception:  # noqa: BLE001 — detection must never break generation
            pass
        return None

    def _net_pack_version(self, pack_id: str) -> str | None:
        """Look the pack up in the online Keil pack index. Offline-safe."""
        try:  # pragma: no cover — depends on the user's machine having network
            import urllib.request

            vendor, _, name = pack_id.partition(".")
            req = urllib.request.Request(_PIDX_URL, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=6) as resp:  # noqa: S310
                idx = resp.read(4_000_000).decode("utf-8", "ignore")
            m = re.search(
                rf'<pdsc[^>]*vendor="{re.escape(vendor)}"[^>]*name="{re.escape(name)}"[^>]*version="([^"]+)"',
                idx)
            if not m:  # attribute order can differ
                m = re.search(
                    rf'<pdsc[^>]*name="{re.escape(name)}"[^>]*vendor="{re.escape(vendor)}"[^>]*version="([^"]+)"',
                    idx)
            return m.group(1) if m else None
        except Exception:  # noqa: BLE001
            return None
