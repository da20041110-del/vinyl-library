# Discogs availability plan

## Immediate diagnostics
Observe actual status, X-Discogs-Ratelimit, X-Discogs-Ratelimit-Used, X-Discogs-Ratelimit-Remaining, and effective retry time during existing user-requested API calls. Do not probe during cooldown. Repeated 429s extend the cooldown. Never log tokens, request URLs, queries, IP addresses or response bodies. Missing numeric headers are null, not zero. This evidence may help distinguish exhausted quotas from a different upstream restriction; it cannot establish a shared-IP cause by itself.

## Official support
If 429 persists, provide Discogs support with observed times, numeric headers and the fact that traffic is from a Cloudflare Worker. Ask for supported connectivity options. Do not create extra API keys, rotate egress addresses, use public proxies or scrape the site to evade restrictions. https://support.discogs.com/hc/en-us/articles/360009334593-API-Terms-of-Use

## Separate bulk-data feasibility study (not deployed)
Discogs publishes a monthly Data Dump under its own license. https://data.discogs.com/
Check the exact current dump license before import. Use only permitted metadata, not images or marketplace/user data. Stream XML and extract vinyl-only releases, titles, track credits, format descriptions, catalog numbers and source IDs. Keep official and unofficial releases, white labels and promos. For mixed-media sets only include tracks confirmed on vinyl; unknown medium/credit remains unverified. Index normalized title and artist, preserve exact source release IDs, track snapshot date and attribution. Do not count album hints as confirmed records.
Test the parser with representative small fixtures first. Measure index size and query accuracy before any deployment. D1 Free has 500 MB per database and 5 GB per account; the compressed full releases dump alone is about 11 GB. Consider a bounded subset only if it fits free quotas with room for indexes/updates. No paid resources or full download authorized. The complete catalog may not fit free hosting. Existing MusicBrainz and permitted live Discogs API remain active; label snapshot and live results separately.
