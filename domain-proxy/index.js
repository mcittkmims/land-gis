// This Worker stays in the account owning the public hostname.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP');
    if (url.origin !== 'https://land.chillguys.studio' || !ip || !env.DOMAIN_TOKEN) {
      return new Response('Forbidden', { status: 403 });
    }
    url.hostname = 'land-gis.mcittkmims.workers.dev';
    const upstream = new Request(url, request);
    upstream.headers.delete('Host');
    upstream.headers.set('X-Land-Domain-Token', env.DOMAIN_TOKEN);
    upstream.headers.set('X-Land-Client-IP', ip);
    // Never send the domain credential to a redirect target.
    const response = await fetch(upstream, { redirect: 'manual', cache: 'no-store' });
    const location = response.headers.get('Location');
    if (!location) return response;
    const target = new URL(location, url);
    if (target.origin !== url.origin) return response;
    target.hostname = 'land.chillguys.studio';
    const result = new Response(response.body, response);
    result.headers.set('Location', target.href);
    return result;
  },
};
