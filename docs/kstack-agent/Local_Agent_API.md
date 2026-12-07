# KStack Local Agent: API reference

KStack runs on the user's Windows PC. The **KStack Local Agent** (`KStack.Agent.exe`, tray icon) serves it on `http://127.0.0.1:5085` to these clients:
- Karnex AI Studio;
- other web tools;
- programs on the same PC.

The agent uses KStack's own engine, so a project made through it is a normal `.kpa` that the KStack app opens.

```
AI Studio page / web tool / program on this PC --HTTP--> http://127.0.0.1:5085 (KStack Local Agent) --> KStack engine
```

**More in this folder:**
- `Other_Tool_Integration.md`: how to connect a tool, route by route.
- `openapi/kstack-agent.openapi.yaml`: this reference as OpenAPI 3.
- `clients/`: ready clients for JavaScript, Python and PowerShell.

API version: **1**. Features: `bsw` (the ECUC tree, since 0193), `swc` (application software, since 0204/0205) and `device-knowledge` (vendor-specific device data, since 0206) `swc-knowledge` (SWC / RTE rules and project learning set, since 0207), and `swc-signals`, `swc-pim`, `iohwab-ports` (network signals, per-instance memory / exclusive areas and IoHwAb ports, since 0209). Proposed: `tools-scan` (Check this PC: K-Stack, IDEs and compilers installed on the PC; see `tools-scan/README.md`). `GET /api/hello` returns them.

## 1. Rules for calling the agent

| Rule | What the caller does |
|---|---|
| **This PC only.** The agent listens on 127.0.0.1 and refuses any other Host header. | Call `http://127.0.0.1:5085` from the same PC |
| **Listed origins only.** A call with an `Origin` header is answered only when that origin is in `%LOCALAPPDATA%\KarnexKStack\agent.json` → `"allowedOrigins"`. The default is `https://aistudio.karnexgroup.com`. Any other origin gets 403. | Add the web tool's origin, or the program's `kstack-tool://<name>`, then restart the agent |
| **Chrome / Edge local-network permission.** A public site that calls the PC's loopback address needs the user's one-time permission. | Make the first call from a click, and pass `targetAddressSpace: 'loopback'` in every `fetch` |
| **Pairing.** Only `/api/hello` and `/api/pair` work without a token. | Pair once (section 3), then send `Authorization: Bearer <token>`. A program sends no `Origin` after pairing |
| **Licence.** Every call except hello, pair and license is refused with 403 when KStack has no valid licence on the PC. | Read `/api/license` and show the reason |

**Settings** (`%LOCALAPPDATA%\KarnexKStack\agent.json`, optional, read when the agent starts):

```json
{ "allowedOrigins": ["https://aistudio.karnexgroup.com", "kstack-tool://python"], "port": 5085, "projectsFolder": "D:\\KStack Projects" }
```

- `allowedOrigins` replaces the default list. Keep AI Studio in it.
- **Tray menu:**
  - **Status**;
  - **Open projects folder**;
  - **Forget paired web pages**, which revokes every token. `KStack.Agent.exe -forget` does the same.
- **Command line:**
  - `KStack.Agent.exe -register` starts the agent with Windows and registers the `kstack://` link;
  - `-unregister` undoes it.

**Errors** come back as `{"error": "..."}`:

| Status | Meaning |
|---|---|
| 400 | The request cannot be carried out. The message says why |
| 401 | Not paired, or the token was forgotten |
| 403 | Origin not allowed, or no licence (then the body also has `license`) |
| 404 | No such project |
| 409 | Another pairing request is already waiting |

An edit that is refused returns 400 with `{ok:false, message}`. An example is a value out of range, or a port name that is already used.

## 2. Detect KStack

```js
const k = new KStackAgent({ client: 'My Tool' });
const hello = await k.detect();   // { product:"KStack", version, api:1, paired, licensed, license, features:["bsw","swc","device-knowledge","swc-knowledge"] } or null
if (!hello) { /* show: "Install / start KStack" - button: k.launch()  (kstack://start) */ }
if (!hello.features?.includes('swc')) { /* an agent older than 0204: no SWC endpoints */ }
```

`null` means one of three things:
- KStack is not installed;
- the agent is not running;
- the user blocked the site's local network access (Site settings → Local network access).

## 3. Pair (first time, per tool and PC)

```js
await k.pair(code => show(`Confirm code ${code} on your PC`));   // browser: token kept in localStorage
```

1. `POST /api/pair` with `{client}` and an allowed `Origin` header returns `{pairingId, code}`. A browser sends `Origin` itself; a program sends it explicitly. The PC opens a dialog with the origin, the client name and the same 6-digit code.
2. Poll `GET /api/pair/{pairingId}` (same `Origin`) until the status is no longer `pending`. The status becomes one of:
   - `approved`, with a `token` that is given out once;
   - `denied`;
   - `expired`, after 5 minutes.
3. Send `Authorization: Bearer <token>` with every later call. The token is checked against the origin it was issued to. A call with no `Origin` header, such as one from a program, is accepted with any valid token.

## 4. Endpoints

All bodies are JSON (camelCase). An uploaded file is `{fileName, contentBase64}`.

### 4.1 Setup and projects

| Method and path | Body or query | Returns |
|---|---|---|
| GET `/api/hello` | – | product, version, api, paired, licensed, license, features |
| GET `/api/license` | – | `{valid, status, headline, licensedTo, edition, expiry, remaining, machineId, message}` |
| GET `/api/tools/scan` | – | Proposed, feature `tools-scan`: runs `Scan-ECU-Tools.ps1` beside the agent (uninstall registry, install folders on every fixed drive, `where.exe`) and answers `{computer, at, complete, tools[{kind, id, label, path, version}]}`. Paired; no licence needed. See `tools-scan/README.md` |
| GET `/api/devices` | – | `[{vendor, family, part, packages[], orderingCode}]` |
| GET `/api/modules/catalog` | – | `[{layer, modules[]}]` |
| GET `/api/devices/{part}` | – | 0206: the part - memory, clock, peripheral resources, binding rules, `modules[]` with `generation` (family / generic / none / s32k-default). See `Vendor_Device_Knowledge.md` |
| GET `/api/devices/{part}/pins` | `?package=` | 0206: every pad - functions with the `portPinMode` / `muxSignal` that route each, pad features, analog inputs, each PortPin field's values on that pad |
| GET `/api/devices/{part}/schema/{module}` | `?package=` | 0206: the module as it is on the part - AUTOSAR + vendor definition + Apply Device: `source`, `partLimit`, `literals`, `perInstance`, `fixedValue`, `notSupported` |
| GET `/api/swc/schema` | – | 0207: every SWC operation with its fields, allowed values, formats and rules; interface kinds; RTE event kinds; service interfaces; RTE rules. See `Learning_BSW_SWC_RTE.md` |
| GET `/api/projects/{id}/swc/knowledge` | – | 0207: what this project's SWC / RTE edits can refer to: types, interfaces, ports, BSW service ports, unconnected ports with candidates, signals, OS tasks, RTE buckets |
| GET `/api/projects/{id}/knowledge` | – | 0207: the project's whole learning set: device, pins, each of its modules' schema on the part, SWC knowledge, SWC rules |
| GET `/api/devices/{part}/knowledge` | `?package=&modules=mcal\|all\|Port,Adc` | 0206: `{device, pins, schemas, errors}` in one answer |
| GET `/api/projects` | – | `[project]` |
| POST `/api/projects` | `{name, part, package?, vendor?, family?, modules?[], variant?, schemaVersion?, ecuNode?, description?}` | 201 `{project, log}`. New Project as in the wizard: the device is applied and the workspace is made in the projects folder. Default modules are the recommended set. `part` also takes the chip's ordering code |
| POST `/api/projects/open` | `{path}` (a .kpa on the PC) | project |
| POST `/api/projects/upload` | `{file}` (a .kpa) | 201 project |
| GET `/api/projects/{id}` | – | `{id, name, file, workspace, genFolder, vendor, family, part, package, modules[], networks[], inputFiles[], components}` |
| DELETE `/api/projects/{id}` | `?deleteFiles=true` | removes it from the list (and deletes its folder if it is under the projects folder) |
| GET `/api/projects/{id}/download` | – | the .kpa |
| POST `/api/projects/{id}/modules` | `{add?[], remove?[]}` | `{log, modules}` |
| POST `/api/projects/{id}/apply-device` | – | `{log}` |
| POST `/api/projects/{id}/networks` | `{name, channel:"CAN0"\|"LIN0"..., node?, database?, diagDatabase?, databasePath?, diagDatabasePath?}` | `{log, project}`. The wizard's channel: the database is copied into `Input\`, then ComM / CanSM / CanIf / CanNm are wired |
| DELETE `/api/projects/{id}/networks/{name}` | – | `{log}` |
| POST `/api/projects/{id}/diagnostics` | `{file? \| filePath?, node?}` (CDD / ODX / PDX) | `{log}` |

### 4.2 BSW: the ECUC tree

**Paths:**
- A container is addressed by its tree path, `Module/Container/Child/...`, for example `Lin/LinChannel_Body`.
- A reference target is the canonical form the app stores, `./KSTACK/Ecuc/Module/...`. `candidates` lists them.

| Method and path | Body or query | Returns |
|---|---|---|
| GET `/api/schema/{module}` | `?project={id}` adds the family's fields; `?part=P&package=K` answers as `/api/devices/{part}/schema/{module}` | containers with multiplicity; parameters with kind, default, literals, min, max, unit, description; references with destination type |
| GET `/api/projects/{id}/tree` | `?path=Lin&depth=2`. With no path, every module one level deep | `{path, shortName, type, badge, children[]}` |
| GET `/api/projects/{id}/container` | `?path=Lin/LinChannel_Body` | `{path, type, parameters[], references[], children[], insertable[], canDelete, canRename}` |
| PUT `/api/projects/{id}/parameter` | `{path, name, value}` | edit: `{ok, message, log[], container}` |
| PUT `/api/projects/{id}/reference` | `{path, name, target}` (`""` clears it) | edit |
| GET `/api/projects/{id}/candidates` | `?path=...&name=LinClockRef` | the targets that reference may point at |
| POST `/api/projects/{id}/containers` | `{parent, type, name?}` | 201 edit (the new container) |
| DELETE `/api/projects/{id}/containers` | `?path=...` | edit |
| POST `/api/projects/{id}/rename` | `{path, name}` | edit |
| POST `/api/projects/{id}/batch` | `{operations:[{op:"set"\|"ref"\|"insert"\|"delete"\|"rename", path, name, value, target, parent, type}], stopOnError?:true}` | `{done, results[{index, op, ok, message, log, path}]}` |

**Values and inserts:**
- **A value is checked as the app's field checks it.** What follows from it is applied as in the app. For example, on TC4x the LinClockRef follows the LIN clock source, and a clock point that is typed in picks its divider. `log` lists what happened.
- **`readOnly`** on a parameter says why the app locks that field.
- **`insertable`** lists the child types the tree's Insert menu offers, as `{type, single, enabled, why}`. A new container gets its device fields: for example, a LinChannel takes the next free ASCLIN.

### 4.3 SWC: the application software (0204/0205)

| Method and path | Body or query | Returns |
|---|---|---|
| GET `/api/projects/{id}/swc` | – | `{composition, components[{name, category, generated, providePorts, requirePorts, runnables}], interfaces[{name, kind, isService, dataElements, operations}], dataTypes[], modeGroups[], connectors[]}` |
| GET `/api/projects/{id}/swc/components/{name}` | – | `{name, category, implementation, generated, multipleInstantiation, ports[], runnables[], events[], interRunnableVariables, calibrationParameters, prototypes[]}`. A port is `{name, direction, interface, interfaceKind, initValue, aliveTimeout, queueLength, enableUpdate, canInvalidate, transmissionAck, parameterValues, connectedTo[], error}` |
| GET `/api/projects/{id}/swc/interfaces/{name}` | – | `{name, kind, isService, dataElements[{name, type, initValue, queued}], operations[{name, arguments}], modeGroupType, modeGroup, usedBy[]}` |
| GET `/api/projects/{id}/swc/connectors` | – | `[{provide, require, interface}]` |
| POST `/api/projects/{id}/swc/edit` | `{op, ...fields}` (see the table below) | `{ok, message, log[], item}`. Returns 201 for an add or connect, 200 for other edits, and 400 when refused. `item` is the component or interface the edit touched |
| POST `/api/projects/{id}/swc/batch` | `{operations:[{op, ...fields}], stopOnError?:true}` | `{done, results[{index, op, ok, message, log}]}`, in one lock and one save |
| POST `/api/projects/{id}/swc/import` | `{file}` or `{filePath}` (ARXML) | edit. Components, interfaces, data types, mode groups and connectors are added, or replace those of the same name. ECUC values in the file are not applied |

**SWC operations and their fields.** Field names are case-insensitive. A value may be a string, number or boolean. A `*.set` keeps every field that is not given, and `newName` renames.

| op | Fields |
|---|---|
| `component.add` / `.set` / `.delete` | `name`, `newName`, `type` (Atomic\|Composition), `category` (Application, SensorActuator, ComplexDeviceDriver, EcuAbstraction, Parameter), `implementation`, `multipleInstantiation`, `irvs` ("V : uint8 = 0; ..."), `cdata` ("P : uint16 = 5; ...") |
| `interface.add` / `.set` / `.delete` | `name`, `newName`, `kind` (SenderReceiver, ClientServer, NvData, ModeSwitch, Parameter, Trigger), `isService`, `element`, `elementType`, `elementInit`, `elementQueued` (the first element on add), `modeGroupType`, `modeGroup` |
| `element.add` / `.set` / `.delete` | `interface`, `name`, `newName`, `type`, `init`, `queued` |
| `operation.add` / `.set` / `.delete` | `interface`, `name`, `newName`, `args` ("Did:in:uint16, Data:out:uint8") |
| `port.add` / `.set` / `.delete` | `swc`, `name`, `newName`, `direction` (Provide\|Require), `interface`, `initValue`, `aliveTimeout` (s), `queueLength` (1..255), `paramValues` ("a=1; b=2"), `enableUpdate`, `canInvalidate`, `transmissionAck` |
| `runnable.add` / `.set` / `.delete` | `swc`, `name`, `newName`, `trigger` (TimingEvent, InitEvent, DataReceivedEvent, OperationInvokedEvent, ModeSwitchEvent, BackgroundEvent, ExternalTriggerOccurredEvent, None), `period` (ms), `port`, `element`, `dispatch` (Deferred\|Direct), `task`, `position`, `accesses` ("IRead RPort.El; IrvWrite V"), `modePort`, `mode`, `activation` (OnEntry\|OnExit\|OnTransition), `fromMode`, `disabledModes` ("Port/Mode, ..."), `eventName` |
| `event.add` / `.set` / `.delete` | `swc`, `name`, `newName`, `runnable`, and the runnable's trigger fields |
| `connect` | `provide` ("Component.Port"), `require` ("Component.Port") |
| `disconnect` | `require`, `provide` (optional: without it, every connector of the require port is removed) |
| `signal.add` / `.set` (0209) | `name`, `newName`, `comSignal`, `direction` (Tx\|Rx, default the I-PDU's), `type`, `initValue` (raw bus value), `mappedPort` ("Component.Port"), `mappedElement`, `mappedField` |
| `signal.map` / `.unmap` / `.delete` (0209) | `name`; map: `port` ("Component.Port"), `element`, `field` |
| `pim.add` / `.set` / `.delete` (0209) | `swc`, `name`, `newName`, `type`, `initValue`, `storage` (RAM\|NVM), `signals` ("Name:Type@StartBit/BitLength=Init; ..."), `layout` (Compiler\|Exact), `byteOrder`, `blockManagement`, `crc`, `writeOnce`, `immediate`, `staticIdCheck`, `resistantToChangedSw`, `nvMBlockOverrides` ("Param=Value; ...") |
| `area.add` / `.set` / `.delete` (0209) | `swc`, `name`, `newName`, `mechanism` (InterruptBlocking\|OsResource\|None), `osResource`, `runnables` ("R1, R2") |
| `iohwab.port` (0209) | `swc`, `signal` (an IoHwAb signal: PWM output, digital / analog input or output, Icu input), `name` (default R_<signal>), `replace` (a port of the component to swap for it) |

**The app's rules apply:**
- **Generated service components are read-only.** These are NvM, Dem, IoHwAb and similar.
- **Names must be C identifiers.** A runnable name is unique across all components.
- **A type** is a project data type or an AUTOSAR base type.
- **Timing events** need a period.
- **An OperationInvokedEvent** needs this component's client-server provide port and one of its operations.
- **A DataReceivedEvent** needs a sender-receiver require port.
- **A connector** needs:
  - the same interface on both ends;
  - a provide port to a require port;
  - two different components;
  - a require port with no other source.
- **Renames carry what refers to the renamed item:** connectors, prototypes, RTE events, accesses and parameter values.
- **An interface that still types ports** cannot be deleted, and its kind cannot change.

```js
await k.swcBatch(id, [
  { op: 'interface.add', name: 'If_Temp', kind: 'SenderReceiver', element: 'Temp', elementType: 'sint16', elementInit: -40 },
  { op: 'component.add', name: 'Temp_SWC' },
  { op: 'component.add', name: 'Fan_SWC' },
  { op: 'port.add', swc: 'Temp_SWC', name: 'PTemp', direction: 'Provide', interface: 'If_Temp' },
  { op: 'port.add', swc: 'Fan_SWC', name: 'RTemp', direction: 'Require', interface: 'If_Temp', initValue: 25 },
  { op: 'connect', provide: 'Temp_SWC.PTemp', require: 'Fan_SWC.RTemp' },
  { op: 'runnable.add', swc: 'Fan_SWC', name: 'Fan_100ms', trigger: 'TimingEvent', period: 100 },
]);
```

### 4.4 Validate and generate

| Method and path | Body or query | Returns |
|---|---|---|
| POST `/api/projects/{id}/validate` | `{module?}` | `{errors, warnings, infos, findings[{severity, module, path, field, rule, message}]}` |
| POST `/api/projects/{id}/generate` | `{modules?[] (add "Rte" for the RTE), replaceForeign?:false, rteWithModelErrors?:false}` | `{success, output, modules[{module, success, errors, message, files[]}], log[]}` |
| GET `/api/projects/{id}/generated.zip` | – | zip of the generated code |
| POST `/api/projects/{id}/open-folder` | `{what:"gen"\|"workspace"\|"input"}` | opens Explorer on the PC |

**How the agent runs the work:**
- **Generate is gated by validation, as in the app.** A module with errors is not generated, and its message says why.
- **Calls on one project run one after another.** The project is saved after every change, and a batch is one save.
- **The agent reloads a project the KStack app has saved** before its next call.

## 5. A typical AI-agent loop

```js
const { project } = await k.post('/api/projects', { name: 'Body ECU', part: 'TC4D7' });
const id = project.id;
const schema = await k.get(`/api/schema/Lin?project=${id}`);                     // what may be set
await k.post(`/api/projects/${id}/networks`, { name: 'Chassis', channel: 'CAN0', node: 'ECU1',
  database: await KStackAgent.file(dbcInput.files[0]) });
await k.bswBatch(id, [
  { op: 'insert', parent: 'Lin', type: 'LinChannel', name: 'LinChannel_Body' },
  { op: 'set', path: 'Lin/LinChannel_Body', name: 'LinChannelBaudRate', value: 19200 },
]);
await k.swcBatch(id, [ /* components, ports, runnables - section 4.3 */ ]);
let v = await k.post(`/api/projects/${id}/validate`);
// give v.findings (errors first) to the AI agent; it sends the next batch; repeat until v.errors === 0
const g = await k.post(`/api/projects/${id}/generate`, { modules: [...project.modules, 'Rte'] });
const zip = await k.get(`/api/projects/${id}/generated.zip`);                     // a Blob for download
```

## 6. Command line (same engine)

`kstack.exe help` lists every command:
- **Projects:** `create`, `info`, `modules`, `apply-device`, `network add|remove`, `diag add`.
- **BSW tree:** `tree`, `get`, `set`, `ref`, `candidates`, `insert`, `delete`, `rename`, `schema`.
- **Device data (0206):** `device`, `pins`, `schema --part`, `knowledge`.
- **SWC / RTE / project learning (0207):** `swc schema`, `swc knowledge PROJECT.kpa`.
- **SWC (0204/0205):** `swc list|show|add|set|delete|import`, `interface list|show|add|set|delete`, `element`, `operation`, `port`, `runnable` and `event` (each with `add|set|delete`), and `connect`, `disconnect`, `connectors`.
- **SWC data (0209):** `signal add|set|map|unmap|delete`, `pim add|set|delete`, `area add|set|delete`, `iohwab port`.
- **Build:** `validate`, `generate`, `license`.

**How the options work:**
- An SWC option is the field above in kebab case. For example, `--init-value` is `initValue`, and `--new-name` renames.
- `--json` prints the same shapes as the agent.

**Exit codes:**

| Code | Meaning |
|---|---|
| 0 | Done |
| 1 | Refused, or validation / generation errors |
| 2 | Wrong command line |
| 3 | No licence |
| 4 | Failed |
