# Frontend deployments

On pushes to main affecting `frontend/**`, the [GitHub workflow](../.github/workflows/frontend.yml)
requests a Cloudflare Workers Build using the main-branch deploy hook stored in
`CLOUDFLARE_LAND_GIS_HOOK`. The action confirms Cloudflare accepted the request.
Check the personal land-gis Worker's build history for the final deployment result.

Cloudflare builds the latest main branch from the frontend directory using
`npm run build:cf` and `npx wrangler deploy`. Native Git events are excluded
with `*` to avoid duplicate builds. Branch previews are disabled.

Verify https://land.chillguys.studio/listings after deployment. Direct access
through workers.dev must return 403. The [domain Worker](../domain-proxy/README.md)
is deployed separately.

If the build token expires, replace it under Worker Settings → Builds.
If the deploy hook changes, update the repository secret in GitHub Actions.
