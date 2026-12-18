import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
const dir=homedir()+'/.local/state/nib/mcp';
const file=dir+'/credentials.json';
const command=process.argv[2];
if (command==='init') {
  mkdirSync(dir,{recursive:true,mode:0o700});
  writeFileSync(file,JSON.stringify({key:randomBytes(32).toString('base64url')}),{mode:0o600,flag:'wx'});
}
const {key}=JSON.parse(readFileSync(file));
if(command==="link"){
  const cfg=JSON.parse(readFileSync("wrangler.jsonc"));
  const state=JSON.parse(readFileSync(homedir()+"/.local/state/nib/state.json"));
  const v=state.vaults.find(v=>v.mode==="r2" && v.name===process.argv[3]);
  if(!v || v.r2_bucket!==cfg.r2_buckets[0].bucket_name || v.r2_prefix.replace(/\/$/,"")+"/"!==cfg.vars.PREFIX)throw Error("Vault does not match the deployed binding");
  writeFileSync(file,JSON.stringify({key,url:cfg.vars.ORIGIN+"/mcp",vault:v.id,bucket:v.r2_bucket,prefix:v.r2_prefix}),{mode:0o600});
} else if(command==="connections" || command==="revoke"){
  const {url}=JSON.parse(readFileSync(file));
  const revoke=command==="revoke"?process.argv[3]:undefined;
  if(command==="revoke" && !revoke)throw Error("Provide a connection ID");
  let cursor;
  do {
    const response=await fetch(new URL("/connections",url),{method:"POST",redirect:"error",headers:{"X-Nib-Owner":key,"content-type":"application/json"},body:JSON.stringify({revoke,cursor})});
    if(!response.ok) throw Error("HTTP "+response.status);
    if(revoke)break;
    const list=await response.json();
    console.log(JSON.stringify(list.items));
    cursor=list.cursor;
  }while(cursor);
} else if(command==='copy') {
  const r=spawnSync('/usr/bin/pbcopy',[],{input:key});
  if(r.status!==0)throw Error("Unable to copy key");
} else if(command==='publish') {
  const hash=createHash('sha256').update(key).digest('hex');
  const r=spawnSync('npx',['wrangler','secret','put','OWNER_HASH'],{input:hash,stdio:['pipe','inherit','inherit']});
  process.exitCode=r.status??1;
} else if(command!=='init') throw Error('Expected init, copy or publish');
