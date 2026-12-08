# VbsAgent browser access — API v1 (for the VEH-SIM team)

**Status: VbsAgent does not implement this yet.** Today VbsAgent (127.0.0.1:5087) answers every request that
carries an `Origin` header with `403 {"error":{"code":"forbidden","message":"Browser requests are not accepted."}}`.
KARNEX AI Studio is already coded against the contract below (`frontend/src/api/vbsAgent.ts`); until VbsAgent
implements it, the studio reports "too old for browser access" and falls back to the Karnex Bench Bridge
(127.0.0.1:5088). It is the same scheme as K-Flash's agent (KFlash.Agent.exe, 5086).

Why: the hosted studio (https://aistudio.karnexgroup.com) runs on AWS and cannot reach the engineer's PC. The page
in the engineer's browser calls VbsAgent on the PC directly (Chrome/Edge: `fetch(..., {targetAddressSpace: "loopback"})`,
the browser asks the user once).

## Base and origins

- Base `http://127.0.0.1:5087`, this PC only (bind 127.0.0.1).
- Allowed origins: `%LOCALAPPDATA%\KarnexVbs\agent.json` → `"allowedOrigins": [...]`, defaults
  `https://aistudio.karnexgroup.com` and `http://localhost:4114`.
- CORS for allowed origins on every route incl. errors and preflight (`OPTIONS`): `Access-Control-Allow-Origin: <origin>`,
  `Access-Control-Allow-Headers: Authorization, Content-Type`, `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`,
  `Access-Control-Allow-Private-Network: true`.
- Origin not listed: `403 {"ok":false,"error":{"code":"origin_not_allowed","message":"…"}}` **with** CORS headers, so
  the page can read it and show the agent.json line to add.
- Requests without an `Origin` (CLI, AI Studio's own backend on the PC) keep working as today.

## Open routes (no token)

| Route | Answer |
|---|---|
| `GET /health` | `{"ok":true,"service":"karnex-vbs","version":"1.0.51"}` |
| `GET /api/hello` | `{"product":"Karnex VBS","agent":"VbsAgent","version":"1.0.51","automationVersion":"1.0.0","api":1,"paired":false,"licensed":true,"license":{"valid":true,"status":"Active","edition":"Pro","expiry":"2027-01-07","daysRemaining":30,"headline":"Pro — Subscription (30 days left)"},"gui":{"running":false}}` |
| `POST /api/pair` `{"client":"Karnex AI Studio"}` | `{"pairingId":"…","code":"123456"}`; the PC shows a dialog with the same code (Allow / Deny) |
| `GET /api/pair/{pairingId}` | `{"status":"pending"\|"approved"\|"denied"\|"expired"}`; on `approved` also `"token":"…"`, **once** |

- `version` = the product release the installer installs (e.g. 1.0.51), not the automation version. The studio
  range-checks `version` and shows `automationVersion` beside it.
- `paired` = the request's Bearer token is valid for this origin.
- Pairing errors: `409 {"ok":false,"error":{"code":"pairing_pending",…}}` (a dialog is already open),
  `429 {"ok":false,"error":{"code":"rate_limited",…}}`.

## Token routes (`Authorization: Bearer <token>`)

Missing / wrong token: `401 {"ok":false,"error":{"code":"not_paired","message":"…"}}` (the page then forgets its token).

| Route | Answer |
|---|---|
| `GET /tools` | the tool catalogue, as `vbs serve` |
| `POST /tools/{name}` body = the tool's arguments | VBS's usual envelope `{"ok":true,"tool":"…","result":…}` / `{"ok":false,"tool":"…","error":{"code","message","hint"}}` (HTTP status as `vbs serve`) |
| `POST /call` `{"tool":"…","arguments":{…}}` | the same envelope |
| `DELETE /api/pair` | forgets this token |
| `POST /api/files` `{"folder":"C:\\…\\05_TestEnv\\VEH-SIM","files":[{"path":"Databases/Vehicle_CAN.dbc","contentBase64":"…","sha256":"…"}]}` | `{"written":[…],"kept":[…],"refused":[{"path":"…","reason":"…"}]}` |

`/api/files` rules the studio relies on: `path` is relative (no `..`, no drive, no leading `\`); the agent asks on the PC
before the first write into a folder; a file changed on the PC since the agent wrote it is kept (`kept`), as the
Bench Bridge does; never writes under `User\`; `sha256` is of the decoded bytes (the agent may refuse a mismatch).

## What the studio does

1. Hosted site: `GET /api/hello`. `api >= 1` → VbsAgent is the route; else (network error, `forbidden`, no `api`) →
   the Bench Bridge.
2. Sends hello (and `hardware_list` once paired) to its backend (`PUT /api/projects/{id}/test-env/vbs/detected`,
   `via: "VbsAgent"`), which shows "VEH-SIM 1.0.51 (automation 1.0.0) · licence …".
3. Pair: shows the code, polls `GET /api/pair/{id}` every second, keeps the token in the browser's localStorage
   (`karnex.vbsagent.token`), never sends it to the studio's server.
4. Create / update the bench: `POST /api/files` into the folder the engineer chose (else the project's
   `05_TestEnv\VEH-SIM`), then the backend's plan through `POST /tools/{name}` (project_get, project_create or the
   per-item tools, project_validate, gui_status, gui_open_project, hardware_map, simulation_*).
