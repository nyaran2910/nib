import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { makeServer } from "./tools.js";
import { handleRelay, relayMatches, claimRelay, relayRedirect } from "./oauth-relay.js";
export { OAuthRelay } from "./oauth-relay.js";

const escape = s => String(s).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
const fail = status => new Response(null, {status, headers:{"Cache-Control":"no-store"}});
const language = req => {
  const entries = (req.headers.get("accept-language") || "").split(",").map((entry, index) => {
    const [tag, ...params] = entry.trim().toLowerCase().split(";");
    const q = params.find(p => p.trim().startsWith("q="));
    return {tag, quality: q ? Number(q.trim().slice(2)) : 1, index};
  }).filter(e => e.quality > 0 && e.quality <= 1).sort((a,b) => b.quality - a.quality || a.index - b.index);
  for (const {tag} of entries) {
    if (tag === "ja" || tag.startsWith("ja-")) return "ja";
    if (tag === "en" || tag.startsWith("en-")) return "en";
  }
  return "en";
};
const englishErrors = {
  "この操作は受け付けられません。": "This action is not supported.",
  "送信元を確認できませんでした。Nibの認可画面からやり直してください。": "The request origin could not be verified. Restart from the Nib authorization page.",
  "接続キーが一致しません。Nibの設定から接続キーをコピーし直してください。": "The connection key does not match. Copy it again from Nib settings.",
  "これはセットアップコードです。MCP接続キーをコピーしてください。": "This is a vault setup code. Copy the MCP connection key instead.",
};
const styles = `<style>
:root{color-scheme:light dark;--bg:#f7f7f5;--surface:#fff;--text:#20201f;--muted:#74736f;--line:#eaeae7;--soft:#f4f4f2;--button:#20201f;--button-text:#fff;--focus:#b1b1ad}
@media(prefers-color-scheme:dark){:root{--bg:#191919;--surface:#232323;--text:#ededeb;--muted:#a19f9a;--line:#373736;--soft:#2d2d2c;--button:#e5e5e2;--button-text:#20201f;--focus:#777772}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 ui-sans-serif,-apple-system,BlinkMacSystemFont,system-ui,"Hiragino Sans",sans-serif;-webkit-font-smoothing:antialiased;overflow-wrap:anywhere}.page{min-height:100vh;display:flex;flex-direction:column}.top{height:68px;display:flex;align-items:center;padding:0 40px}.brand{display:flex;align-items:center;gap:9px;font-size:15px;font-weight:650;letter-spacing:-.02em}.brand-icon{width:25px;height:25px;border-radius:7px;background:var(--text);color:var(--surface);display:grid;place-items:center;font-weight:700;font-size:15px}.main{flex:1;display:grid;place-items:start center;padding:7vh 20px 50px}.card{width:min(100%,440px);background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:0 8px 28px rgba(0,0,0,.055);padding:32px}.icons{display:flex;align-items:center;margin-bottom:25px}.app-icon,.nib-icon{width:44px;height:44px;display:grid;place-items:center;border-radius:12px;background:var(--soft);font-weight:650;font-size:18px}.nib-icon{background:var(--text);color:var(--surface)}.connector{width:38px;text-align:center;color:var(--muted);font-size:18px}.eyebrow{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:650;margin:0 0 8px}h1{font-size:22px;line-height:1.3;letter-spacing:-.035em;margin:0 0 9px;font-weight:650}.sub{color:var(--muted);margin:0 0 23px;font-size:13px}.details{padding:15px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);display:grid;gap:12px}.detail{display:flex;justify-content:space-between;gap:16px;font-size:12px}.detail span{color:var(--muted);flex-shrink:0}.detail strong{text-align:right;font-weight:550;word-break:break-all}.section{margin:22px 0 0}.section-title{font-size:12px;font-weight:650;margin:0 0 10px}.permission{display:flex;align-items:flex-start;gap:11px;padding:10px 0;font-size:13px}.symbol{color:var(--muted);font-size:15px;width:18px;text-align:center;flex-shrink:0}.permission input{margin:3px 0 0;accent-color:var(--text);width:15px;height:15px;flex-shrink:0}.field{display:block;margin:20px 0 0;font-size:12px;font-weight:650}.field input{display:block;width:100%;margin-top:8px;height:42px;padding:0 12px;border-radius:8px;border:1px solid var(--line);background:var(--soft);color:var(--text);font:inherit;font-size:14px}.field input:focus-visible,button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}.actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:26px}button{font:inherit;font-size:13px;font-weight:600;border:0;border-radius:8px;padding:10px 16px;cursor:pointer;background:transparent;color:var(--muted)}button.primary{background:var(--button);color:var(--button-text)}button:hover{opacity:.8}.hint{margin:20px 0 0;color:var(--muted);font-size:12px;line-height:1.6}.error-mark{width:44px;height:44px;display:grid;place-items:center;border-radius:12px;background:var(--soft);color:var(--muted);font-size:22px;margin-bottom:24px}.footer{padding:0 20px 28px;text-align:center;color:var(--muted);font-size:11px}@media(max-width:520px){.top{height:60px;padding:0 20px}.main{padding:20px 16px 36px}.card{padding:24px}.footer{padding-bottom:20px}}
</style>`;
const shell = (lang, title, body) => `<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nib · ${title}</title>${styles}<body><div class="page"><header class="top"><div class="brand"><span class="brand-icon">N</span>Nib</div></header><main class="main"><div class="card">${body}</div></main><footer class="footer">Nib</footer></div></body></html>`;
const authError = (req, status, message) => {
  const ja = language(req) === "ja";
  const title = ja ? "接続できませんでした" : "Could not connect";
  const retry = ja ? "ブラウザの戻るボタンで認可画面に戻り、もう一度お試しください。画面の有効期限が切れた場合は、AIアプリから接続をやり直してください。" : "Go back to the authorization page and try again. If the page has expired, restart the connection from your AI app.";
  const body = `<div class="error-mark" aria-hidden="true">!</div><p class="eyebrow">Nib Connect</p><h1>${title}</h1><p class="sub">${escape(ja ? message : englishErrors[message])}</p><div class="details"><p class="hint" style="margin:0">${retry}</p></div>`;
  return new Response(shell(ja ? "ja" : "en", title, body), {status, headers:{"Content-Type":"text/html; charset=utf-8","Content-Language":ja ? "ja" : "en","Vary":"Accept-Language","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"}});
};
async function owner(env, value) {
  if (!env.OWNER_HASH || typeof value !== "string" || value.length !== 43) return false;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return crypto.subtle.timingSafeEqual(hash, Uint8Array.fromHex(env.OWNER_HASH));
}
const consent = {
  async fetch(req, env) {
    const url = new URL(req.url);
    const oauth = env.OAUTH_PROVIDER;
    if (url.pathname === "/connections" && req.method === "POST") {
      if (!await owner(env, req.headers.get("X-Nib-Owner"))) return fail(403);
      const {revoke,cursor} = await req.json();
      if (revoke) {
        await oauth.revokeGrant(revoke,"owner");
        return fail(204);
      }
      const list = await oauth.listUserGrants("owner",{cursor,limit:25});
      return Response.json({items:list.items.map(({id,clientId,scope,createdAt})=>({id,clientId,scope,createdAt})),cursor:list.cursor},{headers:{"Cache-Control":"no-store"}});
    }
    if (url.pathname !== "/authorize") return fail(404);
    if (req.method === "GET") {
      const ja = language(req) === "ja";
      const request = await oauth.parseAuthRequest(req);
      if (!request.codeChallenge || request.codeChallengeMethod !== "S256") return fail(400);
      if (!await relayMatches(env, request)) return fail(400);
      const details = await oauth.describeConsent(request);
      const {handle, headers} = await oauth.beginConsent(request);
      headers.set("Content-Type", "text/html; charset=UTF-8");
      headers.set("Cache-Control", "no-store");
      headers.set("Content-Language", ja ? "ja" : "en");
      headers.set("Vary", "Accept-Language");
      headers.set("Referrer-Policy", "same-origin");
      headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
      const name = escape(details.clientName);
      const initial = escape(Array.from(details.clientName.trim())[0]?.toUpperCase() || "A");
      const title = ja ? `${name} に接続` : `Connect to ${name}`;
      const body = `<div class="icons" aria-hidden="true"><div class="nib-icon">N</div><div class="connector">···</div><div class="app-icon">${initial}</div></div>
<p class="eyebrow">Nib Connect</p><h1>${title}</h1>
<p class="sub">${ja ? "接続するアプリとアクセス権を確認してください。" : "Review the app and its access before continuing."}</p>
<div class="details"><div class="detail"><span>${ja ? "接続先" : "App"}</span><strong>${name}</strong></div><div class="detail"><span>${ja ? "送信先" : "Redirect to"}</span><strong>${escape(details.redirectHost)}</strong></div><div class="detail"><span>${ja ? "提供元" : "Publisher"}</span><strong>${details.clientDomain ? escape(details.clientDomain) : ja ? "アプリ名は自己申告です" : "Self-reported app"}</strong></div></div>
<form method="post" action="/authorize"><input type="hidden" name="handle" value="${escape(handle)}">
<div class="section"><p class="section-title">${ja ? "アクセス権" : "Access"}</p><div class="permission"><span class="symbol" aria-hidden="true">✓</span><span>${ja ? "保管庫内の全Markdownノートとコメントの閲覧" : "Read all Markdown notes and comments in the vault"}</span></div><label class="permission"><input type="checkbox" name="write" value="yes"><span>${ja ? "ノートの作成・編集とコメントの追加も許可" : "Also allow creating and editing notes and adding comments"}</span></label></div>
<label class="field">${ja ? "MCP接続キー（セットアップコードではありません）" : "MCP connection key (not Setup Code)"}<input type="password" name="key" required pattern="[A-Za-z0-9_-]{43}" autocomplete="off"></label>
<p class="hint">${details.redirectIsLoopback ? ja ? "この端末上のアプリにアクセスを許可します。" : "Access will be granted to an app on this device. " : ""}${ja ? "自分で接続を開始した場合のみ許可してください。" : "Only allow access if you started this connection."}</p>
<div class="actions"><button formnovalidate name="decision" value="deny">${ja ? "キャンセル" : "Cancel"}</button><button class="primary" name="decision" value="approve">${ja ? "アクセスを許可" : "Allow access"}</button></div></form>`;
      return new Response(shell(ja ? "ja" : "en", ja ? "アクセスの許可" : "Authorize access", body),{headers});
    }
    if (req.method !== "POST") return authError(req, 405, "この操作は受け付けられません。");
    if (req.headers.get("origin") !== env.ORIGIN) return authError(req, 403, "送信元を確認できませんでした。Nibの認可画面からやり直してください。");
    const form = await req.formData();
    const handle = String(form.get("handle"));
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(req, handle);
      if (!await claimRelay(env, denied.request)) return fail(400);
      return relayRedirect(env,denied.request,denied.redirectTo,denied.headers);
    }
    const key = form.get("key");
    if (typeof key === "string" && key.trim().startsWith("nib-vault:")) {
      return authError(req, 403, "これはセットアップコードです。MCP接続キーをコピーしてください。");
    }
    if (!await owner(env, typeof key === "string" ? key.trim() : key)) return authError(req, 403, "接続キーが一致しません。Nibの設定から接続キーをコピーし直してください。");
    const scope = form.get("write")==="yes" ? ["read","write"] : ["read"];
    const approved = await oauth.approveConsent(req, handle, {scope});
    if (!await claimRelay(env, approved.request)) return fail(400);
    const {redirectTo} = await oauth.completeAuthorization({
      request:approved.request, userId:"owner", scope, metadata:{}, props:{write:scope.includes("write")},
    });
    approved.headers.set("Location",redirectTo);
    return relayRedirect(env,approved.request,redirectTo,approved.headers);
  }
};

const mcp = {
  async fetch(req,env,ctx) {
    if (new URL(req.url).pathname !== "/mcp") return fail(404);
    if (req.method !== "POST") return new Response(null,{status:405,headers:{Allow:"POST"}});
    if (!ctx.auth.scope.includes("read")) return fail(403);
    const server = makeServer(env, ctx.props.write && ctx.auth.scope.includes("write"));
    const transport = new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    await server.connect(transport);
    return transport.handleRequest(req);
  }
};
export default {
  async fetch(req,env,ctx) {
    if (!env.OWNER_HASH || new URL(req.url).origin !== env.ORIGIN) return fail(403);
    if (new URL(req.url).pathname === "/authorize" && req.method === "POST" && req.headers.get("origin") !== env.ORIGIN) {
      return authError(req, 403, "送信元を確認できませんでした。Nibの認可画面からやり直してください。");
    }
    try {
      const relay = await handleRelay(req,env);
      if (relay) return relay;
    } catch { return fail(400); }
    const provider = new OAuthProvider({
      apiRoute:"/mcp", apiHandler:mcp, defaultHandler:consent,
      authorizeEndpoint:"/authorize",tokenEndpoint:"/token",clientRegistrationEndpoint:"/register",
      scopesSupported:["read","write"],requiredScopes:["read"],
      clientIdMetadataDocumentEnabled:true,
      resourceMetadata:{resource:env.ORIGIN+"/mcp",authorization_servers:[env.ORIGIN]},
      accessTokenTTL:3600,refreshTokenTTL:60*60*24*90,
    });
    try { return await provider.fetch(req,env,ctx); }
    catch { return fail(400); }
  }
};
