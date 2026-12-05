const GITHUB_API = 'https://api.github.com';
const CACHE_TTL = 60; // 秒

// 只放行你自己的只读路径
function isAllowedPath(path, user) {
  const u = user.toLowerCase();
  const p = path.toLowerCase();
  if (p === '/rate_limit') return true;
  if (p === `/users/${u}` || p.startsWith(`/users/${u}/`)) return true;
  if (p === `/repos/${u}` || p.startsWith(`/repos/${u}/`)) return true;
  return false;
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  // 1. 只允许 GET
  if (request.method !== 'GET') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  // 2. 必须有 Token
  if (!env.GITHUB_TOKEN) {
    return new Response('GITHUB_TOKEN not configured', { status: 500 });
  }

  // 3. 可选：来源校验。ALLOWED_HOSTS 为空则不启用
  const allowedHosts = (env.ALLOWED_HOSTS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  if (allowedHosts.length) {
    const src = request.headers.get('Origin') || request.headers.get('Referer') || '';
    if (src) {  // 有来源才校验；直接访问/curl 无 Referer 时放行
      let host = '';
      try { host = new URL(src).hostname; } catch {}
      const ok = allowedHosts.some(h => host === h || host.endsWith(`.${h}`));
      if (!ok) {
        return new Response('Forbidden', { status: 403 });
      }
    }
  }

  // 4. 路径白名单
  const githubPath = url.pathname.replace(/^\/api/, '') || '/';
  const user = env.GITHUB_USER || 'SugarShaAYi';

  if (!isAllowedPath(githubPath, user)) {
    return new Response('Path not allowed', { status: 403 });
  }

  const githubUrl = `${GITHUB_API}${githubPath}${url.search}`;

  // 5. 边缘缓存
  const cache = caches.default;
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  const useCache = !githubPath.startsWith('/rate_limit'); // rate_limit 不缓存，方便验证

  if (useCache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  // 6. 带 Token 请求 GitHub
  const headers = new Headers();
  headers.set('Authorization', `Bearer ${env.GITHUB_TOKEN}`);
  headers.set('Accept', 'application/vnd.github+json');
  headers.set('User-Agent', 'cloudflare-pages-github-proxy');
  headers.set('X-GitHub-Api-Version', '2022-11-28');

  const ghResponse = await fetch(githubUrl, { method: 'GET', headers });

  // 只透传 Content-Type，避免透传 GitHub 的缓存/限流头
  const response = new Response(ghResponse.body, {
    status: ghResponse.status,
    statusText: ghResponse.statusText,
    headers: {
      'Content-Type': ghResponse.headers.get('Content-Type') || 'application/json',
    },
  });

  // 7. 成功才缓存，错误不缓存
  if (ghResponse.ok) {
    response.headers.set(
      'Cache-Control',
      `public, max-age=${CACHE_TTL}, s-maxage=${CACHE_TTL}`
    );
    if (useCache) {
      await cache.put(cacheKey, response.clone());
    }
  } else {
    response.headers.set('Cache-Control', 'no-store');
  }

  return response;
}