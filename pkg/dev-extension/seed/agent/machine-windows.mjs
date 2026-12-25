// What Workbench runs on a Windows machine (machine-ssh.mjs, machine-agent.mjs): PowerShell, since OpenSSH for Windows
// has no /bin/sh to hand a script to. Which shell its sshd starts a command with is the machine's to say (cmd.exe unless
// DefaultShell names another), so a script goes over as `powershell.exe -EncodedCommand`, one word with nothing in it
// for any of them to read. Written for Windows PowerShell 5.1, which every Windows has: no `&&`, `??` or ternary.
//
// cmd.exe takes a line of 8,191 characters and the encoding makes 8 of 3, so a script stays under WINDOWS_SCRIPT_MAX;
// anything longer than a path goes over stdin (WINDOWS_RUN). A folder is as machine-paths.mjs keeps it, `/c/Users/dev`.

// /seed holds it flat beside this file, the repository two directories up.
const { windowsPath } = await import('./machine-paths.mjs').catch(() => import('../../machine-paths.mjs'));

export const WINDOWS_SCRIPT_MAX = 2_950;

// Output as UTF-8, whatever the machine's code page, and no progress, which a redirected PowerShell writes out as XML.
// With no console to set it on, the output is left as it is.
const PLAIN = '$ProgressPreference="SilentlyContinue";try{[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false}catch{}\n';

/** `value` as a PowerShell expression: base64, so nothing in it is read as PowerShell. */
const said = (value) => `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${ Buffer.from(String(value)).toString('base64') }'))`;

const encoded = (script) => Buffer.from(script, 'utf16le').toString('base64');

/** `script` as the command sshd is given. `-OutputFormat Text`: an encoded command's errors are otherwise XML. */
export function windowsCommand(script) {
  return `powershell.exe -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand ${ encoded(script) }`;
}

/**
 * The tools a check looks for, as machine-ssh.mjs's PROBE says them, then what Workbench runs commands with there: Git's
 * bash, when it is installed, and PowerShell 7. `~/.local/bin` is where claude's own installer puts it, and a service
 * started before that has a PATH without it.
 */
export const WINDOWS_PROBE = `${ PLAIN }$ErrorActionPreference='SilentlyContinue'
$env:Path+=";$HOME\\.local\\bin"
function find($n){Get-Command $n -CommandType Application|Select-Object -First 1 -ExpandProperty Source}
function tool($n){$p=find $n;$v='';if($p){$v=& $p --version 2>$null|Select-Object -First 1;if(!$v){$v='found'}};"$n $v"}
'@wb-tools@'
'tmux'
tool claude
tool agy
'os windows'
'name '+(Get-CimInstance Win32_OperatingSystem).Caption
$g=find git
$at=@("$env:ProgramFiles\\Git","\${env:ProgramFiles(x86)}\\Git","$env:LOCALAPPDATA\\Programs\\Git")
if($g){$at=@(Split-Path (Split-Path $g))+$at}
$b=$at|ForEach-Object{"$_\\bin\\bash.exe"}|Where-Object{Test-Path -LiteralPath $_}|Select-Object -First 1
if($b){"bash $b"}
if(find pwsh){'pwsh yes'}
'@wb-end@'
`;

/** A folder there as an absolute path, then with `list` the folders in it, a name a line; `/` is above the drives. */
export function windowsFolder(folder, list = false) {
  return `${ PLAIN }$f=${ said(folder) }
if($f -eq '/'){'@wb-folder@/'
${ list ? '[IO.DriveInfo]::GetDrives()|Where-Object{$_.IsReady}|ForEach-Object{$_.Name.Substring(0,1).ToLower()}' : '' }
exit 0}
if($f -eq '~'){$f=$HOME}elseif($f.StartsWith('~/')){$f=Join-Path $HOME $f.Substring(2)}elseif($f -match '^/([A-Za-z])(/.*)?$'){$f=$matches[1]+':'+$(if($matches[2]){$matches[2]}else{'/'})}
$i=Get-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue
if(!$i -or !$i.PSIsContainer -or $i.FullName -notmatch '^[A-Za-z]:'){exit 1}
$p=$i.FullName
'@wb-folder@/'+$p.Substring(0,1).ToLower()+$p.Substring(2).Replace('\\','/').TrimEnd('/')
${ list ? 'Get-ChildItem -LiteralPath $p -Directory -ErrorAction SilentlyContinue|Select-Object -First 1000|ForEach-Object{$_.Name}' : '' }
exit 0
`;
}

/**
 * Use a key instead: the key's line, once, in the file sshd reads for this user. An administrator's is one file for all
 * of them, in ProgramData, unless sshd_config says otherwise, and sshd refuses it when anyone else may write it; the
 * two groups are named by their SIDs, which every language of Windows has.
 */
export function windowsAppendKey(line) {
  return `${ PLAIN }$ErrorActionPreference='Stop'
$k=${ said(line) }
$f="$HOME\\.ssh\\authorized_keys"
$s="$env:ProgramData\\ssh"
$me=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
$all=$me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and (Select-String -Quiet -Path "$s\\sshd_config" -Pattern '^\\s*AuthorizedKeysFile\\s+__PROGRAMDATA_{2}/ssh/administrators_authorized_keys')
if($all){$f="$s\\administrators_authorized_keys"}
$new=!(Test-Path -LiteralPath $f)
New-Item -ItemType Directory -Force (Split-Path $f)|Out-Null
$t=if($new){''}else{[IO.File]::ReadAllText($f)}
if(($t -split "\`r?\`n") -notcontains $k){[IO.File]::AppendAllText($f,$(if($t -and !$t.EndsWith("\`n")){"\`n"}else{''})+$k+"\`n")}
if($all -and $new){icacls.exe $f /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F'|Out-Null}
exit 0
`;
}

/** A terminal tab: the person's own PowerShell in the folder, version 7 when there is one, its profile read as ever. */
export function windowsTerminal(folder, pwsh = false) {
  return `${ pwsh ? 'pwsh' : 'powershell' }.exe -NoLogo -NoExit -EncodedCommand ${ encoded(`Set-Location -LiteralPath ${ said(windowsPath(folder)) }`) }`;
}

/**
 * One command of Workbench's agent (machine-agent.mjs): `{ exe, args, cwd, text }` as a line of base64 on stdin, run
 * with `text` on its own stdin and its output passed through as it is. Nothing more is ever sent, so the end of stdin
 * is the agent stopping it, or the connection going: what it started goes with it.
 */
export const WINDOWS_RUN = `$ProgressPreference='SilentlyContinue'
$i=[Console]::OpenStandardInput()
$u=[Text.Encoding]::UTF8
$a=$u.GetString([Convert]::FromBase64String((New-Object IO.StreamReader $i).ReadLine()))|ConvertFrom-Json
$w=$i.BeginRead((New-Object byte[] 1),0,1,$null,$null)
$s=New-Object Diagnostics.ProcessStartInfo $a.exe,$a.args
$s.UseShellExecute=$false
$s.RedirectStandardInput=$true
$s.WorkingDirectory=$a.cwd
$c=127
try{$p=[Diagnostics.Process]::Start($s)
$t=$u.GetBytes($a.text)
$p.StandardInput.BaseStream.Write($t,0,$t.Length)
$p.StandardInput.Close()
while(!$p.WaitForExit(50)){if($w.IsCompleted){taskkill.exe /T /F /PID $p.Id|Out-Null;exit 130}}
$c=$p.ExitCode}catch{[Console]::Error.WriteLine($_.Exception.GetBaseException().Message)}
[Console]::Error.Write($a.end+'x'+$c+"\`n")
[Console]::Out.Write($a.end)
exit $c
`;

/**
 * What runs a command where there is no bash: it reads the mark, a line, then the command, all of stdin. Text is written
 * as it comes, a native program's stderr to stderr, and objects as PowerShell shows them, wide enough not to cut a path.
 */
const POWERSHELL = `$ProgressPreference='SilentlyContinue'
$wbU=New-Object Text.UTF8Encoding $false
try{[Console]::OutputEncoding=$wbU}catch{}
$OutputEncoding=$wbU
$wbT=(New-Object IO.StreamReader([Console]::OpenStandardInput(),$wbU)).ReadToEnd()
$wbN=$wbT.IndexOf("\`n")
$wbO=New-Object Collections.ArrayList;$wbE=$false
function wbShow{if($wbO.Count){foreach($l in (($wbO|Out-String -Width 250).TrimEnd() -split "\`r?\`n")){[Console]::Out.WriteLine($l.TrimEnd())};$wbO.Clear()}}
try{$wbB=[scriptblock]::Create($wbT.Substring($wbN+1))}catch{[Console]::Error.WriteLine($_.Exception.GetBaseException().Message);exit 1}
$global:LASTEXITCODE=0
try{. $wbB 2>&1|ForEach-Object{
if($_ -is [Management.Automation.ErrorRecord]){wbShow
if($_.FullyQualifiedErrorId -like 'NativeCommandError*'){[Console]::Error.WriteLine($_.ToString())}else{$wbE=$true;[Console]::Error.WriteLine(($_|Out-String).Trim())}}
elseif($_ -is [string]){wbShow;[Console]::Out.WriteLine($_)}else{[void]$wbO.Add($_)}}
wbShow}catch{wbShow;[Console]::Error.WriteLine(($_|Out-String).Trim());exit 1}
if($LASTEXITCODE){exit $LASTEXITCODE}
if($wbE){exit 1}
[Console]::Error.Write($wbT.Substring(0,$wbN)+'d'+$PWD.ProviderPath+"\`n")
`;

/**
 * WINDOWS_RUN's line for `command` in `folder`: Git Bash's when the check found it (`bash`), given `script`, which says
 * where it ended itself; else PowerShell's. `end` is the mark that ends each stream.
 */
export function windowsRun({ command, script, folder, end, bash = '' }) {
  const asked = bash
    ? { exe: bash, args: '-s', text: script }
    : { exe: 'powershell.exe', args: `-NoProfile -NonInteractive -OutputFormat Text -EncodedCommand ${ encoded(POWERSHELL) }`, text: `${ end }\n${ command }` };

  return `${ Buffer.from(JSON.stringify({ ...asked, end, cwd: windowsPath(folder) })).toString('base64') }\n`;
}
