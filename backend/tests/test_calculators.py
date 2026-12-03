"""Deterministic calculator tests."""
from __future__ import annotations

from app.validation.calculators import can_bus_load_percent, memory_fits


def test_can_bus_load_reasonable():
    load = can_bus_load_percent(
        message_count=10, avg_bytes=8, cycle_ms=10, baud_kbps=500
    )
    assert 0 < load < 100


def test_can_bus_load_zero_inputs():
    assert can_bus_load_percent(0, 0, 0, 0) == 0.0


def test_memory_fits():
    assert memory_fits(100, 256) is True
    assert memory_fits(300, 256) is False
    assert memory_fits(1, 0) is False
