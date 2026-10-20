import { test } from 'node:test';
import assert from 'node:assert/strict';
import { windowsLauncher, winQuote } from '../src/service.ts';

test('winQuote: Windows command-line arguments survive spaces, trailing backslashes and quotes', () => {
  assert.equal(winQuote('C:\\Program Files\\nodejs\\node.exe'), '"C:\\Program Files\\nodejs\\node.exe"');
  assert.equal(winQuote('C:\\'), '"C:\\\\"', 'a lone trailing backslash would escape the closing quote');
  assert.equal(winQuote('a\\"b'), '"a\\\\\\"b"');
});

test('windowsLauncher: restarts the daemon after a crash, stops after a clean exit, keeps quotes intact', () => {
  const vbs = windowsLauncher('cmd.exe /d /s /c "C:\\node.exe" "a b"');
  assert.match(vbs, /^\ufeff'/, 'UTF-16 BOM marker first, then a comment');
  assert.match(vbs, /\r\nDo\r\n {2}If shell\.Run\(".*", 0, True\) = 0 Then Exit Do\r\n {2}WScript\.Sleep 5000\r\nLoop\r\n$/);
  assert.ok(vbs.includes('"cmd.exe /d /s /c ""C:\\node.exe"" ""a b"""'), 'VBScript doubles embedded quotes');
});
