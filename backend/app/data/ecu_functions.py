"""Built-in ECU function suggestions.

Used when no AI provider is configured (or the AI call fails), so the wizard's
"suggest functions" step always answers. Lists are generic engineering
starting points keyed by catalogue number, with a per-domain fallback.
"""
from __future__ import annotations

BY_ECU: dict[int, list[str]] = {
    1: ["Fuel injection timing and quantity", "Ignition timing control", "Idle speed control",
        "Lambda closed-loop control", "Engine protection and limp-home", "OBD emission diagnostics"],
    3: ["Gear shift scheduling", "Clutch / solenoid pressure control", "Torque converter lock-up",
        "Shift quality adaptation", "Transmission oil temperature protection"],
    11: ["Wheel-speed acquisition", "Wheel slip and reference speed estimation",
         "Modulator valve hold / release / apply control", "ABS warning lamp control",
         "Sensor and valve open / short-circuit diagnostics", "Supply voltage monitoring"],
    12: ["Wheel-speed acquisition", "Yaw-rate based stability control", "Individual wheel brake intervention",
         "Engine torque reduction request", "Traction control", "Sensor plausibility diagnostics"],
    17: ["Hill-hold solenoid control", "Gradient detection", "Brake release on drive-off",
         "Switch input debounce", "Solenoid diagnostics"],
    21: ["Exterior lighting control", "Interior lighting control", "Central locking",
         "Wiper and washer control", "Power window coordination", "Ignition and wake-up management",
         "LIN master for body sub-systems"],
    31: ["Steering torque assist", "Speed-dependent assist curve", "Active return to centre",
         "Motor position and current control", "Torque sensor plausibility", "Fail-safe assist ramp-down"],
    41: ["Crash detection algorithm", "Airbag and pretensioner deployment", "Crash data recording",
         "Squib circuit resistance monitoring", "Occupant status handling", "SRS warning lamp control"],
    61: ["Media playback and tuner", "Smartphone projection", "Navigation and maps",
         "Bluetooth and Wi-Fi connectivity", "Vehicle settings menus", "Rear camera display"],
    63: ["Speed and tachometer display", "Telltale and warning management", "Fuel level and range calculation",
         "Odometer and trip computer", "Driver information menus", "Illumination dimming"],
    65: ["Cellular connectivity", "GNSS position reporting", "Emergency call", "Remote diagnostics",
         "Remote vehicle commands", "Over-the-air update download"],
    71: ["Cabin temperature regulation", "Blower speed control", "Air distribution flap control",
         "Air-conditioning compressor request", "Defrost and demist", "Sensor fault handling"],
    81: ["Driver torque demand interpretation", "Drive mode management", "High-voltage power-up sequencing",
         "Regenerative braking coordination", "Thermal management requests", "Vehicle state diagnostics"],
    82: ["Cell voltage and temperature monitoring", "State-of-charge estimation", "State-of-health estimation",
         "Cell balancing", "Contactor and pre-charge control", "Isolation monitoring", "Charge / discharge limits"],
    85: ["Field-oriented motor control", "Torque and speed regulation", "Rotor position acquisition",
         "DC-link voltage monitoring", "Over-current and over-temperature protection"],
    125: ["CAN to CAN message routing", "CAN to Ethernet routing", "Diagnostic request routing",
          "Network management and wake-up", "Message filtering and firewall", "Secure onboard communication"],
}

BY_DOMAIN: dict[str, list[str]] = {
    "Powertrain and engine management": [
        "Actuator position / flow control", "Sensor signal acquisition and filtering",
        "Operating-point dependent setpoints", "Component protection limits", "Emission-related diagnostics"],
    "Braking and vehicle dynamics": [
        "Wheel-speed acquisition", "Brake actuator control", "Vehicle reference speed estimation",
        "Warning lamp control", "Actuator and sensor diagnostics"],
    "Body control and access": [
        "Switch input reading and debounce", "Load switching with soft-start", "Motor drive with anti-pinch",
        "LIN communication with sub-modules", "Sleep and wake-up management"],
    "Steering, suspension and chassis": [
        "Position / height sensing", "Actuator closed-loop control", "Vehicle-speed dependent behaviour",
        "Mode selection handling", "Fail-safe default state"],
    "Airbag and passive safety": [
        "Crash / occupancy sensing", "Deployment decision logic", "Firing circuit monitoring",
        "Event data recording", "Warning lamp control"],
    "ADAS and autonomous driving": [
        "Object detection input handling", "Target selection and tracking", "Driver warning output",
        "Brake / steering request generation", "Sensor blockage and misalignment diagnostics"],
    "Infotainment, connectivity and telematics": [
        "User interface and display output", "Audio routing", "Vehicle network data access",
        "Wireless connectivity", "Software update handling"],
    "HVAC and thermal management": [
        "Temperature sensing", "Fan / pump speed control", "Flap or valve position control",
        "Thermal setpoint regulation", "Over-temperature protection"],
    "EV and hybrid systems": [
        "High-voltage state sequencing", "Current and voltage monitoring", "Contactor / relay control",
        "Charging or conversion control", "Interlock and isolation diagnostics"],
    "Lighting and visibility": [
        "Lamp switching and dimming", "Lamp outage detection", "Levelling or swivel motor control",
        "Light / rain sensor handling", "Switch input handling"],
    "Seating, comfort and convenience": [
        "Adjustment motor control", "Position sensing and memory", "Switch input handling",
        "Heating or ventilation control", "Stall and over-current protection"],
    "Sensors, monitoring and diagnostics": [
        "Sensor signal acquisition", "Signal filtering and plausibility", "Value publication on the network",
        "Diagnostic trouble code handling", "Self-test at start-up"],
    "Security, networking and electrical distribution": [
        "Message routing between networks", "Load switching and protection", "Wake-up and sleep coordination",
        "Access authorisation", "Network diagnostics"],
    "Engine emission and exhaust after-treatment": [
        "Exhaust sensor acquisition", "Dosing or regeneration control", "Heater control",
        "Emission monitoring diagnostics", "Frost / over-temperature protection"],
    "Additional advanced control modules": [
        "Actuator command handling", "Position feedback monitoring", "Network signal processing",
        "Fail-safe default state", "Diagnostic trouble code handling"],
}

COMMON: list[str] = ["UDS diagnostics over CAN", "Supply voltage monitoring"]
