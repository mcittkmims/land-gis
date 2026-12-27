// Self-contained so an unavailable upstream cannot take down its own fallback.
const page = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Service unavailable · Land GIS</title>
<style>
:root{color-scheme:light dark;font:16px system-ui;color:#10243a;background:linear-gradient(#bfdfef,#faf8f3)}
body{margin:0;min-height:100dvh;display:grid;place-items:center;text-align:center}
main{padding:24px}h1{letter-spacing:-.035em;line-height:1.1}p{line-height:1.5}
a{display:inline-block;padding:12px 22px;border-radius:32px;background:#fdbb30;color:#10243a;text-decoration:none;font-weight:650;margin:12px}
@media(prefers-color-scheme:dark){:root{color:#eef5ff;background:linear-gradient(#142d50,#080f1f)}}
</style></head><body><main>
<svg width="220" viewBox="0 0 220 116" aria-hidden="true">
<circle cx="151" cy="43" r="23" fill="#fdbb30"/>
<path fill="#629688" d="M0 82Q48 44 96 66Q170 33 220 82L110 112Z"/>
<path fill="#376552" d="M0 82Q58 56 180 94L110 112Z"/>
<path stroke="#64483b" stroke-width="5" d="M88 91V47m44 44V47"/>
<path fill="#fff3cd" d="M75 50h70v18H75Z"/>
<path fill="#e96335" d="M75 50h13L75 68zm26 0h13l-13 18H88zm26 0h13l-13 18h-13z"/>
</svg>
<h1>Land GIS is temporarily unavailable</h1>
<p>We couldn’t load this page. Please try again in a few minutes.</p>
<a href="">Try again</a></main></body></html>`;

export function unavailable(request) {
  const document = request.method === 'GET' && !new URL(request.url).pathname.startsWith('/api/')
    && (request.headers.get('Sec-Fetch-Dest') === 'document' || request.headers.get('Accept')?.includes('text/html'));
  return new Response(document ? page : '{"code":"UNAVAILABLE"}', {
    status: 503,
    headers: {
      'Content-Type': document ? 'text/html; charset=utf-8' : 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    },
  });
}
