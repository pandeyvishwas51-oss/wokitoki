import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const CLI = join(resolve(import.meta.dirname, '..'), 'apps/cli/bin/wokitoki.js');
const dir = mkdtempSync(join(tmpdir(), 'wokitoki-gemini-'));
const home = join(dir, 'home');
const bin = join(dir, 'bin');
const marker = join(dir, 'gemini-added');
const log = join(dir, 'gemini-adds');

function cli(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((res) => {
    execFile(process.execPath, [CLI, '--home', home, ...args], {
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        APPDATA: join(home, 'AppData/Roaming'),
        PATH: `${bin}${process.platform === 'win32' ? ';' : ':'}${dirname(process.execPath)}`,
      },
      timeout: 60_000,
    }, (err, stdout, stderr) => {
      res({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

test('setup registers Gemini CLI once', async () => {
  mkdirSync(bin, { recursive: true });
  if (process.platform === 'win32') {
    writeFileSync(join(bin, 'gemini.cmd'), `@echo off\r\nif "%~1"=="--version" exit /b 0\r\nif "%~1"=="mcp" if "%~2"=="list" goto list\r\necho add>>"${log}"\r\ntype nul >"${marker}"\r\nexit /b 0\r\n:list\r\nif exist "${marker}" echo wokitoki\r\nif exist "${marker}" exit /b 0\r\nexit /b 1\r\n`);
  } else {
    const exe = join(bin, 'gemini');
    // Builtins only: PATH holds just this folder and node's.
    writeFileSync(exe, `#!/bin/sh\nif [ "$1" = --version ]; then exit 0; fi\nif [ "$1 $2" = "mcp list" ]; then [ -f '${marker}' ] && echo wokitoki; exit 0; fi\nprintf '%s\\n' "$*" >> '${log}'\n: > '${marker}'\n`);
    (await import('node:fs')).chmodSync(exe, 0o755);
  }

  try {
    const first = await cli('setup', '--name', 'Gemini', '--no-autostart');
    assert.equal(first.code, 0, `${first.stderr}\n${first.stdout}`);
    assert.match(first.stdout, /added to Gemini CLI/);
    const second = await cli('setup', '--no-autostart');
    assert.equal(second.code, 0, `${second.stderr}\n${second.stdout}`);
    assert.equal(existsSync(marker), true);
    assert.equal(readFileSync(log, 'utf8').trim().split(/\r?\n/).length, 1, 'rerunning setup does not add Gemini twice');
    // User scope (the default is the current folder), and `--` so Gemini keeps --home for the server.
    if (process.platform !== 'win32') assert.match(readFileSync(log, 'utf8'), /^mcp add --scope user wokitoki \S+ \S+ -- --home \S+ mcp$/m);
  } finally {
    await cli('daemon', 'stop');
    rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});
