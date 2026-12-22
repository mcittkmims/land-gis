# Frontend deployments

Cloudflare Workers Builds watches `frontend/*` on `main` in `mcittkmims/land-gis`.
It runs `npm run build:cf` followed by `npx wrangler deploy` from this directory.
Branch previews are disabled. Check the GitHub commit checks and the personal
`land-gis` Worker’s build history for the deployed revision.

Verify the public site at https://land.chillguys.studio/listings after deployment.
The direct workers.dev address must return 403. Keep the domain forwarding
Worker separate. See [domain forwarding](../domain-proxy/README.md) for details.

If a build stops during initialization because the deploy token was rotated,
select a new API token under the Worker's Settings → Builds and save.
Verify the next push appears in build history with the expected commit SHA.
A manually started build alone does not confirm that the GitHub trigger works.
