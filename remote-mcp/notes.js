import {parseDocument, stringify} from "yaml";

const LIMIT = 1024 * 1024;
const encoder = new TextEncoder();
export function pathOf(id) {
  if (typeof id !== "string" || !id.trim() || id.length > 700 ||
      /[\\\x00-\x1f\x7f]/.test(id) ||
      id.split("/").some(s => !s || s !== s.trim() || s.startsWith(".") || ["node_modules","target"].includes(s))) {
    throw Error("Use a relative Markdown path without hidden folders.");
  }
  if (!/\.(md|markdown)$/i.test(id)) throw Error("Only Markdown paths are allowed.");
  return id;
}
export function frontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
  if (!match || match.index !== 0) return {body:text, properties:{}};
  const doc = parseDocument(match[1],{uniqueKeys:true});
  if(doc.errors.length) throw Error("Invalid YAML frontmatter.");
  const properties = doc.toJS({maxAliasCount:0}) ?? {};
  if (typeof properties !== "object" || Array.isArray(properties)) throw Error("Expected a YAML mapping.");
  return {body:text.slice(match[0].length),properties,doc};
}
export function edit(text, op) {
  if(op.action==="properties") {
    const {body,doc} = frontmatter(text);
    if (!op.properties) throw Error("Specify properties.");
    const updated = doc ?? parseDocument("{}");
    for(const [key,value] of Object.entries(op.properties)) {
      if(["__proto__","prototype","constructor"].includes(key)) throw Error("Invalid key.");
      if(value===null) updated.delete(key); else updated.set(key,value);
    }
    return "---\n"+(doc ? updated.toString() : stringify(updated.toJS()))+"---\n"+body;
  }
  if(typeof op.content!=="string") throw Error("Specify content.");
  if(op.action==="append") return text + op.content;
  if(op.action==="replace_all") return op.content;
  if(!op.find || text.split(op.find).length!==2) throw Error("The selection must occur exactly once.");
  return text.replace(op.find,()=>op.content);
}
export function vault(env) {
  const bucket = env.NOTES, prefix = env.PREFIX;
  const internal = prefix+".nib-sync/";
  const key = id => prefix+pathOf(id);
  async function fetchPage(id) {
    const item = await bucket.get(key(id));
    if (!item) throw Error("Note not found.");
    if (item.size>LIMIT) throw Error("Note exceeds 1 MiB.");
    return {id,etag:item.etag,modified:item.uploaded,text:await item.text()};
  }
  async function pages(folder="") {
    const base = folder ? pathOf(folder.replace(/\/$/,"")+"/_.md").slice(0,-4) : "";
    const result = [];
    let cursor;
    do {
      const batch = await bucket.list({prefix:prefix+base,cursor});
      for (const o of batch.objects) {
        const id = o.key.slice(prefix.length);
        if(!/\.(md|markdown)$/i.test(id)) continue;
        try {pathOf(id)} catch {continue}
        result.push({id,title:id.split("/").at(-1).replace(/\.(md|markdown)$/i,""),etag:o.etag,size:o.size,modified:o.uploaded});
      }
      cursor = batch.truncated ? batch.cursor : undefined;
    } while(cursor);
    return result;
  }
  async function put(id,text,etag) {
    if(encoder.encode(text).length>LIMIT) throw Error("Note exceeds 1 MiB.");
    const saved = await bucket.put(key(id),text,{
      onlyIf:etag ? {etagMatches:etag} : {etagDoesNotMatch:"*"},
      httpMetadata:{contentType:"text/markdown; charset=utf-8"}
    });
    if(!saved) throw Error("Already exists or changed. Fetch the latest version before retrying.");
    const marker = JSON.stringify({rev:crypto.randomUUID(),at:new Date().toISOString(),device:"Nib MCP"});
    try {await bucket.put(internal+"head.json",marker,{httpMetadata:{contentType:"application/json"}})}
    catch {return {id,etag:saved.etag,warning:"Saved, but notification failed. Do not retry the edit. Run full sync."}}
    return {id,etag:saved.etag};
  }
  async function update(op) {
    const old = await fetchPage(op.id);
    if(old.etag!==op.if_match) throw Error("Stale ETag. Fetch again.");
    const next = edit(old.text,op);
    if(next===old.text) return {id:op.id,etag:old.etag};
    await bucket.put(internal+"revisions/"+op.id+"/"+old.etag,old.text);
    return put(op.id,next,old.etag);
  }
  const comments = id=>internal+"comments/"+pathOf(id)+"/";
  async function comment(id,text) {
    await fetchPage(id);
    const ref = Date.now()+"-"+crypto.randomUUID();
    await bucket.put(comments(id)+ref,JSON.stringify({id:ref,text,at:new Date().toISOString()}));
    return {id:ref};
  }
  async function thread(id,cursor) {
    const batch = await bucket.list({prefix:comments(id),limit:20,cursor});
    return {comments:await Promise.all(batch.objects.map(async o=>(await bucket.get(o.key)).json())),next_cursor:batch.cursor};
  }
  async function history(id,etag) {
    const base = internal+"revisions/"+pathOf(id)+"/";
    if(etag) {
      if(!/^[a-f0-9]{32}$/i.test(etag)) throw Error("Invalid version.");
      const o=await bucket.get(base+etag);
      if(!o) throw Error("No such version.");
      return {id,etag,text:await o.text()};
    }
    return (await bucket.list({prefix:base})).objects.map(o=>({etag:o.key.slice(base.length),saved:o.uploaded}));
  }
  return {pages,fetchPage,put,update,thread,comment,history};
}
