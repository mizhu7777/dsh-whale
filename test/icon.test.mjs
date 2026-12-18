import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const client = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8');

test('the sidebar Whale glyph inherits currentColor instead of painting a gradient', () => {
  const start = client.indexOf('function WhaleNavIcon');
  assert.ok(start > 0);
  const nav = client.slice(start);
  assert.match(nav, /fill: 'currentColor'/);
  assert.match(nav, /size = 18/);
  assert.match(nav, /mask: 'url\(#whale-nav-eye\)'/);
  assert.doesNotMatch(nav, /MARK_SRC|MARK_SVG|69B9FF|whaleBodyGrad/);
  assert.match(client, /name: 'sidebar\.panellist'[\s\S]{0,200}WhaleNavIcon/);
});
