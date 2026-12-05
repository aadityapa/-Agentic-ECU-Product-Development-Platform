# ECU AI Development Assistant

Browser-based orchestration platform for automotive ECU development. It converts
high-level, layman-language requirements into structured requirements, ECU
architecture, SWC/BSW/MCAL definitions, KStack configuration input, generated
source, ARXML/XML/Excel deliverables, IDE + compiler projects, target-controller
configuration, CANoe (or equivalent) simulation, and test artifacts.

The **web application is the orchestration platform**. KStack is only an
integrated configuration + source-generation engine that this platform prepares
inputs for, invokes, and integrates outputs from.

## Repository layout

```
ecu-ai-assistant/
├── frontend/     React + TypeScript + Vite UI shell (never holds secrets)
├── backend/      Python + FastAPI orchestration API + project state (owns secrets)
├── KStack/      K-Stack Configurator workspace (Config, Input, .kpa)
├── projects/    Saved projects (created by the app)
├── shared/       JSON schema + TypeScript types — single source of truth
└── docs/         Architecture + per-phase notes
```

## Phase status

| Phase | Title                         | Status      |
|-------|-------------------------------|-------------|
| 1     | Web application foundation    | In progress |

See `docs/PHASE1.md` for the Phase 1 scope, architecture, and how to run it.

## Engineering rules (enforced across all phases)

1. One phase at a time; architecture + file changes proposed before coding.
2. Modular frontend / backend / integration services.
3. No API keys or tool credentials in frontend code — server-side only.
4. AI reasoning kept separate from deterministic engineering validation.
5. User approval required at important engineering decision gates.
6. Traceability preserved from source requirements to artifacts and tests.
7. Never overwrite manually written files during regeneration.
8. Confidence, evidence, assumptions shown for important AI recommendations.
9. Uploaded documents treated as untrusted (prompt-injection defense).
10. Automated tests for every completed phase; a phase is not done until it
    builds and its tests pass.
```

## Start (Windows)

Double-click **`start.bat`**. On first run it creates the Python environment
and installs the npm packages; then it opens two server windows and the app at
http://localhost:4114 (API on http://localhost:8009, docs at `/docs`).
Close the two windows to stop. Running `start.bat` again stops any servers left
from an earlier run and starts fresh ones; the backend also reloads by itself
when its code changes. Requires Python 3.10+ and Node.js LTS.

Projects are stored in `projects/` next to this file (`ECU_DATA_DIR` in
`backend/.env`; relative paths resolve from `backend/`).

## Creating a project

**Create New Project** opens a guided setup: project name, vehicle domain, the
ECU and its functions (AI-suggested, editable), input and output counts, CAN
and LIN settings, then the connector pins. The matching Karnex board (Low,
High or ABS) is selected as you go, and the right-hand side draws it live in
five views: a 3D model you can turn through 360 degrees (housing, circuit
board and connector pins; three.js), a simulation on that model, the flat
circuit board, the numbered pin map, and the wiring.

**Simulate** lets you switch the ignition and battery voltage, operate inputs
and outputs, inject a short to ground, a short to battery or an open circuit on
any pin, break a bus, and run a shock or vibration test. The model shows the
current, the fault at the pin and the driver in protection; the panel lists what
the ECU would detect. It is behavioural: supply thresholds and the ABS valve
feedback values come from the HSIS documents, the rest follows how protected
automotive drivers behave. There is no schematic or structural model behind it.

The 3D parts use published package sizes (LQFP-100, LFBGA-292, SOIC, 0603).
Where parts sit, and the housing, come from the app's own layout, because the
HSIS documents hold pin tables and no mechanical design. The same setup reopens from **Edit hardware** on the Dashboard.

### Project folder, K-Stack and workspace

The first step also asks where the project is stored, where the workspace is
stored, which K-Stack installation is used and which workspace platform (IDE).
Creating the project writes one folder:

    <location>\<Project name>\
        01_User_Data\   files you supply (DBC files in dbc\)
        02_KStack\      K-Stack project (.kpa), Config\*.xml, Input\*.dbc
        03_Workspace\   IDE project (src\app, src\bsw, include\io_map.h)
        04_AI_Data\     copy of the selection, hardware setup and pin map

- **Domain**: suggested from the project name (catalogue match, refined by the
  AI when a key is set). You can type your own domain and describe your own ECU.
- **MCU peripherals**: the Inputs and outputs step also asks which MCU
  peripherals the software uses (SPI, I2C, UART, FTM/timers, ADC, DMA and more,
  listed per board in `backend/app/data/peripherals.py`) and lets you type your
  own. Those with a K-Stack module (Spi, Pwm, Icu, Adc, Dma, Fls ...) are added
  to the K-Stack project; all of them are written to `io_map.h` and `04_AI_Data`.
- **LDF and CDD files**: the Networks step also takes an LDF file per LIN bus
  and a CDD (CANdela) file for diagnostics. They are copied to
  `01_User_Data\ldf` / `cdd` and `02_KStack\Input` and listed in the `.kpa`.
- **Channel numbers** start at 0: CAN0, CAN1, LIN0, LIN1. Any other file added
  on the Networks step (for example ARXML) is copied to `02_KStack\Input` too.
- **DBC files**: added on the Networks step or later on the Dashboard, one per
  CAN channel. They are copied to `01_User_Data\dbc` and `02_KStack\Input` and
  listed in the `.kpa` with channel, node and SHA-256.
- **K-Stack project**: device, CAN controllers and bit rates, module list and
  the pin mapping (`Config\Port.xml`) and digital channels (`Config\Dio.xml`)
  come from the hardware setup. Editing the hardware updates them. A Config
  file changed in K-Stack is kept; the new proposal goes to `Config\_proposed`.
- **Pin mapping**: joins the pins you use with the MCU pin table of the board's
  HSIS (`backend/app/data/mcu_pins.py`). For the ABS board (S32K144) the pad
  names and ids are K-Stack's own. For the Low and High boards K-Stack's device
  data was not available, so pins are named by package pin / ball number.
- **Input files stay in step**: while the app runs it watches `01_User_Data`
  (dbc, ldf, cdd, other) and `02_KStack\Input`. A file you edit, drop in or
  delete there is copied to the other place, read again and the `.kpa` is
  rewritten (a changed file goes back to "pending" so K-Stack syncs it).
- **Code generation is automatic on Windows**: **Open in K-Stack** (and the
  **Generate code** button) starts K-Stack with the project and presses its
  buttons for you: Project Settings if it shows, Input Files > Sync / Update,
  then Generate Code > Select all > Generate. The code lands in the workspace's
  `src\bsw`, K-Stack stays open, and the steps are listed on the Dashboard.
  It uses Windows UI Automation (`backend/app/integration/kstack_auto.ps1`).
  If it cannot find a button it saves K-Stack's window layout to
  `projects\<id>\kstack_ui_tree.txt`. Settings are in `backend/.env.example`.
- **S32 Design Studio (and other Eclipse IDEs)**: the workspace project is a CDT
  Makefile project. "Open NXP S32 Design Studio" first imports it into the
  IDE's workspace (headless import), then starts the IDE there. For S32DS the
  Makefile uses the ARM GCC and make bundled with S32DS and compiles everything
  under `src` (your code and the K-Stack output). It links only when a linker
  script (`*.ld`) is in `linker\` or under `src`. Own flags go in `project.mk`.
- **Use it from other computers**: `start.bat` serves the app to the local
  network. It prints the addresses to open (`http://<this PC's IP>:4114`) and
  adds one Windows Firewall rule for port 4114 (private/domain networks; needs
  administrator rights once). Set `LAN=0` in `start.bat` to switch this off.
  The app has no login. K-Stack, the IDE and all folders are on the PC that
  runs it: a remote browser can start them there, but sees no folder dialog.
- **What the app knows about S32 Design Studio**: at start-up the backend reads
  the S32DS installation (version, bundled GCC and make, SDK / RTD packages,
  S32K144 linker scripts and start-up files, debugger plug-ins, toolchain ids)
  into `projects\_ide\s32ds.json` and a summary `s32ds_knowledge.md`. The
  summary is sent to the AI model with requests about code, builds and
  projects, and is shown on the Dashboard ("Read again" rescans).
- **Open in K-Stack** starts the chosen K-Stack with the `.kpa`. The Dashboard
  card *Project folder and K-Stack* shows everything and lets you change tools.

Four Karnex boards are known: Open ECU Low, Open ECU High, ABS ECU and the
CCM ECU (climate control, from `CCM_HSIS_Doc_V1.0`: two 40-pin connectors,
8 flap-actuator bridges, 24 analog inputs, fan PWM, 2 CAN, 2 LIN). The ABS and
CCM boards are purpose-built and only offered for their own ECUs.

Reference data lives in `backend/app/data/`: `ecu_catalog.py` (150 ECUs and
their typical I/O), `karnex_variants.py` (board capacities and connector
pinouts from the HSIS documents) and `ecu_functions.py` (built-in function
suggestions used when no AI key is configured).

## Manual start

Backend:

```bash
cd backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -e ".[dev]"
uvicorn app.main:app --reload --port 8009
pytest
```

Frontend:

```bash
cd frontend
npm install
npm run dev        # http://localhost:4114
npm test
```

## Assistant chat and the S32 Design Studio knowledge base

**Ask the assistant** (bottom right on every page) opens a chat that answers with the OpenAI key from
`backend/.env`. A model behind an API key cannot be trained or made to store data, so the application
does the remembering itself:

1. At start-up it reads the installed S32 Design Studio (SDK driver headers and sources, S32K144
   examples, start-up and linker files, text/HTML/PDF documentation and the help pages inside the
   documentation plug-ins) into a local full-text index, `projects/_ide/knowledge.db`.
   Files of other MCUs than the S32K144 are left out. Nothing is uploaded at this point.
2. For every question it looks up the best matching passages, adds the installation summary and the
   facts of the open project (ECU, board, pin mapping, input files, last K-Stack generation) and sends
   those with the question. Only these passages leave the computer.
3. The answer names the passages it used; the conversation is kept per project (`projects/<id>/chat.json`).

`GET /api/knowledge/status`, `POST /api/knowledge/rebuild` ("Read again" in the chat),
`GET /api/knowledge/search?q=`, `GET/POST/DELETE /api/chat`. Set `ECU_IDE_SCAN=0` to switch the reading off.
Without a key the chat shows the closest passages instead of a written answer.

### What the assistant knows, and how hard it thinks

Besides S32 Design Studio the knowledge base holds the application's own data (the four Karnex boards with
their HSIS pin tables and peripherals, the ECU catalogue, `backend/app/data/kstack_notes.md` with what is
known about K-Stack Configurator, this manual) and, per project, the files in `01_User_Data` and `04_AI_Data`
(DBC/LDF databases, pin map, notes, logs) plus the imported requirement documents. Project files are re-read
when they change. A question searches the project and application data first, then the IDE and SDK.

The model is `OPENAI_MODEL` (default `gpt-6.2-astra`, OpenAI's most capable model). The chat reasons at
`OPENAI_CHAT_REASONING_EFFORT` (default `high`; `xhigh` and `max` think longer and cost more) with a time
limit of `OPENAI_CHAT_TIMEOUT` seconds. Every answer shows the model and effort that wrote it.

### The project's assistant file

Every project has `AI_ASSISTANT.md` in its project folder (created with the project, and at start-up for
older projects). The assistant reads it with every question: what stands under **Instructions for the
assistant** is followed in every answer, **Notes and decisions** are used as facts. Tell the assistant
"remember that ...", "from now on always ...", "remove the rule about ..." and it rewrites the file (the
version before is kept as `AI_ASSISTANT.previous.md`). The file can also be edited in the chat window
(**Project file**) or in any text editor. `GET/PUT /api/projects/{id}/assistant-file`.
The assistant button is on every page, including the set-up wizard.

### Adding a board from an HSIS document

Below the board list (step 3, and on the board confirmation before the pins) **Add a board from its HSIS
document** takes a Word (.docx) or Excel (.xlsx) HSIS in the Karnex layout: one table "Pin No | Function
Description" per connector and the table "Pin No | Signal Name | Used As | Function Description | Direction"
for the microcontroller. The application shows what it read (connectors, channel counts, MCU pin table,
supply range, signals it could not classify), lets you set the board name and MCU, and on **Add this board**
stores it in `projects/_boards/<id>.json` with the document. From then on the board is matched, drawn,
pin-mapped and known to the assistant like the built-in ones, in every project. An added board can be
removed again (its files move to `projects/_boards/_removed`). `POST /api/karnex-variants/import-hsis`,
`DELETE /api/karnex-variants/{id}`.

### Named signals and their pins

The requirement scan also lists every named input and output. Load-connection sheets and other tables
(Excel, CSV, Word) are read row by row: a column naming the signal plus any of type, connector pin, MCU pin,
direction, load and current. The AI adds the signals a written specification names. Each signal gets a kind
and a device, and the counts are raised to at least the number of named signals.

On the pin step every signal is given a board channel, with the reason: the connector pin the document names,
else the MCU pin it names (through the board's HSIS MCU table), else a board channel whose name matches (wheel
position, valve, bus number), else the next free channel of its kind, else a spare motor driver for PWM. The
MCU pin behind each proposal is shown. The engineer confirms each proposal (or all at once) or picks another
pin; Continue waits until all are confirmed. Signals that are not recognised, or for which the board has no
free channel, are listed with the reason. A saved setup keeps its signals on their pins when it is reopened.

### When a signal goes on a pin of another function

Pins follow the HSIS. Moving a signal to another pin of the same kind keeps that pin's HSIS function and needs
nothing more. Each choice is judged by the board circuit and by the MCU functions of the pin in the HSIS
(GPIO in/out, ADC, timer PWM, timer capture, CAN, UART/LIN, SPI):
- same kind: fine;
- a near kind whose MCU function still serves (high-side vs low-side driver, wheel-speed vs digital input,
  PWM on a spare motor driver): a caution with what to check;
- another function (an analog sensor on a GPIO input, a load on an input, a switch on a driver, a bus on an
  I/O pin): marked "(other function)" in the list, a red note says what the signal needs and what the pin is,
  and it is kept only with **Use anyway**. **Confirm all** never confirms these.
- a signal the tool could not recognise: a caution until a pin is chosen.

**Do not consider.** Every signal on the list also has **Do not consider**: the signal is left out of the project,
takes no pin and is not configured, and it no longer blocks Continue. Use it for signals the board has no pin for
(one button leaves out all of those at once) or instead of **Use anyway**. **Consider again** takes it back. Left-out
signals are listed on the Review step, saved with the hardware (`notConsidered`) and written into AI_ASSISTANT.md
("Signals not considered").

**Reading progress.** While requirement documents are read, the ECU step shows a progress bar with the steps and what
each found: files sent (measured), text and tables read with the counts and signals found, then the AI pass with its
running time. The first result can be used while the AI pass is still running.

Accepted deviations are listed on the Review step, saved with the hardware (`deviations`), shown on the
Dashboard pin map and written into the project's AI_ASSISTANT.md ("Accepted pin deviations from the HSIS").
The MCU pin itself always keeps its HSIS function in K-Stack.

### Peripheral settings (ADC, PWM, debounce …)

The Dashboard card **Peripheral settings** shows only the values an engineer normally sets, per driver and per
signal of the project. Everything else in the K-Stack Config files stays as K-Stack writes it.

| Tab | Values | K-Stack module / container |
|---|---|---|
| ADC units | resolution | Adc / AdcHwUnit |
| Analog inputs | sample time (ns on AURIX TC4, ADC clock cycles on S32K / SAM / RH850), reference voltage, scale (× ÷ offset), unit, filter | Adc / AdcChannel, IoHwAb / IoHwAbAnalogInput |
| Digital inputs | active level, debounce | IoHwAb / IoHwAbDigitalInput |
| Wheel-speed inputs | start edge, measurement mode | Icu / IcuChannel |
| PWM outputs | frequency, start duty, polarity, idle level | Pwm / PwmChannel — **unconfirmed** |
| Switched outputs | active level, state at start-up | IoHwAb / IoHwAbDigitalOutput |
| SPI devices | baud rate, clock idle level, data edge, chip-select level | Spi / SpiExternalDevice |
| Timer (GPT) | tick frequency, mode | Gpt / GptChannelConfiguration |
| Watchdog | mode at start-up, initial and maximum timeout | Wdg / WdgSettingsConfig |

- **Write to K-Stack** changes the values in place in `02_KStack/Config/*.xml` (K-Stack's byte-order mark,
  namespaces and the rest of the file are kept). Values are also kept in the project's `peripheral_settings.json`
  and written again each time the K-Stack project is updated.
- Each value shows where it comes from: your value, the K-Stack file, or a default not written yet. If a value is
  changed in K-Stack after this application wrote it, the K-Stack value is taken over (the last change wins).
- Signals are matched to K-Stack containers by name (IoHwAb containers carry the signal name) or by MCU channel
  (`ADC0_SE4`). Where that does not work — TC4 pins are named `AN12` but K-Stack channels `TMADC0_CH2` — choose the
  K-Stack channel under the signal name.
- **PWM:** the K-Stack Pwm.xml received so far has no channel container, so PwmChannel and its parameters use the
  AUTOSAR standard names (PwmChannelId, PwmChannelClass, PwmPeriodDefault in seconds, PwmDutycycleDefault
  0…0x8000 = 0…100 %, PwmPolarity, PwmIdleState). They are marked **unconfirmed** on screen and in the XML
  description; check them in K-Stack once and correct the names in the profile if needed.
- Converted values: PWM frequency → period in s, duty % → 0…0x8000, watchdog ms → s, S32K resolution → its enum
  (ADC_RESOLUTION_12BIT).
- The list of values lives in `backend/app/data/peripheral_profile.json`. When a new K-Stack version renames a
  parameter, add the new name in front of the old one in `params`; the program does not change. Fields can be
  limited to MCU families (AURIX, S32K, SAM, RH850).

## Running on AWS (team server)

One server in AWS Mumbai (ap-south-1) runs the backend and the web pages for the whole team. It answers only
the office IP address(es); there is no login, and all engineers see and edit all projects. K-Stack and the
S32DS workspaces stay on the engineers' PCs.

Files:
- `Dockerfile` — builds the web pages and the backend into one image (the backend serves the pages when
  `ECU_STATIC_DIR` is set).
- `deploy/docker-compose.yml` — the app plus Caddy (HTTP now, automatic HTTPS once a domain is set).
- `deploy/karnex-aws.yaml` — CloudFormation: server (Ubuntu 24.04, t3a.large), office-only firewall, fixed IP,
  encrypted disk with daily snapshots kept 14 days, private S3 bucket for releases, server role (read the release
  and the key, browser shell via Session Manager — no SSH).
- `deploy/make_bundle.py` — makes `deploy/release/karnex.tar.gz` from this folder without `backend/.env`,
  installs or project data, and with the S32DS knowledge base (`projects/_ide`) and HSIS boards.

The OpenAI key is kept in AWS Systems Manager Parameter Store as the SecureString `/ecu-ai/openai-api-key`.
It is never in the release, the image or this folder.

New version: run `python deploy/make_bundle.py`, upload the file to `s3://<bucket>/release/karnex.tar.gz`
(the stack output ReleaseUpload), then on the server (EC2 → ecu-ai-server → Connect → Session Manager)
run `sudo karnex-deploy`. Changing the key: edit the parameter, then `sudo karnex-deploy`.

Domain: add an A record pointing to the stack output ServerIp, update the stack with the Domain parameter (this
opens port 80 for the certificate check), then run `sudo karnex-domain ecu.example.com`.

Logs: `/var/log/karnex-setup.log`, `/var/log/karnex-deploy.log`, `sudo docker compose -p karnex logs -f`.

### Application block diagram

The Dashboard card **Application block diagram** shows which inputs and outputs each application (software function)
of the ECU uses, read from the project's requirement documents.

- **Combined**: every application as a block with its number of inputs (left) and outputs (right). The signals several
  applications share are listed above; clicking one highlights the applications that use it. Clicking a block opens it.
- **Individual**: one application with each input and output, split into wired and network signals, with its kind,
  the project pin when a pin carries a signal of that name, "shared ×N", "not considered", and the open point the
  document states.
- **Correct**: rename an application, move a signal to another application or remove it. After saving, the diagram is
  no longer rebuilt from the documents on its own.

The reader is not written for one document. It tries, in this order: (1) an interface matrix — any table with a column
for the module / application / function / feature and columns for inputs and outputs (wired, CAN, LIN); (2) one sheet
or table of signals per application; (3) the AI ("Let the AI read them", when a key is configured). The result is kept
in the project's `applications.json` and written into AI_ASSISTANT.md. API: `GET/PUT /api/projects/{id}/applications`,
`POST /api/projects/{id}/applications/rebuild?ai=true`.

## Sign-in

After **Get started** the studio asks for an account. Each engineer has a user name and password and sees only
their own projects; the administrator sees all projects, including those made before sign-in existed.

- **First start:** an installation without accounts shows "Create the administrator account". Do this right
  after installing or deploying, before giving the address to anyone.
- **Adding engineers:** the administrator opens **Accounts** on the Start screen, adds a user name and a first
  password, and gives them to the engineer, who can change the password under **Change password**.
- **Removing an account** signs that engineer out at once. Their projects stay and remain visible to the administrator.
- Accounts are kept in `<data>/_auth/users.json` with a salted PBKDF2 hash of each password (never the password).
  Sessions last 7 days in an HttpOnly cookie. Five wrong passwords lock that user name for a minute.
- Every `/api` call needs a signed-in user (except the health check and the sign-in calls); a project answers
  "no such project" to anyone but its owner and the administrator. The general assistant chat is kept per engineer.
- A forgotten administrator password cannot be recovered from the pages: delete `<data>/_auth/users.json` on the
  server and create the administrator again (project ownership in `owners.json` is kept).
- `ECU_AUTH=0` turns sign-in off (single-user use on one PC, and the test suite).
