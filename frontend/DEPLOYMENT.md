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
