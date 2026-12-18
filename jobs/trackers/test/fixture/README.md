# Fixture

20 made-up sites in the shape of the WhoTracks.me files: `sites.csv`, `sites_trackers.csv`, `trackers.csv`, and `names.sql` in the shape of the tracker database dump. Every company and domain is invented and every address the tests use is from a documentation range.

Rows that must not reach the output: `orphan` (no company), `mystery` (category `unknown`), `brand_new` (not in the database), `quiet.example` (nothing nameable), `bad_site/../x` and `Not A Host/..` (not hostnames), `not-in-top.example` (not in `sites.csv`).
