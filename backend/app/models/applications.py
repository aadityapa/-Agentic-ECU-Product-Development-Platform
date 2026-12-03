"""Applications (software functions) of the ECU with their inputs and outputs."""
from __future__ import annotations

from pydantic import BaseModel, Field


class AppSignal(BaseModel):
    name: str
    via: str = "hw"            # hw (wired to the ECU) | can | lin | net (another network)
    # filled when the diagram is shown, not stored
    kind: str = ""             # di, ai, hsOut ... | supply | can | lin | net
    pin: str = ""              # connector pin of the project, when a pin carries this signal
    mcu: str = ""
    shared: int = 0            # number of applications that use it (0 or 1: only this one)
    notConsidered: bool = False


class Application(BaseModel):
    id: str = ""
    name: str
    inputs: list[AppSignal] = Field(default_factory=list)
    outputs: list[AppSignal] = Field(default_factory=list)
    note: str = ""             # open points the document states for it
    document: str = ""
    where: str = ""            # "sheet InputMatrix, row 4"


class ApplicationSet(BaseModel):
    applications: list[Application] = Field(default_factory=list)
    # matrix: an interface matrix in a document; sections: one sheet or table per application;
    # ai: read by the AI; "" nothing found
    source: str = ""
    sourceText: str = ""
    documents: list[str] = Field(default_factory=list)
    edited: bool = False       # the engineer changed it: never rebuilt on its own
    aiAvailable: bool = False
    signature: str = ""


class ApplicationSave(BaseModel):
    applications: list[Application]
