# Land GIS domain forwarding

The organization owns land.chillguys.studio. Its only application component is
the land-gis-domain Worker in this directory. It sets the visitor IP from
Cloudflare and authenticates to the personal land-gis Worker over HTTPS.
The organization controls this public entry point and can see traffic.

Deploy the app from frontend with `npm ci` and `npm run deploy:cf`.
For Workers Builds use main, root frontend, build `npm run build:cf` and
deploy `npx wrangler deploy`. Include frontend changes only.
Keep run_worker_first enabled for every path, including static assets.
Direct workers.dev requests should receive HTTP 403.

Only deploy the domain Worker when its forwarding logic changes. From frontend
run `npx wrangler deploy --config ../domain-proxy/wrangler.jsonc` with access
to the organization. Keep workers.dev and preview URLs disabled on this Worker.

Configure DOMAIN_TOKEN as a matching high-entropy Worker secret in both accounts.
Coordinate rotation because a mismatch blocks all traffic. The app alone holds
SESSION_SIGNING_KEY, TURNSTILE_SECRET, PROXY_TOKEN and CACHE_PURGE_TOKEN.
The Turnstile widget permits only land.chillguys.studio. The VPC binding
targets landgis-backend on port 8080 over the personal Cloudflare Tunnel.
Never put these secrets in build variables, frontend code or the repository.

After deploying, open /listings on the public domain, check that a session
starts and data loads, and verify that the direct origin remains blocked.
