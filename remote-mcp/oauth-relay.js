import { timingSafeEqual } from "node:crypto";
// An explicit public-client, HTTPS callback. Only the consent handler can deposit
// a code. The browser never receives the code, and the redeemer still needs PKCE.
const TTL = 8 * 60 * 1000;
const token = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const client = value => typeof value === "string" && value.length > 0 && value.length <= 512;
const digest = async value => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const equal = (a,b) => {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  const aa = new TextEncoder().encode(a), bb = new TextEncoder().encode(b);
  return aa.length === bb.length && timingSafeEqual(aa,bb);
};
const headers = {"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"};
const response = (status, body) => body === undefined ? new Response(null,{status,headers}) : Response.json(body,{status,headers});
export const CALLBACK_PATH = "/oauth/relay/callback";
const path = "/oauth/relay/";
export function isRelay(request, env) {
  return request.redirectUri === env.ORIGIN + CALLBACK_PATH;
}
async function body(req) {
  if (req.headers.get("content-type")?.split(";")[0] !== "application/json" || !req.body) throw Error("invalid");
  const reader = req.body.getReader();
  let total = 0; const chunks = [];
  try {
    for (;;) {
      const {done,value} = await reader.read();
      if (done) break;
      total += value.length;
      if (total > 4096) { await reader.cancel(); throw Error("invalid"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const all = new Uint8Array(total); let offset = 0;
  for (const chunk of chunks) { all.set(chunk,offset); offset += chunk.length; }
  return JSON.parse(new TextDecoder().decode(all));
}
async function invoke(env, state, op, data) {
  if (!env.OAUTH_RELAY || !token(state)) return response(400);
  const id = env.OAUTH_RELAY.idFromName(state);
  return env.OAUTH_RELAY.get(id).fetch("https://relay.invalid/" + op, {
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)
  });
}
export async function relayMatches(env, request) {
  if (!isRelay(request,env)) return true;
  return (await invoke(env,request.state,"check",{clientId:request.clientId,challenge:request.codeChallenge})).ok;
}
export async function claimRelay(env, request) {
  if (!isRelay(request,env)) return true;
  return (await invoke(env,request.state,"claim",{clientId:request.clientId,challenge:request.codeChallenge})).ok;
}
export async function relayRedirect(env, request, redirectTo, consentHeaders) {
  if (!isRelay(request,env)) return new Response(null,{status:302,headers:consentHeaders});
  const target = new URL(redirectTo);
  if (target.origin + target.pathname !== env.ORIGIN + CALLBACK_PATH ||
      target.searchParams.get("state") !== request.state ||
      target.searchParams.get("iss") !== env.ORIGIN) return response(400);
  const code = target.searchParams.get("code");
  const error = target.searchParams.get("error");
  if ((!code && error !== "access_denied") || (code && error)) return response(400);
  const deposited = await invoke(env,request.state,"deposit",{
    clientId:request.clientId,challenge:request.codeChallenge,
    result:code ? {code,state:request.state} : {error:"access_denied",state:request.state}
  });
  if (!deposited.ok) return response(400);
  // Preserve consent cookie clearing, but never send a code or state in Location.
  consentHeaders.set("Location",env.ORIGIN + CALLBACK_PATH);
  for (const [key,value] of Object.entries(headers)) consentHeaders.set(key,value);
  return new Response(null,{status:303,headers:consentHeaders});
}
export async function handleRelay(req,env) {
  const url = new URL(req.url);
  if (!url.pathname.startsWith(path)) return null;
  if (url.search) return response(400);
  if (url.pathname === CALLBACK_PATH && req.method === "GET") {
    return new Response("Nib authorization flow finished. Return to your app.",{headers:{...headers,"Content-Type":"text/plain; charset=utf-8"}});
  }
  if (req.method !== "POST" || ![path+"start",path+"redeem"].includes(url.pathname)) return response(404);
  if (!env.OAUTH_RELAY || !env.RELAY_RATE_LIMIT) return response(503);
  const ip = req.headers.get("CF-Connecting-IP");
  if (!ip || !(await env.RELAY_RATE_LIMIT.limit({key:ip})).success) return response(429);
  try {
    const data = await body(req);
    if (!data || !token(data.state)) return response(400);
    if (url.pathname === path+"start") {
      if (!token(data.proof) || !token(data.challenge) || !client(data.clientId)) return response(400);
      return invoke(env,data.state,"start",{proof:data.proof,challenge:data.challenge,clientId:data.clientId});
    }
    if (!token(data.secret)) return response(400);
    return invoke(env,data.state,"redeem",{secret:data.secret});
  } catch { return response(400); }
}
// Never expose this object's internal operations via the public Worker.
export class OAuthRelay {
  constructor(ctx) { this.store = ctx.storage; }
  async fetch(req) {
    const op = new URL(req.url).pathname;
    if (req.method !== "POST") return response(405);
    const data = await body(req);
    const proof = op === "/redeem" && token(data.secret) ? b64(await digest(data.secret)) : undefined;
    return this.store.transaction(async txn => {
      const now = Date.now();
      const entry = await txn.get("entry");
      if (op === "/start") {
        if (!token(data.proof) || !token(data.challenge) || !client(data.clientId)) return response(400);
        if (entry) return response(409);
        const expires = now + TTL;
        await txn.put("entry",{proof:data.proof,challenge:data.challenge,clientId:data.clientId,expires});
        await txn.setAlarm(expires);
        return response(201);
      }
      if (!entry || entry.expires <= now || entry.consumed) return response(404);
      if (op === "/redeem") {
        if (!equal(entry.proof,proof)) return response(404);
        if (!entry.result) return response(202);
        await txn.put("entry",{expires:entry.expires,consumed:true});
        return response(200,entry.result);
      }
      if (!equal(data.clientId,entry.clientId) || !equal(data.challenge,entry.challenge) || entry.result) return response(404);
      if (op === "/check") return response(entry.claimed ? 404 : 204);
      if (op === "/claim") {
        if (entry.claimed) return response(404);
        await txn.put("entry",{...entry,claimed:true});
        return response(204);
      }
      if (op === "/deposit") {
        if (!entry.claimed) return response(404);
        await txn.put("entry",{...entry,result:data.result});
        return response(204);
      }
      return response(404);
    });
  }
  async alarm() { await this.store.deleteAll(); }
}
