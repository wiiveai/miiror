# miiror

miiror.com shows you what a website learns about you before you type anything: where you are, what machine you're on, an ID that survives clearing your cookies, and a replay of your own visit. Then it points you to [wiive](https://wiive.it), which asks before it shares.

This repo is the whole site. The page says nothing leaves your browser, and you can check that claim here.

## What runs where

- `web` runs in your browser. It builds the fingerprint, records the replay, reads a Meta export you drop on it and draws the share card. None of that is uploaded.
- `edge` is the server. It sees what any server sees from one request (address, handshake, headers) and sends it back to you as one JSON response, described in `contract/readout.schema.json`. Request logs are deleted after a fixed number of hours, and the footer prints that number.
- `jobs` refreshes the public datasets the edge reads: a location database and the tracker snapshot, built from WhoTracks.me (CC BY 4.0). See `jobs/trackers`.

`prototype/index.html` is the design the site is built from. Open it in a browser to see it. It reads about 12 signals from your browser and marks everything that needs the server as "sample".

## Status

Being built. `AGENTS.md` lists the 9 rules every change has to keep.

## License

MIT. The typefaces on miiror.com are licensed separately and aren't in this repo.
