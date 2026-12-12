export const financialAmount=/^(0|[1-9]\d{0,17})(?:\.\d{1,12})?$/;
const day=86400000;
const dateOnly=/^20\d\d-\d\d-\d\d$/;
const dateString=value=>value.toISOString().slice(0,10);

export function financialPeriodStart(effective,cadence,index){
  if(!dateOnly.test(effective)) return '';
  const date=new Date(`${effective}T00:00:00.000Z`);
  if(!Number.isFinite(date.valueOf())||dateString(date)!==effective) return '';
  if(cadence==='weekly') return dateString(new Date(+date+index*7*day));
  if(cadence!=='monthly') return '';
  const month=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+index,1));
  const end=new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0)).getUTCDate();
  month.setUTCDate(Math.min(end,date.getUTCDate()));
  return dateString(month);
}
