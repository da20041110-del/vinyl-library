# Next development gates

- Catalog: synthetic 400,000-row pack benchmark passed (300/300 round trips). One official 10,000-release sample succeeded; a later 403 means no automatic retries. License and hosting suitability remain open.
- Transport: one small synthetic raw-file range probe, with strict status, content-range, encoding and byte checks. A raw-file result does not establish GitHub Releases or GitHub Pages behavior. No release assets or real catalog published. If range is unsupported, consider independently fetched small shards within documented hosting limits instead of whole-pack downloads.
- Scanner: keep photos local. First improve OCR crop/rotation/contrast, candidate extraction for artist/title/catalog number and exact catalog matching; then evaluate visual matching against licensed reference images. Do not call OCR itself visual recognition. Unknown pressing or ambiguous match must remain labeled.
- Listening: match title, artist and remix, use supported official embeds when allowed; retain external YouTube search fallback. Do not download audio or bypass restrictions. Verify playback availability and mobile behavior separately.
- Production remains unchanged until isolated validation and licensing checks pass.
