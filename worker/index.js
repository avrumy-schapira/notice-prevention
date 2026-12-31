// Serves the site under /review.
// access.schapiracpa.com is the firm's forwarder Worker (IT's Cloudflare): it passes every visit here and
// Cloudflare marks those with a CF-Worker header. Redirects are relative so the browser stays on access.
const go = (to, status = 302) => new Response(null, { status, headers: { Location: to, 'Cache-Control': 'no-store' } })

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const p = url.pathname
    const viaAccess = request.headers.has('cf-worker')

    if (p === '/review') return go('/review/' + url.search)
    if (p.startsWith('/review/')) {
      if (p === '/review/__via') return Response.json({ via: request.headers.get('cf-worker') })
      const a = new URL(request.url)
      a.pathname = p.slice('/review'.length)
      return env.ASSETS.fetch(new Request(a, request))
    }
    // access.schapiracpa.com itself goes to the firm's website; the old address goes to the site
    if (p === '/') return viaAccess ? go('https://schapiracpa.com/') : go('/review/' + url.search)
    // old links (emails already sent, bookmarks): same page under /review
    return go('/review' + p + url.search)
  },
}
