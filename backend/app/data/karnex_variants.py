"""Karnex Open ECU hardware variants.

Capabilities are taken from the Hardware Software Interface
Specifications (HSIS):
  * CCM HSIS v1.0                     -> CCM ECU (dedicated, climate control)
  * OPEN ECU/BCM HSIS v1.0            -> HIGH variant
  * OPEN ECU_Renesas HSIS v1.0        -> LOW variant
  * BIPL ABS HW HSIS v1.3             -> ABS ECU (dedicated)

Counts come from the connector tables of each HSIS. The HSIS documents do not
name the MCU part number; `mcu` below is inferred from the pin-function names
and the project's reference material and is flagged `mcuAssumed` so the UI
tells the engineer to confirm it.
"""
from __future__ import annotations

# Countable resources compared one-to-one against an ECU's generic I/O need.
RESOURCE_LABELS: dict[str, str] = {
    "di": "Digital inputs",
    "ai": "Analog inputs",
    "wss": "Wheel-speed sensor inputs",
    "hsOut": "High-side outputs",
    "lsOut": "Low-side outputs",
    "hbridge": "H-bridge motor channels",
    "pwmOut": "Analog (PWM) outputs",
    "can": "CAN channels",
    "lin": "LIN channels",
    "ethernet": "Ethernet ports",
    "flexray": "FlexRay channels",
    "kline": "K-Line channels",
}
RESOURCE_KEYS: list[str] = list(RESOURCE_LABELS)

VARIANTS: list[dict] = [
    {
        "id": "low",
        "name": "Karnex Open ECU — Low variant",
        "tier": "Low",
        "costRank": 1,
        "source": "OPEN_ECU_Renesas_HSIS_Doc_V1.0",
        "mcu": "Renesas RH850/F1K (100-pin)",
        "mcuVendor": "Renesas",
        "mcuAssumed": True,
        "supply": "9–28 V",
        "dedicated": False,
        "targets": [],
        "resources": {
            "di": 8, "ai": 4, "wss": 0, "hsOut": 12, "lsOut": 10, "hbridge": 4, "pwmOut": 4,
            "can": 2, "lin": 2, "ethernet": 0, "flexray": 0, "kline": 0,
        },
        "features": [],
        "connectors": "low",
        "notes": [
            "Connectors J1 / J2: IP-1..8, AN_IN_1..4, OUT_1..12, LS_OUT_15..24, M1..M4.",
            "Ignition input and one sensor-supply output.",
            "No Ethernet, FlexRay or K-Line.",
        ],
    },
    {
        "id": "high",
        "name": "Karnex Open ECU — High variant",
        "tier": "High",
        "costRank": 2,
        "source": "OPEN_ECU_HSIS_Doc_V1.0",
        "mcu": "Infineon AURIX TC4D7XP",
        "mcuVendor": "Infineon",
        "mcuAssumed": True,
        "supply": "9–28 V",
        "dedicated": False,
        "targets": [],
        "resources": {
            "di": 8, "ai": 8, "wss": 0, "hsOut": 14, "lsOut": 10, "hbridge": 4, "pwmOut": 4,
            "can": 3, "lin": 2, "ethernet": 1, "flexray": 1, "kline": 1,
        },
        "features": ["hsm"],
        "connectors": "high",
        "notes": [
            "Connectors J2 / J3: IP-1..8, AN_IN_1..8, OUT_1..14, LS_OUT_15..24, M1..M4.",
            "3 x CAN, 2 x LIN, K-Line, FlexRay (BP/BM), RGMII Ethernet, UART.",
            "Per-output open-circuit / short-to-battery feedback, 3 NTC channels.",
        ],
    },
    {
        "id": "abs",
        "name": "Karnex ABS ECU",
        "tier": "ABS",
        "costRank": 1,
        "source": "ABS_BIPL_HW_HSIS_Doc_V1.3",
        "mcu": "NXP S32K144 (100-pin)",
        "mcuVendor": "NXP",
        "mcuAssumed": True,
        "supply": "17.5–28 V (24 V system)",
        # Purpose-built brake hardware: its outputs are modulator-valve / HSA /
        # retarder / lamp drivers, so it is only offered for brake-family ECUs.
        "dedicated": True,
        "targets": [11, 13, 16, 17, 20, 120],
        "resources": {
            "di": 2, "ai": 1, "wss": 4, "hsOut": 12, "lsOut": 0, "hbridge": 0, "pwmOut": 0,
            "can": 2, "lin": 0, "ethernet": 0, "flexray": 0, "kline": 0,
        },
        "features": [],
        "connectors": "abs",
        "notes": [
            "4 wheel-speed inputs with open-circuit sensing (LF / RF / LR / RR).",
            "8 modulator-valve drivers (IV/OV x 4), 2 HSA solenoids, retarder, TIL lamp.",
            "2 x CAN, pressure-sensor input, HSA and XKBR switch inputs, I2C EEPROM.",
        ],
    },
    {
        "id": "ccm",
        "name": "Karnex CCM ECU",
        "tier": "CCM",
        "costRank": 1,
        "source": "CCM_HSIS_Doc_V1.0",
        "mcu": "Microchip SAM E5x (100-pin)",
        "mcuVendor": "Microchip",
        "mcuAssumed": True,
        "supply": "9–28 V (24 V system)",
        # Purpose-built climate hardware: flap-actuator bridges with position
        # feedback, fan PWM, expansion-valve and temperature/pressure inputs.
        "dedicated": True,
        "dedicatedReason": "Purpose-built climate-control hardware (flap actuators, fan and "
                           "expansion-valve drivers, temperature and pressure inputs) — not "
                           "offered for this ECU.",
        "targets": [71, 72],
        "pwmDedicated": True,            # fan PWM pins of their own, not spare motor drivers
        "resources": {
            "di": 2, "ai": 24, "wss": 0, "hsOut": 6, "lsOut": 0, "hbridge": 8, "pwmOut": 2,
            "can": 2, "lin": 2, "ethernet": 0, "flexray": 0, "kline": 0,
        },
        "features": ["hsm"],
        "connectors": "ccm",
        "notes": [
            "Connectors J1 / J2, 40 pins each.",
            "8 flap-actuator H-bridges (CW/CCW) with 8 position-feedback inputs.",
            "12 temperature, 3 pressure and 1 LED-voltage analog inputs, sensor supply and grounds.",
            "4 high-side outputs (VR LED, in-car fan, rear fan, spare), 2 expansion-valve outputs.",
            "2 fan PWM outputs with fault feedback, 2 x CAN, 2 x LIN, SPI EEPROM and HSM.",
            "The HSIS does not say what kind of driver the expansion-valve outputs use.",
        ],
    },
]


def all_variants() -> list[dict]:
    """The built-in boards and the ones added from HSIS documents."""
    try:
        from app.services.hsis_import import custom_boards

        return VARIANTS + custom_boards()
    except Exception:  # noqa: BLE001
        return VARIANTS


def variant_by_id(variant_id: str) -> dict | None:
    return next((v for v in all_variants() if v["id"] == variant_id), None)


# ---------------------------------------------------------------------------
# Connector pinouts, transcribed from the HSIS connector tables.
# Each connector: id, title, blocks (rows x cols per block) and the signal on
# every pin in pin order. "-" = not used / not connected.
# The HSIS gives pin numbers and functions but not the mechanical drawing, so
# the row/column arrangement here is indicative only.
# ---------------------------------------------------------------------------
_NU = "-"
_PINOUTS: dict[str, list[dict]] = {
    "high": [
        {"id": "J2", "title": "Signal connector",
         "blocks": [
             {"prefix": "A", "rows": 2, "signals": [
                 "LS_OUT_23", "LS_OUT_24", "AN_IN_8", "AN_IN_6", "AN_IN_4", "AN_IN_2", "GND",
                 "IP-7", "IP-5", "IP-3", "IP-1", "IGN_Input", "GND", "AN_IN_7", "AN_IN_5",
                 "AN_IN_3", "AN_IN_1", "GND", "IP-8", "IP-6", "IP-4", "IP-2"]},
             {"prefix": "B", "rows": 2, "signals": [
                 "CAN0-H", "CAN0-L", "GND", "CAN1-H", "CAN1-L", "GND", "CAN2-H", "CAN2-L",
                 "LIN0", "LIN1", "GND", "K-Line", "GND", "BM", "BP", "GND"]},
         ]},
        {"id": "J3", "title": "Power and load connector",
         "blocks": [
             {"prefix": "A", "rows": 2, "signals": [
                 "BAT(+ve)", "BAT(+ve)", "GND", "GND", "OUT_1", "OUT_3", "OUT_5", "OUT_7",
                 "OUT_13", "OUT_11", "OUT_9", _NU, "BAT(+ve)", "GND", "GND", "OUT_2", "OUT_4",
                 "OUT_6", "OUT_8", "OUT_14", "OUT_12", "OUT_10"]},
             {"prefix": "B", "rows": 2, "signals": [
                 "M1_OUT1", "M2_OUT1", "M3_OUT1", "M4_OUT1", "LS_OUT_21", "LS_OUT_19",
                 "LS_OUT_17", "LS_OUT_15", "M1_OUT2", "M2_OUT2", "M3_OUT2", "M4_OUT2",
                 "LS_OUT_22", "LS_OUT_20", "LS_OUT_18", "LS_OUT_16"]},
         ]},
    ],
    "low": [
        {"id": "J1", "title": "Signal connector",
         "blocks": [
             {"prefix": "A", "rows": 2, "signals": [
                 "LS_OUT_23", "LS_OUT_24", _NU, _NU, "AN_IN_4", "AN_IN_2", "GND", "IP-7",
                 "IP-5", "IP-3", "IP-1", "IGN_Input", "GND", _NU, _NU, "AN_IN_3", "AN_IN_1",
                 "GND", "IP-8", "IP-6", "IP-4", "IP-2"]},
             {"prefix": "B", "rows": 2, "signals": [
                 "LIN1", "LIN0", _NU, "CAN2-H", "CAN2-L", _NU, "CAN1-H", "CAN1-L", _NU,
                 "GND", "GND", _NU, "GND", _NU, "Supply_Sensor", _NU]},
         ]},
        {"id": "J2", "title": "Power and load connector",
         "blocks": [
             {"prefix": "A", "rows": 2, "signals": [
                 "BAT(+ve)", "BAT(+ve)", "GND", "GND", "OUT_12", "OUT_11", "OUT_10", "OUT_9",
                 "OUT_8", _NU, "Supply_Sensor", _NU, "BAT(+ve)", "GND", "GND", "OUT_1",
                 "OUT_2", "OUT_3", "OUT_4", "OUT_5", "OUT_6", "OUT_7"]},
             {"prefix": "B", "rows": 2, "signals": [
                 "M1_OUT2", "M1_OUT1", "M2_OUT2", "M2_OUT1", "M3_OUT2", "M3_OUT1", "M4_OUT2",
                 "M4_OUT1", "LS_OUT_21", "LS_OUT_22", "LS_OUT_19", "LS_OUT_15", "LS_OUT_16",
                 "LS_OUT_17", "LS_OUT_18", "LS_OUT_20"]},
         ]},
    ],
    "ccm": [
        {"id": "J1", "title": "Sensor connector",
         "blocks": [
             {"prefix": "", "rows": 4, "signals": [
                 "VRLED_CTRL", "XXX_CTRL", "CAN2_H", "CAN2_L", "ACT_PT_DT_ANI", "ACT_PT_DM_ANI",
                 "ACT_PT_RO_ANI", "ACT_PT_CDAD_ANI", "TS_DUCT5_ANI", "TS_DUCT4_ANI", "TS_DUCT2_ANI",
                 "TS_DUCT1_ANI", "TS_PTC1_ANI", "TS_EVAP_ANI", "TS_REFR_FR_ANI", "TS_REFR_CHIL_ANI",
                 "VRLED_V_ANI", "PS_DSCSG_ANI", "PS_REFR_FR_ANI", "PS_REFR_CHIL_ANI", "INCAR_CTRL",
                 "RFAN_CTRL", "CAN2_L_T", "CAN2_H_T", "ACT_PT_CDT_ANI", "ACT_PT_DRT_ANI",
                 "ACT_PT_AI_ANI", "ACT_PT_DAD_ANI", _NU, "TS_DUCT3_ANI", _NU, "TS_PTC2_ANI", _NU,
                 "TS_INCAR_ANI", _NU, "TS_DUCT6_ANI", _NU, "PS_PT_SGND", "PS_PT_V_EXT", "TS_SGND"]},
         ]},
        {"id": "J2", "title": "Power and actuator connector",
         "blocks": [
             {"prefix": "", "rows": 4, "signals": [
                 "ACT_AI_CW_CTRL", "ACT_AI_CCW_CTRL", "ACT_RO_CW_CTRL", "ACT_RO_CCW_CTRL",
                 "ACT_DM_CW_CTRL", "ACT_DM_CCW_CTRL", "ACT_CDAD_CW_CTRL", "ACT_CDAD_CCW_CTRL",
                 "ACT_DT_CW_CTRL", "ACT_DT_CCW_CTRL", "ACT_CDT_CW_CTRL", "ACT_CDT_CCW_CTRL",
                 "ACT_DAD_CW_CTRL", "ACT_DAD_CCW_CTRL", "CAN1_H", "CAN1_L", "FAN_BK_FF", "FAN_FR_FF",
                 "FTXV_CTRL", "RTXV_CTRL", "ACT_DRT_CW_CTRL", "ACT_DRT_CCW_CTRL", "VBAT", "VBAT",
                 "VBAT", "VBAT", "LIN1", _NU, _NU, "GND", "GND", "GND", "GND", "LIN2", "CAN1_H_T",
                 "CAN1_L_T", "IGN_KL15", "FAN_BK_PWM_CTRL_uC", "FAN_FR_PWM_CTRL", _NU]},
         ]},
    ],
    "abs": [
        {"id": "X1", "title": "Vehicle connector",
         "blocks": [
             {"prefix": "", "rows": 3, "signals": [
                 "CAN0_L", "Pressure_Sensor", "CAN0_H", "PGND", "HSA_SW_Input", "XKBR_Input",
                 "IGN_IN", "BAT_IN", "GND_2", "CAN1_L", "CAN1_H", _NU, "HSA_Solenoid_Front",
                 "RETARDER", "TIL-1"]},
         ]},
        {"id": "X2", "title": "Axle connector",
         "blocks": [
             {"prefix": "", "rows": 3, "signals": [
                 "MV_IV_RF", "MV_IV_LR", "MV_IV_LF", "MV_OV_RF", "MV_OV_LR", "MV_OV_LF",
                 "GND_2", "MV_IV_RR", "MV_OV_RR", "WSS_RF", "WSS_LR", "WSS_LF", "WSS_RF_Common",
                 "WSS_LR_Common", "WSS_LF_Common", "HSA_Solenoid_Rear", "WSS_RR",
                 "WSS_RR_Common"]},
         ]},
    ],
}

# --- CCM ECU: channel order shared with the MCU pin classification ---
CCM_ACTUATORS = ["AI", "RO", "DM", "CDAD", "DT", "CDT", "DAD", "DRT"]
CCM_HS_ORDER = ["VRLED", "XXX", "INCAR", "RFAN", "FTXV", "RTXV"]
CCM_FANS = ["BK", "FR"]
CCM_AI_ORDER = (
    [f"ACT_PT_{a}_ANI" for a in CCM_ACTUATORS]
    + [f"TS_DUCT{i}_ANI" for i in range(1, 7)]
    + ["TS_PTC1_ANI", "TS_PTC2_ANI", "TS_EVAP_ANI", "TS_REFR_FR_ANI", "TS_REFR_CHIL_ANI", "TS_INCAR_ANI",
       "PS_DSCSG_ANI", "PS_REFR_FR_ANI", "PS_REFR_CHIL_ANI", "VRLED_V_ANI"])

_ABS_HS_ORDER = ["MV_IV_LF", "MV_OV_LF", "MV_IV_RF", "MV_OV_RF", "MV_IV_LR", "MV_OV_LR",
                 "MV_IV_RR", "MV_OV_RR", "HSA_Solenoid_Front", "HSA_Solenoid_Rear",
                 "RETARDER", "TIL-1"]
_ABS_WSS_ORDER = ["LF", "RF", "LR", "RR"]


def _classify(signal: str) -> tuple[str, str, int]:
    """signal -> (kind, group, order). `group` ties the pins of one channel
    together (CAN0-H / CAN0-L); `order` is the channel's rank within its kind."""
    import re

    s = signal
    if s == _NU:
        return "nc", "", 0
    if s.startswith("BAT") or s == "VBAT":
        return "power", "BAT", 0
    # --- CCM ECU ---
    if s == "PS_PT_V_EXT":
        return "supply", "SENSOR_SUPPLY", 0
    m = re.match(r"^CAN(\d)_[HL](_T)?$", s)
    if m:                                # _T: the bus-termination pins of that channel
        return "can", f"CAN{m.group(1)}", int(m.group(1))
    if s in CCM_AI_ORDER:
        return "ai", s, CCM_AI_ORDER.index(s) + 1
    m = re.match(r"^ACT_([A-Z]+)_(CW|CCW)_CTRL$", s)
    if m and m.group(1) in CCM_ACTUATORS:
        return "hbridge", f"ACT_{m.group(1)}", CCM_ACTUATORS.index(m.group(1)) + 1
    m = re.match(r"^FAN_(BK|FR)_PWM_CTRL", s)
    if m:
        return "pwmOut", f"FAN_{m.group(1)}_PWM", CCM_FANS.index(m.group(1)) + 1
    m = re.match(r"^FAN_(BK|FR)_FF$", s)
    if m:
        return "di", s, CCM_FANS.index(m.group(1)) + 1
    m = re.match(r"^([A-Z]+)_CTRL$", s)
    if m and m.group(1) in CCM_HS_ORDER:
        return "hsOut", s, CCM_HS_ORDER.index(m.group(1)) + 1
    if "GND" in s:
        return "gnd", "GND", 0
    if s.upper().startswith("IGN"):
        return "ign", "IGN", 0
    if s.startswith("Supply"):
        return "supply", "SENSOR_SUPPLY", 0
    m = re.match(r"^CAN(\d)[-_][HL]$", s)
    if m:
        return "can", f"CAN{m.group(1)}", int(m.group(1))
    m = re.match(r"^LIN(\d)$", s)
    if m:
        return "lin", s, int(m.group(1))
    if s == "K-Line":
        return "kline", s, 0
    if s in ("BM", "BP"):
        return "flexray", "FlexRay", 0
    m = re.match(r"^IP-(\d+)$", s)
    if m:
        return "di", s, int(m.group(1))
    m = re.match(r"^AN_IN_(\d+)$", s)
    if m:
        return "ai", s, int(m.group(1))
    m = re.match(r"^LS_OUT_(\d+)$", s)
    if m:
        return "lsOut", s, int(m.group(1))
    m = re.match(r"^OUT_(\d+)$", s)
    if m:
        return "hsOut", s, int(m.group(1))
    m = re.match(r"^M(\d)_OUT[12]$", s)
    if m:
        return "hbridge", f"M{m.group(1)}", int(m.group(1))
    # --- ABS ECU ---
    if s in _ABS_HS_ORDER:
        return "hsOut", s, _ABS_HS_ORDER.index(s) + 1
    m = re.match(r"^WSS_(LF|RF|LR|RR)(_Common)?$", s)
    if m:
        return "wss", f"WSS_{m.group(1)}", _ABS_WSS_ORDER.index(m.group(1)) + 1
    if s == "Pressure_Sensor":
        return "ai", s, 1
    if s in ("HSA_SW_Input", "XKBR_Input"):
        return "di", s, 1 if s.startswith("HSA") else 2
    return "other", s, 0


def connectors_for(variant_id: str) -> list[dict]:
    """Expanded pin list per connector for the UI and for pin assignment."""
    if variant_id not in _PINOUTS:                   # a board read from an HSIS document
        return list((variant_by_id(variant_id) or {}).get("connectors", []))
    out: list[dict] = []
    for conn in _PINOUTS.get(variant_id, []):
        blocks = []
        for b in conn["blocks"]:
            pins = []
            for i, sig in enumerate(b["signals"], start=1):
                kind, group, order = _classify(sig)
                pins.append({
                    "pin": f"{b['prefix']}{i}", "signal": "" if sig == _NU else sig,
                    "kind": kind, "group": group, "order": order})
            blocks.append({"prefix": b["prefix"], "rows": b["rows"], "pins": pins})
        out.append({"id": conn["id"], "title": conn["title"], "blocks": blocks})
    return out
