import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { requireThat } from "./common.js";

// Windows PowerShell 5.1 uses .NET Framework's ACL-aware CreateDirectory.
// Paths are UTF-8 data on stdin. No host path is interpolated into the script.
const checkWindows = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$paths = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$who = [Security.Principal.WindowsIdentity]::GetCurrent().User
$trusted = @($who.Value, 'S-1-5-18', 'S-1-5-32-544')
function Assert-PrivateAcl($security) {
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($security.GetSecurityDescriptorBinaryForm(), 0)
  if ($raw.Owner.Value -notin $trusted -or $null -eq $raw.DiscretionaryAcl) { throw 'owner or DACL' }
  $self = $false
  foreach ($rule in $raw.DiscretionaryAcl) {
    if ($rule.AceType -eq 'AccessDenied') { continue }
    if ($rule.AceType -ne 'AccessAllowed' -or $rule.SecurityIdentifier.Value -notin $trusted) { throw 'shared ACL' }
    $inheritOnly = [int]$rule.AceFlags -band [int][Security.AccessControl.AceFlags]::InheritOnly
    if ($rule.SecurityIdentifier.Value -eq $who.Value -and !$inheritOnly) { $self = $true }
  }
  if (!$self) { throw 'no current-user rule' }
}
if (![IO.Directory]::Exists($paths.home)) {
  $security = [Security.AccessControl.DirectorySecurity]::new()
  $security.SetAccessRuleProtection($true, $false)
  $security.SetOwner($who)
  $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    $who, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
  [void][IO.Directory]::CreateDirectory($paths.home, $security)
}
Assert-PrivateAcl ([IO.Directory]::GetAccessControl($paths.home))
foreach ($file in $paths.files) {
  if ($paths.create) {
    $security = [Security.AccessControl.FileSecurity]::new()
    $security.SetAccessRuleProtection($true, $false)
    $security.SetOwner($who)
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who, 'FullControl', 'Allow'))
    [IO.FileStream]::new($file, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::Write,
      [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $security).Dispose()
  }
  Assert-PrivateAcl ([IO.File]::GetAccessControl($file))
}
[Console]::Write('private')
`;

function prepareWindows(home: string, files: string[], create: boolean) {
  const shell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const result = execFileSync(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", checkWindows], {
    input: JSON.stringify({ home, files, create }), encoding: "utf8", windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"], timeout: 15000,
  });
  if (result !== "private") throw new Error("Unverified ACL");
}

function preparePosix(home: string, files: string[], create: boolean) {
  const uid = process.geteuid?.();
  function check(name: string, required: number) {
    const stat = fs.lstatSync(name);
    if (uid === undefined || uid !== stat.uid || (stat.mode & 0o077) || (stat.mode & required) !== required) {
      throw new Error("Non-private storage");
    }
  }
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  check(home, 0o700);
  for (const file of files) {
    if (create) fs.closeSync(fs.openSync(file, "wx", 0o600));
    check(file, 0o600);
  }
}

// Callers choose fixed filenames and check for links before and after creation.
export function preparePrivateFiles(home: string, files: string[], create: boolean) {
  if (process.platform === "win32") prepareWindows(home, files, create);
  else preparePosix(home, files, create);
}

export function requireDiskReserve(home: string) {
  if (home === ":memory:") return;
  const { bavail, bsize } = fs.statfsSync(home);
  requireThat(bavail * bsize >= 32 * 1024 * 1024, "QUOTA");
}

export function prepareStorage(directory: string) {
  if (directory === ":memory:") return { file: directory, ledger: directory };
  const home = path.resolve(directory);
  requireThat(process.platform !== "win32" || !home.startsWith("\\\\"), "UNAVAILABLE");
  const file = path.join(home, "habitat.sqlite");
  const ledger = path.join(home, "retirements.sqlite");
  const files = [file, ledger];
  const inspect = (name: string) => fs.lstatSync(name, { throwIfNoEntry: false });
  const dir = inspect(home);
  requireThat(!dir || dir.isDirectory(), "UNAVAILABLE");
  const create = !inspect(file);
  requireThat(create === !inspect(ledger), "UNAVAILABLE");
  for (const name of [file, ledger]) {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const stat = inspect(name + suffix);
      if (!stat) continue;
      requireThat(!create && stat.isFile() && stat.nlink === 1, "UNAVAILABLE");
      if (suffix) files.push(name + suffix);
    }
  }
  if (create) {
    // Refuse before creating either file. The new directory may not exist yet.
    let parent = home;
    while (!inspect(parent) && path.dirname(parent) !== parent) parent = path.dirname(parent);
    requireDiskReserve(parent);
  }
  try {
    preparePrivateFiles(home, files, create);
  } catch {
    throw new Error("PRIVATE_STORAGE: 无法确认本机私库权限。请使用当前用户独占的本地目录，检查主库和撤销库权限。");
  }
  requireThat(inspect(home)?.isDirectory(), "UNAVAILABLE");
  for (const name of [file, ledger]) {
    const stat = inspect(name);
    requireThat(stat?.isFile() && stat.nlink === 1, "UNAVAILABLE");
  }
  return { file, ledger };
}
