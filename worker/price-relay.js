// Cloudflare Worker: a minimal read-only relay for public market data that browsers can't fetch
// directly (no CORS): Yahoo Finance prices/history/search/fundamentals, AMFI's scheme list and the
// Nifty 500 constituent list. It forwards only the allow-listed paths below, receives only ticker
// symbols or nothing at all, and stores nothing.
//
// Deploy: dash.cloudflare.com → Workers → Create → paste this file → Deploy.
// Then set ALLOWED_ORIGIN below to your app's origin and paste the worker URL in Settings → Live prices.

const ALLOWED_ORIGIN = '*'; // e.g. 'https://wealth.example.com'

// Public market data only. Each route maps a path prefix to an upstream host.
const ROUTES = [
  { re: /^\/v8\/finance\/(chart\/[A-Za-z0-9.=^&\-]+|spark)$/, host: 'https://query1.finance.yahoo.com', strip: '' },
  { re: /^\/v1\/finance\/search$/, host: 'https://query1.finance.yahoo.com', strip: '' },
  // Company fundamentals (EPS, equity, debt, revenue, valuation ratios) for the stock detail view.
  { re: /^\/ws\/fundamentals-timeseries\/v1\/finance\/timeseries\/[A-Za-z0-9.=^&\-]+$/, host: 'https://query1.finance.yahoo.com', strip: '' },
  // AMFI's daily list of all mutual fund schemes and categories (for category peers).
  { re: /^\/amfi\/spages\/NAVAll\.txt$/, host: 'https://portal.amfiindia.com', strip: '/amfi' },
  // Official Nifty 500 constituents (for stock peers).
  { re: /^\/niftyindices\/IndexConstituent\/ind_nifty500list\.csv$/, host: 'https://www.niftyindices.com', strip: '/niftyindices' },
];

export default {
  async fetch(request) {
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Max-Age': '86400',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: cors });

    const url = new URL(request.url);
    const route = ROUTES.find((r) => r.re.test(url.pathname));
    if (!route) return new Response('Not found', { status: 404, headers: cors });

    const isYahoo = route.host.includes('yahoo');
    const upstream = `${route.host}${url.pathname.slice(route.strip.length)}${url.search}`;
    const r = await fetch(upstream, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: '*/*', ...(route.host.includes('niftyindices') ? { Referer: 'https://www.niftyindices.com/' } : {}) },
      // Prices change by the minute; the scheme list and index constituents once a day.
      cf: { cacheTtl: isYahoo ? 60 : 6 * 3600, cacheEverything: true },
    });
    return new Response(r.body, {
      status: r.status,
      headers: {
        ...cors,
        'Content-Type': isYahoo ? 'application/json' : 'text/plain; charset=utf-8',
        'Cache-Control': `public, max-age=${isYahoo ? 60 : 6 * 3600}`,
      },
    });
  },
};
