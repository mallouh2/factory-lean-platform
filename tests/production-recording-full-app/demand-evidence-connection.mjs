import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';

// One psql connection holds the repeatable-read cursor across every fetch.
export async function withDemandEvidenceConnection(binary,args,run,env){
  const pg=spawn(binary,args,{windowsHide:true,timeout:35000,env});
  const lines=createInterface({input:pg.stdout,crlfDelay:Infinity});
  const output=lines[Symbol.asyncIterator]();
  const marker=`end_${randomUUID()}`;
  let diagnostic='',transportError;
  pg.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-16384);});
  pg.on('error',error=>{transportError=error;});
  pg.stdin.on('error',error=>{transportError??=error;});
  const closed=new Promise(resolve=>pg.once('close',resolve));
  const query=async statement=>{
    pg.stdin.write(`${statement}\n\\echo ${marker}\n`);
    const rows=[];
    let bytes=0;
    for(;;){
      const next=await output.next();
      if(next.done){
        await closed;
        throw Error(diagnostic||transportError?.message||(pg.signalCode?'historyEvidenceTimeout':'Demand evidence read ended'));
      }
      if(next.value===marker)return rows;
      bytes+=Buffer.byteLength(next.value);
      if(bytes>9*1024*1024)throw Error('historyEvidenceLimit');
      if(next.value)rows.push(JSON.parse(next.value));
    }
  };
  try{
    const result=await run(query);
    pg.stdin.end();
    await closed;
    return result;
  }finally{
    lines.close();
    if(pg.exitCode===null&&pg.signalCode===null)pg.kill();
    await closed;
  }
}
