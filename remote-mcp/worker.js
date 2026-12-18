import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { makeServer } from "./tools.js";

const escape = s => String(s).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
const fail = status => new Response(null, {status, headers:{"Cache-Control":"no-store"}});
const authError = (status, message) => new Response(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Nib · 接続できませんでした</title><body><h1>接続できませんでした</h1><p>${escape(message)}</p><p>ブラウザの戻るボタンで認可画面に戻り、もう一度お試しください。画面の有効期限が切れた場合は、AIアプリから接続をやり直してください。</p></body></html>`, {status, headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"}});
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
      const request = await oauth.parseAuthRequest(req);
      if (!request.codeChallenge || request.codeChallengeMethod !== "S256") return fail(400);
      const details = await oauth.describeConsent(request);
      const {handle, headers} = await oauth.beginConsent(request);
      headers.set("Content-Type", "text/html; charset=UTF-8");
      headers.set("Cache-Control", "no-store");
      headers.set("Referrer-Policy", "no-referrer");
      headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
      return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nib · アクセスの許可</title>
<style>:root{color-scheme:light dark}body{margin:12vh auto;max-width:28rem;padding:1.5rem;font:15px/1.65 ui-sans-serif,system-ui;overflow-wrap:anywhere}h1{font-size:21px}input,button{font:inherit;padding:.55rem .8rem;border:0;border-radius:8px;background:color-mix(in srgb,currentColor 10%,Canvas);color:inherit}input[type=password]{box-sizing:border-box;width:100%;margin:.4rem 0 1rem}button{cursor:pointer;margin-right:.5rem}small{opacity:.75}</style>
<strong>Nib</strong><h1>${escape(details.clientName)} に接続</h1>
<small>${details.clientDomain ? escape(details.clientDomain) : "アプリ名は自己申告です"} · 送信先 ${escape(details.redirectHost)}</small>
<p>${details.redirectIsLoopback ? "この端末上のアプリにアクセスを許可します。" : ""}自分で接続を開始した場合のみ許可してください。</p>
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escape(handle)}">
<p>保管庫内の全Markdownノートとコメントの閲覧</p>
<label><input type="checkbox" name="write" value="yes"> ノートの作成・編集とコメントの追加も許可</label>
<p><label>Nib 接続キー<input type="password" name="key" required autocomplete="current-password"></label></p>
<button name="decision" value="approve">許可</button><button formnovalidate name="decision" value="deny">キャンセル</button></form></html>`,{headers});
    }
    if (req.method !== "POST") return authError(405, "この操作は受け付けられません。");
    if (req.headers.get("origin") !== env.ORIGIN) return authError(403, "送信元を確認できませんでした。Nibの認可画面からやり直してください。");
    const form = await req.formData();
    const handle = String(form.get("handle"));
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null,{status:302, headers:denied.headers});
    }
    if (!await owner(env,form.get("key"))) return authError(403, "接続キーが一致しません。Nibの設定から接続キーをコピーし直してください。");
    const scope = form.get("write")==="yes" ? ["read","write"] : ["read"];
    const approved = await oauth.approveConsent(req, handle, {scope});
    const {redirectTo} = await oauth.completeAuthorization({
      request:approved.request, userId:"owner", scope, metadata:{}, props:{write:scope.includes("write")},
    });
    approved.headers.set("Location",redirectTo);
    return new Response(null,{status:302,headers:approved.headers});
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
      return authError(403, "送信元を確認できませんでした。Nibの認可画面からやり直してください。");
    }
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
