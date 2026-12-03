"""MCAL peripheral / option superset used for datasheet-driven MCAL + ARXML (P2).

The goal of P2 is: after a controller is selected, the MCAL is built from the
part's datasheet and the generated ARXML keeps *all* configurable options that
the datasheet exposes. When a datasheet is available (uploaded or fetched) we
detect which peripherals it mentions; otherwise we fall back to this AUTOSAR
MCAL superset (annotated with the option set for each module). Either way each
module carries its full option list so nothing is silently dropped.
"""
from __future__ import annotations

# Standard AUTOSAR MCAL modules, each with the configurable options an ECUC
# generator would expose. Values are defaults / representative choices.
MCAL_SUPERSET: list[dict] = [
    {"name": "Mcu", "match": ["clock", "pll", "reset", "mcu"],
     "options": {"ClockSource": "PLL", "SystemClockHz": "80000000", "RamSections": "1",
                 "ResetReason": "enabled", "LowPowerModes": "STOP,STANDBY"}},
    {"name": "Port", "match": ["gpio", "port", "pin"],
     "options": {"PinCount": "auto", "PinDirection": "configurable",
                 "InputPull": "up/down/none", "OutputMode": "push-pull/open-drain"}},
    {"name": "Dio", "match": ["gpio", "dio", "digital"],
     "options": {"Channels": "as-needed", "ChannelGroups": "enabled", "Ports": "all"}},
    {"name": "Adc", "match": ["adc", "analog", "sar"],
     "options": {"Resolution": "12-bit", "Channels": "all", "Groups": "configurable",
                 "TriggerSource": "SW/HW", "ConversionMode": "oneshot/continuous"}},
    {"name": "Pwm", "match": ["pwm", "timer", "gtm", "flexpwm"],
     "options": {"Channels": "all", "Polarity": "high/low", "IdleState": "configurable",
                 "Period": "configurable", "PhaseShift": "supported"}},
    {"name": "Icu", "match": ["icu", "capture", "input capture"],
     "options": {"Channels": "all", "Edge": "rising/falling/both", "SignalMeasurement": "period/duty"}},
    {"name": "Gpt", "match": ["gpt", "timer", "stm"],
     "options": {"Channels": "all", "Mode": "oneshot/continuous", "Prescaler": "configurable"}},
    {"name": "Can", "match": ["can", "can-fd", "canfd", "mcan"],
     "options": {"Controllers": "all", "Baudrate": "500kbit/s", "CanFD": "supported",
                 "DataBaudrate": "2Mbit/s", "HardwareFilters": "enabled", "Mailboxes": "all"}},
    {"name": "Lin", "match": ["lin", "sci lin"],
     "options": {"Channels": "all", "Baudrate": "19200", "MasterSlave": "master",
                 "WakeupSupport": "enabled"}},
    {"name": "Eth", "match": ["ethernet", "eth", "100base", "1000base"],
     "options": {"Controllers": "all", "Speed": "100/1000", "Rmii": "supported",
                 "Tsn": "optional", "Vlan": "supported"}},
    {"name": "Spi", "match": ["spi", "dspi", "qspi"],
     "options": {"Buses": "all", "Baudrate": "configurable", "CsMode": "hw/sw",
                 "FrameSize": "8/16-bit", "Dma": "supported"}},
    {"name": "I2c", "match": ["i2c", "iic"],
     "options": {"Buses": "all", "Speed": "standard/fast", "AddressMode": "7/10-bit"}},
    {"name": "Fls", "match": ["flash", "fls", "data flash"],
     "options": {"Sectors": "all", "WriteMode": "sync/async", "EccHandling": "enabled"}},
    {"name": "Fee", "match": ["eeprom", "fee", "emulation"],
     "options": {"Blocks": "configurable", "Redundancy": "supported"}},
    {"name": "Wdg", "match": ["watchdog", "wdg", "swt"],
     "options": {"Timeout": "100ms", "WindowMode": "supported", "TriggerMode": "sync"}},
    {"name": "Dma", "match": ["dma", "edma"],
     "options": {"Channels": "all", "Priority": "configurable", "Linking": "supported"}},
    {"name": "Hsm", "match": ["hsm", "secure", "crypto", "sha", "aes"],
     "options": {"CryptoEngine": "AES/SHA", "SecureBoot": "supported", "KeyStorage": "enabled"}},
]

# Peripherals whose presence is implied by the catalog flags on a part.
FLAG_MODULES = {"can": "Can", "lin": "Lin", "eth": "Eth", "hsm": "Hsm"}
# Always-present core MCAL modules regardless of options.
CORE_MODULES = {"Mcu", "Port", "Dio", "Adc", "Pwm", "Gpt", "Icu", "Spi",
                "Fls", "Fee", "Wdg", "Dma"}


def superset_by_name() -> dict[str, dict]:
    return {m["name"]: m for m in MCAL_SUPERSET}
