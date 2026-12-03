"""Vendor SDK / CMSIS device-family-pack (DFP) catalog per controller family.

Maps controller-name keywords onto the vendor SDK and the Keil CMSIS pack that
provides device support (startup code, headers, flash algorithms). Used to
(1) stamp the correct <PackID> into generated Keil projects, (2) tell the
engineer exactly which SDK to install, and (3) let SdkService check whether the
pack is installed locally or resolvable on the net.
"""
from __future__ import annotations

# Each entry: keyword match against the controller name (lowercase substring),
# vendor, human SDK name, CMSIS pack id ("Vendor.PackName"), and download page.
SDK_CATALOG: list[dict] = [
    # --- NXP ---
    {"match": ["s32k1"], "vendor": "NXP", "sdk": "NXP S32 SDK (S32K1) / S32K1 RTD",
     "pack": "Keil.S32_SDK_DFP",
     "download": "https://www.nxp.com/design/design-center/software/development-software/s32-sdk:S32SDK"},
    {"match": ["s32k3"], "vendor": "NXP", "sdk": "NXP S32K3 Real-Time Drivers (RTD)",
     "pack": "Keil.S32K3xx_DFP",
     "download": "https://www.nxp.com/design/design-center/software/automotive-software-and-tools/s32k3-standard-software:S32K3-STANDARD-SOFTWARE"},
    {"match": ["mpc57", "mpc56"], "vendor": "NXP", "sdk": "NXP MPC57xx SDK",
     "pack": None,
     "download": "https://www.nxp.com/products/processors-and-microcontrollers/power-architecture/mpc5xxx-microcontrollers:POWER-ARCH-5XXX"},
    {"match": ["kinetis", "mk64", "mkv"], "vendor": "NXP", "sdk": "NXP MCUXpresso SDK",
     "pack": "NXP.MK64F12_DFP",
     "download": "https://mcuxpresso.nxp.com/"},
    # --- ST ---
    {"match": ["stm32f0"], "vendor": "STMicroelectronics", "sdk": "STM32CubeF0 firmware package",
     "pack": "Keil.STM32F0xx_DFP", "download": "https://www.st.com/en/embedded-software/stm32cubef0.html"},
    {"match": ["stm32f1"], "vendor": "STMicroelectronics", "sdk": "STM32CubeF1 firmware package",
     "pack": "Keil.STM32F1xx_DFP", "download": "https://www.st.com/en/embedded-software/stm32cubef1.html"},
    {"match": ["stm32f4"], "vendor": "STMicroelectronics", "sdk": "STM32CubeF4 firmware package",
     "pack": "Keil.STM32F4xx_DFP", "download": "https://www.st.com/en/embedded-software/stm32cubef4.html"},
    {"match": ["stm32f7"], "vendor": "STMicroelectronics", "sdk": "STM32CubeF7 firmware package",
     "pack": "Keil.STM32F7xx_DFP", "download": "https://www.st.com/en/embedded-software/stm32cubef7.html"},
    {"match": ["stm32g4"], "vendor": "STMicroelectronics", "sdk": "STM32CubeG4 firmware package",
     "pack": "Keil.STM32G4xx_DFP", "download": "https://www.st.com/en/embedded-software/stm32cubeg4.html"},
    {"match": ["stm32h7"], "vendor": "STMicroelectronics", "sdk": "STM32CubeH7 firmware package",
     "pack": "Keil.STM32H7xx_DFP", "download": "https://www.st.com/en/embedded-software/stm32cubeh7.html"},
    {"match": ["stm32"], "vendor": "STMicroelectronics", "sdk": "STM32Cube firmware package",
     "pack": None, "download": "https://www.st.com/en/ecosystems/stm32cube.html"},
    # --- Infineon ---
    {"match": ["tc2", "tc3", "aurix"], "vendor": "Infineon", "sdk": "AURIX iLLD (Infineon Low-Level Drivers)",
     "pack": None, "download": "https://www.infineon.com/cms/en/tools/aurix-embedded-sw/aurix-illd/"},
    {"match": ["xmc"], "vendor": "Infineon", "sdk": "XMC Peripheral Library (XMC Lib)",
     "pack": "Infineon.XMC4000_DFP", "download": "https://www.infineon.com/cms/en/tools/landing/xmc-software.html"},
    # --- Renesas ---
    {"match": ["rh850"], "vendor": "Renesas", "sdk": "RH850 Software Integration System (CS+/e2 studio drivers)",
     "pack": None, "download": "https://www.renesas.com/us/en/products/microcontrollers-microprocessors/rh850-automotive-mcus"},
    {"match": ["ra4", "ra6"], "vendor": "Renesas", "sdk": "Renesas Flexible Software Package (FSP)",
     "pack": "Renesas.RA_DFP", "download": "https://www.renesas.com/us/en/software-tool/flexible-software-package-fsp"},
    # --- TI ---
    {"match": ["tms570", "rm4"], "vendor": "Texas Instruments", "sdk": "TI Hercules HALCoGen drivers",
     "pack": None, "download": "https://www.ti.com/tool/HALCOGEN"},
    {"match": ["msp430"], "vendor": "Texas Instruments", "sdk": "TI MSP430 DriverLib",
     "pack": "TexasInstruments.MSP430G2xx_DFP", "download": "https://www.ti.com/tool/MSPDRIVERLIB"},
    # --- Microchip ---
    {"match": ["dspic", "pic32", "pic18", "sam"], "vendor": "Microchip", "sdk": "Microchip MPLAB Harmony / MCC drivers",
     "pack": None, "download": "https://www.microchip.com/en-us/tools-resources/configure/mplab-harmony"},
]


def find_sdk(part: str) -> dict | None:
    p = (part or "").strip().lower()
    if not p:
        return None
    for entry in SDK_CATALOG:
        if any(kw in p for kw in entry["match"]):
            return entry
    return None
