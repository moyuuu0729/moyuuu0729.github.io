/**
 * Erome 全能增強 — OAuth 輕量授權後端 (Cloudflare Workers)
 * ------------------------------------------------------------
 * 用途：安全保管 GitHub / Google OAuth Client Secret，協助前端腳本完成：
 *   1. GitHub 標準 OAuth 一鍵授權（免輸入 8 位數裝置碼）
 *   2. Google OAuth Authorization Code Flow（取得 refresh_token，支援長期免重登與背景自動續期）
 *
 * 隱私說明：此 Worker 不連接資料庫、不儲存任何使用者資料或 Token，
 * 僅在授權當下協助換發憑證並直接回傳給使用者瀏覽器。
 *
 * 部署後請於 Cloudflare Workers -> Settings -> Variables and Secrets 新增以下變數：
 *   - GITHUB_CLIENT_ID       (Text)
 *   - GITHUB_CLIENT_SECRET   (Secret)
 *   - GOOGLE_CLIENT_ID       (Text)
 *   - GOOGLE_CLIENT_SECRET   (Secret)
 */

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
};

function jsonResponse(obj, status = 200) {
    return new Response(JSON.stringify(obj, null, 2), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            ...CORS_HEADERS,
        },
    });
}

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function renderCallbackHtml(payload) {
    const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
    const providerLabel = payload.provider === 'google' ? 'Google' : 'GitHub';
    const title = payload.ok ? `${providerLabel} 授權成功` : `${providerLabel} 授權未完成`;
    const accountLine = payload.provider === 'google'
        ? (payload.email ? `（${escapeHtml(payload.email)}）` : '')
        : (payload.login ? `（@${escapeHtml(payload.login)}）` : '');
    const errText = escapeHtml([payload.error, payload.errorDesc].filter(Boolean).join('：') || '授權失敗');

    const html = `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #111118;
      color: #f3f4f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      text-align: center;
      padding: 24px;
      box-sizing: border-box;
    }
    .card {
      max-width: 380px;
      width: 100%;
      padding: 26px 22px;
      border-radius: 16px;
      background: #1a1a24;
      border: 1px solid ${payload.ok ? 'rgba(235, 99, 149, 0.55)' : 'rgba(239, 68, 68, 0.55)'};
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
    }
    .icon { font-size: 42px; margin-bottom: 10px; }
    .title { font-size: 16px; font-weight: 700; margin-bottom: 8px; }
    .sub { font-size: 13px; color: ${payload.ok ? '#9ca3af' : '#fca5a5'}; line-height: 1.55; word-break: break-word; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">${payload.ok ? '✅' : '❌'}</div>
    <div class="title">${escapeHtml(title)}${accountLine}</div>
    <div class="sub">${
        payload.ok
            ? '已完成授權並傳回 Erome 頁面。此視窗將自動關閉，若未自動關閉請手動切回原分頁。'
            : errText
    }</div>
  </div>
  <script id="ef-oauth-payload" data-app="erome-plus" type="application/json">${safeJson}</script>
  <script>
    (function () {
      try {
        var el = document.getElementById('ef-oauth-payload');
        var data = el ? JSON.parse(el.textContent || '{}') : null;
        if (data && window.opener && !window.opener.closed) {
          window.opener.postMessage(data, '*');
        }
        if (data && data.ok) {
          setTimeout(function () {
            try { window.close(); } catch (_) {}
          }, 700);
        }
      } catch (_) {}
    })();
  </script>
</body>
</html>`;

    return new Response(html, {
        status: 200,
        headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store, no-cache, must-revalidate',
            'Referrer-Policy': 'no-referrer',
        },
    });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const path = url.pathname.replace(/\/+$/, '') || '/';
        const origin = url.origin;

        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: CORS_HEADERS });
        }

        // 1) 健康檢查與設定狀態查詢（可直接用瀏覽器打開 Worker 網址確認變數是否填好）
        if (request.method === 'GET' && (path === '/' || path === '/health')) {
            return jsonResponse({
                ok: true,
                service: 'erome-plus-oauth-backend',
                githubConfigured: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
                googleConfigured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
                callbacks: {
                    github: `${origin}/callback/github`,
                    google: `${origin}/callback/google`,
                },
            });
        }

        // 2) GitHub 登入導轉
        if (request.method === 'GET' && path === '/login/github') {
            const state = url.searchParams.get('state') || '';
            if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
                return renderCallbackHtml({
                    type: 'ef_cloud_oauth_callback',
                    provider: 'github',
                    ok: false,
                    state,
                    error: '後端尚未設定 GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET',
                    ts: Date.now(),
                });
            }
            const authUrl = new URL('https://github.com/login/oauth/authorize');
            authUrl.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
            authUrl.searchParams.set('redirect_uri', `${origin}/callback/github`);
            authUrl.searchParams.set('scope', 'gist');
            authUrl.searchParams.set('state', state);
            return Response.redirect(authUrl.href, 302);
        }

        // 3) GitHub 回呼換取 access_token
        if (request.method === 'GET' && path === '/callback/github') {
            const code = url.searchParams.get('code') || '';
            const state = url.searchParams.get('state') || '';
            const error = url.searchParams.get('error') || '';
            const errorDesc = url.searchParams.get('error_description') || '';

            if (error || !code) {
                return renderCallbackHtml({
                    type: 'ef_cloud_oauth_callback',
                    provider: 'github',
                    ok: false,
                    state,
                    error: error || '未取得 GitHub 授權碼',
                    errorDesc,
                    ts: Date.now(),
                });
            }

            try {
                const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
                    method: 'POST',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'User-Agent': 'EromePlus-OAuth-Worker',
                    },
                    body: JSON.stringify({
                        client_id: env.GITHUB_CLIENT_ID,
                        client_secret: env.GITHUB_CLIENT_SECRET,
                        code,
                        redirect_uri: `${origin}/callback/github`,
                    }),
                });
                const tokenJson = await tokenRes.json();
                if (!tokenJson.access_token) {
                    return renderCallbackHtml({
                        type: 'ef_cloud_oauth_callback',
                        provider: 'github',
                        ok: false,
                        state,
                        error: tokenJson.error || '換取 GitHub Token 失敗',
                        errorDesc: tokenJson.error_description || '',
                        ts: Date.now(),
                    });
                }

                let login = '';
                try {
                    const userRes = await fetch('https://api.github.com/user', {
                        headers: {
                            Authorization: `Bearer ${tokenJson.access_token}`,
                            Accept: 'application/vnd.github+json',
                            'User-Agent': 'EromePlus-OAuth-Worker',
                        },
                    });
                    if (userRes.ok) {
                        const u = await userRes.json();
                        login = u.login || '';
                    }
                } catch (_) {}

                return renderCallbackHtml({
                    type: 'ef_cloud_oauth_callback',
                    provider: 'github',
                    ok: true,
                    state,
                    accessToken: tokenJson.access_token,
                    login,
                    ts: Date.now(),
                });
            } catch (err) {
                return renderCallbackHtml({
                    type: 'ef_cloud_oauth_callback',
                    provider: 'github',
                    ok: false,
                    state,
                    error: '連線 GitHub 伺服器失敗',
                    errorDesc: String(err?.message || err),
                    ts: Date.now(),
                });
            }
        }

        // 4) Google 登入導轉（申請 offline access 以取得長期 refresh_token）
        if (request.method === 'GET' && path === '/login/google') {
            const state = url.searchParams.get('state') || '';
            if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
                return renderCallbackHtml({
                    type: 'ef_cloud_oauth_callback',
                    provider: 'google',
                    ok: false,
                    state,
                    error: '後端尚未設定 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET',
                    ts: Date.now(),
                });
            }
            const scopes = [
                'https://www.googleapis.com/auth/drive.appdata',
                'https://www.googleapis.com/auth/userinfo.email',
            ].join(' ');

            const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
            authUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
            authUrl.searchParams.set('redirect_uri', `${origin}/callback/google`);
            authUrl.searchParams.set('response_type', 'code');
            authUrl.searchParams.set('scope', scopes);
            authUrl.searchParams.set('access_type', 'offline');
            authUrl.searchParams.set('prompt', 'select_account consent');
            authUrl.searchParams.set('state', state);
            return Response.redirect(authUrl.href, 302);
        }

        // 5) Google 回呼換取 access_token + refresh_token
        if (request.method === 'GET' && path === '/callback/google') {
            const code = url.searchParams.get('code') || '';
            const state = url.searchParams.get('state') || '';
            const error = url.searchParams.get('error') || '';
            const errorDesc = url.searchParams.get('error_description') || '';

            if (error || !code) {
                return renderCallbackHtml({
                    type: 'ef_cloud_oauth_callback',
                    provider: 'google',
                    ok: false,
                    state,
                    error: error || '未取得 Google 授權碼',
                    errorDesc,
                    ts: Date.now(),
                });
            }

            try {
                const tokenBody = new URLSearchParams({
                    client_id: env.GOOGLE_CLIENT_ID,
                    client_secret: env.GOOGLE_CLIENT_SECRET,
                    code,
                    redirect_uri: `${origin}/callback/google`,
                    grant_type: 'authorization_code',
                });
                const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: tokenBody.toString(),
                });
                const tokenJson = await tokenRes.json();
                if (!tokenJson.access_token) {
                    return renderCallbackHtml({
                        type: 'ef_cloud_oauth_callback',
                        provider: 'google',
                        ok: false,
                        state,
                        error: tokenJson.error || '換取 Google Token 失敗',
                        errorDesc: tokenJson.error_description || '',
                        ts: Date.now(),
                    });
                }

                let email = '';
                try {
                    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
                        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
                    });
                    if (userRes.ok) {
                        const u = await userRes.json();
                        email = u.email || '';
                    }
                } catch (_) {}

                const expiresIn = Math.max(60, Number(tokenJson.expires_in) || 3600);
                return renderCallbackHtml({
                    type: 'ef_cloud_oauth_callback',
                    provider: 'google',
                    ok: true,
                    state,
                    accessToken: tokenJson.access_token,
                    refreshToken: tokenJson.refresh_token || '',
                    expiresAt: Date.now() + expiresIn * 1000,
                    email,
                    ts: Date.now(),
                });
            } catch (err) {
                return renderCallbackHtml({
                    type: 'ef_cloud_oauth_callback',
                    provider: 'google',
                    ok: false,
                    state,
                    error: '連線 Google 伺服器失敗',
                    errorDesc: String(err?.message || err),
                    ts: Date.now(),
                });
            }
        }

        // 6) Google 背景靜默續期（用 refresh_token 換新 access_token）
        if (request.method === 'POST' && path === '/refresh/google') {
            if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
                return jsonResponse({ ok: false, error: '後端尚未設定 Google OAuth 環境變數' }, 500);
            }
            try {
                const body = await request.json();
                const refreshToken = String(body?.refreshToken || '').trim();
                if (!refreshToken) {
                    return jsonResponse({ ok: false, error: '缺少 refreshToken' }, 400);
                }

                const form = new URLSearchParams({
                    client_id: env.GOOGLE_CLIENT_ID,
                    client_secret: env.GOOGLE_CLIENT_SECRET,
                    refresh_token: refreshToken,
                    grant_type: 'refresh_token',
                });
                const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                    body: form.toString(),
                });
                const tokenJson = await tokenRes.json();

                if (!tokenRes.ok || !tokenJson.access_token) {
                    const isRevoked = tokenJson.error === 'invalid_grant';
                    return jsonResponse(
                        {
                            ok: false,
                            revoked: isRevoked,
                            error: tokenJson.error_description || tokenJson.error || '續期失敗',
                        },
                        isRevoked ? 401 : 400
                    );
                }

                const expiresIn = Math.max(60, Number(tokenJson.expires_in) || 3600);
                return jsonResponse({
                    ok: true,
                    accessToken: tokenJson.access_token,
                    refreshToken: tokenJson.refresh_token || '',
                    expiresAt: Date.now() + expiresIn * 1000,
                });
            } catch (err) {
                return jsonResponse({ ok: false, error: String(err?.message || err) }, 500);
            }
        }

        return jsonResponse({ ok: false, error: 'Not Found' }, 404);
    },
};
