// Start agentmeshd automatically at login: launchd on macOS, systemd --user on Linux.
// Restarts only after a crash; `agentmesh daemon stop` (clean exit) is respected until next login.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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

export function serviceInstalled(): boolean {
  try {
    return existsSync(servicePath());
  } catch {
    return false;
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
