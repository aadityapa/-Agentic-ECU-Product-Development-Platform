# K-Stack Configurator v2.0 - what this application knows

K-Stack Configurator is Karnex's AUTOSAR basic-software (BSW) and MCAL configurator. A project is a `.kpa` file (JSON) with a `Config` folder of one XML file per module and an `Input` folder of network and diagnostic databases. This application creates that project from the ECU set-up, keeps the input files in step and drives the K-Stack window to generate code.

## Project file (.kpa)
JSON with: Name, Variant, Target, GenFolder (where code is generated), WorkspacePath, InputFolder, ConfigFolder, EcuNodeName, Device fields (family, part, package), NetworkChannels, InputFiles, ModuleRefs, Modules, Composition.
Each InputFiles entry has: Path, Kind (Comm for network databases, Diag for diagnostic databases), Format (file suffix), Channel, NetworkName, Node, Status, Hash.
Module references look like `./KSTACK/Ecuc/Com`.

## Input files
Supported: .dbc and .kdbc (CAN database, Kind Comm), .ldf (LIN description, Kind Comm), .cdd and .kdd (diagnostic description, Kind Diag), .arxml, .odx, .pdx.
Channels are numbered from zero: CAN0, CAN1, LIN0, LIN1. One database belongs to one channel; two CAN networks need two databases.
The Node of a database must be a node that exists inside that database (the ECU's own node name). If the Node is wrong, K-Stack imports 0 Rx and 0 Tx PDUs and the generated communication code is empty. The project name is never a valid node unless the database really has a node with that name.
After Input Files > Sync / Update K-Stack shows a message box titled "Sync / Update" with the result, and the status bar shows "Input files updated". Closing the Input Files window while the sync is running makes K-Stack fail with "DialogResult can be set only after Window is created and shown as dialog".
A file whose content changed shows "Sync / Update (1)" again until it is synced.

## Module layers
MCAL: Port, Dio, Adc, Pwm, Icu, Gpt, Spi, Can, Lin, Fls, Wdg, Mcu.
Communication: CanIf, CanSM, CanTp, CanNm, Com, PduR, LinIf, LinSM.
Diagnostics: Dcm, Dem.
Memory: Fee, MemIf, NvM.
System: Os, EcuM, BswM, Det.
Modules that K-Stack derives from the databases (CanIf, CanSM, CanTp, Com, PduR, Dcm, Dem) are left empty by this application and filled by Sync / Update. A CAN controller for a channel that has a database is also left to K-Stack, otherwise references such as CanControllerDefaultBaudrate and PduRBswModuleRef break.

## Config XML (ModuleDto)
Each `Config/<Module>.xml` has ShortName, DefinitionRef (`/AUTOSAR/EcucDefs/<Module>`), Layer, Status, Variant and Containers. A container (ContainerDto) has ShortName, DefinitionPath, IsList, LowerMult, UpperMult, Params, Refs and Subs. A parameter has Name, Kind (0 boolean, 1 integer, 2 float, 4 enum, 5 string, 6 function name), Value, Meta and EnumLiterals.

## Validation errors seen and their cause
- "Os: No OsTask is configured": the Os module needs at least one OsTask container. This application writes OsTask_Main_10ms.
- "Adc: No AdcHwUnit: Adc_Config would have no hardware unit": AdcConfigSet needs at least one AdcHwUnit with AdcChannel and AdcGroup containers. For the S32K144 the units are ADC0 and ADC1 and channels are named ADC0_SE0, ADC1_SE2 and so on; the group is software triggered (ADC_TRIGG_SRC_SW), one-shot, single access.
- Broken reference CanControllerDefaultBaudrate: a CanController was written without its baud-rate configuration container, or was overwritten after the sync.
- Broken reference PduRBswModuleRef to Com, CanIf or CanNm: the referenced module is not in the project or was replaced after the sync.

## Port (pin mapping)
The Port module holds one PortPin container per MCU pad with PortPinId, direction, mode (the pin function, for example CAN0_RX or ADC0_SE4), and initial level. For the S32K144 in LQFP100 the pads are named PTA0 to PTE16. This application fills the Port module from the board's hardware-software interface (HSIS) table and the channels chosen in the set-up; pads whose function K-Stack does not list are marked to check.

## Generate code
Generate Code lists every module with a checkbox. All modules have to be ticked; "Select all" alone did not tick the rows in v2.0, so this application ticks each row. The result column shows Generated or FAILED with the first validation error. Code goes to the GenFolder, which this application points at `src/bsw` of the IDE project.

## Automation
The main window buttons have the automation ids Main_InputFilesButton, Main_GenerateCodeButton and Main_ProjectSettingsButton. This application drives them with Windows UI Automation (kstack_auto.ps1) when "Open in K-Stack" or "Generate code" is pressed.
