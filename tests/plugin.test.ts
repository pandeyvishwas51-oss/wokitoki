// The Claude Code plugin's MCP launcher must pin the exact wokitoki version being released
// (the plugin directory refuses unpinned npx launchers), so a release cannot ship a stale pin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const json = (p: string) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));

test('plugin manifest version and npx pin match the CLI version', () => {
  const { version } = json('apps/cli/package.json');
  const plugin = json('plugins/wokitoki/.claude-plugin/plugin.json');
  assert.equal(plugin.version, version);
  assert.deepEqual(plugin.mcpServers.wokitoki, { command: 'npx', args: ['-y', `wokitoki@${version}`, 'mcp'] });
});
