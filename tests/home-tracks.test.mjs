import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('home track list starts expanded in a native disclosure, including the album notes', () => {
  const tracks = html.match(/<details class="home-tracks" open>([\s\S]*?)\n <\/details>\n<div class="actions">/)?.[1];
  assert.ok(tracks);
  assert.match(tracks, /^\s*<summary>.*収録曲.*閉じる.*開く.*<\/summary>\s*<div class="panel" id="tracks"><\/div>\s*<div class="panel editorial">[^\n]*注目の収録曲・聴きどころ[^\n]*<\/details>[^\n]*<\/div>\s*$/);
  assert.equal((html.match(/id="tracks"/g) || []).length, 1);
  assert.match(html, /\.home-tracks\[open\] \.track-toggle-show,\.home-tracks:not\(\[open\]\) \.track-toggle-hide\{display:none\}/);
});
