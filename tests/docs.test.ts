// Docs must only name commands the CLI really has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const CLI = join(ROOT, 'apps/cli/bin/wokitoki.js');

test('every wokitoki command in docs/TROUBLESHOOTING.md exists', () => {
  const doc = readFileSync(join(ROOT, 'docs/TROUBLESHOOTING.md'), 'utf8');
  const cmds = new Set([...doc.matchAll(/\bwokitoki((?: [a-z][a-z-]*){1,2})/g)].map((m) => m[1]!.trim()));
  assert.ok(cmds.size >= 8, `found only: ${[...cmds].join(', ')}`);
  for (const cmd of cmds) {
    const words = cmd.split(' ');
    const usage = /^Usage: wokitoki (.*)$/m.exec(execFileSync(process.execPath, [CLI, ...words, '--help'], { encoding: 'utf8' }))?.[1] ?? '';
    // Commander shows the help of the deepest command it matched: it must match the first word,
    // and a command that still has subcommands ("[command]") must have matched the second word too.
    const matched = usage.split(' [')[0]!.split(' ').filter((w) => !w.startsWith('<'));
    assert.equal(matched[0], words[0], `wokitoki ${cmd}: ${usage}`);
    if (usage.includes('[command]')) assert.deepEqual(matched, words, `wokitoki ${cmd}: no such subcommand (${usage})`);
  }
});
