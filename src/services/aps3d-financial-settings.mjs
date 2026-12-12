import {assessInventoryCapital} from './aps3d-capital.mjs';
import {financialAmount} from '../utils/financial-inputs.mjs';

const day=86400000;
const stamp=date=>`${date}T00:00:00.000Z`;
const supportedId=/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,115}$/;

export function estimateNativeInventory(factory,snapshot){
  const revision=snapshot.active;
  const settings=revision?.input;
  if(!settings) return {classification:'unknown',known:null,missing:['configuration']};
  if(settings.ownedBalances!==true) return {classification:'unknown',known:null,missing:['ownership']};
  const positionKeys=new Set();
  const events=[];
  const missing=['unreconciled-custody'];
  const omitted={missingCost:0,unknownQuantity:0};
  if(snapshot.positions.length>300) missing.push('truncated');
  const date=snapshot.today, at=stamp(date);
  const next=new Date(Date.parse(at)+day).toISOString();
  const ref={factory,source:'financial-settings',revision:String(revision.revision),approval:revision.actor_id,availableAt:at};
  const costs=new Map(settings.costs.filter(cost=>cost.effective<=date).map(cost=>[`${cost.kind}/${cost.item}/${cost.unit}`,cost]));
  for(const position of snapshot.positions.slice(0,300)){
    const {stage,id,item,unit,quantity,source}=position;
    if(!['raw','finished','wip','transit'].includes(stage)||![id,item,unit,source].every(value=>typeof value==='string'&&supportedId.test(value))||
      typeof quantity!=='string'||!financialAmount.test(quantity)){
      omitted.unknownQuantity++;
      continue;
    }
    if(/^0(?:\.0+)?$/.test(quantity)) continue;
    const key=`${stage}/${id}`;
    if(positionKeys.has(id)) return {classification:'unknown',known:null,missing:['duplicate-position']};
    positionKeys.add(id);
    // Moving an owned position into a new stage requires a new position in the
    // protected source, including a corresponding debit from the previous one.
    const kind={raw:'material',finished:'product',wip:'wip',transit:'material'}[stage];
    const cost=costs.get(`${kind}/${item}/${unit}`);
    if(!cost) omitted.missingCost++;
    events.push({...ref,source,id:key,claim:key,at,order:events.length,kind:'opening',state:'actual',quantity,
      slice:{id:key,item,unit,pool:`${stage}/${item}`,stage,...(stage==='wip'?{run:id}:{})},
      ownership:{...ref,state:'owned',effectiveAt:stamp(settings.effective)},
      cost:cost?{...ref,source:'authorized-unit-cost',status:'estimate',currency:settings.currency,
        basis:'per-stock-unit',amount:cost.value,recognizedAt:at,validFrom:stamp(cost.effective),expiresAt:stamp(settings.end)}:null});
  }
  if(omitted.missingCost) missing.push('cost');
  if(omitted.unknownQuantity) missing.push('quantity');
  if(!events.some(event=>event.cost)) return {classification:'unknown',known:null,missing,omitted};
  const value=assessInventoryCapital({factory,currency:settings.currency,start:at,asOf:at,end:next,events,ceilings:[],coverage:null});
  return {classification:'authorized-estimate',known:value.current.known,currency:settings.currency,missing,omitted};
}
