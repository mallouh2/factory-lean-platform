import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import {confirmImportFile,historyFields,historyPreview,parseHistoryFile,suggestHistorySheet} from '../src/services/aps3b-import.mjs';

const products=[
  {id:'base',code:'PIPE',unit:'meter'},
  {id:'cut',code:'PIPE-6M',unit:'piece',parent:'base',length:'6'},
  {id:'other',code:'OTHER',unit:'kg'},
];
const context={products,native:[],today:'2026-12-06',asOf:'2026-12-06T10:00:00Z',canApprove:false};
const settings={sheet:'CSV',grain:'week',source:'old-system',start:'2025-01-06',end:'2025-02-02',aliases:{},
  mapping:Object.fromEntries(historyFields.map((key,i)=>[key,i]))};
const sourceRow=(patch={})=>historyFields.map(key=>({
  record_id:'A',product:'PIPE',date:'2025-01-06',quantity:'20',unit:'meter',state:'positive',...patch
})[key]??'');
const csv=rows=>Buffer.from([historyFields,...rows.map(sourceRow)].map(row=>row.join(',')).join('\n'));
const preview=async(rows,setup={},facts={})=>historyPreview(await parseHistoryFile('data.csv',csv(rows)),
  {...settings,...setup},{...context,...facts});

test('suggests unique headers, exact product codes and evidenced cadence without asserting coverage',async()=>{
  const bytes=Buffer.from([
    'Order Reference,SKU,Period Start,الكمية,UOM,Observation State',
    'A,PIPE,2025-01-06,15,m,positive',
    'B,pipe,2025-01-13,20,m,positive',
    'C,OTHER,2025-01-20,12,kg,positive',
  ].join('\n'));
  const [sheet]=(await parseHistoryFile('archive.csv',bytes)).sheets;
  const result=suggestHistorySheet(sheet,products);
  assert.deepEqual(result.mapping,{record_id:0,product:1,date:2,quantity:3,unit:4,state:5});
  assert.deepEqual(result.matches.map(match=>match.product),['base',null,'other']);
  assert.deepEqual([result.first,result.last,result.grain],['2025-01-06','2025-01-20','week']);
  assert.equal(Object.hasOwn(result,'coverage'),false);
  const uncertain=suggestHistorySheet({...sheet,headers:[...sheet.headers,'Product code'],
    source:sheet.source.slice(0,2)},products);
  assert.equal(Object.hasOwn(uncertain.mapping,'product'),false);
  assert.equal(uncertain.grain,'');
});

test('keeps positive, verified zero, explicit missing, inferred gaps and censored evidence distinct',async()=>{
  const result=await preview([
    {},{record_id:'B',date:'2025-01-13',quantity:'0',state:'zero',completeness:'complete',notes:'Closed weekly Sales report'},
    {record_id:'C',date:'2025-01-20',quantity:'',state:'missing'},
    {record_id:'D',date:'2025-01-27',quantity:'5',state:'censored',notes:'Verified unavailable'},
  ]);
  assert.deepEqual(result.counts,{accepted:4,mapping:0,rejected:0,duplicate:0});
  assert.deepEqual(result.totals,[['meter','20']]);
  assert.deepEqual(result.gaps,[{product:'base',start:'2025-01-20',end:'2025-01-27'}]);
  const unverified=await preview([{quantity:'0',state:'zero'}]);
  assert.equal(unverified.counts.rejected,1);
});

test('enforces exact product and unit, including an integral reverse conversion for a fixed cut SKU',async()=>{
  const result=await preview([
    {product:'Archive-6m',quantity:'18'}, {record_id:'B',product:'PIPE-6M',date:'2025-01-13',quantity:'19'},
    {record_id:'C',unit:'piece'}, {record_id:'D',product:'Unknown'},
  ],{aliases:{'Archive-6m':'cut'}});
  assert.deepEqual([result.rows[0].product,result.rows[0].unit,result.rows[0].quantity],['cut','piece','3']);
  assert.equal(result.rows[1].disposition,'rejected');
  assert.equal(result.rows[2].disposition,'rejected');
  assert.equal(result.rows[3].disposition,'mapping');
});

test('surfaces exact duplicates, conflicting revisions and native or imported overlap',async()=>{
  const first=await preview([{}, {}, {quantity:'21'}]);
  assert.deepEqual(first.counts,{accepted:1,mapping:0,rejected:1,duplicate:1});
  const repeated=await preview([{}],{},{
    importKeys:[{record:'A',revision:1,signature:['base','week','2025-01-06','2025-01-13',null,'meter','20','0',
      'positive','',null,null,'unknown']}],
  });
  assert.equal(repeated.counts.duplicate,1);
  assert.equal(repeated.ready,false);
  const sameBucket=await preview([{record_id:'new'}],{},{
    otherCoverage:[{product:'base',source:'old-system',grain:'week',record:'A',date:'2025-01-06',end:'2025-01-13'}],
  });
  assert.ok(sameBucket.rows[0].issues.includes('historyImportOverlap'));
  const native=await preview([{}],{},{native:[
    {product:'base',booked:'2025-01-10',revisions:[],due:null,id:'native',order:'SO-1'},
  ]});
  assert.ok(native.rows[0].issues.includes('historyNativeOverlap'));
});

test('monthly totals retain their original granularity, and a correction replaces rather than adds',async()=>{
  const monthly=await preview([{date:'2025-01-01',quantity:'120'}],{grain:'month',start:'2025-01-01',end:'2025-02-28'});
  assert.deepEqual([monthly.rows.length,monthly.rows[0].grain,monthly.rows[0].end], [1,'month','2025-02-01']);
  assert.deepEqual(monthly.gaps,[{product:'base',start:'2025-02-01',end:'2025-03-01'}]);
  const amended=await preview([
    {quantity:'100',state:'confirmed',revision:'1'},
    {quantity:'80',state:'amended',revision:'2',date:'2025-01-07',shipped:'30'},
    {quantity:'80',state:'cancelled',revision:'3',date:'2025-01-08',shipped:'30'},
  ],{grain:'event'});
  assert.equal(amended.counts.accepted,3);
  assert.deepEqual(amended.totals,[['meter','30']]);
});

test('reparses the exact file and selected mapping and blocks synthetic and modified source rows',async()=>{
  const bytes=csv([{}, {record_id:'B',date:'2025-01-13'}]);
  const review=await preview([{}, {record_id:'B',date:'2025-01-13'}]);
  await confirmImportFile('data.csv',bytes,settings,review.rows);
  await assert.rejects(confirmImportFile('data.csv',csv([{}, {record_id:'B',date:'2025-01-13',quantity:'21'}]),
    settings,review.rows),/historyReviewChanged/);
  await assert.rejects(confirmImportFile('data.csv',csv([{record_id:'SYNTHETIC-A'}]),settings,review.rows),/historySynthetic/);
  await assert.rejects(confirmImportFile('data.csv',bytes,{...settings,mapping:{...settings.mapping,quantity:1}},
    review.rows),/historyMappingInvalid/);
});

test('uses Excel cell values and preserves an unsupported formula as an actionable row issue',async()=>{
  const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Evidence');
  sheet.addRow(historyFields);
  sheet.addRow(sourceRow({quantity:{formula:'10+10',result:20}}));
  sheet.addRow(sourceRow({record_id:'B',date:new Date('2025-01-13T00:00:00Z')}));
  const file=await parseHistoryFile('history.xlsx',Buffer.from(await book.xlsx.writeBuffer()));
  const result=historyPreview(file,{...settings,sheet:'Evidence'},context);
  assert.deepEqual(result.counts,{accepted:1,mapping:0,rejected:1,duplicate:0});
  assert.ok(result.rows[0].issues.includes('historyCellInvalid'));
  assert.equal(result.rows[1].date,'2025-01-13');
});

test('reports physical source rows through blank lines and quoted multiline values',async()=>{
  const file=await parseHistoryFile('history.csv',Buffer.from('id,notes\r\n\r\nA,"line 1\r\nline 2"\r\nB,done\r\n'));
  assert.deepEqual(file.sheets[0].source,[
    {number:3,cells:['A','line 1\r\nline 2']},
    {number:5,cells:['B','done']},
  ]);
});
