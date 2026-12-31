// One Worker, two addresses:
//  * notice-prevention.avrumy.workers.dev: the whole site (staff), at the root.
//  * access.schapiracpa.com: the firm's forwarder Worker (IT's Cloudflare) passes visits here, marked with a CF-Worker header.
//    Clients only: /review/c/<link> (review, confirm, sign). Anything else goes to schapiracpa.com.
// Built files are under /review/ (Vite base) on both addresses.
const go = (to) => new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store' } })
const FIRM = 'https://schapiracpa.com/'

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const p = url.pathname
    const asset = (path) => { const a = new URL(request.url); a.pathname = path; return env.ASSETS.fetch(new Request(a, request)) }
    const isFile = p.startsWith('/review/assets/') || p === '/review/favicon.svg'

    if (request.headers.has('cf-worker')) {
      if (isFile) return asset(p.slice('/review'.length))
      if (/^\/review\/c\/[^/]+\/?$/.test(p)) return asset('/')
      return go(FIRM)
    }

    if (isFile) return asset(p.slice('/review'.length))
    // links that had /review on this address: same page at the root
    if (p === '/review' || p.startsWith('/review/')) return go((p.slice('/review'.length) || '/') + url.search)
    return asset(p)
  },
}
