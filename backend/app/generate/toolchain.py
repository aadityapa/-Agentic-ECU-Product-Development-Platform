"""Toolchain / IDE project-file templates (Phase 14, IDE-aware).

Each IDE has its own generator returning a {relative_path: content} map. The
service selects the generator from the project's chosen IDE instead of assuming
a single format. Eclipse-based IDEs (Eclipse CDT, STM32CubeIDE, S32 Design
Studio, e2 studio) share a .project/.cproject pair; command-line flows (CMake,
GCC/Make, VS Code) share a CMake/Make core.
"""
from __future__ import annotations


# ---------------------------------------------------------------- shared cores
def cmake_lists(project: str, sources: list[str], part: str) -> str:
    src = "\n    ".join(sources) or "# add sources"
    return f"""cmake_minimum_required(VERSION 3.20)
project({project} C)

# Target: {part}
set(CMAKE_C_STANDARD 11)
add_compile_options(-Wall -Wextra -O2 -ffunction-sections -fdata-sections)

include_directories(src)

add_executable({project}
    {src}
)

# USER CMAKE BEGIN
# USER CMAKE END
"""


def makefile(project: str, sources: list[str], part: str, compiler: str) -> str:
    objs = " ".join(s[:-2] + ".o" for s in sources)
    return f"""# Makefile for {project} (target {part})
CC := {compiler or 'gcc'}
CFLAGS := -Wall -Wextra -O2 -Isrc
SRCS := {' '.join(sources)}
OBJS := {objs}

{project}: $(OBJS)
\t$(CC) $(CFLAGS) -o $@ $(OBJS)

%.o: %.c
\t$(CC) $(CFLAGS) -c $< -o $@

clean:
\trm -f $(OBJS) {project}

# USER MAKE BEGIN
# USER MAKE END
"""


def linker_script(part: str, flash_kb: int = 512, ram_kb: int = 64) -> str:
    return f"""/* Linker script for {part} (generated) */
MEMORY
{{
  FLASH (rx) : ORIGIN = 0x00000000, LENGTH = {flash_kb}K
  RAM  (rwx) : ORIGIN = 0x20000000, LENGTH = {ram_kb}K
}}

SECTIONS
{{
  .text   : {{ *(.text*) *(.rodata*) }} > FLASH
  .data   : {{ *(.data*) }} > RAM AT > FLASH
  .bss    : {{ *(.bss*) *(COMMON) }} > RAM
}}
"""


# ------------------------------------------------------------------- Keil uVision
def keil_project(project: str, sources: list[str], part: str) -> str:
    groups = "\n".join(
        f"          <File><FileName>{s.split('/')[-1]}</FileName><FileType>1</FileType>"
        f"<FilePath>{s}</FilePath></File>"
        for s in sources
    )
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<Project xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <Targets>
    <Target>
      <TargetName>{project}</TargetName>
      <TargetOption><Device>{part}</Device></TargetOption>
      <Groups>
        <Group>
          <GroupName>src</GroupName>
{groups}
        </Group>
      </Groups>
    </Target>
  </Targets>
</Project>
"""


# ----------------------------------------------------------------------- IAR EWARM
def iar_project(project: str, sources: list[str], part: str) -> str:
    files = "\n".join(f"    <file><name>$PROJ_DIR$/{s}</name></file>" for s in sources)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<project>
  <fileVersion>3</fileVersion>
  <configuration>
    <name>Debug</name>
    <toolchain><name>ARM</name></toolchain>
    <settings>
      <name>General</name>
      <data><option><name>Device</name><state>{part}</state></option></data>
    </settings>
  </configuration>
{files}
</project>
"""


# --------------------------------------------------- Eclipse CDT (.project/.cproject)
def eclipse_project(project: str) -> str:
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<projectDescription>
  <name>{project}</name>
  <comment>Generated ECU project</comment>
  <projects></projects>
  <buildSpec>
    <buildCommand>
      <name>org.eclipse.cdt.managedbuilder.core.genmakebuilder</name>
      <triggers>clean,full,incremental,</triggers>
      <arguments></arguments>
    </buildCommand>
  </buildSpec>
  <natures>
    <nature>org.eclipse.cdt.core.cnature</nature>
    <nature>org.eclipse.cdt.managedbuilder.core.managedBuildNature</nature>
  </natures>
</projectDescription>
"""


def eclipse_cproject(project: str, part: str, compiler: str) -> str:
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<?fileVersion 4.0.0?>
<cproject storage_type_id="org.eclipse.cdt.core.XmlProjectDescriptionStorage">
  <storageModule moduleId="org.eclipse.cdt.core.settings">
    <cconfiguration id="ecu.config.debug">
      <storageModule moduleId="cdtBuildSystem" version="4.0.0">
        <configuration name="Debug">
          <!-- Target: {part}  Compiler: {compiler or 'gcc'} -->
          <folderInfo name="/">
            <toolChain name="ECU Toolchain"/>
          </folderInfo>
        </configuration>
      </storageModule>
    </cconfiguration>
  </storageModule>
</cproject>
"""


# -------------------------------------------------------------- MPLAB X (nbproject)
def mplab_configurations(project: str, part: str, sources: list[str]) -> str:
    items = "\n".join(f"      <itemPath>{s}</itemPath>" for s in sources)
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<configurationDescriptor version="65">
  <logicalFolder name="root" displayName="root" projectFiles="true">
    <logicalFolder name="SourceFiles" displayName="Source Files" projectFiles="true">
{items}
    </logicalFolder>
  </logicalFolder>
  <confs>
    <conf name="default" type="2">
      <toolsSet><targetDevice>{part}</targetDevice></toolsSet>
    </conf>
  </confs>
</configurationDescriptor>
"""


def mplab_project(project: str) -> str:
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://www.netbeans.org/ns/project/1">
  <configuration>
    <data xmlns="http://www.netbeans.org/ns/make-project/1">
      <name>{project}</name>
    </data>
  </configuration>
</project>
"""


# ------------------------------------------------------------------- VS Code helper
def vscode_cmake_tools(part: str) -> str:
    return (
        "{\n"
        '  "cmake.configureSettings": {\n'
        f'    "ECU_TARGET": "{part}"\n'
        "  },\n"
        '  "cmake.buildDirectory": "${workspaceFolder}/build"\n'
        "}\n"
    )
