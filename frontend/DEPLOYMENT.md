# Frontend deployments

Cloudflare Workers Builds compiles the frontend from `main` in
`mcittkmims/land-gis`. The production root is `frontend`, the build command
is `npm run build:cf`, and the deploy command is `npx wrangler deploy`.
Branch previews are disabled.

## Trigger and verification

Use only one push trigger at a time. For native Cloudflare builds, include
`frontend/*`, leave the exclude list empty and keep the GitHub Actions
deployment workflow disabled. Verify the commit SHA and final deployment
result in the personal land-gis Worker's build history.

Check https://land.chillguys.studio/listings after deployment. Direct access
through workers.dev must return 403. The [domain Worker](../domain-proxy/README.md)
is deployed separately.

## Recovery

If the build token expires, replace it under Worker Settings → Builds.
If GitHub events stop reaching Cloudflare, exclude `*` in Cloudflare's watch
paths and re-enable the [fallback workflow](../.github/workflows/frontend.yml).
It uses the main-branch deploy hook in `CLOUDFLARE_LAND_GIS_HOOK`. A successful
workflow run only confirms Cloudflare accepted the request.
