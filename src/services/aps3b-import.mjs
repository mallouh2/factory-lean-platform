import {createHash} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {isDeepStrictEqual} from 'node:util';
import ExcelJS from 'exceljs';
import {decimalCompare,decimalMultiply,decimalSubtract,quantityValid} from '../utils/quality-quantities.mjs';
import {cutLengthValid} from '../utils/sales-units.mjs';

export const maxHistoryFile = 256 * 1024;
export const maxHistoryRows = 250;
const maxExpanded = 4 * 1024 * 1024;
const maxColumns = 32;
export const historyFields = ['record_id','product','date','due','quantity','unit','state','revision','shipped','effective_date',
  'available_at','completeness','notes'];
export const historyGrains = ['event','day','week','month'];
export const historyDateBases = ['unknown','registration','delivery','sale','shipment'];
const states = ['positive','zero','missing','censored','exceptional','unknown','confirmed','amended','cancelled','fulfilled','unfulfilled'];
const eventStates = ['confirmed','amended','cancelled','fulfilled'];
const quantityPattern = /^\d{1,12}(?:\.\d{1,6})?$/;
const keyPattern = /^[\p{L}\p{N}][\p{L}\p{N} ._:/-]{0,99}$/u;
const units = new Map(Object.entries({m:'meter',meter:'meter',metre:'meter',pc:'piece',pcs:'piece',piece:'piece',kg:'kg'}));
const sha = data => createHash('sha256').update(data).digest('hex');
const fail = (key='historyFileInvalid') => {throw new Error(key);};
const datePattern = /^(19\d\d|20\d\d|2100)-\d{2}-\d{2}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;
export const validHistoryDate = value => typeof value==='string'&&datePattern.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;

function csvRows(input) {
  const rows=[];
  let row=[], cell='', quoted=false, closed=false, physical=1, recordStart=1;
  const field=()=>{row.push(cell);cell='';closed=false;if(row.length>maxColumns)fail();};
  const line=()=>{field();if(row.some(v=>v!==''))rows.push({number:recordStart,cells:row});
    row=[];if(rows.length>maxHistoryRows+1)fail('historyFileLimit');};
  for(let i=0;i<input.length;i++){
    const c=input[i];
    if(quoted){
      if(c==='"'&&input[i+1]==='"'){cell+='"';i++;}
      else if(c==='"'){quoted=false;closed=true;}
      else {cell+=c;if(c==='\n'||c==='\r'&&input[i+1]!=='\n')physical++;}
    }else if(c===',')field();
    else if(c==='\n'||c==='\r'){if(c==='\r'&&input[i+1]==='\n')i++;line();recordStart=++physical;}
    else if(c==='"'&&cell===''&&!closed)quoted=true;
    else if(closed||c==='"')fail();
    else cell+=c;
    if(cell.length>4000)fail('historyFileLimit');
  }
  if(quoted)fail();
  if(row.length||cell||closed)line();
  return rows;
}

// Bound decompression before handing an uploaded workbook to the existing XLSX reader.
function inspectZip(data) {
  const tail=data.lastIndexOf(Buffer.from([0x50,0x4b,0x05,0x06]));
  if(tail<0||tail+22>data.length||data.readUInt32LE(tail+4)!==0||tail+22+data.readUInt16LE(tail+20)!==data.length)fail();
  const count=data.readUInt16LE(tail+10), length=data.readUInt32LE(tail+12);
  let at=data.readUInt32LE(tail+16), expanded=0;
  if(!count||count>160||at+length!==tail||count!==data.readUInt16LE(tail+8))fail();
  const names=new Set();
  for(let i=0;i<count;i++){
    if(at+46>tail||data.readUInt32LE(at)!==0x02014b50)fail();
    const flags=data.readUInt16LE(at+8),method=data.readUInt16LE(at+10);
    const compressed=data.readUInt32LE(at+20), size=data.readUInt32LE(at+24), nameLength=data.readUInt16LE(at+28);
    const next=at+46+nameLength+data.readUInt16LE(at+30)+data.readUInt16LE(at+32);
    const local=data.readUInt32LE(at+42);
    const name=data.toString('utf8',at+46,at+46+nameLength);
    if(next>tail||flags&1||![0,8].includes(method)||names.has(name)||local+30>at||
       data.readUInt32LE(local)!==0x04034b50||/vbaProject|externalLinks|embeddings/i.test(name))fail();
    names.add(name);
    const start=local+30+data.readUInt16LE(local+26)+data.readUInt16LE(local+28);
    expanded+=size;
    if(start+compressed>data.readUInt32LE(tail+16)||expanded>maxExpanded||size>maxExpanded)fail('historyFileLimit');
    const raw=data.subarray(start,start+compressed);
    if(method===0?raw.length!==size:inflateRawSync(raw,{maxOutputLength:Math.max(1,size)}).length!==size)fail();
    at=next;
  }
  if(at!==tail||!names.has('xl/workbook.xml'))fail();
}

function cellText(cell) {
  if(cell.type===ExcelJS.ValueType.Merge)return null;
  const value=cell.value;
  if(value==null)return '';
  if(value instanceof Date){
    const iso=value.toISOString();
    return iso.endsWith('T00:00:00.000Z')&&!/[hs]/i.test(cell.numFmt??'')?iso.slice(0,10):iso;
  }
  if(typeof value==='string'||typeof value==='number')return String(value);
  // Reject computed or linked cells instead of treating a cached formula as evidence.
  return null;
}

function sheetData(name, rows) {
  const [first,...source]=rows;
  const header=first?.cells;
  if(!header?.length||header.some(v=>typeof v!=='string'||v.length>120))fail();
  const headers=header.map(v=>v.trim());
  if(!headers.some(Boolean))fail();
  if(source.some(row=>row.cells.length>headers.length&&row.cells.slice(headers.length).some(Boolean)))fail();
  return {name,headers,source};
}

export async function parseHistoryFile(name, bytes) {
  if(!bytes.length||bytes.length>maxHistoryFile)fail('historyFileLimit');
  let sheets;
  if(/\.csv$/i.test(name)){
    let input;
    try{input=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail();}
    if(input.includes('\0'))fail();
    sheets=[sheetData('CSV',csvRows(input))];
  }else if(/\.xlsx$/i.test(name)){
    try{
      inspectZip(bytes);
      const book=new ExcelJS.Workbook();
      await book.xlsx.load(bytes);
      if(!book.worksheets.length||book.worksheets.length>12)fail();
      sheets=book.worksheets.filter(sheet=>sheet.state==='visible').filter(sheet=>sheet.rowCount>0).map(sheet=>{
        if(sheet.rowCount>maxHistoryRows+1||sheet.columnCount>maxColumns)fail('historyFileLimit');
        return sheetData(sheet.name,Array.from({length:sheet.rowCount},(_,i)=>({number:i+1,
          cells:Array.from({length:sheet.columnCount},(_,j)=>cellText(sheet.getRow(i+1).getCell(j+1)))})));
      });
    }catch(error){fail(error.message==='historyFileLimit'?error.message:undefined);}
  }else fail();
  if(!sheets.length)fail();
  const sample=sheets.some(sheet=>sheet.headers.includes('factory_lean_synthetic')||
    sheet.source.some(row=>row.cells.some(cell=>typeof cell==='string'&&/^SYNTHETIC[-_]/i.test(cell.trim()))));
  return {sheets,fileHash:sha(bytes),sample};
}

const mappedCells=(cells,mapping)=>Object.fromEntries(
  Object.entries(mapping).map(([key,i])=>[key,i<cells.length?cells[i]:'']));

const headerAliases={
  record_id:['record id','source record id','order reference','معرف السجل','مرجع الطلب'],
  product:['product code','item code','sku','رمز المنتج'],
  date:['demand date','period start','observation date','تاريخ الطلب','بداية الفترة'],
  due:['due date','requested due date','تاريخ التسليم'],
  quantity:['demand quantity','qty','الكمية'],
  unit:['stock unit','unit of measure','uom','الوحدة'],
  state:['observation state','demand state','حالة الرصد'],
};
const normalizeHeader=value=>value.normalize('NFKC').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ');
function exactProduct(products,code){
  return products.filter(p=>p.code===code).reduce((first,p)=>first===undefined?p:null,undefined);
}

export function suggestHistorySheet(sheet,products){
  const mapping={};
  const normalized=sheet.headers.map(normalizeHeader);
  for(const field of historyFields){
    const names=[normalizeHeader(field),...(headerAliases[field]??[])];
    const matches=normalized.flatMap((header,index)=>names.includes(header)?[index]:[]);
    if(matches.length===1)mapping[field]=matches[0];
  }
  const values=key=>sheet.source.map(({cells})=>String(cells[mapping[key]]??'').trim());
  const dates=[...new Set(values('date').filter(validHistoryDate))].sort();
  const states=values('state').filter(Boolean).map(state=>state.toLowerCase());
  let grain='';
  if(states.length&&states.every(state=>eventStates.includes(state)))grain='event';
  else if(dates.length>=3&&states.length&&!states.some(state=>eventStates.includes(state))){
    if(dates.slice(1).every((date,index)=>endOfBucket(dates[index],'month')===date))grain='month';
    else if(dates.slice(1).every((date,index)=>endOfBucket(dates[index],'week')===date))grain='week';
    else if(dates.slice(1).every((date,index)=>endOfBucket(dates[index],'day')===date))grain='day';
  }
  const matches=[...new Set(values('product').filter(Boolean))].map(code=>({
    code,product:exactProduct(products,code)?.id??null,
  }));
  return {name:sheet.name,headers:sheet.headers,mapping,first:dates[0]??null,last:dates.at(-1)??null,grain,matches};
}

export async function confirmImportFile(name,bytes,setup,review) {
  const parsed=await parseHistoryFile(name,bytes);
  if(parsed.sample)fail('historySynthetic');
  const sheet=parsed.sheets.find(value=>value.name===setup?.sheet);
  const mapping=setup?.mapping;
  if(!sheet||!mapping||!Array.isArray(review)||review.length>maxHistoryRows||
     Object.keys(mapping).some(key=>!historyFields.includes(key))||
     Object.values(mapping).some(index=>!Number.isInteger(index)||index<0||index>=sheet.headers.length)||
     new Set(Object.values(mapping)).size!==Object.keys(mapping).length||
     ['record_id','product','date','quantity','unit','state'].some(key=>!Object.hasOwn(mapping,key)))fail('historyMappingInvalid');
  const rows=sheet.source.filter(row=>row.cells.some(value=>value!==''&&value!==undefined));
  const checked=new Map(review.map(row=>[row.number,row.original]));
  if(checked.size!==rows.length||review.length!==rows.length||
    rows.some(row=>!isDeepStrictEqual(mappedCells(row.cells,mapping),checked.get(row.number))))fail('historyReviewChanged');
}

function normalizedAmount(amount, label, product) {
  const input=units.get(label.toLowerCase());
  if(!input||!quantityPattern.test(amount))return null;
  if(input===product.unit)return Number(amount)===0?'0':quantityValid(amount,input)?decimalSubtract(amount,'0'):null;
  if(input!=='meter'||product.unit!=='piece'||!product.parent||!cutLengthValid(product.length))return null;
  const scaled=value=>BigInt(decimalMultiply(value,'1000000'));
  const dividend=scaled(amount), divisor=scaled(product.length);
  return dividend%divisor===0n?(dividend/divisor).toString():null;
}

function endOfBucket(start,grain) {
  const d=new Date(start+'T00:00:00Z');
  if(grain==='month'){
    if(d.getUTCDate()!==1)return null;
    d.setUTCMonth(d.getUTCMonth()+1);
  }else{
    if(grain==='week'&&d.getUTCDay()!==1)return null;
    d.setUTCDate(d.getUTCDate()+(grain==='week'?7:1));
  }
  return d.toISOString().slice(0,10);
}

export function historyPreview(file, setup, context) {
  const sheet=file.sheets.find(value=>value.name===setup.sheet);
  const {grain,mapping,aliases,source,start,end}=setup;
  if(!sheet||!historyGrains.includes(grain)||typeof source!=='string'||!keyPattern.test(source)||
     setup.dateBasis!==undefined&&!historyDateBases.includes(setup.dateBasis)||
     !validHistoryDate(start)||!validHistoryDate(end)||start>end||end>context.today||
     !mapping||typeof mapping!=='object'||!aliases||typeof aliases!=='object'||
     Object.keys(mapping).some(key=>!historyFields.includes(key))||
     Object.values(mapping).some(n=>!Number.isInteger(n)||n<0||n>=sheet.headers.length)||
     new Set(Object.values(mapping)).size!==Object.keys(mapping).length||
     ['record_id','product','date','quantity','unit','state'].some(k=>!Object.hasOwn(mapping,k))||
     Object.entries(aliases).some(([key,id])=>!keyPattern.test(key)||typeof id!=='string'||
       !context.products.some(p=>p.id===id)))fail('historyMappingInvalid');
  const seen=new Map();
  const known=new Map((context.importKeys??[]).map(row=>[`${row.record}|${row.revision}`,row]));
  const rows=sheet.source.filter(row=>row.cells.some(value=>value!==''&&value!==undefined)).map(({number,cells})=>{
    const original=mappedCells(cells,mapping);
    const values=key=>String(original[key]??'').trim();
    const issues=[], record=values('record_id'), entered=values('product'), date=values('date'), due=values('due')||null,
      state=values('state').toLowerCase(), rev=values('revision')||'1', notes=values('notes'),
      effective=values('effective_date')||null, sourceAvailable=values('available_at')||null,
      completeness=values('completeness').toLowerCase()||'unknown';
    const product=Object.hasOwn(aliases,entered)?context.products.find(p=>p.id===aliases[entered]):exactProduct(context.products,entered);
    if(Object.values(original).some(v=>v===null)||notes.length>500)issues.push('historyCellInvalid');
    if(!keyPattern.test(record)||!/^([1-9]\d{0,5})$/.test(rev))issues.push('historyIdentityInvalid');
    if(!product)issues.push('historyProductUnresolved');
    const last=validHistoryDate(date)?endOfBucket(date,grain):null;
    if(!last||date<start||date>end||last>endOfBucket(end,'day')||due&&!validHistoryDate(due)||
       effective&&(!validHistoryDate(effective)||effective>context.today)||
       sourceAvailable&&(!timestamp.test(sourceAvailable)||!validHistoryDate(sourceAvailable.slice(0,10))||
         !Number.isFinite(Date.parse(sourceAvailable))||Date.parse(sourceAvailable)>Date.parse(context.asOf)))issues.push('historyDateInvalid');
    if(!states.includes(state)||grain!=='event'&&eventStates.includes(state)||
       setup.dateBasis==='registration'&&['amended','cancelled','fulfilled','unfulfilled'].includes(state)||
       grain==='event'&&['zero','missing'].includes(state)||['exceptional','censored','unfulfilled'].includes(state)&&!notes||
       grain!=='event'&&(due||values('shipped'))||!['complete','partial','unknown'].includes(completeness)||
       state==='zero'&&(completeness!=='complete'||!notes)||['missing','unknown','censored'].includes(state)&&completeness==='complete')
      issues.push('historyStateInvalid');
    const blank=['missing','unknown','censored'].includes(state)&&!values('quantity');
    const q=product&&!blank?normalizedAmount(values('quantity'),values('unit'),product):null;
    const shipped=product&&values('shipped')?normalizedAmount(values('shipped'),values('unit'),product):'0';
    if(product&&(!units.has(values('unit').toLowerCase())||!blank&&q===null||shipped===null||
       q!==null&&decimalCompare(shipped,q)===1||q===null&&shipped!=='0'||state==='zero'&&q!=='0'||state!=='zero'&&!blank&&q==='0'||
       ['missing','unknown'].includes(state)&&!blank||state==='fulfilled'&&Number(shipped)!==Number(q)))issues.push('historyQuantityInvalid');
    const row={number,original,record,revision:Number(rev),product:product?.id??null,code:product?.code??entered,
      unit:product?.unit??null,sourceUnit:units.get(values('unit').toLowerCase())??null,grain,date,end:last,due,quantity:q,
      shipped,state,notes,effective,sourceAvailable,completeness};
    const key=`${record}|${rev}`;
    const signature=JSON.stringify([row.product,row.grain,row.date,row.end,row.due,row.unit,row.quantity,row.shipped,row.state,row.notes,
      row.effective,row.sourceAvailable,row.completeness]);
    if(seen.has(key)){issues.push(seen.get(key)===signature?'historyDuplicate':'historyRevisionConflict');}
    else seen.set(key,signature);
    if(known.has(key))issues.push(JSON.stringify(known.get(key).signature)===signature?'historyDuplicate':'historyRevisionConflict');
    const overlaps=context.native.some(n=>n.product===row.product&&(n.id===record||n.order===record||
      [n.booked,n.due,...n.revisions.flatMap(r=>[r.knownAt?.slice(0,10),r.due?.slice(0,10)])].some(
        at=>at&&last&&(at>=date&&at<last||at===due))));
    if(overlaps)issues.push('historyNativeOverlap');
    if((context.otherCoverage??[]).some(c=>c.product===row.product&&last&&c.date<last&&c.end>date&&
        (c.source!==source||c.grain!==grain||grain!=='event'&&c.record!==record)))
      issues.push('historyImportOverlap');
    const disposition=issues.length===0?'accepted':issues.every(issue=>issue==='historyDuplicate')?'duplicate':
      issues.includes('historyProductUnresolved')?'mapping':'rejected';
    return {...row,issues,disposition};
  });
  const accepted=rows.filter(row=>row.disposition==='accepted');
  const pending=new Map(), bucketKeys=new Set();
  for(const row of accepted.sort((a,b)=>a.record.localeCompare(b.record)||a.revision-b.revision)){
    const key=`${row.record}|${row.revision-1}`;
    const previous=pending.get(key)??known.get(key);
    const bucket=`${row.product}|${row.grain}|${row.date}`;
    if(row.revision===1&&['amended','cancelled'].includes(row.state)||
       row.revision>1&&(!previous||previous.product!==row.product||previous.grain!==row.grain||
       row.date<previous.date||decimalCompare(row.shipped,previous.shipped)===-1||
       previous.state==='cancelled'&&!context.canApprove)||
       grain!=='event'&&row.revision===1&&bucketKeys.has(bucket)){
      row.issues.push('historyRevisionConflict');row.disposition='rejected';
    }else{
      bucketKeys.add(bucket);
      pending.set(`${row.record}|${row.revision}`,row);
    }
  }
  const counts=Object.fromEntries(['accepted','mapping','rejected','duplicate'].map(key=>[key,rows.filter(r=>r.disposition===key).length]));
  const current=new Map();
  for(const row of accepted)if(row.disposition==='accepted')current.set(row.record,row);
  const totals=new Map(), coverage=new Map();
  for(const row of current.values()){
    if(!['missing','censored','unknown','unfulfilled'].includes(row.state)){
      const amount=row.state==='cancelled'?row.shipped:row.quantity;
      totals.set(row.unit,decimalSubtract(totals.get(row.unit)??'0',`-${amount}`));
    }
    if(grain!=='event'&&!['missing','unknown'].includes(row.state)){
      if(!coverage.has(row.product))coverage.set(row.product,[]);
      coverage.get(row.product).push(row);
    }else if(grain!=='event'&&!coverage.has(row.product))coverage.set(row.product,[]);
  }
  const gaps=[];
  for(const [product,periods] of coverage){
    let from=start;
    for(const period of periods.sort((a,b)=>a.date.localeCompare(b.date))){
      if(from<period.date)gaps.push({product,start:from,end:period.date});
      if(from<period.end)from=period.end;
    }
    const exclusive=endOfBucket(end,'day');
    if(from<exclusive)gaps.push({product,start:from,end:exclusive});
  }
  const token=sha(JSON.stringify({file:file.fileHash,setup,rows}));
  return {rows,counts,token,totals:[...totals],gaps,sample:file.sample,
    ready:!!counts.accepted&&!counts.mapping&&!counts.rejected&&!file.sample&&!context.truncated};
}
