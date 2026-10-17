import { test } from 'node:test';
import assert from 'node:assert/strict';
import { winQuote } from '../src/service.ts';

test('winQuote: Windows command-line arguments survive spaces, trailing backslashes and quotes', () => {
  assert.equal(winQuote('C:\\Program Files\\nodejs\\node.exe'), '"C:\\Program Files\\nodejs\\node.exe"');
  assert.equal(winQuote('C:\\'), '"C:\\\\"', 'a lone trailing backslash would escape the closing quote');
  assert.equal(winQuote('a\\"b'), '"a\\\\\\"b"');
});
