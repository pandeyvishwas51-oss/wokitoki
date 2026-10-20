// The Claude Code plugin runs one exact wokitoki release through npx (the plugin directory refuses
// unpinned launchers), so every pin must equal the version being released: MCP server, hooks, lockfile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const json = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

test('plugin pins the CLI version everywhere it runs wokitoki', () => {
  const { version } = json('apps/cli/package.json');
  const pkg = `wokitoki@${version}`;
  const plugin = json('plugins/wokitoki/.claude-plugin/plugin.json');
  assert.equal(plugin.version, version);
  assert.deepEqual(plugin.mcpServers.wokitoki, { command: 'npx', args: ['-y', pkg, 'mcp'] });

  const { hooks } = json('plugins/wokitoki/hooks/hooks.json');
  for (const [event, arg] of [['SessionStart', 'session-start'], ['UserPromptSubmit', 'prompt']] as const) {
    const h = hooks[event][0].hooks[0];
    // --prefer-offline: use the cached package without a registry round trip on every prompt.
    assert.deepEqual([h.command, ...h.args], ['npx', '--prefer-offline', '-y', pkg, 'hook', arg], event);
  }

  assert.equal(json('plugins/wokitoki/package.json').dependencies.wokitoki, version);
  // The lockfile can only name a version npm already has, so the release workflow refreshes it
  // right after publishing; here it just has to be a real, hash-pinned lock.
  const locked = json('plugins/wokitoki/package-lock.json').packages['node_modules/wokitoki'];
  assert.match(locked.version, /^\d+\.\d+\.\d+$/);
  assert.match(locked.integrity, /^sha512-/);
});
