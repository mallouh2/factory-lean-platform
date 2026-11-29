import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundled=await build({entryPoints:['src/services/production-history.ts'],bundle:true,platform:'node',format:'cjs',write:false});
const module={exports:{}};
new Function('module','exports',bundled.outputFiles[0].text)(module,module.exports);
const {readHistoryOrderOptions}=module.exports;

test('authorized suggestions search past the first database and options pages before ranking',async()=>{
  const rows=Array.from({length:502},(_,i)=>({id:String(i).padStart(4,'0'),code:`PO-07${String(i).padStart(4,'0')}`,factory_id:'review'}));
  rows.push({id:'0502',code:'07',factory_id:'review'},{id:'0503',code:'07-EX',factory_id:'review'},
    {id:'0504',code:'PO-0001207',factory_id:'review'},{id:'0505',code:'07',factory_id:'other'});
  const reads=[];
  const db={from(table){
    assert.equal(table,'production_orders');
    let matches=rows, limit, start=0, end;
    const sort=[];
    return {
      select(columns){assert.equal(columns,'id,code');return this;},
      eq(field,value){matches=matches.filter(row=>row[field]===value);return this;},
      ilike(field,pattern){matches=matches.filter(row=>row[field].toLowerCase().includes(pattern.slice(1,-1)));return this;},
      gt(field,value){matches=matches.filter(row=>row[field]>value);return this;},
      order(field,opts){sort.push([field,opts?.ascending??true]);return this;},
      limit(value){limit=value;return this;},
      range(from,to){start=from;end=to+1;return this;},
      async abortSignal(signal){
        signal.throwIfAborted();
        reads.push(matches.length);
        matches.sort((a,b)=>{
          for (const [key,asc] of sort) {
            if (a[key]!==b[key]) return (a[key]>b[key]?1:-1)*(asc?1:-1);
          }
          return 0;
        });
        return {data:matches.slice(start,end??limit)};
      },
    };
  }};
  const search=(term,page=1)=>readHistoryOrderOptions(db,'review',term,page,new AbortController().signal);
  const first=await search(' 07 ');
  const second=await search('07',2);
  assert.deepEqual(reads,[505,5,505,5]);
  assert.equal(first.total,505);
  assert.equal(second.total,505);
  assert.deepEqual(first.rows.slice(0,2).map(row=>row.name),['07','07-EX']);
  assert.equal(new Set([...first.rows,...second.rows].map(row=>row.id)).size,100);
  const unfiltered=await search('');
  assert.ok(!unfiltered.rows.some(row=>row.id==='0504'));
  assert.deepEqual((await search('207')).rows.filter(row=>row.id==='0504'),[{id:'0504',name:'PO-0001207',name_ar:'PO-0001207'}]);
  assert.deepEqual(await search('%'),{rows:[],total:0});
});
