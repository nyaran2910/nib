import {readFileSync} from "node:fs";
import {homedir} from "node:os";
import {createHash,randomBytes} from "node:crypto";
import assert from "node:assert/strict";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const origin=JSON.parse(readFileSync("wrangler.jsonc")).vars.ORIGIN;
const {key}=JSON.parse(readFileSync(homedir()+"/.local/state/nib/mcp/credentials.json"));
const redirect_uri="http://127.0.0.1:54542/callback", resource=origin+"/mcp";
const request=async (path,opts,status=200)=>{
 const response=await fetch(origin+path,{redirect:"manual",...opts});
 if(response.status!==status) throw Error(path.split("?")[0]+" unexpected HTTP "+response.status);
 return response;
};
await request("/mcp",{},401);
const {client_id}=await (await request("/register",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({client_name:"Nib smoke test",redirect_uris:[redirect_uri],grant_types:["authorization_code","refresh_token"],token_endpoint_auth_method:"none",response_types:["code"]})},201)).json();
async function authorize(write) {
 const code_verifier=randomBytes(32).toString("base64url"),state=randomBytes(16).toString("hex");
 const query=new URLSearchParams({client_id,redirect_uri,state,resource,response_type:"code",code_challenge_method:"S256",code_challenge:createHash("sha256").update(code_verifier).digest("base64url"),scope:"read"});
 const lang=write ? "en-US,en;q=0.9" : "ja-JP,ja;q=0.9";
 const page=await request("/authorize?"+query,{headers:{"accept-language":lang}});
 const html=await page.text();
 assert.match(html, write ? /MCP connection key/ : /MCP接続キー/);
 assert.match(html, write ? /creating and editing notes/ : /ノートの作成・編集/);
 const handle=html.match(/name="handle" value="([^"]+)"/)[1];
 const cookie=page.headers.getSetCookie().map(value=>value.split(";")[0]).join("; ");
 const wrongOrigin=await request("/authorize",{method:"POST",headers:{origin:"https://invalid.example",cookie,"accept-language":lang},body:new URLSearchParams({handle,key,decision:"approve"})},403);
 assert.match(await wrongOrigin.text(),write ? /origin could not be verified/ : /送信元を確認できません/);
 const wrongKey=await request("/authorize",{method:"POST",headers:{origin,cookie,"accept-language":lang},body:new URLSearchParams({handle,key:"wrong",decision:"approve"})},403);
 assert.match(await wrongKey.text(),write ? /connection key does not match/ : /接続キーが一致しません/);
 const vaultCode=await request("/authorize",{method:"POST",headers:{origin,cookie,"accept-language":lang},body:new URLSearchParams({handle,key:"nib-vault:FAKE_TEST",decision:"approve"})},403);
 assert.match(await vaultCode.text(),write ? /Copy the MCP connection key instead/ : /MCP接続キーをコピーしてください/);

 const consent=await request("/authorize",{method:"POST",headers:{origin,cookie},body:new URLSearchParams({handle,key,decision:"approve",write:write?"yes":"no"})},302);
 const back=new URL(consent.headers.get("location"));
 assert.equal(back.searchParams.get("state"),state);
 const code=back.searchParams.get("code");
 const data=await (await request("/token",{method:"POST",body:new URLSearchParams({grant_type:"authorization_code",client_id,redirect_uri,code,code_verifier,resource})})).json();
 assert(data.access_token && data.refresh_token);
 return data;
}
for(const write of [false,true]) {
 const grant=await authorize(write);
 const client=new Client({name:"nib-smoke",version:"1.0.0"});
 try {
 await client.connect(new StreamableHTTPClientTransport(new URL(resource),{requestInit:{headers:{Authorization:"Bearer "+grant.access_token}}}));
 const tools=(await client.listTools()).tools;
 assert.equal(tools.some(t=>t.name==="update_page"),write);
 const call=async(name,args)=>{
   const result=await client.callTool({name,arguments:args});
   if(result.isError)throw Error(name+" failed: "+result.content[0].text.slice(0,100));
   return JSON.parse(result.content[0].text);
 };
 const list=await call("list_pages",{});
 assert(list.results.length>0);
 const first=list.results[0];
 assert((await call("fetch",{id:first.id})).etag);
 assert((await call("search",{query:first.id,mode:"title"})).results.some(o=>o.id===first.id));
 await call("get_comments",{id:first.id});
 await call("get_backlinks",{id:first.id});
 await call("page_history",{id:first.id});
 await call("query_data_source",{filter:{},limit:3});
 console.log(write?"write":"read",tools.length,"tools, list and fetch OK");
 if(!write && process.argv.includes("--warm")) {
   let cursor=0;
   const query=randomBytes(18).toString("hex");
   for(let i=0;i<80 && cursor!==null;i++) {
     const data=await call("search",{query,cursor});
     cursor=data.next_cursor;
     console.log("Search cursor",cursor);
   }
   assert.equal(cursor,null);
   const data=await call("search",{query});
   console.log("Warm search next cursor",data.next_cursor);
 }
 if(!write) {
   assert((await client.callTool({name:"create_pages",arguments:{pages:[]}})).isError);
   console.log("read-only restriction OK");
 }
 if(write && process.argv.includes("--create-test")) {
   const id="nib-worker-check-"+randomBytes(5).toString("hex")+".md";
   const {results}=await call("create_pages",{pages:[{id,content:"Nib MCP smoke test\n"}]});
   console.log(id);
   assert(results[0].etag);
   const updated=await call("update_page",{id,if_match:results[0].etag,action:"append",content:"Cloudflare OK\n"});
   assert(updated.etag);
   assert((await client.callTool({name:"update_page",arguments:{id,if_match:results[0].etag,action:"append",content:"stale"}})).isError);
   assert((await call("fetch",{id})).text.endsWith("Cloudflare OK\n"));
   console.log("create, edit and stale write rejection OK");
 }
 } finally {
   await client.close();
   await request("/token",{method:"POST",body:new URLSearchParams({client_id,token:grant.refresh_token,token_type_hint:"refresh_token"})});
 }
}
