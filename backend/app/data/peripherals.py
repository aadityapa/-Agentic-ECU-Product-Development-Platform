"""MCU peripherals the engineer can ask for, per Karnex board.

Each entry: (id, label, instances, help, max, K-Stack modules).
`max` is the number of instances on the MCU. It is filled in for the ABS
board's S32K144 (NXP S32K1xx reference manual). For the Low and High boards
the MCU part is inferred from the HSIS, so no limit is claimed (None).
`modules` are the K-Stack modules the peripheral needs; empty means the
K-Stack sample workspace has no module for it.
"""
from __future__ import annotations

_COMMON_HELP = {
    "spi": "Serial link to driver ICs, sensors and memory",
    "i2c": "Two-wire bus for sensors, EEPROM and PMIC",
    "uart": "Serial port for debug, LIN or a modem",
    "timer": "PWM generation, input capture, frequency measurement",
    "pit": "Periodic timers for the OS tick and schedules",
    "adc": "Analog-to-digital converter units",
    "comparator": "Analog comparator with a DAC reference",
    "watchdog": "Resets the MCU when the software hangs",
    "rtc": "Real-time clock and wake-up",
    "dma": "Moves data without the CPU, for SPI, UART and ADC",
    "crc": "Hardware checksum unit",
    "flash": "Program and data flash driver",
    "eeprom": "Non-volatile data on emulated EEPROM",
    "hsm": "Hardware security: keys, secure boot, crypto",
}

_MODULES = {
    "spi": ["Spi"], "i2c": [], "uart": [], "timer": ["Pwm", "Icu"], "pit": ["Gpt"],
    "adc": ["Adc"], "comparator": [], "watchdog": ["Wdg"], "rtc": [], "dma": ["Dma"],
    "crc": [], "flash": ["Fls"], "eeprom": ["Fee", "MemIf", "NvM"], "hsm": ["Hsm"],
}

# id -> (label, instances, max)
_BOARDS: dict[str, dict[str, tuple[str, str, int | None]]] = {
    "abs": {
        "spi": ("SPI", "LPSPI0 to LPSPI2", 3),
        "i2c": ("I2C", "LPI2C0", 1),
        "uart": ("UART", "LPUART0 to LPUART2", 3),
        "timer": ("FTM timers", "FTM0 to FTM3", 4),
        "pit": ("Periodic timers", "LPIT0, LPTMR0", 2),
        "adc": ("ADC units", "ADC0, ADC1", 2),
        "comparator": ("Comparator", "CMP0", 1),
        "watchdog": ("Watchdog", "WDOG", 1),
        "rtc": ("Real-time clock", "RTC", 1),
        "dma": ("DMA", "eDMA, 16 channels", 1),
        "crc": ("CRC unit", "CRC", 1),
        "flash": ("Flash driver", "FTFC program flash", 1),
        "eeprom": ("EEPROM", "FlexNVM emulated EEPROM", 1),
        "hsm": ("Security module", "CSEc", 1),
    },
    "low": {
        "spi": ("SPI", "CSIG, CSIH", None),
        "i2c": ("I2C", "RIIC", None),
        "uart": ("UART", "RLIN3", None),
        "timer": ("Timers (FTM equivalent)", "TAUD, TAUB, TAUJ", None),
        "pit": ("Periodic timers", "OSTM", None),
        "adc": ("ADC units", "ADCA", None),
        "watchdog": ("Watchdog", "WDTA", None),
        "rtc": ("Real-time clock", "RTCA", None),
        "dma": ("DMA", "PDMA", None),
        "flash": ("Flash driver", "Code flash", None),
        "eeprom": ("EEPROM", "Data flash", None),
        "hsm": ("Security module", "ICU-S", None),
    },
    "high": {
        "spi": ("SPI", "QSPI", None),
        "i2c": ("I2C", "I2C", None),
        "uart": ("UART", "ASCLIN", None),
        "timer": ("Timers (FTM equivalent)", "eGTM: TOM, ATOM, TIM", None),
        "pit": ("Periodic timers", "STM", None),
        "adc": ("ADC units", "TMADC, DSADC", None),
        "watchdog": ("Watchdog", "WDT", None),
        "dma": ("DMA", "DMA", None),
        "crc": ("CRC unit", "FCE", None),
        "flash": ("Flash driver", "PFLASH", None),
        "eeprom": ("EEPROM", "DFLASH", None),
        "hsm": ("Security module", "HSM / CSRM", None),
    },
    "ccm": {
        "spi": ("SPI", "SERCOM in SPI mode", None),
        "i2c": ("I2C", "SERCOM in I2C mode", None),
        "uart": ("UART", "SERCOM in USART mode", None),
        "timer": ("Timers (FTM equivalent)", "TCC, TC", None),
        "pit": ("Periodic timers", "TC, RTC", None),
        "adc": ("ADC units", "ADC0, ADC1", None),
        "comparator": ("Comparator", "AC", None),
        "watchdog": ("Watchdog", "WDT", None),
        "rtc": ("Real-time clock", "RTC", None),
        "dma": ("DMA", "DMAC", None),
        "crc": ("CRC unit", "DSU CRC32", None),
        "flash": ("Flash driver", "NVMCTRL", None),
        "eeprom": ("EEPROM", "External SPI EEPROM", None),
        "hsm": ("Security module", "External HSM on SPI", None),
    },
}


def peripherals_for(variant_id: str) -> list[dict]:
    if variant_id not in _BOARDS:                    # a board read from an HSIS document
        try:
            from app.services.hsis_import import custom_board

            return list((custom_board(variant_id) or {}).get("peripherals", []))
        except Exception:  # noqa: BLE001
            return []
    out = []
    for pid, (label, instances, mx) in _BOARDS.get(variant_id, {}).items():
        out.append({"id": pid, "label": label, "instances": instances,
                    "help": _COMMON_HELP[pid], "max": mx, "modules": _MODULES[pid]})
    return out


def modules_of(peripheral_id: str) -> list[str]:
    return _MODULES.get(peripheral_id, [])
