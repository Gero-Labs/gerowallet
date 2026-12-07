// Windows benchmark only. Use with a throwaway fixture and call cleanup in finally.
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstat, open, readFile, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const host = 'io.gerowallet.ownership';
const registration = String.raw`
$ErrorActionPreference = 'Stop'
$registry = [Microsoft.Win32.Registry]::CurrentUser
$parents = @('Software\Chromium\NativeMessagingHosts', 'Software\Google\Chrome\NativeMessagingHosts')
$manifest = $env:GERO_TEST_MANIFEST
if ($env:GERO_TEST_ACTION -eq 'secure') {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetOwner($sid)
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
    Set-Acl -LiteralPath $env:GERO_TEST_KEY -AclObject $acl
    $actual = Get-Acl -LiteralPath $env:GERO_TEST_KEY
    $rules = $actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (-not $actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid) {
        throw 'Cannot make the test pairing key private.'
    }
    return
}
foreach ($parent in $parents) {
    $relative = "$parent\io.gerowallet.ownership"
    $existing = $registry.OpenSubKey($relative)
    if ($existing) {
        try {
            if ($env:GERO_TEST_ACTION -eq 'register') { throw "Native host already registered at $relative" }
            $ours = $existing.GetValue('') -ceq $manifest -and $existing.ValueCount -eq 1 -and $existing.SubKeyCount -eq 0
        } finally { $existing.Dispose() }
        if ($ours) { $registry.DeleteSubKey($relative, $false) }
    }
}
if ($env:GERO_TEST_ACTION -eq 'register') {
    foreach ($parent in $parents) {
        $registry.CreateSubKey($parent).Dispose()
        # Without -Force, New-Item rejects a host that appeared after the preflight.
        New-Item -Path "HKCU:\$parent\io.gerowallet.ownership" -Value $manifest -ErrorAction Stop | Out-Null
    }
}
`;

export async function registerTestHost(extensionId, dir) {
  if (process.platform !== 'win32') throw new Error('The native benchmark requires Windows.');
  if (!/^[a-p]{32}$/.test(extensionId) || extensionId.length !== 32) throw new Error('Invalid extension ID.');
  const root = await realpath(dir);
  const exe = join(root, 'gero-ownership.exe');
  if (!(await lstat(exe)).isFile()) throw new Error('Missing native ownership prover.');
  const manifest = join(root, `test-host-${randomUUID()}.json`);
  const keyPath = join(root, 'pairing.key');
  const key = randomBytes(32);
  const created = new Map();
  const powershell = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const invoke = action => run(powershell, [
    '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(registration, 'utf16le').toString('base64'),
  ], {
    windowsHide: true,
    env: { ...process.env, PSModulePath: join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/Modules'),
      GERO_TEST_ACTION: action, GERO_TEST_MANIFEST: manifest, GERO_TEST_KEY: keyPath },
  });
  const create = async (path, data) => {
    const file = await open(path, 'wx');
    created.set(path, Buffer.alloc(0));
    try {
      if (path === keyPath) await invoke('secure');
      await file.writeFile(data);
      created.set(path, data);
    } finally { await file.close(); }
  };
  let attempted = false;
  const cleanup = async () => {
    if (attempted) {
      await invoke('cleanup');
      attempted = false;
    }
    for (const [path, contents] of created) {
      if (!(await lstat(path)).isFile() || !(await readFile(path)).equals(contents)) {
        throw new Error(`Refusing to remove a changed test file: ${path}`);
      }
      await unlink(path);
      created.delete(path);
    }
    key.fill(0);
  };
  try {
    await create(join(root, 'extension.id'), Buffer.from(extensionId, 'ascii'));
    await create(keyPath, key);
    await create(manifest, Buffer.from(JSON.stringify({
      name: host, path: exe, description: 'GeroWallet ownership benchmark', type: 'stdio',
      allowed_origins: [`chrome-extension://${extensionId}/`],
    })));
    attempted = true;
    await invoke('register');
    return { code: key.toString('hex'), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
