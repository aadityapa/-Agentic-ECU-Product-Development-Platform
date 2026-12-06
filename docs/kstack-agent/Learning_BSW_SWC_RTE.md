# Learning every BSW module, the SWC side and the RTE (0207, 0209)

0206 gave AI Studio the vendor data for Port and the MCAL modules. 0207 extends this to the rest of KStack:
- every BSW module of the catalogue (communication, memory, system, diagnostics, ECU abstraction);
- the application software (components, ports, interfaces, data elements, operations, runnables, RTE events,
  connectors);
- the RTE configuration KStack derives from them.

Everything is read from the engine the app uses. Nothing here changes a project.

Check `features` in `GET /api/hello` for `"swc-knowledge"`. 0209 adds the edits section 7 describes: check for
`"swc-signals"`, `"swc-pim"` and `"iohwab-ports"`.

## 1. What to call

| You want | Agent | Command line |
|---|---|---|
| The rules of every SWC operation (fields, values, formats, checks) and of the RTE | GET `/api/swc/schema` | `kstack swc schema` (no licence needed) |
| What one project's SWC / RTE edits can refer to right now | GET `/api/projects/{id}/swc/knowledge` | `kstack swc knowledge PROJECT.kpa` (gives the whole bundle below) |
| One project's whole learning set: device, pins, each of its modules' schema on its part, SWC knowledge, SWC rules | GET `/api/projects/{id}/knowledge` | `kstack swc knowledge PROJECT.kpa --json` |
| Any BSW module on any part | GET `/api/devices/{part}/schema/{module}` | `kstack schema --module Com --part S32K144` |
| Every module of a part in one answer | GET `/api/devices/{part}/knowledge?modules=all` | – |
| Everything, for offline learning | – | `kstack knowledge --out FOLDER --modules all` |

## 2. BSW modules

The module schema of 0206 works for every module of `GET /api/modules/catalog`, not only MCAL. The fields are the
same:
- `containers` with `lower` / `upper` / `partLimit`;
- `parameters` with `kind`, `default`, `literals`, `min` / `max`, `source`, `fixedValue`;
- `references` with the `destinationType` they point at.

For a BSW module, `generation` is `generic` (the same generator on every part).

**Following references.** A BSW module's references name the container type in another module. For example,
`CanIfCtrlCanCtrlRef` points at `CanController` and `PduRDestPduRef` points at `Pdu`. To learn the wiring between
modules, follow `references[].destinationType` into the target module's schema. In a project,
`GET /api/projects/{id}/candidates?path=...&name=<reference>` lists the targets that reference can take.

**What the databases build.** CanIf, PduR, Com, CanTp, CanNm, CanSM, ComM, LinIf and the rest are built from the
DBC / KDBC / LDF / CDD by `POST /api/projects/{id}/networks` and `/diagnostics`. Their containers carry the origin
`ch:CAN0` or `dbc:<file>`. Set the values the engineer owns; a re-import keeps manual edits. Add containers only
where the database does not make them.

## 3. SWC rules: `GET /api/swc/schema`

```json
{
  "operations": [
    { "op": "port.add", "summary": "Add a port to a component.",
      "fields": [
        { "name": "swc", "type": "component", "required": true, "rule": "Not a generated service component." },
        { "name": "direction", "type": "enum", "required": true, "values": ["Provide","Require"], "rule": "..." },
        { "name": "queueLength", "type": "integer 1..255", "required": false, "rule": "Require ports of a queued element, and mode-switch ports." } ] } ],
  "categories": ["ApplicationSwComponentType", "..."],
  "interfaceKinds": [ { "name": "SenderReceiver", "holds": "data elements", "portFields": ["initValue","aliveTimeout","..."], "rule": "..." } ],
  "triggers": [ { "trigger": "DataReceivedEvent", "fires": "when data arrives on a require port", "needs": ["port","element ..."], "rule": "..." } ],
  "accesses": [ { "name": "IRead", "type": "Port.Element", "rule": "..." } ],
  "platformTypes": ["boolean","uint8","..."],
  "serviceInterfaces": { "bswServer": ["IoHwAb_DigitalOutput","NvMService","..."], "appServer": ["DataServices","..."] },
  "rteRules": [ "Each TimingEvent period is one RTE bucket, Rte_MainFunction_<period>ms ..." ]
}
```

**`operations`** lists every op that `POST /api/projects/{id}/swc/edit` and `/swc/batch` accept, with each field's
details:
- whether it is required;
- its type and allowed `values`;
- its text `format` (for example accesses `IRead RPort.Element; IrvWrite V`, operation arguments
  `Name:in:uint16, Data:out:uint8`, variables `Name : Type = Value`);
- the `rule` the engine checks.

A test writes a whole configuration using only the schema's field names, so the names are the ones the engine takes.

**`rteRules`** say how the RTE comes out of the model:
- **Buckets.** Each timing period is one `Rte_MainFunction_<period>ms`, with its own OS task and alarm, created and
  re-timed by KStack.
- **Task Map.** A runnable's `task` / `position` place it in the Task Map.
- **Service components.** They come from the BSW and cannot be edited.
- **Service interfaces.** BSW-as-server and app-as-server interfaces fix which side holds which port.
- **IoHwAb.** An IoHwAb signal port is a require port named `R_<Signal>`, made with `iohwab.port`. A PWM output is
  an IoHwAb signal, never a sender-receiver port (section 7.1).
- **Signals.** Network signals map Rx to require ports and Tx to provide ports.
- **Validation.** Validate reports RTE model errors before Generate.

## 4. Project knowledge: `GET /api/projects/{id}/swc/knowledge`

| Field | Use it to |
|---|---|
| `platformTypes`, `dataTypes` | Type elements, arguments and variables. Each data type gives its range, unit, compu method, text-table values and record fields |
| `interfaces` | Type ports. Each gives its kind, elements (`Name:type`), operations with arguments, and mode group with modes |
| `components` | See what exists. Each gives its ports (direction, interface, connected to), runnables (trigger, period, port, element, task, accesses) and exclusive areas. `generated: true` = a BSW service component (read-only) |
| `servicePorts` | Ports the BSW offers or requires (`svc:IoHwAb.<Signal>`, NvM blocks, Dem events, ComM users ...): connect application ports to them |
| `unconnected` | Every application require port with no connector, and the provide ports with the same interface it can be connected to |
| `networkSignals` | Com signals: direction, type, init value, mapped port / element, `resolved` |
| `comSignals` (0209) | Every Com signal a network signal can name, its direction (the I-PDU's), I-PDU, type, bits, and the network signal that already uses it |
| `ioHwAbSignals` (0209) | Every IoHwAb signal: kind, interface, the IoHwAb container that stores it, its MCAL channel, handle and pin, its settings, the `svc:IoHwAb` port, the operations and who uses it |
| `pims`, `exclusiveAreas`, `osResources` (0209) | The per-instance memories (with their NvM block), the exclusive areas, and the OS resources an area can use |
| `osTasks` | Values for a runnable's `task` |
| `rteBuckets` | Each period: its main function, its runnables, and its OS task (once Os has been synced) |
| `notes` | What is missing, for example no Os module, or unmapped signals. 0209 also names every application port whose name matches an IoHwAb signal but is not typed with its IoHwAb interface, with the `iohwab.port ... replace=` call that fixes it |

## 5. Suggested AI Studio loop

1. `GET /api/projects/{id}/knowledge` once per project, and again after a large change.
2. Plan the BSW edits from `schemas`:
   - keep values within `literals` and `min` / `max`;
   - keep counts within `partLimit`;
   - leave `fixedValue` fields as they are;
   - point each reference at one of its `candidates`.
3. Plan the SWC edits from `swcSchema.operations`, using only the names in `swc`. Connect each port listed in
   `unconnected` to one of its `provide` candidates, or to a `servicePorts` entry.
4. Send the edits with `POST /api/projects/{id}/batch` (BSW) and `POST /api/projects/{id}/swc/batch` (SWC), then
   `POST /api/projects/{id}/validate`. Fix every finding, then `POST /api/projects/{id}/generate`.
5. A refused edit returns `ok:false` with the reason and changes nothing. Learn from the reason and retry.

## 6. Clients

| Client | Calls |
|---|---|
| `clients/kstack-agent.js` | `swcSchema()`, `swcKnowledge(projectId)`, `projectKnowledge(projectId)` |
| `clients/kstack_agent.py` | `swc_schema()`, `swc_knowledge(project_id)`, `project_knowledge(project_id)` |

The 0206 calls (`device`, `pins`, `deviceSchema`, `knowledge`) are still available.

The 0209 operations need no new call: `swc(projectId, 'iohwab.port', { swc, signal })` in JavaScript,
`swc(project_id, 'signal.map', name=..., port=...)` in Python, or `swcBatch` / `swc_batch` for several.

## 7. Signals, per-instance memory, exclusive areas and IoHwAb ports (0209)

All of these go through `POST /api/projects/{id}/swc/edit` (or `/swc/batch`) like the other SWC operations, and
through `kstack signal | pim | area | iohwab ...` on the command line. A refused edit returns `ok:false` with the
reason and changes nothing.

### 7.1 PWM outputs (and every other pin) go through IoHwAb

How IoHwAb stores a PWM output:

| Where | What |
|---|---|
| BSW | One `IoHwAbPwmOutput` container per output in the IoHwAb module, for example `IoHwAb/FAN_FR_PWM_CTRL` |
| `IoHwAbPwmChannelRef` | The PwmChannel it drives, for example `Pwm/PwmChannel_FAN_FR_PWM_CTRL` |
| `IoHwAbPwmDutyMin`, `IoHwAbPwmDutyMax` | Duty limits, 0 .. 0x8000 (0x8000 = 100 %). A write outside them is clamped |
| `IoHwAbDelay` | Delay in seconds before a new duty applies (0 = at once) |
| Who makes it | KStack adds one per Pwm channel, named after the channel, on SAM E5x, RL78/F15, AURIX TC4x and S32K1xx. One made by hand stays |
| Service side | `svc:IoHwAb` gets `P_<Signal>` typed `IoHwAb_PwmOutput`: `Write(DutyCycle:in:uint16)` and `Read(DutyCycle:out:uint16)` |
| Generated | `IoHwAb_<Signal>_Write(uint16 DutyCycle)` calls `Pwm_SetDutyCycle` with the channel handle `PwmConf_PwmChannel_<name>` |

`ioHwAbSignals` in the knowledge gives exactly this per signal, including the pin the vendor field names (for
example `PA13_TCC0_WO7` on SAM E5x).

The application side is a REQUIRE port typed `IoHwAb_PwmOutput`. It is client-server: the runnable calls
`Rte_Call_<Port>_Write(duty)`, it has no data access. Make it with:

```json
{ "op": "iohwab.port", "swc": "Fan_SWC", "signal": "FAN_FR_PWM_CTRL" }
```

This adds `R_FAN_FR_PWM_CTRL` and connects it to `IoHwAb.P_FAN_FR_PWM_CTRL`. If the component already has a
sender-receiver port for that pin, swap it:

```json
{ "op": "iohwab.port", "swc": "Fan_SWC", "signal": "FAN_FR_PWM_CTRL", "replace": "PFanDuty" }
```

The old port's connectors, runnable accesses and network-signal mappings go, and the new port keeps the old name
unless `name` is given. It is refused while an RTE event fires on the old port. The same op works for digital
outputs / inputs, analog inputs and the Icu inputs (frequency, duty cycle, pulse width, edge counter).

### 7.2 Network signals

A network signal brings one Com signal to an application port. Take the Com signal from `comSignals`.

| Op | Fields |
|---|---|
| `signal.add` | `name`, `comSignal`, then optionally `direction`, `type`, `initValue`, `mappedPort`, `mappedElement`, `mappedField` |
| `signal.set` | `name`, `newName`, and any field of `signal.add` |
| `signal.map` | `name`, `port` (Component.Port), `element`, `field` |
| `signal.unmap`, `signal.delete` | `name` |

The checks, made before the edit:
- The Com signal must exist, and a Com signal has one network signal. The DBC / LDF import makes them, so usually
  `signal.map` is all that is needed.
- `direction` defaults to the I-PDU's: sent = Tx, received = Rx. A different one is refused.
- Tx maps to a PROVIDE port, Rx to a REQUIRE port, typed SenderReceiver, of an application component.
- `mappedElement` is needed when the interface has several elements and the signal's name contains none of them.
- A record element is carried one field per signal: give `mappedField`, or the mapping is refused.
- A received element (or field) takes one signal.
- `initValue` is the raw bus value (decimal or 0x hex), checked against the signal's width. It is written to the
  Com signal's `ComSignalInitValue` too.

### 7.3 Per-instance memory

| Op | Fields |
|---|---|
| `pim.add`, `pim.set` | `swc`, `name`, `newName`, `type`, `initValue`, `storage` (RAM or NVM), `signals`, `layout`, `byteOrder`, `blockManagement`, `crc`, `writeOnce`, `immediate`, `staticIdCheck`, `resistantToChangedSw`, `nvMBlockOverrides` |
| `pim.delete` | `swc`, `name` |

- The RTE variable is `Rte_Pim_<Swc>_<Name>()`.
- `signals` makes a structured payload: `"Speed:uint16; Flags:uint8@16/8=0"`. Start bit, length and init are
  optional.
  - The Compiler layout (default) places each member where the C compiler does.
  - The Exact layout packs scalars of up to 32 bits, bit for bit, and refuses overlaps.
- `storage: NVM` makes it persistent:
  - KStack derives its `NvMBlockDescriptor` and the Ea / Fee block, and `svc:NvM` offers the block's port.
  - The answer's `nvMBlock` names the block. A rename keeps it, and a delete removes it.
  - `nvMBlockOverrides` sets any other block parameter, such as `NvMBlockJobPriority=1`. Id, base number, length,
    RAM / ROM data and the callback are derived and cannot be overridden.

### 7.4 Exclusive areas

| Op | Fields |
|---|---|
| `area.add`, `area.set` | `swc`, `name`, `newName`, `mechanism` (InterruptBlocking, OsResource or None), `osResource`, `runnables` |
| `area.delete` | `swc`, `name` |

- The runnables call `Rte_Enter_<Name>()` / `Rte_Exit_<Name>()`.
- `runnables` must be the component's own. On add, the default is all of them.
- `OsResource` needs one of `osResources`.

### 7.5 Command line

```
kstack signal map PROJECT.kpa --name Sig_CAN0_Status_Speed --port Ctrl_SWC.RSpeed
kstack pim add PROJECT.kpa --swc App_SWC --name Store --storage NVM --signals "Odo:uint32; Trip:uint16" --crc yes
kstack area add PROJECT.kpa --swc App_SWC --name EA_Odo --runnables "App_10ms"
kstack iohwab port PROJECT.kpa --swc Fan_SWC --signal FAN_FR_PWM_CTRL --replace PFanDuty
```

`kstack help` lists every option.
