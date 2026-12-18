import test from "node:test";
import assert from "node:assert/strict";
import {pathOf,edit,frontmatter,vault} from "./notes.js";
import {scan} from "./index-cache.js";
import {createHash} from "node:crypto";

function fixture() {
  const store = new Map();
  const env = {PREFIX:"vault/",NOTES:{
    get:async key=>store.get(key),
    list:async ({prefix})=>({objects:[...store.values()].filter(o=>o.key.startsWith(prefix))}),
    async put(key,body,{onlyIf}={}) {
      const old = store.get(key);
      if(onlyIf?.etagDoesNotMatch==="*" && old) return null;
      if(onlyIf?.etagMatches && old?.etag!==onlyIf.etagMatches)return null;
      const item={key,size:body.length,etag:createHash("md5").update(body).digest("hex"),
        text:async()=>body,json:async()=>JSON.parse(body),uploaded:new Date()};
      store.set(key,item);
      return item;
    }
  }};
  return {env,notes:vault(env),store};
}

test("Markdown only, no traversal, sync state or plugin access",()=>{
  for(const id of ["/x.md","../x.md","a/../x.md","a//x.md",".nib/plugins/x.md","x/.git/y.md",".nib-sync/head.json","x\\y.md","a.js","x/node_modules/a.md"])assert.throws(()=>pathOf(id));
  assert.equal(pathOf("日記/メモ.md"),"日記/メモ.md");
});
test("partial edits are unambiguous and literal",()=>{
  assert.equal(edit("hi world",{action:"replace",find:"hi",content:"$&"}),"$& world");
  assert.throws(()=>edit("aa",{action:"replace",find:"a",content:"b"}));
});
test("frontmatter preserves body and unedited fields",()=>{
  const text=edit("---\ntitle: A\nstate: old\n---\n# Test",{action:"properties",properties:{state:null,tags:["x"]}});
  assert.deepEqual(frontmatter(text).properties,{title:"A",tags:["x"]});
  assert.equal(frontmatter(text).body,"# Test");
  assert.equal(frontmatter(edit("body",{action:"properties",properties:{done:true}})).properties.done,true);
});
test("conditional create and edit, saved version and change notification",async()=>{
  const {notes,store}=fixture();
  const id="a.md";
  const first=await notes.put(id,"A");
  await assert.rejects(notes.put(id,"B"));
  const before=store.get("vault/.nib-sync/head.json").etag;
  const update={id,if_match:first.etag,action:"append",content:"B"};
  await notes.update(update);
  await assert.rejects(notes.update(update));
  assert.notEqual(store.get("vault/.nib-sync/head.json").etag,before);
  assert.equal((await notes.history(id,first.etag)).text,"A");
  assert.equal((await notes.fetchPage(id)).text,"AB");
  await notes.comment(id,"Question");
  assert.equal((await notes.thread(id)).comments[0].text,"Question");
  assert.equal((await notes.pages()).length,1);
});
test("search resumes and invalidates changed or deleted notes",async()=>{
  const {env,notes,store}=fixture();
  for(let i=0;i<30;i++)await notes.put(i+".md","a");
  const query=cursor=>scan(env,notes,{cursor,limit:100},(o,t)=>t==="a"&&o);
  assert.equal((await query(0)).next_cursor,25);
  assert.equal((await query(25)).results.length,5);
  assert.equal((await query(0)).results.length,30);
  store.delete("vault/0.md");
  await env.NOTES.put("vault/1.md","b");
  assert.equal((await query(0)).results.length,28);
});
