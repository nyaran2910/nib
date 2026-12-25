import test from "node:test";
import assert from "node:assert/strict";
import {createHash,randomBytes} from "node:crypto";
import {OAuthRelay,handleRelay,relayRedirect,relayMatches,claimRelay,CALLBACK_PATH} from "./oauth-relay.js";
const random = () => randomBytes(32).toString("base64url");
const origin = "https://nib.example";
const request = (path,data) => new Request(origin+"/oauth/relay/"+path,{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":"127.0.0.1"},body:JSON.stringify(data)});
function setup() {
  const stores = new Map();
  const env={ORIGIN:origin,RELAY_RATE_LIMIT:{limit:async()=>({success:true})},OAUTH_RELAY:{
    idFromName:s=>s,get(s){
      if (!stores.has(s)) {
        const storage={value:undefined,alarm:undefined,queue:Promise.resolve(),async get(){return this.value},async put(_,v){this.value=v},async setAlarm(at){this.alarm=at},async deleteAll(){this.value=undefined},transaction(fn){
          const run=this.queue.then(()=>fn(this));
          this.queue=run.catch(()=>undefined); return run;
        }};
        stores.set(s,{storage,object:new OAuthRelay({storage})});
      }
      const {object}=stores.get(s);
      return {fetch:(url,options)=>object.fetch(new Request(url,options))};
    }
  }};
  const secret=random(),state=random(),challenge=random(),clientId="synthetic-client";
  const proof=createHash("sha256").update(secret).digest("base64url");
  const args={state,challenge,proof,clientId};
  const authReq={state,clientId,codeChallenge:challenge,redirectUri:origin+CALLBACK_PATH};
  return {env,stores,state,secret,args,authReq,start:()=>handleRelay(request("start",args),env),redeem:(secretValue=secret)=>handleRelay(request("redeem",{state,secret:secretValue}),env)};
}
test("only matching consent can deposit; one secret holder retrieves once",async()=>{
  const o=setup();
  assert.equal(await relayMatches(o.env,o.authReq),false);
  assert.equal((await o.start()).status,201);
  assert.equal((await o.start()).status,409);
  assert.equal(await relayMatches(o.env,o.authReq),true);
  assert.equal(await relayMatches(o.env,{...o.authReq,codeChallenge:random()}),false);
  assert.equal(await relayMatches(o.env,{...o.authReq,clientId:"wrong"}),false);
  assert.equal((await o.redeem()).status,202);
  assert.equal((await o.redeem(random())).status,404);
  const code=random();
  const target=o.authReq.redirectUri+"?"+new URLSearchParams({state:o.state,code,iss:origin});
  const h=new Headers({"Set-Cookie":"test=; Max-Age=0"});
  assert.equal((await relayRedirect(o.env,o.authReq,target,new Headers())).status,400);
  assert.equal(await claimRelay(o.env,o.authReq),true);
  assert.equal(await claimRelay(o.env,o.authReq),false);
  const done=await relayRedirect(o.env,o.authReq,target,h);
  assert.equal(done.status,303);
  assert.equal(done.headers.get("Location"),origin+CALLBACK_PATH);
  assert.equal(done.headers.get("Cache-Control"),"no-store");
  assert.equal(done.headers.get("Referrer-Policy"),"no-referrer");
  assert.match(done.headers.get("Set-Cookie"),/Max-Age=0/);
  assert.equal(await relayMatches(o.env,o.authReq),false);
  assert.equal((await relayRedirect(o.env,o.authReq,target,new Headers())).status,400);
  // Two simultaneous redeem attempts cannot obtain the same code twice.
  const replies=await Promise.all([o.redeem(),o.redeem()]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,404]);
  assert.deepEqual(await replies.find(r=>r.status===200).json(),{code,state:o.state});
  assert.equal((await o.redeem()).status,404);
  assert.equal(o.stores.get(o.state).storage.value.result,undefined);
});
test("relay rejects callback injection, wrong state, issuer, destination, expiry",async()=>{
  const o=setup();
  await o.start();
  const code=random();
  const url=(state=o.state,iss=origin,dest=o.authReq.redirectUri)=>dest+"?"+new URLSearchParams({state,code,iss});
  for(const target of [url(random()),url(o.state,"https://wrong.example"),url(o.state,origin,"https://wrong.example/callback")]){
    assert.equal((await relayRedirect(o.env,o.authReq,target,new Headers())).status,400);
  }
  const forged=await handleRelay(new Request(url()),o.env);
  assert.equal(forged.status,400);
  assert.equal((await handleRelay(request("deposit",{}),o.env)).status,404);
  assert.equal((await o.redeem()).status,202);
  const {storage,object}=o.stores.get(o.state);
  assert.ok(storage.alarm>Date.now());
  storage.value.expires=Date.now()-1;
  assert.equal((await o.redeem()).status,404);
  assert.equal(await relayMatches(o.env,o.authReq),false);
  await object.alarm();
  assert.equal(storage.value,undefined);
});
test("declined consent, public rate limit, existing OAuth redirects",async()=>{
  const o=setup();await o.start();
  assert.equal(await claimRelay(o.env,o.authReq),true);
  const denied=o.authReq.redirectUri+"?"+new URLSearchParams({state:o.state,error:"access_denied",iss:origin});
  assert.equal((await relayRedirect(o.env,o.authReq,denied,new Headers())).status,303);
  assert.deepEqual(await (await o.redeem()).json(),{state:o.state,error:"access_denied"});
  o.env.RELAY_RATE_LIMIT.limit=async()=>({success:false});
  assert.equal((await o.start()).status,429);
  assert.equal((await handleRelay(new Request(origin+"/mcp"),o.env)),null);
  const normal={...o.authReq,redirectUri:"http://localhost:54542/callback"};
  const loc=normal.redirectUri+"?code=synthetic";
  assert.equal(await relayMatches(o.env,normal),true);
  const old=await relayRedirect(o.env,normal,loc,new Headers({Location:loc}));
  assert.equal(old.status,302);
  assert.equal(old.headers.get("Location"),loc);
});
