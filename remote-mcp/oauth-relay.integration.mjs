// Optional local Workerd integration. Pass the Worker bundle from a synthetic
// wrangler deploy --dry-run. No real keys, account, R2 or KV are accessed.
import {Miniflare,convertV4MiniflareOptions} from "miniflare";
import {createHash,randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const digest=x=>createHash("sha256").update(x);
const random=()=>randomBytes(32).toString("base64url");
const key=random(),origin="https://nib.example",callback=origin+"/oauth/relay/callback";
if (!process.argv[2]) throw Error("Pass a local Worker bundle path");
const mf=new Miniflare(convertV4MiniflareOptions({
  modules:true,script:readFileSync(process.argv[2],"utf8"),scriptPath:"bundled-worker.js",
  compatibilityDate:"2026-12-01",compatibilityFlags:["nodejs_compat","global_fetch_strictly_public"],
  bindings:{ORIGIN:origin,OWNER_HASH:digest(key).digest("hex"),PREFIX:"vault/"},
  durableObjects:{OAUTH_RELAY:{className:"OAuthRelay",useSQLite:true}},
  kvNamespaces:["OAUTH_KV"],r2Buckets:["NOTES"],
  ratelimits:{RELAY_RATE_LIMIT:{namespace_id:"1001",simple:{limit:40,period:60}}}
}));
const request=async(path,opts,status)=>{
  const r=await mf.dispatchFetch(origin+path,{redirect:"manual",...opts});
  assert.equal(r.status,status,path.split("?")[0]); return r;
};
const json=body=>({method:"POST",headers:{"content-type":"application/json","CF-Connecting-IP":"127.0.0.1"},body:JSON.stringify(body)});
try {
  const reg=await request("/register",json({client_name:"Synthetic test",redirect_uris:[callback],grant_types:["authorization_code","refresh_token"],token_endpoint_auth_method:"none",response_types:["code"]}),201);
  const {client_id}=await reg.json();
  async function authorize(decision) {
    const state=random(),secret=random(),verifier=random(),challenge=digest(verifier).digest("base64url");
    await request("/oauth/relay/start",json({state,proof:digest(secret).digest("base64url"),clientId:client_id,challenge}),201);
    await request("/oauth/relay/redeem",json({state,secret}),202);
    const query=new URLSearchParams({state,client_id,redirect_uri:callback,scope:"read",resource:origin+"/mcp",response_type:"code",code_challenge_method:"S256",code_challenge:challenge});
    const page=await request("/authorize?"+query,{},200);
    const html=await page.text();
    const handle=html.match(/name="handle" value="([^"]+)"/)[1];
    const cookie=page.headers.getSetCookie().map(value=>value.split(";")[0]).join("; ");
    const approve=await request("/authorize",{method:"POST",headers:{origin,cookie,"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({handle,key,decision})},303);
    assert.equal(approve.headers.get("Location"),callback);
    await request("/oauth/relay/callback",{},200);
    await request("/oauth/relay/redeem",json({state,secret:random()}),404);
    const result=await (await request("/oauth/relay/redeem",json({state,secret}),200)).json();
    assert.equal(result.state,state);
    await request("/oauth/relay/redeem",json({state,secret}),404);
    return {...result,verifier};
  }
  const denied=await authorize("deny");
  assert.equal(denied.error,"access_denied");
  const {code,verifier}=await authorize("approve");
  assert.ok(code);
  const tokenBody=v=>({method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",client_id,redirect_uri:callback,resource:origin+"/mcp",code,code_verifier:v})});
  await request("/token",tokenBody(random()),400);
  const token=await (await request("/token",tokenBody(verifier),200)).json();
  assert.ok(token.access_token);assert.ok(token.refresh_token);assert.equal(token.scope,"read");
  console.log("Synthetic consent allow/deny, HTTPS relay, one-time redemption, PKCE, read scope passed.");
} finally { await mf.dispose(); }
