# Frontend deployments

Cloudflare Workers Builds compiles the frontend from `main` in
`mcittkmims/land-gis`. The production root is `frontend`, the build command
is `npm run build:cf`, and the deploy command is `npx wrangler deploy`.
Branch previews are disabled.

## Trigger and verification

Pushes to `main` that change files under `frontend/` trigger Cloudflare directly.
Keep `frontend/*` in the include list and leave the exclude list empty.
Check the Workers Builds status on the GitHub commit and verify the revision
in the personal land-gis Worker's build history.

Check https://land.chillguys.studio/listings after deployment. Direct access
through workers.dev must return 403. The [domain Worker](../domain-proxy/README.md)
is deployed separately.

## Recovery

If the build token expires, replace it under Worker Settings → Builds.
If a push has no matching build, check the Cloudflare GitHub App's access
to this repository and confirm the production branch and watch paths.

## Local error preview

Run `npm run dev` in `frontend` and open `http://localhost:5173/__dev/errors`
using the port printed by Vite. This development route accepts only loopback
requests. It uses simulated errors and skips session verification and API calls.
Choose the scenario, page, panel or notice, theme and mobile width. Reset
restarts the ten-second sample rate limit. Production builds omit the preview.

Deploy the app Worker with the frontend to enable D1 daily quota classification.
The separate domain Worker serves the standalone fallback when the app Worker
cannot return a document. Its deployment is independent.

The optional app Worker variable `MAINTENANCE=true` returns the maintenance
response for public data requests. Leave it unset for normal operation.
