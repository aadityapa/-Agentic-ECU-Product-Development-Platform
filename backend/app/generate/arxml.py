"""Minimal AUTOSAR ARXML generation from the architecture.

Produces a well-formed (not schema-exhaustive) AUTOSAR 4.x ARXML containing an
application software-component composition with SWCs, ports and interfaces. It's
deterministic string/XML assembly — no AI. Later phases can deepen coverage.
"""
from __future__ import annotations

from xml.sax.saxutils import escape

from app.models.architecture import Architecture

AR_NS = "http://autosar.org/schema/r4.0"


def build_arxml(project_name: str, arch: Architecture) -> str:
    lines: list[str] = []
    a = lines.append
    a('<?xml version="1.0" encoding="UTF-8"?>')
    a(f'<AUTOSAR xmlns="{AR_NS}">')
    a("  <AR-PACKAGES>")
    a("    <AR-PACKAGE>")
    a(f"      <SHORT-NAME>{_id(project_name)}</SHORT-NAME>")
    a("      <ELEMENTS>")
    # interfaces
    seen_ifaces: set[str] = set()
    for swc in arch.swcs:
        for port in swc.providedInterfaces + swc.requiredInterfaces:
            iface = f"{_id(port)}_IF"
            if iface in seen_ifaces:
                continue
            seen_ifaces.add(iface)
            a("        <SENDER-RECEIVER-INTERFACE>")
            a(f"          <SHORT-NAME>{iface}</SHORT-NAME>")
            a("          <DATA-ELEMENTS>")
            for de in swc.dataElements or ["Signal"]:
                # Prefix with the port so every SHORT-NAME is unique in the file.
                a("            <VARIABLE-DATA-PROTOTYPE>")
                a(f"              <SHORT-NAME>{_id(port)}_{_id(de)}</SHORT-NAME>")
                a("            </VARIABLE-DATA-PROTOTYPE>")
            a("          </DATA-ELEMENTS>")
            a("        </SENDER-RECEIVER-INTERFACE>")
    # SWC types
    for swc in arch.swcs:
        a("        <APPLICATION-SW-COMPONENT-TYPE>")
        a(f"          <SHORT-NAME>{_id(swc.name)}</SHORT-NAME>")
        a("          <PORTS>")
        for p in swc.providedInterfaces:
            a("            <P-PORT-PROTOTYPE>")
            a(f"              <SHORT-NAME>{_id(p)}</SHORT-NAME>")
            a("            </P-PORT-PROTOTYPE>")
        for r in swc.requiredInterfaces:
            a("            <R-PORT-PROTOTYPE>")
            a(f"              <SHORT-NAME>{_id(r)}</SHORT-NAME>")
            a("            </R-PORT-PROTOTYPE>")
        a("          </PORTS>")
        a("          <INTERNAL-BEHAVIORS>")
        a("            <SWC-INTERNAL-BEHAVIOR>")
        a(f"              <SHORT-NAME>{_id(swc.name)}_IB</SHORT-NAME>")
        a("              <RUNNABLES>")
        for run in swc.runnables:
            a("                <RUNNABLE-ENTITY>")
            a(f"                  <SHORT-NAME>{_id(run.name)}</SHORT-NAME>")
            a("                </RUNNABLE-ENTITY>")
        a("              </RUNNABLES>")
        a("            </SWC-INTERNAL-BEHAVIOR>")
        a("          </INTERNAL-BEHAVIORS>")
        a("        </APPLICATION-SW-COMPONENT-TYPE>")
    a("      </ELEMENTS>")
    a("    </AR-PACKAGE>")
    a("  </AR-PACKAGES>")
    a("</AUTOSAR>")
    return "\n".join(lines)


def _id(name: str) -> str:
    safe = "".join(c if c.isalnum() or c == "_" else "_" for c in name)
    return escape(safe) or "Element"
