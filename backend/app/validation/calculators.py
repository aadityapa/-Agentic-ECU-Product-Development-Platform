"""Deterministic engineering calculators used by validation (Phase 6 / 20.2).

Kept separate from AI reasoning. Small, unit-tested numeric helpers that later
phases extend (communication-load, memory, timing).
"""
from __future__ import annotations


def can_bus_load_percent(
    message_count: int,
    avg_bytes: float,
    cycle_ms: float,
    baud_kbps: int,
) -> float:
    """Rough classical-CAN bus load estimate as a percentage.

    Frame bits ≈ 47 overhead + 8*data bytes (ignores stuffing). Load =
    (frames/sec * bits/frame) / bus_bits_per_sec.
    """
    if cycle_ms <= 0 or baud_kbps <= 0 or message_count <= 0:
        return 0.0
    bits_per_frame = 47 + 8 * avg_bytes
    frames_per_sec = message_count * (1000.0 / cycle_ms)
    bus_bits_per_sec = baud_kbps * 1000.0
    return round(100.0 * frames_per_sec * bits_per_frame / bus_bits_per_sec, 1)


def memory_fits(used_kb: float, budget_kb: float) -> bool:
    return budget_kb > 0 and used_kb <= budget_kb
