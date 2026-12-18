import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('home track list starts expanded in a native disclosure, with both toggle labels', () => {
  const tracks = html.match(/<details class="home-tracks" open>([\s\S]*?)<\/details>/)?.[1];
  assert.ok(tracks);
  assert.match(tracks, /^\s*<summary>.*収録曲.*閉じる.*開く.*<\/summary>\s*<div class="panel" id="tracks"><\/div>\s*$/);
  assert.equal((html.match(/id="tracks"/g) || []).length, 1);
  assert.match(html, /\.home-tracks\[open\] \.track-toggle-show,\.home-tracks:not\(\[open\]\) \.track-toggle-hide\{display:none\}/);
});
