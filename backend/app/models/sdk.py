"""Controller SDK / CMSIS device-pack resolution result."""
from __future__ import annotations

from pydantic import BaseModel


class SdkInfo(BaseModel):
    part: str = ""
    vendor: str = ""
    sdkName: str = ""                 # human-readable SDK name
    packId: str | None = None         # CMSIS pack id, e.g. "Keil.S32_SDK_DFP"
    packVersion: str | None = None    # latest version (net) or installed version
    downloadUrl: str | None = None    # vendor SDK download page
    installedLocally: bool = False    # pack found in the local Keil/CMSIS pack store
    localPath: str | None = None      # where it was found
    netChecked: bool = False          # whether the online pack index was reachable
    note: str = ""                    # actionable summary for the engineer
