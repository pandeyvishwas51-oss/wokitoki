// Start agentmeshd automatically at login: launchd on macOS, systemd --user on Linux.
// Restarts only after a crash; `agentmesh daemon stop` (clean exit) is respected until next login.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const LABEL = 'dev.agentmesh.agentmeshd';

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const sh = (s: string) => `"${s.replace(/(["\\$`])/g, '\\$1')}"`;

function servicePath(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
  if (process.platform === 'linux') return join(homedir(), '.config', 'systemd', 'user', 'agentmeshd.service');
  throw new Error('autostart is supported on macOS (launchd) and Linux (systemd --user) only');
}

/** True when a login service exists and runs the daemon for this exact home. */
export function serviceInstalledFor(home: string): boolean {
  try {
    const path = servicePath();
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
  } else {
    execFileSync('systemctl', ['--user', 'start', 'agentmeshd.service'], { stdio: 'ignore' });
  }
}

/** Installs and starts the login service. argv = full command line of `agentmesh daemon run`. */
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
  <key>ThrottleInterval</key><integer>10</integer>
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
  } else {
    writeFileSync(
      path,
      `[Unit]
Description=AgentMesh Bridge (agentmeshd)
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
    execFileSync('systemctl', ['--user', 'enable', '--now', 'agentmeshd.service']);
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
  } else {
    try {
      execFileSync('systemctl', ['--user', 'disable', '--now', 'agentmeshd.service'], { stdio: 'ignore' });
    } catch {
      /* not enabled */
    }
  }
  rmSync(path, { force: true });
}
