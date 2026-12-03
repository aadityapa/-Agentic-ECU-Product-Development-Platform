"""A small, representative automotive MCU/SoC catalog.

Illustrative reference data (not a procurement source). Each entry lists the
attributes the recommender scores against. Extend freely.
"""
from __future__ import annotations

CATALOG: list[dict] = [
    {
        "manufacturer": "Infineon", "family": "AURIX TC3xx", "part": "TC387QP",
        "cores": 4, "flash_kb": 10240, "ram_kb": 1728,
        "can": True, "lin": True, "eth": True, "max_asil": "D",
        "hsm": True, "autosar": True, "compiler": "TASKING/GCC (tricore)",
        "debugger": "Lauterbach/iSYSTEM", "kstack": True, "price_tier": 3,
        "ecu_fit": ["ADAS", "VCU", "Domain", "Gateway", "BMS"],
    },
    {
        "manufacturer": "Infineon", "family": "AURIX TC2xx", "part": "TC275TP",
        "cores": 3, "flash_kb": 4096, "ram_kb": 472,
        "can": True, "lin": True, "eth": True, "max_asil": "D",
        "hsm": True, "autosar": True, "compiler": "TASKING/GCC (tricore)",
        "debugger": "Lauterbach", "kstack": True, "price_tier": 2,
        "ecu_fit": ["ABS", "ESC", "Airbag", "Powertrain", "VCU"],
    },
    {
        "manufacturer": "NXP", "family": "S32K3", "part": "S32K344",
        "cores": 2, "flash_kb": 4096, "ram_kb": 512,
        "can": True, "lin": True, "eth": True, "max_asil": "D",
        "hsm": True, "autosar": True, "compiler": "GCC (arm-none-eabi)",
        "debugger": "PEmicro/Lauterbach", "kstack": True, "price_tier": 2,
        "ecu_fit": ["BCM", "IPC", "BMS", "HVAC", "Gateway"],
    },
    {
        "manufacturer": "NXP", "family": "S32K1", "part": "S32K148",
        "cores": 1, "flash_kb": 2048, "ram_kb": 256,
        "can": True, "lin": True, "eth": True, "max_asil": "B",
        "hsm": False, "autosar": True, "compiler": "GCC (arm-none-eabi)",
        "debugger": "PEmicro", "kstack": True, "price_tier": 1,
        "ecu_fit": ["BCM", "IPC", "HVAC", "OBC"],
    },
    {
        "manufacturer": "Renesas", "family": "RH850", "part": "RH850/F1KM",
        "cores": 2, "flash_kb": 4096, "ram_kb": 256,
        "can": True, "lin": True, "eth": False, "max_asil": "D",
        "hsm": True, "autosar": True, "compiler": "GHS/IAR (rh850)",
        "debugger": "iSYSTEM", "kstack": True, "price_tier": 2,
        "ecu_fit": ["ABS", "ESC", "BCM", "Powertrain", "IPC"],
    },
    {
        "manufacturer": "STMicroelectronics", "family": "SPC5", "part": "SPC58EC",
        "cores": 2, "flash_kb": 4096, "ram_kb": 384,
        "can": True, "lin": True, "eth": True, "max_asil": "D",
        "hsm": True, "autosar": True, "compiler": "GHS/GCC (ppc)",
        "debugger": "Lauterbach", "kstack": True, "price_tier": 2,
        "ecu_fit": ["Gateway", "BCM", "Powertrain", "VCU"],
    },
]

ASIL_RANK = {"QM": 0, "A": 1, "B": 2, "C": 3, "D": 4}
