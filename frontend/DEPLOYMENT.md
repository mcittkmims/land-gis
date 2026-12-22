# Frontend deployments

Cloudflare Workers Builds watches `frontend/*` on `main` in `mcittkmims/land-gis`.
It runs `npm run build:cf` followed by `npx wrangler deploy` from this directory.
Branch previews are disabled. Check the GitHub commit checks and the personal
`land-gis` Worker’s build history for the deployed revision.

Verify the public site at https://land.chillguys.studio/listings after deployment.
The direct workers.dev address must return 403. Keep the domain forwarding
Worker separate. See [domain forwarding](../domain-proxy/README.md) for details.
