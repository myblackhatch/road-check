# Florida 511 relay (Cloudflare Worker)

Lets Road Check show FDOT's own Florida 511 incident reports (lanes blocked, confirmed by the
traffic center) next to TomTom's. Free Cloudflare account; about 10 minutes, one time.

1. Sign up at **dash.cloudflare.com** (free plan, no card needed for Workers).
2. Left menu: **Compute (Workers)** → **Workers & Pages** → **Create** → **Create Worker**
   (the "Hello World" starter is fine). Name it e.g. `road-check-fl511` → **Deploy**.
3. Click **Edit code**. Delete everything in the editor, paste the contents of
   [`worker.js`](worker.js), then **Deploy**.
4. Copy the worker's address, e.g. `https://road-check-fl511.YOURNAME.workers.dev`.
   Opening it in a browser should show text starting with `{"fetched":`.
5. In Road Check: **⚙ Settings → Florida 511 reports → Relay address**, paste it, **Save & test**.
   Do this on each phone / screen.

Notes
- The relay only answers the app at `https://myblackhatch.github.io` (see `ALLOWED_ORIGINS`).
- It asks FL511 at most once a minute, keeps only I-95 / Turnpike / JTB events from Palm Beach
  to Duval, and stores nothing about who asks. If FL511 is down it serves the last good copy, marked stale.
- FL511 content is for personal use. This relay is for this app only.
