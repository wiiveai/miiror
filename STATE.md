# WII-6801 replay with rrweb
Plan: @rrweb/record + @rrweb/replay 2.4.0 (MIT, bundled). src/replay/rr.ts records to memory; moments.ts labels; player.ts replays at 4x in #mini; e2e test for typed string.
Done: rr.ts, moments.ts, player.ts, s06, unit tests.
Next: e2e (typed string, touch, wipe), build, README, PR with hold label.
Decisions: replay frame is the rrweb sandboxed iframe, no CSP change unless e2e shows one needed (e2e runs on vite dev, no CSP; check edge csp by reading).
