const PROXY_PREFIX = '/proxy';
const COOKIE_NAME  = '__px_auth';
const COOKIE_TTL   = 60 * 60 * 24 * 30; // 30 days

// ── Auth helpers ───────────────────────────────────────────────────────────────

function getPassphrase(env) {
  return env.PROXY_PASS || 'changeme';
}

function isAuthed(request, env) {
  const cookies = request.headers.get('cookie') || '';
  const match = cookies.match(new RegExp(`${COOKIE_NAME}=([^;]+)`));
  return match && match[1] === getPassphrase(env);
}

function loginPage(error = false) {
  return new Response(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Proxy</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet"/>
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    body{font-family:'Inter',sans-serif;background:#06060e;color:#e8eaf0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:2rem}
    .card{background:#0d0d1a;border:1px solid rgba(255,255,255,0.07);border-radius:16px;padding:2.5rem 2rem;width:100%;max-width:360px;position:relative;overflow:hidden}
    .card::before{content:'';position:absolute;top:0;left:0;right:0;height:2px;background:linear-gradient(90deg,#00c8ff,#7b5cfa)}
    h1{font-size:1.3rem;font-weight:700;margin-bottom:0.4rem}
    p{font-size:0.85rem;color:#7a7d99;margin-bottom:1.5rem}
    input{width:100%;background:#06060e;border:1px solid rgba(255,255,255,0.07);border-radius:8px;padding:0.75rem 1rem;color:#e8eaf0;font-family:inherit;font-size:0.95rem;outline:none;margin-bottom:0.75rem;transition:border-color .2s}
    input:focus{border-color:rgba(0,200,255,.4)}
    button{width:100%;background:linear-gradient(135deg,#00c8ff,#7b5cfa);border:none;border-radius:8px;padding:0.75rem;color:#fff;font-family:inherit;font-size:0.95rem;font-weight:600;cursor:pointer}
    .err{color:#f87171;font-size:0.82rem;margin-bottom:0.75rem}
  </style>
</head>
<body>
  <div class="card">
    <h1>⬡ Proxy</h1>
    <p>Enter passphrase to continue.</p>
    ${error ? '<p class="err">Incorrect passphrase.</p>' : ''}
    <form method="POST" action="${PROXY_PREFIX}">
      <input type="password" name="pass" placeholder="Passphrase" autofocus required />
      <button type="submit">Enter</button>
    </form>
  </div>
</body>
</html>`, {
    status: error ? 401 : 200,
    headers: { 'Content-Type': 'text/html;charset=UTF-8' },
  });
}

// ── URL rewriting ──────────────────────────────────────────────────────────────

function rewriteUrl(url, base) {
  if (!url) return url;
  const s = url.trim();
  if (
    s.startsWith('#') ||
    s.startsWith('javascript:') ||
    s.startsWith('data:') ||
    s.startsWith('mailto:') ||
    s.startsWith('tel:')
  ) return s;
  try {
    const absolute = new URL(s, base).href;
    return `${PROXY_PREFIX}?url=${encodeURIComponent(absolute)}`;
  } catch {
    return s;
  }
}

function monkeyPatch(baseUrl) {
  // Injected into every proxied page as the first <head> script.
  // Overrides fetch() and XHR so JS-initiated requests also go through the proxy.
  return `<script>(function(){
  var P=${JSON.stringify(PROXY_PREFIX)},B=${JSON.stringify(baseUrl)};
  function px(u){
    if(!u)return u;
    var s=String(u);
    if(s.startsWith(P)||s.startsWith('data:')||s.startsWith('blob:')||
       s.startsWith('javascript:')||s.startsWith('#'))return s;
    try{
      var a=new URL(s,B).href;
      if(a.startsWith(location.origin+P))return s;
      return P+'?url='+encodeURIComponent(a);
    }catch(e){return s;}
  }
  // Override fetch
  var _f=window.fetch.bind(window);
  window.fetch=function(input,init){
    try{
      if(input&&typeof input==='object'&&input.url){
        input=new Request(px(input.url),input);
      } else {
        input=px(String(input));
      }
    }catch(e){}
    return _f(input,init);
  };
  // Override XMLHttpRequest
  var _o=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(m,u){
    var args=Array.from(arguments);
    try{args[1]=px(String(u));}catch(e){}
    return _o.apply(this,args);
  };
  // Override history pushState/replaceState so SPA navigation stays in proxy
  function wrapHistory(m){
    var _m=history[m];
    history[m]=function(state,title,url){
      if(url){try{url=px(String(url));}catch(e){}}
      return _m.call(this,state,title,url);
    };
  }
  wrapHistory('pushState');
  wrapHistory('replaceState');
}());</script>`;
}

function rewriteHtml(html, baseUrl) {
  // Strip headers that would block our injected scripts or proxy framing
  // (handled at response level — see stripHeaders below)

  // href / src / action attributes
  html = html.replace(/(\s(?:href|src|action))="([^"]*)"/gi, (_, attr, url) =>
    `${attr}="${rewriteUrl(url, baseUrl)}"`
  );

  // srcset
  html = html.replace(/(\ssrcset)="([^"]*)"/gi, (_, attr, srcset) => {
    const rewritten = srcset.split(',').map(part => {
      const trimmed = part.trim();
      const spaceIdx = trimmed.search(/\s/);
      if (spaceIdx === -1) return rewriteUrl(trimmed, baseUrl);
      const url  = trimmed.slice(0, spaceIdx);
      const desc = trimmed.slice(spaceIdx);
      return rewriteUrl(url, baseUrl) + desc;
    }).join(', ');
    return `${attr}="${rewritten}"`;
  });

  // Inject monkey-patch as first thing in <head> (before any site scripts run)
  html = html.replace(/(<head[^>]*>)/i, `$1${monkeyPatch(baseUrl)}`);

  // Inject the proxy toolbar into <body>
  const origin = (() => { try { return new URL(baseUrl).origin; } catch { return baseUrl; } })();
  const toolbar = `
<div id="__px" style="
  position:fixed;bottom:0;left:0;right:0;z-index:2147483647;
  background:#06060e;border-top:1px solid rgba(255,255,255,0.08);
  display:flex;align-items:center;gap:0.6rem;padding:0.5rem 1rem;
  font-family:Inter,system-ui,sans-serif;font-size:13px;
">
  <span style="color:#00c8ff;font-weight:700;white-space:nowrap;flex-shrink:0;">⬡ proxy</span>
  <span style="color:#7a7d99;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:1;max-width:200px;" title="${baseUrl}">${origin}</span>
  <form method="GET" action="${PROXY_PREFIX}" style="display:flex;flex:1;gap:0.4rem;min-width:0;">
    <input name="url" placeholder="Enter a URL…" value="${baseUrl}"
      style="flex:1;min-width:0;background:#0d0d1a;border:1px solid rgba(255,255,255,0.1);
             border-radius:6px;padding:0.35rem 0.75rem;color:#e8eaf0;font-size:13px;font-family:inherit;outline:none;" />
    <button type="submit"
      style="background:linear-gradient(135deg,#00c8ff,#7b5cfa);border:none;border-radius:6px;
             padding:0.35rem 1rem;color:#fff;font-weight:600;font-size:13px;cursor:pointer;white-space:nowrap;">
      Go
    </button>
  </form>
  <a href="${PROXY_PREFIX}" style="color:#7a7d99;text-decoration:none;font-size:11px;white-space:nowrap;">✕ exit</a>
</div>
<div style="height:42px"></div>`;

  html = html.replace(/(<body[^>]*>)/i, `$1${toolbar}`);
  return html;
}

// Strip security headers that would block injected scripts or reveal the proxy
function stripHeaders(res, contentType) {
  const headers = new Headers();
  headers.set('Content-Type', contentType);
  // Deliberately omitting: Content-Security-Policy, X-Frame-Options,
  // X-Content-Type-Options, and any CORS headers that would block the proxy
  for (const [k, v] of res.headers) {
    const lower = k.toLowerCase();
    if (
      lower === 'content-security-policy' ||
      lower === 'content-security-policy-report-only' ||
      lower === 'x-frame-options' ||
      lower === 'cross-origin-opener-policy' ||
      lower === 'cross-origin-embedder-policy' ||
      lower === 'cross-origin-resource-policy'
    ) continue;
    if (lower === 'content-type') continue; // already set
    headers.set(k, v);
  }
  return headers;
}

// ── UI page (no ?url param) ────────────────────────────────────────────────────

const UI = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Proxy — Trontech</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet"/>
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    :root{--bg:#06060e;--bg2:#0d0d1a;--accent:#00c8ff;--accent2:#7b5cfa;--text:#e8eaf0;--muted:#7a7d99;--border:rgba(255,255,255,0.07)}
    body{font-family:'Inter',sans-serif;background:var(--bg);color:var(--text);min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:2rem}
    .card{background:var(--bg2);border:1px solid var(--border);border-radius:16px;padding:2.5rem 2rem;width:100%;max-width:540px;position:relative;overflow:hidden}
    .card::before{content:'';position:absolute;top:0;left:0;right:0;height:2px;background:linear-gradient(90deg,var(--accent),var(--accent2))}
    h1{font-size:1.5rem;font-weight:700;margin-bottom:0.4rem}
    p{font-size:0.88rem;color:var(--muted);margin-bottom:1.8rem;line-height:1.6}
    form{display:flex;flex-direction:column;gap:0.75rem}
    input{background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:0.8rem 1rem;color:var(--text);font-family:inherit;font-size:0.95rem;outline:none;transition:border-color .2s,box-shadow .2s}
    input:focus{border-color:rgba(0,200,255,.4);box-shadow:0 0 0 3px rgba(0,200,255,.07)}
    input::placeholder{color:var(--muted);opacity:.55}
    button{background:linear-gradient(135deg,var(--accent),var(--accent2));border:none;border-radius:8px;padding:0.8rem;color:#fff;font-family:inherit;font-size:0.95rem;font-weight:600;cursor:pointer;transition:opacity .2s,transform .2s;box-shadow:0 0 24px rgba(0,200,255,.2)}
    button:hover{opacity:.88;transform:translateY(-1px)}
    .note{margin-top:1.2rem;font-size:0.78rem;color:var(--muted);text-align:center;line-height:1.6}
    a{color:var(--accent);text-decoration:none}
  </style>
</head>
<body>
  <div class="card">
    <h1>Web Proxy</h1>
    <p>Enter a URL to browse through the proxy. A toolbar at the bottom of each page lets you navigate further.</p>
    <form method="GET" action="${PROXY_PREFIX}">
      <input name="url" type="url" placeholder="https://example.com" autofocus required />
      <button type="submit">Go</button>
    </form>
    <p class="note">Works best on simple pages. JavaScript-heavy sites may behave unexpectedly.<br/><a href="/">← Back to Trontech</a></p>
  </div>
</body>
</html>`;

// ── Main handler ───────────────────────────────────────────────────────────────

export async function onRequest({ request, env }) {
  const reqUrl = new URL(request.url);

  // Handle login POST
  if (request.method === 'POST' && !reqUrl.searchParams.get('url')) {
    const body = await request.formData();
    const pass = body.get('pass') || '';
    if (pass === getPassphrase(env)) {
      return new Response(null, {
        status: 302,
        headers: {
          'Location': PROXY_PREFIX,
          'Set-Cookie': `${COOKIE_NAME}=${pass}; Path=/proxy; HttpOnly; Secure; SameSite=Lax; Max-Age=${COOKIE_TTL}`,
        },
      });
    }
    return loginPage(true);
  }

  // Gate everything behind auth
  if (!isAuthed(request, env)) return loginPage();

  const target = reqUrl.searchParams.get('url');

  // No target — show the UI
  if (!target) {
    return new Response(UI, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
  }

  // Validate target is a real http/https URL
  let targetUrl;
  try {
    targetUrl = new URL(target);
    if (!['http:', 'https:'].includes(targetUrl.protocol)) throw new Error();
  } catch {
    return new Response('Invalid URL', { status: 400 });
  }

  // Fetch the target
  let res;
  try {
    res = await fetch(targetUrl.href, {
      method: request.method,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept': request.headers.get('Accept') || '*/*',
        'Accept-Language': request.headers.get('Accept-Language') || 'en-US,en;q=0.9',
      },
      redirect: 'follow',
    });
  } catch (err) {
    return new Response(`Failed to fetch: ${err.message}`, { status: 502 });
  }

  const contentType = res.headers.get('content-type') || '';

  // Rewrite HTML
  if (contentType.includes('text/html')) {
    const html = await res.text();
    const rewritten = rewriteHtml(html, targetUrl.href);
    return new Response(rewritten, {
      status: res.status,
      headers: stripHeaders(res, 'text/html;charset=UTF-8'),
    });
  }

  // Rewrite CSS url() references
  if (contentType.includes('text/css')) {
    const css = await res.text();
    const rewritten = css.replace(/url\(['"]?([^'")]+)['"]?\)/gi, (_, url) =>
      `url("${rewriteUrl(url, targetUrl.href)}")`
    );
    return new Response(rewritten, {
      status: res.status,
      headers: { 'Content-Type': contentType },
    });
  }

  // Everything else (images, fonts, JS, etc.) — pass through directly
  return new Response(res.body, {
    status: res.status,
    headers: { 'Content-Type': contentType },
  });
}
