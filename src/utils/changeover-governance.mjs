export function changeoverGovernanceResponse(data) {
  // Older schemas serialize exact quantities as numbers. Never reformat their rounded values.
  if(!data || !Object.hasOwn(data,'policy_heads')) return {available:false};
  const standards=data.standards.map(({id,revision,metric,value,unit,effective_at})=>{
    if(typeof value!=='string') throw new Error('Invalid exact standard quantity');
    return {id,revision,metric,value,unit,effective_at};
  });
  return {available:true,policyHeads:data.policy_heads,standards};
}
