// Start wokitoki daemon automatically at login: launchd on macOS, systemd --user on Linux, and on Windows
// a hidden launcher in the user's Startup folder (no admin rights needed).
// Restarts only after a crash; `wokitoki daemon stop` (clean exit) is respected until next login.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const LABEL = 'dev.wokitoki.daemon';

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const sh = (s: string) => `"${s.replace(/(["\\$`])/g, '\\$1')}"`;
/** One argument of a Windows command line, quoted the way CommandLineToArgvW / the C runtime parse it. */
export const winQuote = (s: string) => `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
const vbs = (s: string) => `"${s.replace(/"/g, '""')}"`;
export const windowsLauncher = (line: string) =>
  [
    "\ufeff' WokiToki daemon: started at login by `wokitoki daemon install`; restarted 5 s after a crash",
    'Set shell = CreateObject("WScript.Shell")',
    'Do',
    `  If shell.Run(${vbs(line)}, 0, True) = 0 Then Exit Do`,
    '  WScript.Sleep 5000',
    'Loop',
    '',
  ].join('\r\n');
export const appData = () => process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');

function servicePath(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
  if (process.platform === 'linux') return join(homedir(), '.config', 'systemd', 'user', 'wokitoki.service');
  if (process.platform === 'win32') return join(appData(), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'wokitoki.vbs');
  throw new Error('autostart is supported on macOS (launchd), Linux (systemd --user) and Windows (Startup folder) only');
}

/** True when a login service exists and runs the daemon for this exact home. */
export function serviceInstalledFor(home: string): boolean {
  try {
    const path = servicePath();
    if (process.platform === 'win32') return existsSync(path) && readFileSync(path, 'utf16le').includes(winQuote(home).replace(/"/g, '""'));
    return existsSync(path) && readFileSync(path, 'utf8').includes(process.platform === 'darwin' ? `<string>${xml(home)}</string>` : sh(home));
  } catch {
    return false;
  }
}

/** Ask the service manager to (re)start the daemon, so there is only ever one supervisor. */
export function startService(): void {
  if (process.platform === 'darwin') {
    const domain = `gui/${process.getuid!()}`;
    try {
      execFileSync('launchctl', ['kickstart', `${domain}/${LABEL}`], { stdio: 'ignore' });
    } catch {
      execFileSync('launchctl', ['bootstrap', domain, servicePath()], { stdio: 'ignore' }); // not loaded yet
    }
  } else if (process.platform === 'win32') {
    // //B: never show a dialog. Detached: the launcher keeps running to restart the daemon after a crash.
    // cwd: the daemon inherits it, and Windows cannot delete a directory a process runs in.
    spawn('wscript.exe', ['//B', '//Nologo', servicePath()], { stdio: 'ignore', cwd: homedir(), detached: true, windowsHide: true }).unref();
  } else {
    execFileSync('systemctl', ['--user', 'start', 'wokitoki.service'], { stdio: 'ignore' });
  }
}

/** Installs and starts the login service. argv = full command line of `wokitoki daemon run`. */
export function installService(argv: string[], logPath: string): string {
  const path = servicePath();
  mkdirSync(dirname(path), { recursive: true });
  if (process.platform === 'darwin') {
    writeFileSync(
      path,
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argv.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>3</integer>
  <key>StandardOutPath</key><string>${xml(logPath)}</string>
  <key>StandardErrorPath</key><string>${xml(logPath)}</string>
</dict>
</plist>
`,
    );
    const domain = `gui/${process.getuid!()}`;
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${LABEL}`], { stdio: 'ignore' });
    } catch {
      /* not loaded yet */
    }
    execFileSync('launchctl', ['bootstrap', domain, path]);
  } else if (process.platform === 'win32') {
    // Window style 0 = hidden; cmd only appends the daemon's output to the log. UTF-16 with BOM, so WSH reads non-ASCII paths.
    // Like launchd's KeepAlive SuccessfulExit=false: restart after a crash, stop after a clean exit (`daemon stop`).
    writeFileSync(path, windowsLauncher(`cmd.exe /d /s /c "${argv.map(winQuote).join(' ')} >> ${winQuote(logPath)} 2>&1"`), 'utf16le');
    startService(); // the caller checks the daemon came up, and removes the launcher if it did not
  } else {
    writeFileSync(
      path,
      `[Unit]
Description=WokiToki daemon
After=network-online.target

[Service]
ExecStart=${argv.map(sh).join(' ')}
Restart=on-failure
RestartSec=10
StandardOutput=append:${logPath}
StandardError=append:${logPath}

[Install]
WantedBy=default.target
`,
    );
    execFileSync('systemctl', ['--user', 'daemon-reload']);
    execFileSync('systemctl', ['--user', 'enable', '--now', 'wokitoki.service']);
  }
  return path;
}

export function uninstallService(): void {
  const path = servicePath();
  if (process.platform === 'darwin') {
    try {
      execFileSync('launchctl', ['bootout', `gui/${process.getuid!()}/${LABEL}`], { stdio: 'ignore' });
    } catch {
      /* not loaded */
    }
  } else if (process.platform === 'linux') {
    try {
      execFileSync('systemctl', ['--user', 'disable', '--now', 'wokitoki.service'], { stdio: 'ignore' });
    } catch {
      /* not enabled */
    }
  }
  rmSync(path, { force: true });
}
