// This derived index stays in the same private R2 bucket. Never return a cached
// entry unless its path AND current R2 ETag match the live listing.
export async function scan(env, notes, args, match) {
  const list = await notes.pages();
  const key = env.PREFIX + ".nib-sync/mcp-search-v1.json";
  const cached = await env.NOTES.get(key);
  const old = new Map(cached && cached.size < 6_000_000 ? await cached.json() : []);
  const next = new Map();
  let used = 0;
  for (const item of list) {
    const entry = old.get(item.id);
    if (entry?.etag === item.etag && used + item.size <= 4_000_000) {
      next.set(item.id,entry);
      used += item.size;
    }
  }
  const folder = args.folder?.replace(/\/$/, "");
  const rows = folder ? list.filter(o => o.id.startsWith(folder+"/")) : list;
  const results = [];
  let cursor = args.cursor;
  let budget = 25;
  let changed = old.size !== next.size;
  while (cursor < rows.length && results.length < args.limit) {
    const batch = [];
    for (const item of rows.slice(cursor,cursor+5)) {
      if (!next.has(item.id) && item.size <= 1048576) {
        if (!budget) break;
        budget--;
      }
      batch.push(item);
    }
    if (!batch.length) break;
    const fetched = await Promise.all(batch.map(item=>next.get(item.id) ??
      (item.size > 1048576 ? null : notes.fetchPage(item.id))));
    for (const [i,item] of batch.entries()) {
      const entry = fetched[i];
      if (!entry) results.push({id:item.id,skipped:"Over 1 MiB"});
      else {
        if (!next.has(item.id) && used + item.size <= 4_000_000) {
          next.set(item.id,{etag:entry.etag,text:entry.text});
          changed = true;
          used += item.size;
        }
        const hit = match({...item,etag:entry.etag},entry.text);
        if (hit) results.push(hit);
      }
      cursor++;
      if(results.length===args.limit)break;
    }
  }
  if (changed) {
    // Concurrent workers may have refreshed it already. A cache miss only
    // affects pagination and must never hide an otherwise successful search.
    await env.NOTES.put(key,JSON.stringify([...next]),{
      onlyIf:cached ? {etagMatches:cached.etag} : {etagDoesNotMatch:"*"}
    }).catch(()=>{});
  }
  return {results,next_cursor:cursor<rows.length?cursor:null};
}
