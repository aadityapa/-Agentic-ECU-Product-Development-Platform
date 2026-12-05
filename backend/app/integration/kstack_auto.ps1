# Drives the KSTACK Configurator window through Windows UI Automation:
#   - opens the project (.kpa), or uses the K-Stack window that is already open
#   - steps through "Project Settings" if K-Stack shows it
#   - Input Files  -> "Sync / Update"
#   - Generate Code -> "Select all" -> "Generate", then reads "N generated, M failed"
# It presses buttons by their names. The mouse is only used as a last resort,
# for one click on "Select all", when ticking the module boxes did not work.
# The result is written as JSON to -ResultFile. When a control cannot be
# found, the window's control tree is written to -TreeLog.
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Kpa,
  [string]$ProjectName = "",
  [string]$Actions = "sync,generate",
  [int]$TimeoutSec = 300,
  [string]$TreeLog = "",
  [string]$ResultFile = "",
  [string]$InputMenu = "Input Files",
  [string]$GenerateMenu = "Generate Code",
  [int]$Modules = 0
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class KsMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, System.Text.StringBuilder text, int max);
  public static string StaticText(IntPtr dialog) {
    var sb = new System.Text.StringBuilder();
    IntPtr child = IntPtr.Zero;
    for (int i = 0; i < 20; i++) {
      child = FindWindowEx(dialog, child, "Static", null);
      if (child == IntPtr.Zero) break;
      var t = new System.Text.StringBuilder(2048);
      GetWindowText(child, t, 2048);
      if (t.Length > 0) { if (sb.Length > 0) sb.Append(" "); sb.Append(t.ToString()); }
    }
    return sb.ToString();
  }
}
"@

$AE = [System.Windows.Automation.AutomationElement]
$Scope = [System.Windows.Automation.TreeScope]
$TrueCond = [System.Windows.Automation.Condition]::TrueCondition
$DialogTitles = '^(Project Settings|Input Files|Generate Code)'

$steps = New-Object System.Collections.ArrayList
$result = @{ ok = $false; steps = $steps; generated = $null; failed = $null; failedModules = @(); status = ""; error = ""; started = $false }
$script:pids = @()
$script:main = $null

function Add-Step([string]$name, [bool]$ok, [string]$detail) {
  [void]$steps.Add(@{ name = $name; ok = $ok; detail = $detail })
}

function Get-Name($el) { try { return [string]$el.Current.Name } catch { return "" } }
function Get-Type($el) {
  try { return ($el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '') } catch { return "" }
}
function Get-Enabled($el) { try { return [bool]$el.Current.IsEnabled } catch { return $false } }

function Get-Children($el) {
  $out = @()
  try { foreach ($c in $el.FindAll($Scope::Children, $TrueCond)) { $out += $c } } catch { }
  return , $out
}
function Get-Descendants($el) {
  $out = @()
  try { foreach ($c in $el.FindAll($Scope::Descendants, $TrueCond)) { $out += $c } } catch { }
  return , $out
}

# Top-level windows that belong to K-Stack (main window, dialogs, menu popups).
function Get-AppWindows {
  $out = @()
  foreach ($w in (Get-Children ($AE::RootElement))) {
    try { if ($script:pids -contains $w.Current.ProcessId) { $out += $w } } catch { }
  }
  return , $out
}

# First element whose name matches, of one of the given control types.
function Find-In($root, [string]$pattern, [string[]]$types) {
  if ($null -eq $root) { return $null }
  foreach ($e in (Get-Descendants $root)) {
    if ((Get-Name $e) -match $pattern) {
      if ((-not $types) -or ($types -contains (Get-Type $e))) { return $e }
    }
  }
  return $null
}
function Find-Anywhere([string]$pattern, [string[]]$types) {
  foreach ($w in (Get-AppWindows)) {
    $hit = Find-In $w $pattern $types
    if ($hit) { return $hit }
  }
  return $null
}

# A window or dialog of K-Stack by its title (top-level or inside the main window).
function Find-Window([string]$pattern, [int]$seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  do {
    foreach ($w in (Get-AppWindows)) {
      if ((Get-Name $w) -match $pattern) { return $w }
      $inner = Find-In $w $pattern @('Window', 'Pane')
      if ($inner) { return $inner }
    }
    Start-Sleep -Milliseconds 400
  } while ((Get-Date) -lt $end)
  return $null
}

# Press a control. The press runs on its own thread so a button that opens a
# modal dialog cannot block this script.
function Invoke-Element($el) {
  $pattern = $null
  $kind = ""
  if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { $kind = "invoke" }
  elseif ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) { $kind = "expand" }
  elseif ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) { $kind = "select" }
  else { return $false }
  $ps = [powershell]::Create()
  [void]$ps.AddScript({
      param($p, $k)
      if ($k -eq "invoke") { $p.Invoke() } elseif ($k -eq "expand") { $p.Expand() } else { $p.Select() }
    }).AddArgument($pattern).AddArgument($kind)
  $handle = $ps.BeginInvoke()
  [void]$handle.AsyncWaitHandle.WaitOne(3000)
  return $true
}

function Set-Checked($el) {
  $pattern = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { return $false }
  for ($i = 0; $i -lt 3; $i++) {
    if ($pattern.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On) { return $true }
    $pattern.Toggle()
    Start-Sleep -Milliseconds 250
  }
  return ($pattern.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On)
}

function Write-Tree([string]$why) {
  if (-not $TreeLog) { return }
  $lines = New-Object System.Collections.ArrayList
  [void]$lines.Add("K-Stack control tree, written " + (Get-Date).ToString("s"))
  [void]$lines.Add("Reason: " + $why)
  function Walk($el, [int]$depth) {
    if ($lines.Count -gt 1200 -or $depth -gt 8) { return }
    $id = ""
    try { $id = [string]$el.Current.AutomationId } catch { }
    [void]$lines.Add(("  " * $depth) + "[" + (Get-Type $el) + "] '" + (Get-Name $el) + "' id=" + $id + " enabled=" + (Get-Enabled $el))
    foreach ($c in (Get-Children $el)) { Walk $c ($depth + 1) }
  }
  foreach ($w in (Get-AppWindows)) { Walk $w 0 }
  try { [System.IO.File]::WriteAllLines($TreeLog, [string[]]$lines) } catch { }
}

# K-Stack opens its licence window instead of the asked one when this computer
# has no licence. Say so plainly: nothing else in the run can work until then.
function Assert-Licensed([string]$what) {
  $lic = Find-Window 'licen[cs]e' 0
  if (-not $lic) { return }
  $state = Find-Anywhere '^(Unlicensed|Expired|Revoked)' @('Text')
  $note = Find-Anywhere 'not licen[cs]ed on this computer' @()
  if ((-not $state) -and (-not $note)) { return }
  $machine = ""
  $detail = Find-Anywhere 'Machine ID:\s*\S+' @('Text')
  if ($detail -and ((Get-Name $detail) -match 'Machine ID:\s*(\S+)')) { $machine = " Machine ID: " + $Matches[1] + "." }
  throw ("K-Stack is not licensed for the Windows account '" + $env:USERNAME + "' on this computer, so it opened its licence window instead of '$what'." + $machine +
         " K-Stack keeps its licence per Windows account. If your own account is licensed, this app is running under another account: close it there and run start.bat in yours. Otherwise press Licence in K-Stack and request a licence or enter your key.")
}

# Open a dialog from the menu bar or tool bar, unless it is open already.
function Open-Dialog([string]$menuPattern, [string]$titlePattern, [string]$what) {
  $dlg = Find-Window $titlePattern 1
  if ($dlg) { return $dlg }
  $clickable = @('MenuItem', 'Button', 'Hyperlink', 'ListItem', 'TabItem', 'SplitButton', 'TreeItem')
  $el = $null
  $id = "Main_" + ($what -replace '\s', '') + "Button"      # Main_InputFilesButton, Main_GenerateCodeButton
  try {
    $cond = New-Object System.Windows.Automation.PropertyCondition($AE::AutomationIdProperty, $id)
    $el = $script:main.FindFirst($Scope::Descendants, $cond)
  } catch { }
  if (-not $el) { $el = Find-Anywhere $menuPattern $clickable }
  if (-not $el) {
    # look inside each top-level menu
    foreach ($m in (Get-Descendants $script:main)) {
      if ((Get-Type $m) -ne 'MenuItem') { continue }
      $p = $null
      if (-not $m.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) { continue }
      try { $p.Expand() } catch { continue }
      Start-Sleep -Milliseconds 400
      $el = Find-Anywhere $menuPattern $clickable
      if ($el) { break }
      try { $p.Collapse() } catch { }
    }
  }
  if (-not $el) { throw "Could not find '$what' in K-Stack's menus or tool bar." }
  if (-not (Invoke-Element $el)) { throw "Found '$what' but could not press it." }
  $dlg = $null
  for ($i = 0; $i -lt 10 -and -not $dlg; $i++) {
    $dlg = Find-Window $titlePattern 2
    if (-not $dlg) { Assert-Licensed $what }
  }
  if (-not $dlg) { throw "Pressed '$what' but its window did not open." }
  return $dlg
}

function Close-Dialog($dlg, [string]$titlePattern) {
  $close = Find-In $dlg '^Close$' @('Button')
  if ($close) { [void](Invoke-Element $close) }
  else {
    $wp = $null
    if ($dlg.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$wp)) { try { $wp.Close() } catch { } }
  }
  Start-Sleep -Milliseconds 500
}

function Step-ProjectSettings {
  $dlg = Find-Window '^Project Settings' 3
  if (-not $dlg) { return }
  for ($i = 0; $i -lt 10; $i++) {
    $dlg = Find-Window '^Project Settings' 1
    if (-not $dlg) { break }
    $finish = Find-In $dlg '^(Finish|Create|Save|Done|Apply)' @('Button')
    if ($finish -and (Get-Enabled $finish)) {
      [void](Invoke-Element $finish)
      Start-Sleep -Milliseconds 800
      continue
    }
    $next = Find-In $dlg '^Next' @('Button')
    if ($next -and (Get-Enabled $next)) { [void](Invoke-Element $next); Start-Sleep -Milliseconds 600; continue }
    break
  }
  if (Find-Window '^Project Settings' 1) { throw "Project Settings is still open. Finish it in K-Stack, then try again." }
  Add-Step "Project settings" $true "Stepped through Project Settings with the values from the project."
}

# K-Stack reports problems in a standard Windows message box (class #32770).
# Returns @{ title; text; element } or $null.
function Get-MessageBox {
  foreach ($w in (Get-AppWindows)) {
    $cands = @($w)
    foreach ($d in (Get-Descendants $w)) { if ((Get-Type $d) -eq 'Window') { $cands += $d } }
    foreach ($c in $cands) {
      $cls = ""
      try { $cls = [string]$c.Current.ClassName } catch { }
      if ($cls -ne '#32770') { continue }
      $texts = @()
      foreach ($t in (Get-Descendants $c)) {
        if ((Get-Type $t) -eq 'Text') { $n = (Get-Name $t).Trim(); if ($n) { $texts += $n } }
      }
      $text = (($texts -join ' ') -replace '\s+', ' ').Trim()
      if (-not $text) {
        # read the message straight from the Windows dialog
        try { $text = ([KsMouse]::StaticText([IntPtr]$c.Current.NativeWindowHandle) -replace '\s+', ' ').Trim() } catch { }
      }
      return @{ title = (Get-Name $c); text = $text; element = $c }
    }
  }
  return $null
}

# Read a message box, press its OK button and return "title: text".
function Close-MessageBox($box) {
  $ok = Find-In $box.element '^(OK|Close|Yes)$' @('Button')
  if ($ok) { [void](Invoke-Element $ok) }
  else {
    $wp = $null
    if ($box.element.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$wp)) { try { $wp.Close() } catch { } }
  }
  Start-Sleep -Milliseconds 500
  if ($box.title) { return ($box.title + ": " + $box.text) }
  return $box.text
}

# "N changed" from the footer of the Input Files window, or -1.
function Get-ChangedCount($dlg) {
  $btn = Find-In $dlg '^Sync\s*/\s*Update' @('Button')
  if ($btn -and ((Get-Name $btn) -match '\((\d+)\)')) { return [int]$Matches[1] }
  $t = Find-In $dlg '(\d+)\s+changed' @()
  if ($t -and ((Get-Name $t) -match '(\d+)\s+changed')) { return [int]$Matches[1] }
  if ($btn) { return 0 }
  return -1
}

# K-Stack's status bar says "Input files updated" once a sync has been applied.
function Test-SyncDone {
  for ($i = 0; $i -lt 6; $i++) {
    if ($script:main -and (Find-In $script:main 'Input files updated' @('Text'))) { return $true }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

function Step-Sync {
  $title = '^Input Files'
  $old = Get-MessageBox
  if ($old) { [void](Close-MessageBox $old) }        # left over from an earlier run
  $dlg = Open-Dialog $InputMenu $title "Input Files"
  Start-Sleep -Milliseconds 600                      # let K-Stack compare the files
  $btn = Find-In $dlg '^Sync\s*/\s*Update' @('Button')
  if (-not $btn) { throw "The Input Files window has no 'Sync / Update' button." }
  $count = Get-ChangedCount $dlg
  if ((-not (Get-Enabled $btn)) -or ($count -le 0)) {
    Add-Step "Input files" $true "Nothing to update: every database is up to date."
    $dlg = Find-Window $title 1
    if ($dlg) { Close-Dialog $dlg $title }
    return
  }
  [void](Invoke-Element $btn)
  # Wait until K-Stack has really finished. The window must not be closed while
  # the sync runs: K-Stack closes it itself at the end, and closing it early
  # makes K-Stack fail ("DialogResult can be set only after Window is created").
  $end = (Get-Date).AddSeconds([Math]::Max(60, [Math]::Min($TimeoutSec, 300)))
  $settled = 0
  $boxNote = ""
  $closedItself = $false
  $left = $count
  do {
    Start-Sleep -Milliseconds 700
    $box = Get-MessageBox
    if ($box) {
      $note = Close-MessageBox $box
      if (-not (Test-SyncDone)) { throw "K-Stack could not sync the input files. $note" }
      $boxNote = " K-Stack showed: $note"
      $closedItself = $true
      break
    }
    $dlg = Find-Window $title 1
    if (-not $dlg) { $closedItself = $true; break }
    $btn = Find-In $dlg '^Sync\s*/\s*Update' @('Button')
    $left = Get-ChangedCount $dlg
    $busy = ($btn -and (-not (Get-Enabled $btn)) -and ($left -ne 0))
    if ((-not $busy) -and ($left -lt $count)) { $settled++ } else { $settled = 0 }
  } while (($settled -lt 4) -and ((Get-Date) -lt $end))
  # a message box can follow the window closing
  Start-Sleep -Milliseconds 800
  $box = Get-MessageBox
  if ($box) {
    $note = Close-MessageBox $box
    if (-not (Test-SyncDone)) { throw "K-Stack could not sync the input files. $note" }
    $boxNote = " K-Stack showed: $note"
    $closedItself = $true
  }
  if ((-not $closedItself) -and ($settled -lt 4)) {
    throw "Sync / Update did not finish within the time allowed. The Input Files window was left open."
  }
  if ((-not $closedItself) -and ($left -gt 0)) {
    throw "Sync / Update left $left database(s) not up to date. Check the Input Files window in K-Stack."
  }
  Add-Step "Input files" $true ("Sync / Update applied $count changed database(s)." + $boxNote)
  $dlg = Find-Window $title 1
  if ($dlg) { Close-Dialog $dlg $title }
}

function Test-Checked($el) {
  $pattern = $null
  if (-not $el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) { return $false }
  return ($pattern.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On)
}

# Tick the box of every module row. The list scrolls, and rows that are out of
# view may not exist yet, so it is walked from top to bottom.
function Select-AllRows($dlg) {
  $ticked = 0
  $scrollers = @()
  foreach ($e in (Get-Descendants $dlg)) {
    $sp = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$sp)) {
      try { if ($sp.Current.VerticallyScrollable) { $scrollers += $sp } } catch { }
    }
  }
  foreach ($sp in $scrollers) {
    try { $sp.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, 0) } catch { }
  }
  Start-Sleep -Milliseconds 250
  for ($pass = 0; $pass -lt 80; $pass++) {
    foreach ($c in (Get-Descendants $dlg)) {
      if ((Get-Type $c) -ne 'CheckBox') { continue }
      if ((Get-Name $c) -match '^Select all') { continue }
      if (-not (Test-Checked $c)) { if (Set-Checked $c) { $ticked++ } }
    }
    $moved = $false
    foreach ($sp in $scrollers) {
      try {
        if ($sp.Current.VerticalScrollPercent -lt 99.5) {
          $sp.ScrollVertical([System.Windows.Automation.ScrollAmount]::LargeIncrement)
          $moved = $true
        }
      } catch { }
    }
    if (-not $moved) { break }
    Start-Sleep -Milliseconds 250
  }
  return $ticked
}

# One real mouse click on a control (last resort).
function Invoke-MouseClick($el, $window) {
  try { [void][KsMouse]::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle) } catch { }
  Start-Sleep -Milliseconds 250
  $r = $el.Current.BoundingRectangle
  $x = [int]($r.X + [Math]::Min(12, $r.Width / 2))
  $y = [int]($r.Y + $r.Height / 2)
  [void][KsMouse]::SetCursorPos($x, $y)
  [KsMouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero)
  [KsMouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 400
}

# Press Generate and wait for "N generated, M failed". Returns that text.
function Invoke-Generate([string]$title, [string]$statusPattern) {
  $dlg = Find-Window $title 2
  $gen = Find-In $dlg 'Generate$' @('Button')
  if (-not $gen) { throw "The Generate Code window has no 'Generate' button." }
  $old = ""
  $t = Find-In $dlg $statusPattern @()
  if ($t) { $old = Get-Name $t }
  [void](Invoke-Element $gen)
  $start = Get-Date
  $end = $start.AddSeconds($TimeoutSec)
  $sawBusy = $false
  $last = ""
  $stable = 0
  $text = ""
  do {
    Start-Sleep -Milliseconds 800
    $box = Get-MessageBox
    if ($box) { $msg = Close-MessageBox $box; throw "K-Stack reported a problem while generating. $msg" }
    $dlg = Find-Window $title 1
    if (-not $dlg) { break }
    $gen = Find-In $dlg 'Generate$' @('Button')
    $enabled = ($gen -and (Get-Enabled $gen))
    if (-not $enabled) { $sawBusy = $true; $stable = 0; continue }
    $t = Find-In $dlg $statusPattern @()
    $text = ""
    if ($t) { $text = Get-Name $t }
    if ($text -and ($text -eq $last)) { $stable++ } else { $stable = 0 }
    $last = $text
    $waited = ((Get-Date) - $start).TotalSeconds
    if ($text -and ($stable -ge 2) -and ($sawBusy -or ($text -ne $old) -or ($waited -ge 8))) { break }
  } while ((Get-Date) -lt $end)
  if ($text -notmatch $statusPattern) { throw "Pressed Generate but K-Stack showed no result within $TimeoutSec s." }
  return $text
}

# Module rows of the Generate Code list whose status says they failed:
# "<module>: <status text>" for each.
function Get-FailedRows([string]$title) {
  $out = @()
  $dlg = Find-Window $title 1
  if (-not $dlg) { return , $out }
  $rowTypes = @('DataItem', 'ListItem', 'TreeItem', 'Custom', 'Group')
  # the list scrolls and rows out of view may not exist: walk it top to bottom
  $scrollers = @()
  foreach ($e in (Get-Descendants $dlg)) {
    $sp = $null
    if ($e.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$sp)) {
      try { if ($sp.Current.VerticallyScrollable) { $scrollers += $sp } } catch { }
    }
  }
  foreach ($sp in $scrollers) {
    try { $sp.SetScrollPercent([System.Windows.Automation.ScrollPattern]::NoScroll, 0) } catch { }
  }
  Start-Sleep -Milliseconds 250
  for ($pass = 0; $pass -lt 80; $pass++) {
    foreach ($row in (Get-Descendants $dlg)) {
      if ($rowTypes -notcontains (Get-Type $row)) { continue }
      $texts = @()
      foreach ($t in (Get-Descendants $row)) {
        if ((Get-Type $t) -eq 'Text') { $n = (Get-Name $t).Trim(); if ($n) { $texts += $n } }
      }
      if ($texts.Count -lt 2) { continue }
      $bad = @($texts | Where-Object { $_ -match '(?i)(fail|error|\u2717)' -and $_ -notmatch '\d+\s+generated' })
      if ($bad.Count -gt 0) {
        $line = $texts[0] + ": " + $bad[0]
        if ($out -notcontains $line) { $out += $line }
      }
    }
    $moved = $false
    foreach ($sp in $scrollers) {
      try {
        if ($sp.Current.VerticalScrollPercent -lt 99.5) {
          $sp.ScrollVertical([System.Windows.Automation.ScrollAmount]::LargeIncrement)
          $moved = $true
        }
      } catch { }
    }
    if (-not $moved) { break }
    Start-Sleep -Milliseconds 250
  }
  return , $out
}

function Step-Generate {
  $title = '^Generate Code'
  $statusPattern = '(\d+)\s+generated,\s*(\d+)\s+failed'
  $old = Get-MessageBox
  if ($old) { [void](Close-MessageBox $old) }
  $dlg = Open-Dialog $GenerateMenu $title "Generate Code"
  $all = Find-In $dlg '^Select all' @('CheckBox')
  if ($all) { [void](Set-Checked $all) }
  $ticked = Select-AllRows $dlg
  $how = "ticked every module"
  $text = Invoke-Generate $title $statusPattern
  [void]($text -match $statusPattern)
  $done = [int]$Matches[1] + [int]$Matches[2]
  if (($Modules -gt 0) -and ($done -lt $Modules)) {
    # the boxes did not take: click "Select all" with the mouse and generate again
    $dlg = Find-Window $title 2
    $all = Find-In $dlg '^Select all' @('CheckBox')
    if ($all) {
      Invoke-MouseClick $all $dlg
      if (-not (Test-Checked $all)) { Invoke-MouseClick $all $dlg }
      $how = "clicked Select all"
      $text = Invoke-Generate $title $statusPattern
      [void]($text -match $statusPattern)
    }
  }
  $result.generated = [int]$Matches[1]
  $result.failed = [int]$Matches[2]
  if ($result.failed -gt 0) {
    $rows = Get-FailedRows $title
    $result.failedModules = @($rows | ForEach-Object { [string]$_ })
  }
  $result.status = ($text -replace '^\s*Select all\s*', '').Trim()
  $total = $result.generated + $result.failed
  $complete = (($Modules -le 0) -or ($total -ge $Modules))
  $detail = $result.status
  if ($Modules -gt 0) { $detail = "$total of $Modules modules ($how). " + $detail }
  if (-not $complete) { $detail = "Only " + $detail }
  if ($result.failedModules -and $result.failedModules.Count -gt 0) {
    $detail = $detail + " Failed: " + ($result.failedModules -join "; ")
  }
  Add-Step "Generate code" (($result.failed -eq 0) -and $complete) $detail
  $dlg = Find-Window $title 1
  if ($dlg) { Close-Dialog $dlg $title }
}

# File > Quit, so that the Config files K-Stack wrote can be completed before it reads them again.
function Step-Quit {
  $done = $false
  try {
    $cond = New-Object System.Windows.Automation.PropertyCondition($AE::AutomationIdProperty, "Main_FileMenuItem")
    $file = $script:main.FindFirst($Scope::Descendants, $cond)
    $p = $null
    if ($file -and $file.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$p)) {
      try { $p.Expand() } catch { }
      Start-Sleep -Milliseconds 500
      $quit = Find-Anywhere '^(Quit|Exit)$' @('MenuItem')
      if ($quit) { $done = Invoke-Element $quit }
    }
  } catch { }
  if (-not $done) {
    $wp = $null
    if ($script:main.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$wp)) { try { $wp.Close() } catch { } }
  }
  $name = [System.IO.Path]::GetFileNameWithoutExtension($Exe)
  $end = (Get-Date).AddSeconds(25)
  do {
    Start-Sleep -Milliseconds 600
    $box = Get-MessageBox
    if ($box) { [void](Close-MessageBox $box) }
    $left = @(Get-Process -Name $name -ErrorAction SilentlyContinue)
  } while (($left.Count -gt 0) -and ((Get-Date) -lt $end))
  if ($left.Count -gt 0) { throw "K-Stack did not close. Close it, then generate again." }
  Add-Step "Close K-Stack" $true "Closed K-Stack so that the synced configuration could be completed."
  $script:main = $null
}

try {
  $base = [System.IO.Path]::GetFileNameWithoutExtension($Exe)
  $running = @(Get-Process -Name $base -ErrorAction SilentlyContinue)
  if ($running.Count -eq 0) {
    Start-Process -FilePath $Exe -ArgumentList ('"{0}"' -f $Kpa) | Out-Null
    $result.started = $true
  }
  $end = (Get-Date).AddSeconds(90)
  do {
    Start-Sleep -Milliseconds 700
    $script:pids = @(Get-Process -Name $base -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    foreach ($w in (Get-AppWindows)) {
      $n = Get-Name $w
      if ($n -and ($n -notmatch $DialogTitles)) { $script:main = $w; break }
    }
    if ((-not $script:main) -and (Find-Window '^Project Settings' 1)) { break }
  } while ((-not $script:main) -and ((Get-Date) -lt $end))
  if ((-not $script:main) -and (-not (Find-Window '^Project Settings' 1))) { throw "K-Stack did not open a window." }

  if ((-not $result.started) -and $script:main -and $ProjectName) {
    $title = Get-Name $script:main
    # K-Stack 2 keeps the project name in a header line ("VCU_Project  ·  Variant …"), not in the window title
    $pat = [regex]::Escape($ProjectName)
    $inHeader = Find-In $script:main ('^' + $pat + '\s') @('Text')
    $empty = Find-In $script:main '^Untitled\s' @('Text')
    if (($title -notmatch $pat) -and (-not $inHeader) -and $empty) {
      throw "K-Stack is open without a project. Close K-Stack, then try again: the app opens it with the project."
    }
    if (($title -notmatch $pat) -and (-not $inHeader)) {
      throw "K-Stack is already open with another project ('$title'). Close K-Stack, then try again."
    }
  }
  Add-Step "Open K-Stack" $true $(if ($result.started) { "Started K-Stack with the project." } else { "Used the K-Stack window that was already open." })

  Step-ProjectSettings
  if (-not $script:main) {
    foreach ($w in (Get-AppWindows)) {
      $n = Get-Name $w
      if ($n -and ($n -notmatch $DialogTitles)) { $script:main = $w; break }
    }
  }
  if (-not $script:main) { throw "K-Stack's main window was not found." }

  $todo = $Actions.ToLower().Split(",") | ForEach-Object { $_.Trim() }
  if ($todo -contains "sync") { Step-Sync }
  if ($todo -contains "quit") { Step-Quit }
  if ($todo -contains "generate") { Step-Generate }
  $bad = @($steps | Where-Object { -not $_.ok })
  $result.ok = ($bad.Count -eq 0)
}
catch {
  $result.ok = $false
  $result.error = [string]$_.Exception.Message
  Add-Step "Stopped" $false $result.error
  try { Write-Tree $result.error } catch { }
}

$json = $result | ConvertTo-Json -Depth 6 -Compress
if ($ResultFile) { [System.IO.File]::WriteAllText($ResultFile, $json) }
Write-Output $json
