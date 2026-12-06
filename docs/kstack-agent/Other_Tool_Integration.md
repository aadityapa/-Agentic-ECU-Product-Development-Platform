# Connecting other tools to KStack

KStack can be driven from tools other than Karnex AI Studio. There are three routes. All three use KStack's own engine, so the tool makes the same project the app makes.

| Route | Best for | What it needs |
|---|---|---|
| **A. kstack.exe** (command line) | Build servers (Jenkins, GitLab runner, Azure DevOps agent), batch scripts, Makefiles, any tool that can start a program | A valid KStack licence on the PC. No agent, no pairing. |
| **B. Local agent from a program** | Desktop tools, Python / Node.js / C# / PowerShell scripts, test benches, an AI assistant running on the PC | KStack.Agent.exe running. The tool's name in `allowedOrigins`, and one pairing. |
| **C. Local agent from another web page** | A web tool opened in Chrome / Edge on the PC, other than AI Studio | The page's origin in `allowedOrigins`, and one pairing. Chrome / Edge also ask once to allow local-network access. |

The agent answers on `http://127.0.0.1:5085`, and only to the same PC. A tool on another computer cannot reach it. To use KStack from another computer, run your tool on the KStack PC, or use route A there.

Files in this folder:

| File | What |
|---|---|
| `Local_Agent_API.md` | Every endpoint, its body and its answer |
| `openapi/kstack-agent.openapi.yaml` | The same as OpenAPI 3. Import it into Postman / Insomnia, generate a client (openapi-generator, NSwag), or give it to an AI assistant as its tool list |
| `clients/kstack_agent.py` | Python client (standard library only) |
| `clients/kstack-agent.js` | JavaScript client for a browser page and for Node.js 18+ |
| `clients/demo-agent.ps1` | PowerShell: the whole flow through the agent (pair, project, BSW, SWC, validate, generate) |
| `clients/demo-cli.ps1` | PowerShell: the same flow with kstack.exe |

---

## A. kstack.exe

The installer puts `kstack.exe` in `C:\Program Files\KSTACK Configurator\cli\`. When "add to PATH" was ticked, `kstack` works in any new command prompt. `kstack help` lists every command.

```bat
kstack create --name BodyEcu --dir D:\Work\BodyEcu --part TC4D7 --json
kstack network add D:\Work\BodyEcu\BodyEcu.kpa --name Chassis --channel CAN0 --db D:\db\Chassis.dbc --node BCM
kstack swc add D:\Work\BodyEcu\BodyEcu.kpa --name Door_SWC
kstack port add D:\Work\BodyEcu\BodyEcu.kpa --swc Door_SWC --name PDoor --direction Provide --interface If_Door
kstack validate D:\Work\BodyEcu\BodyEcu.kpa
kstack generate D:\Work\BodyEcu\BodyEcu.kpa
```

**Rules for a tool that calls kstack.exe:**
- **Add `--json` to every command.** The output is then the same JSON the agent returns. Parse it instead of reading the text.
- **Act on the exit code:**

  | Code | Meaning | What the tool does |
  |---|---|---|
  | 0 | Done | Go on |
  | 1 | Refused, or validation / generation errors | Read `message` (edits) or `findings` (validate) and stop or fix |
  | 2 | Wrong command line | A bug in the tool |
  | 3 | No valid licence on this PC | Ask the user to open KStack and activate the licence |
  | 4 | Failed | Report the message |
- **Each command opens the .kpa, does one thing and saves it.** Do not run two commands on the same project at the same time. Close the project in the KStack app while the tool works on it, or reopen it afterwards.
- **A build agent must run as a user that has a KStack licence on that PC.** The licence is per PC: activate it once in the KStack app as that user.

**Jenkins / GitLab example** (Windows runner; the step fails on any exit code other than 0, and the JSON shows why):

```bat
kstack validate "%WORKSPACE%\ecu\BodyEcu.kpa" --json > validate.json || (type validate.json & exit /b 1)
kstack generate "%WORKSPACE%\ecu\BodyEcu.kpa" --json > generate.json || (type generate.json & exit /b 1)
```

---

## B. The local agent from a program

### 1. Allow the tool (once per PC)

Each tool says who it is with an **origin**: a name that is listed in the agent's settings. A browser sends its origin itself. A program sends one in the `Origin` header **only while pairing**. Use a name of the form `kstack-tool://<tool>`, for example `kstack-tool://jenkins` or `kstack-tool://hil-bench`.

Edit `%LOCALAPPDATA%\KarnexKStack\agent.json` (create it if it is not there), then restart the agent (tray icon → Exit, then start KStack Local Agent):

```json
{
  "allowedOrigins": [
    "https://aistudio.karnexgroup.com",
    "kstack-tool://python",
    "kstack-tool://powershell",
    "kstack-tool://hil-bench"
  ]
}
```

- **Keep `https://aistudio.karnexgroup.com` in the list.** When `allowedOrigins` is given, it replaces the default, so leaving it out locks out AI Studio.
- **Other settings in the same file:**
  - `"port": 5085`: change it only if another program uses 5085, and tell every tool the new port.
  - `"projectsFolder": "D:\\KStack Projects"`: where the agent creates projects; the default is `Documents\KStack Projects`.

### 2. Pair (once per tool and PC)

1. The tool calls `POST /api/pair` with its origin in the `Origin` header and its name in `client`. The answer has a `pairingId` and a 6-digit `code`.
2. The PC shows a KStack dialog with the origin, the client name and the same code. The tool shows the code too, and the person presses **Yes** when they match.
3. The tool polls `GET /api/pair/{pairingId}` (same `Origin` header) about once a second, until the status is `approved`, `denied` or `expired` (after 5 minutes). With `approved` comes the `token`, **once**.
4. The tool keeps the token, for example in `%LOCALAPPDATA%\KarnexKStack\tools\<tool>.token`, which is what the clients do. Treat it like a password: anyone with it can change projects on this PC.

From then on, every call sends `Authorization: Bearer <token>` and **no Origin header**. A token stays valid until someone chooses **Forget paired web pages** in the tray menu, or runs `KStack.Agent.exe -forget`. After that, a call answers 401 and the tool pairs again.

**Unattended use** (a test bench that runs at night): pair once while someone is at the PC. The token then works without anyone there.

### 3. Call it

**Python** (`clients/kstack_agent.py`, standard library only):

```python
from kstack_agent import KStackAgent, KStackAgentError

k = KStackAgent(origin="kstack-tool://python", client="Variant builder")
if not k.detect():
    raise SystemExit("Start KStack Local Agent")
k.pair(lambda code: print("Confirm code", code, "in the KStack dialog"))   # asks only the first time

pid = k.post("/api/projects", {"name": "Body ECU", "part": "TC4D7"})["project"]["id"]
k.post(f"/api/projects/{pid}/networks", {"name": "Chassis", "channel": "CAN0", "node": "BCM",
                                          "database": KStackAgent.file(r"D:\db\Chassis.dbc")})
k.swc_batch(pid, [
    {"op": "interface.add", "name": "If_Door", "kind": "SenderReceiver", "element": "Open", "elementType": "boolean"},
    {"op": "component.add", "name": "Door_SWC"},
    {"op": "component.add", "name": "Light_SWC"},
    {"op": "port.add", "swc": "Door_SWC", "name": "PDoor", "direction": "Provide", "interface": "If_Door"},
    {"op": "port.add", "swc": "Light_SWC", "name": "RDoor", "direction": "Require", "interface": "If_Door"},
    {"op": "connect", "provide": "Door_SWC.PDoor", "require": "Light_SWC.RDoor"},
    {"op": "runnable.add", "swc": "Light_SWC", "name": "Light_OnDoor", "trigger": "DataReceivedEvent", "port": "RDoor", "element": "Open"},
])
try:
    k.swc(pid, "port.add", swc="Light_SWC", name="RDoor", direction="Require", interface="If_Door")
except KStackAgentError as e:
    print(e.status, e.body["message"])        # 400 'Light_SWC' already has a port named 'RDoor'.
v = k.post(f"/api/projects/{pid}/validate")
g = k.post(f"/api/projects/{pid}/generate", {"modules": ["Rte"]})
k.download(f"/api/projects/{pid}/generated.zip", "generated.zip")
```

**Node.js 18+** (`clients/kstack-agent.js`):

```js
import { KStackAgent, fileStorage } from './kstack-agent.js';
const k = new KStackAgent({ origin: 'kstack-tool://node', client: 'Release script', storage: fileStorage('.kstack-token') });
await k.pair(code => console.log(`Confirm code ${code} in the KStack dialog`));
const { project } = await k.post('/api/projects', { name: 'Body ECU', part: 'TC4D7' });
await k.swc(project.id, 'component.add', { name: 'Door_SWC' });
```

**PowerShell:** `clients/demo-agent.ps1 -Origin kstack-tool://powershell` runs the whole flow. Use its `Call` function as a starting point.

**curl** (any language with HTTP works the same):

```bat
curl -X POST http://127.0.0.1:5085/api/pair -H "Origin: kstack-tool://curl" -H "Content-Type: application/json" -d "{\"client\":\"curl\"}"
curl http://127.0.0.1:5085/api/pair/<pairingId> -H "Origin: kstack-tool://curl"
curl http://127.0.0.1:5085/api/projects -H "Authorization: Bearer <token>"
```

**C# / Java / other languages:** generate a client from `openapi/kstack-agent.openapi.yaml`, for example with NSwag or openapi-generator. Then add the `Authorization` header.

---

## C. The local agent from another web page

A web tool other than AI Studio works the way AI Studio does:
1. Add the page's origin (scheme, host and port, for example `https://tools.karnex.local` or `http://localhost:3000`) to `allowedOrigins`, then restart the agent.
2. Load `clients/kstack-agent.js` in the page and use `new KStackAgent({ client: 'My Web Tool' })`. Then call `detect()`, then `pair()` from a button click.
3. Chrome / Edge ask the user once to allow the site to reach this PC ("local network access"). The client sends `targetAddressSpace: 'loopback'` for this. If the user blocked it, `detect()` returns `null`. The user can change it in Site settings → Local network access.

The token is kept in the page's `localStorage`. It is valid only for that origin, so another site cannot reuse it.

---

## Using KStack from an AI assistant

The agent is a good set of tools for an AI assistant (an LLM with tool or function calling, or an MCP server you write) that runs on the KStack PC:
- **Give the assistant a few large tools rather than one per endpoint.** For example:
  - `kstack_overview`: `GET /api/projects/{id}` and `GET /api/projects/{id}/swc`;
  - `kstack_bsw_batch`: `POST /api/projects/{id}/batch`;
  - `kstack_swc_batch`: `POST /api/projects/{id}/swc/batch`;
  - `kstack_schema`: `GET /api/schema/{module}?project={id}`;
  - `kstack_validate` and `kstack_generate`.
- **Take the parameter descriptions from the OpenAPI file.** The `SwcOperation` schema lists every op with its fields.
- **Loop:** edit in batches → validate → give the assistant the errors first → the assistant sends the next batch → repeat until `errors` is 0 → generate.
- **Let the refusals teach the assistant.** A refused edit says why in the app's words, for example "A timing event needs a period in milliseconds greater than zero". Pass `message` back to the assistant unchanged.
- **Keep a person in the loop for pairing.** Pairing always needs the person at the PC to press Yes, so an assistant can never pair itself.

Example tool definition (JSON Schema, for any function-calling API):

```json
{
  "name": "kstack_swc_batch",
  "description": "Apply application-software (SWC) edits to a KStack project in one call. Each operation is {op, ...fields}; ops: component.add|set|delete, interface.add|set|delete, element.add|set|delete, operation.add|set|delete, port.add|set|delete, runnable.add|set|delete, event.add|set|delete, connect, disconnect. Stops at the first refused edit and returns why.",
  "input_schema": {
    "type": "object",
    "required": ["projectId", "operations"],
    "properties": {
      "projectId": { "type": "string" },
      "operations": { "type": "array", "items": { "type": "object", "required": ["op"], "properties": { "op": { "type": "string" } }, "additionalProperties": true } }
    }
  }
}
```

---

## Things every tool should know

- **Check what the agent can do:** `GET /api/hello` → `api` (1) and `features`. `"swc"` means the SWC endpoints of 0204/0205 are there; an older agent lacks it.
- **One project, one call at a time.** The agent runs calls on the same project one after another, and saves after each change. A batch is one lock and one save, so prefer batches.
- **The KStack app and the agent can share a project.** If the project is saved in the app, the agent loads it again before its next call. The app does not reload by itself: reopen the project in the app after a tool has changed it.
- **Errors:** every refusal comes back as JSON.
  - `{"error": "..."}` for 400, 401, 403, 404 and 409.
  - `{"ok": false, "message": "..."}` with status 400 for a refused edit.
  - 403 with `license` in the body means there is no valid licence on the PC.
- **Generation is gated by validation, as in the app.** A module with errors is not generated, and its `message` says why.
- **Security:**
  - The agent never answers another computer, and never answers a page or tool whose origin is not listed.
  - Every token was approved by the person at the PC.
  - Keep tokens out of logs and repositories.
  - Remove a tool's origin from `allowedOrigins` when it is no longer used.
