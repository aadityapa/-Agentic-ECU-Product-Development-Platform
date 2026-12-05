"""Clock architecture of the board MCUs, from their data sheets and reference manuals.

Each family gives the oscillator range, the PLL (input divider, multiplier, output divider and the
ranges the data sheet allows), the clock domains with their maximum frequencies, and for each
peripheral the clocks it can run from, its own dividers and limits. `basis` says where a value is
from: "datasheet" (a table of the named document), or "assumed" when the documents read did not
state it (register ranges, the board's crystal): a plan that rests on an assumed value says so.
"""
from __future__ import annotations

MHz = 1e6

S32K = {
    "family": "S32K14x", "match": ("S32K14",), "vendor": "NXP",
    "sources": [
        {"doc": "S32K1xx Data Sheet", "url": "https://www.nxp.com/docs/en/data-sheet/S32K1xx.pdf",
         "what": "fSYS 80 MHz, fBUS 40 MHz, fFLASH 26.67 MHz (normal RUN); FSPLL_REF 8-16 MHz; FVCO_CLK 180-320 MHz; "
                 "FSPLL_CLK 90-160 MHz; fADCK 2-50 MHz; SOSC crystal 4-40 MHz"},
        {"doc": "S32K144 Reference Manual", "url": "https://www.nxp.com/docs/en/reference-manual/S32K-RM.pdf",
         "what": "CORE_CLK/SYS_CLK 80 MHz in RUN, 112 MHz in HSRUN; FlexCAN protocol clock: SYS_CLK or SOSCDIV2_CLK"},
        {"doc": "AN5413 S32K1xx Series Cookbook", "url": "https://www.mouser.com/datasheet/2/302/AN5413-3474099.pdf",
         "what": "example: 8 MHz SOSC, SPLL 160 MHz, CORE 80 MHz, BUS 40 MHz, ADC from SOSCDIV2"},
    ],
    "osc": {"min": 4 * MHz, "max": 40 * MHz, "board": 8 * MHz, "basis": "datasheet",
            "board_basis": "assumed (the S32K144 evaluation board's 8 MHz crystal; the HSIS does not state the crystal)"},
    "pll": {"name": "SPLL", "ref": (8 * MHz, 16 * MHz), "pre": range(1, 9), "mult": range(16, 48), "vco": (180 * MHz, 320 * MHz),
            "post": (2,), "out": (90 * MHz, 160 * MHz), "basis": "datasheet",
            "ranges_basis": "assumed: PREDIV /1../8 and MULT x16..x47 (SCG_SPLLCFG field widths)"},
    "domains": {
        "core": {"label": "CORE_CLK / SYS_CLK", "from": "pll", "div": range(1, 17), "max": 80 * MHz, "basis": "datasheet"},
        "bus": {"label": "BUS_CLK", "from": "core", "div": range(1, 17), "max": 40 * MHz, "basis": "datasheet"},
        "flash": {"label": "FLASH_CLK", "from": "core", "div": range(1, 9), "max": 26.67 * MHz, "basis": "datasheet"},
        "div2": {"label": "SPLLDIV2_CLK", "from": "pll", "div": (1, 2, 4, 8, 16, 32, 64), "max": 80 * MHz, "basis": "assumed"},
        "osc2": {"label": "SOSCDIV2_CLK", "from": "osc", "div": (1, 2, 4, 8, 16, 32, 64), "max": 40 * MHz, "basis": "assumed"},
    },
    "can": {"label": "FlexCAN protocol engine", "clocks": ("core", "osc2"), "max": 80 * MHz, "basis": "datasheet",
            "brp": range(1, 257), "tseg1": (2, 16), "tseg2": (2, 8), "sjw": 4},
    "lin": {"label": "LPUART", "clocks": ("div2", "osc2"), "max": 80 * MHz, "osr": range(4, 33), "sbr": range(1, 8192), "basis": "assumed"},
    "adc": {"label": "ADC conversion clock (fADCK)", "clocks": ("div2", "osc2"), "div": (1, 2, 4, 8), "max": 50 * MHz, "basis": "datasheet"},
    "pwm": {"label": "FTM", "clocks": ("core",), "pre": (1, 2, 4, 8, 16, 32, 64, 128), "bits": 16, "max": 80 * MHz, "basis": "assumed"},
}

AURIX_TC4 = {
    "family": "AURIX TC4x", "match": ("TC4",), "vendor": "Infineon",
    "sources": [
        {"doc": "AURIX TC4Dx A-step Data Sheet v1.0, Table 58 (Clock operating conditions)",
         "url": "https://www.mouser.com/datasheet/3/70/1/Infineon_AURIX_TC4Dx_A_DataSheet_v01_00_EN.pdf",
         "what": "fPLL0 25-500, fPLL1 25-160, fPLL2 50-200, fCPU 500, fSRI 500, fSPB 100, feGTM 500, fMCAN 160, fMCANH 250, "
                 "fASCLIN 200, fQSPI 200, fADC (TMADC) 160 typ. MHz"},
        {"doc": "AURIX TC4Dx A-step Data Sheet v1.0, Tables 81, 85, 86 (OSC_XTAL, System and Peripheral PLL)",
         "url": "https://www.mouser.com/datasheet/3/70/1/Infineon_AURIX_TC4Dx_A_DataSheet_v01_00_EN.pdf",
         "what": "fOSC 20-50 MHz; PLL input fREF 20-50 MHz; System PLL fDCO 400-1000 MHz; Peripheral PLL fDCO 400-800 MHz"},
    ],
    "osc": {"min": 20 * MHz, "max": 50 * MHz, "board": 20 * MHz, "basis": "datasheet",
            "board_basis": "assumed (20 MHz, the lowest crystal the data sheet allows; the HSIS does not state the crystal)"},
    "pll": {"name": "System PLL (PLL0)", "ref": (20 * MHz, 50 * MHz), "pre": range(1, 3), "mult": range(8, 51),
            "vco": (400 * MHz, 1000 * MHz), "post": tuple(range(1, 9)), "out": (25 * MHz, 500 * MHz), "basis": "datasheet",
            "ranges_basis": "assumed: P /1../2, N x8..x50, K2 /1../8 (CCU divider widths are in the user manual)"},
    "pll2": {"name": "Peripheral PLL (PLL1 / PLL2)", "ref": (20 * MHz, 50 * MHz), "pre": range(1, 3), "mult": range(8, 41),
             "vco": (400 * MHz, 800 * MHz), "outs": {"pll1": (25 * MHz, 160 * MHz), "pll2": (50 * MHz, 200 * MHz)},
             "post": tuple(range(1, 17)), "basis": "datasheet"},
    "domains": {
        "core": {"label": "fCPU / fSRI", "from": "pll", "div": (1,), "max": 500 * MHz, "basis": "datasheet"},
        "spb": {"label": "fSPB", "from": "pll", "div": tuple(range(1, 16)), "max": 100 * MHz, "basis": "datasheet"},
        "gtm": {"label": "feGTM", "from": "pll", "div": tuple(range(1, 16)), "max": 500 * MHz, "basis": "datasheet"},
        "pll1": {"label": "fPLL1", "from": "pll1", "div": (1,), "max": 160 * MHz, "basis": "datasheet"},
        "pll2": {"label": "fPLL2", "from": "pll2", "div": (1,), "max": 200 * MHz, "basis": "datasheet"},
        "mcan": {"label": "fMCAN", "from": "pll1", "div": tuple(range(1, 16)), "max": 160 * MHz, "basis": "datasheet"},
        "asclin": {"label": "fASCLIN", "from": "pll2", "div": tuple(range(1, 16)), "max": 200 * MHz, "basis": "datasheet"},
        "adc": {"label": "fADC (TMADC)", "from": "pll", "div": tuple(range(1, 16)), "max": 160 * MHz, "basis": "datasheet"},
    },
    "can": {"label": "MCAN", "clocks": ("mcan",), "max": 160 * MHz, "basis": "datasheet",
            "brp": range(1, 513), "tseg1": (2, 256), "tseg2": (2, 128), "sjw": 128, "dbrp": range(1, 33), "dtseg1": (1, 32), "dtseg2": (1, 16)},
    "lin": {"label": "ASCLIN", "clocks": ("asclin",), "max": 200 * MHz, "osr": (16,), "sbr": range(1, 4096), "basis": "assumed"},
    "adc": {"label": "TMADC", "clocks": ("adc",), "div": (1,), "max": 160 * MHz, "basis": "datasheet"},
    "pwm": {"label": "eGTM TOM", "clocks": ("gtm",), "pre": tuple(2 ** i for i in range(0, 16)), "bits": 16, "max": 500 * MHz, "basis": "assumed"},
}

RH850_F1K = {
    "family": "RH850/F1K", "match": ("RH850", "R7F"), "vendor": "Renesas",
    "sources": [
        {"doc": "RH850/F1KH, RH850/F1KM Data Sheet", "url": "https://www.farnell.com/datasheets/4165772.pdf",
         "what": "fCKSCLK_IADCA 40 MHz (ADCA1), fCKSCLK_ICAN 80 MHz (pclk), fCKSCLK_ICANOSC 24 MHz (clk_xincan), RS-CANFD clock 40 MHz"},
        {"doc": "RH850/F1L Data Sheet", "url": "https://www.renesas.com/en/document/dst/rh850f1l-80pin-datasheet",
         "what": "PLL input fPLLICLK 8-24 MHz; fPPLL 25-80 MHz"},
        {"doc": "RH850/F1K part data (R7F7015863AFP-C)", "url": "https://www.renesas.com/en/products/rh850-f1k/part-details/r7f7015863afp-c",
         "what": "operating frequency max 120 MHz"},
        {"doc": "RH850 CAN Configuration application note R01AN6027", "url": "https://www.renesas.com/en/document/apn/rh850-can-configuration-can-fd-mode-rev100",
         "what": "fCAN is clkc or clk_xincan; bit rate = fCAN / prescaler / Tq per bit"},
    ],
    "osc": {"min": 8 * MHz, "max": 24 * MHz, "board": 16 * MHz, "basis": "datasheet",
            "board_basis": "assumed (16 MHz MainOSC, as on Renesas' F1K boards; the HSIS does not state the crystal)"},
    "pll": {"name": "PLL (VCOOUT)", "ref": (8 * MHz, 24 * MHz), "pre": range(1, 5), "mult": range(20, 65),
            "vco": (240 * MHz, 480 * MHz), "post": (4, 5, 6), "out": (25 * MHz, 120 * MHz), "basis": "datasheet",
            "ranges_basis": "assumed: M /1../4, N x20..x64, VCOOUT up to 480 MHz (16 MHz / 2 x 60), CPLLOUT = VCOOUT /4, /5 or /6"},
    "domains": {
        "core": {"label": "CPUCLK (CPLLOUT)", "from": "pll", "div": (1,), "max": 120 * MHz, "basis": "datasheet"},
        "pplk": {"label": "PPLLCLK (VCOOUT / 6)", "from": "vco6", "div": (1,), "max": 80 * MHz, "basis": "datasheet"},
        "pplk2": {"label": "PPLLCLK2 (clkc)", "from": "vco6", "div": (2,), "max": 40 * MHz, "basis": "datasheet"},
        "xincan": {"label": "clk_xincan (MainOSC)", "from": "osc", "div": (1, 2), "max": 24 * MHz, "basis": "datasheet"},
        "adca": {"label": "CKSCLK_IADCA", "from": "vco6", "div": (2, 4), "max": 40 * MHz, "basis": "datasheet"},
        "taud": {"label": "PCLK (timers TAUD/TAUB)", "from": "vco6", "div": (2,), "max": 40 * MHz, "basis": "assumed"},
        "rlin": {"label": "CKSCLK_ILIN", "from": "vco6", "div": (2,), "max": 40 * MHz, "basis": "assumed"},
    },
    "can": {"label": "RS-CAN", "clocks": ("pplk2", "xincan"), "max": 40 * MHz, "basis": "datasheet",
            "brp": range(1, 1025), "tseg1": (4, 16), "tseg2": (2, 8), "sjw": 4},
    "lin": {"label": "RLIN3", "clocks": ("rlin",), "max": 40 * MHz, "osr": range(6, 17), "sbr": range(1, 257), "basis": "assumed"},
    "adc": {"label": "ADCA", "clocks": ("adca",), "div": (1,), "max": 40 * MHz, "basis": "datasheet"},
    "pwm": {"label": "TAUD", "clocks": ("taud",), "pre": tuple(2 ** i for i in range(0, 16)), "bits": 16, "max": 40 * MHz, "basis": "assumed"},
}

SAM_E5 = {
    "family": "SAM E5x", "match": ("ATSAME5", "SAME5", "SAM E5"), "vendor": "Microchip",
    "sources": [
        {"doc": "SAM D5x/E5x Family Data Sheet DS60001507", "url": "https://www.mouser.com/datasheet/2/268/SAM_D5x_E5x_Family_Data_Sheet_DS60001507-3107027.pdf",
         "what": "CPU DC to 120 MHz; two 96-200 MHz FDPLL200M; up to two CAN (SAM E51/E54)"},
    ],
    "osc": {"min": 8 * MHz, "max": 48 * MHz, "board": 12 * MHz, "basis": "assumed",
            "board_basis": "assumed (12 MHz crystal; the HSIS does not state it)"},
    "pll": {"name": "FDPLL200M", "ref": (1 * MHz, 3.2 * MHz), "pre": range(1, 25), "mult": range(32, 201), "vco": (96 * MHz, 200 * MHz),
            "post": (1,), "out": (96 * MHz, 200 * MHz), "basis": "datasheet",
            "ranges_basis": "assumed: the reference divider and loop ratio ranges (in the data sheet's OSCCTRL chapter)"},
    "domains": {
        "core": {"label": "GCLK_MAIN / CPU", "from": "pll", "div": tuple(range(1, 9)), "max": 120 * MHz, "basis": "datasheet"},
        "gclk": {"label": "peripheral GCLK", "from": "pll", "div": tuple(range(1, 33)), "max": 100 * MHz, "basis": "assumed"},
    },
    "can": {"label": "MCAN (GCLK_CAN)", "clocks": ("gclk",), "max": 100 * MHz, "basis": "assumed",
            "brp": range(1, 513), "tseg1": (2, 256), "tseg2": (2, 128), "sjw": 128, "dbrp": range(1, 33), "dtseg1": (1, 32), "dtseg2": (1, 16)},
    "lin": {"label": "SERCOM USART", "clocks": ("gclk",), "max": 100 * MHz, "osr": (16,), "sbr": range(1, 65536), "basis": "assumed"},
    "adc": {"label": "ADC (GCLK_ADC)", "clocks": ("gclk",), "div": (2, 4, 8, 16, 32, 64, 128, 256), "max": 16 * MHz, "basis": "assumed"},
    "pwm": {"label": "TCC", "clocks": ("gclk",), "pre": (1, 2, 4, 8, 16, 64, 256, 1024), "bits": 24, "max": 100 * MHz, "basis": "assumed"},
}

FAMILIES = (AURIX_TC4, S32K, RH850_F1K, SAM_E5)


def family_for(mcu: str) -> dict | None:
    m = (mcu or "").upper().replace(" ", "").replace("/", "")
    for f in FAMILIES:
        if any(k.replace(" ", "").replace("/", "") in m for k in f["match"]):
            return f
    return None
