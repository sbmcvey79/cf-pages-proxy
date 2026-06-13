# cf-pages-proxy

A passphrase-gated web proxy built as a Cloudflare Pages Function. Proxies HTTP/HTTPS pages with full link rewriting so navigation stays within the proxy. Works alongside any existing static site — no separate Worker or infrastructure needed.

## What it does

- Passphrase login page (cookie-based, 30-day session)
- Rewrites all `href`, `src`, `action`, `srcset` attributes to stay in the proxy
- Rewrites CSS `url()` references
- Injects a persistent toolbar at the bottom of every proxied page
- Passes binary assets (images, fonts, JS) through untouched
- `robots.txt` blocks all crawlers from indexing `/proxy`
- `_headers` prevents Cloudflare from caching the proxy route

Works best on simple/content sites. JavaScript-heavy SPAs and sites with anti-proxy detection will be janky.

## File structure

```
functions/
  proxy.js      ← the Pages Function (handles /proxy)
_headers        ← disables CF cache on /proxy
robots.txt      ← disallows /proxy from crawlers
```

Drop these files into any existing Cloudflare Pages project. No build step required.

## Deploy to Cloudflare Pages

### 1. Add files to your Pages project

Copy `functions/`, `_headers`, and `robots.txt` into your Pages project root.

### 2. Set the passphrase secret

```bash
wrangler pages secret put PROXY_PASS --project-name=YOUR_PROJECT_NAME
```

Type your passphrase when prompted. It is stored encrypted in Cloudflare — never in code or git.

If `PROXY_PASS` is not set, the passphrase defaults to `changeme`. **Always set this before deploying.**

### 3. Deploy

```bash
wrangler pages deploy ./your-project-folder --project-name=YOUR_PROJECT_NAME --branch=production
```

> **Note:** Always deploy to `--branch=production` if your custom domain is mapped to the production branch (Cloudflare Pages default). Deploying to `master` or another branch will only update the branch preview URL, not the live site.

### 4. Verify

- `yoursite.com/proxy` — should show the passphrase login page
- Wrong passphrase → 401 with error message
- Correct passphrase → redirects to the proxy UI, sets 30-day cookie

## First-time Cloudflare Pages setup

If deploying to a brand new Pages project:

```bash
# Create the project (Direct Upload mode)
wrangler pages project create YOUR_PROJECT_NAME

# Deploy
wrangler pages deploy ./your-project-folder --project-name=YOUR_PROJECT_NAME --branch=production

# Set the secret
wrangler pages secret put PROXY_PASS --project-name=YOUR_PROJECT_NAME
```

Then add your custom domain in the Cloudflare Pages dashboard under the project settings.

## Customisation

| Thing to change | Where |
|---|---|
| Proxy path (`/proxy`) | `PROXY_PREFIX` constant at top of `functions/proxy.js` |
| Cookie name | `COOKIE_NAME` constant |
| Session length | `COOKIE_TTL` (seconds) |
| UI colours / branding | `loginPage()` and `UI` template strings in `functions/proxy.js` |

## Known limitations

- Cloudflare Pages free tier: 100,000 requests/day, 10ms CPU per request — fine for personal use
- No SOCKS/TCP proxy — HTTP/HTTPS only
- JavaScript-driven navigation (pushState, fetch-based routing) won't be rewritten
- Sites that check `Referer`, `Origin`, or do anti-proxy fingerprinting may block requests
- `_headers` file is Cloudflare Pages-specific syntax — won't work on Netlify/Vercel as-is
