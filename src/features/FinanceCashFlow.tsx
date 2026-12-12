type Amount=string|null;
type Period={start:string;end:string;opening:Amount;closing:Amount;minimum:Amount;inflows:Amount;obligations:Amount};
export type Liquidity={status:string;currency?:string;opening?:Amount;reserve?:Amount;budgetConfigured?:boolean;
  lowest?:Amount;cashHeadroom?:Amount;affordability?:Amount;reserveShortfall?:Amount;fundingGap?:Amount;
  firstReserve?:string|null;firstNegative?:string|null;today?:string;periods:Period[];missing:string[]};
type Translate=(key:string)=>string;

function BalanceChart({result,t,money}: {result:Liquidity;t:Translate;money:(value?:Amount)=>React.ReactNode}){
  const dates=result.periods;
  // The API provides exact values and all financial decisions. Number is used
  // solely to position the lines in this visual approximation.
  const values=dates.flatMap(row=>[Number(row.closing),Number(row.minimum)]);
  const reserve=Number(result.reserve);
  const bottom=Math.min(reserve,...values),top=Math.max(reserve,...values);
  const spread=top-bottom;
  const y=(n:number)=>spread===0?50:88-(n-bottom)*76/spread;
  const x=(i:number)=>8+84*i/Math.max(1,dates.length-1);
  const series=(key:'closing'|'minimum')=>dates.map((row,i)=>{
    const top=y(Number(row[key]));
    return <span key={row.start} className={`cash-chart-dot cash-chart-${key}`} style={{left:`${x(i)}%`,top:`${top}%`}}/>;
  });
  return <figure className="cash-chart">
    <figcaption>{t('cashFlowBalances')}</figcaption>
    <div className="cash-chart-legend"><span><i className="cash-chart-closing"/>{t('cashFlowEnd')}</span><span><i className="cash-chart-minimum"/>{t('cashFlowMinimum')}</span><span><i className="cash-chart-reserve"/>{t('cashFlowReserve')} {money(result.reserve)}</span></div>
    <div className="cash-chart-plot" aria-hidden="true" dir="ltr">
      <span className="cash-chart-rule cash-chart-reserve" style={{top:`${y(reserve)}%`}}/>
      {dates.map((row,i)=><span className="cash-chart-span" key={row.start} style={{left:`${x(i)}%`,top:`${y(Number(row.closing))}%`,height:`${Math.max(0,y(Number(row.minimum))-y(Number(row.closing)))}%`}}/>)}
      {series('closing')}{series('minimum')}
    </div>
    <div className="cash-chart-dates" dir="ltr"><bdi>{dates[0].start}</bdi>{dates.length>1&&<bdi>{dates.at(-1)?.start}</bdi>}</div>
  </figure>;
}

export function FinanceCashFlow({result,t,lang,onRefresh}: {result:Liquidity;t:Translate;lang:string;onRefresh?:()=>void}){
  const complete=['within-reserve','below-reserve','negative'].includes(result.status);
  const warning=result.status==='negative'?'negative':result.status==='below-reserve'?'reserve':'';
  const money=(value?:Amount)=>{
    if(value==null) return t('financeUnknown');
    const [whole,fraction]=value.split('.');
    const grouped=whole.replace(/\B(?=(\d{3})+$)/g,lang==='ar'?'٬':',');
    return <bdi dir="ltr">{grouped}{fraction?'.'+fraction:''} {result.currency}</bdi>;
  };
  const metric=(key:string,value?:Amount)=><div key={key}><span>{t(key)}</span><strong>{money(value)}</strong></div>;
  const period=result.periods.find(row=>row.start===(warning==='negative'?result.firstNegative:result.firstReserve));
  return <section id="cash-flow" className="cash-flow" aria-labelledby="cash-flow-title">
    <h3 id="cash-flow-title">{t('cashFlow')}</h3>
    <div className="finance-summary cash-flow-metrics">
      {metric('cashFlowOpening',result.opening)}{metric('cashFlowLowest',result.lowest)}
      {metric('cashFlowPurchasing',result.affordability)}{metric('cashFlowReserve',result.reserve)}
    </div>
    {!complete&&<div className="cash-flow-notice" role="status">
      <p>{t(`cashFlowState_${result.status}`)}</p>
      {result.status==='incomplete'&&result.missing.length>0&&<p>{result.missing.map(key=>t(`cashFlowMissing_${key}`)).join(' · ')}</p>}
      {onRefresh&&<button type="button" onClick={onRefresh}>{t('cashFlowRefresh')}</button>}
    </div>}
    {warning&&<div className="cash-flow-notice" data-severity={warning} role="status">
      <strong>{t(`cashFlowWarning_${warning}`)}</strong>
      {period&&<> · <bdi dir="ltr">{period.start}</bdi></>}
      {warning==='negative'&&result.firstReserve!==result.firstNegative&&<p>{t('cashFlowFirstReserve')} <bdi dir="ltr">{result.firstReserve}</bdi></p>}
      <p>{t('cashFlowReserveGap')} {money(result.reserveShortfall)}{warning==='negative'&&<> · {t('cashFlowFundingGap')} {money(result.fundingGap)}</>}</p>
      <p>{t('cashFlowReviewFunding')}</p>
    </div>}
    {complete&&<><p className="muted">{t('cashFlowTiming')} {t(result.budgetConfigured?'cashFlowBudgetApplied':'cashFlowBudgetMissing')}</p>
      <BalanceChart result={result} t={t} money={money}/></>}
    {!!result.periods.length&&<details className="finance-section">
      <summary>{t('cashFlowDetails')}</summary>
      <div className="cash-flow-periods">
        {result.periods.map(row=><section key={row.start} className="finance-row" aria-label={row.start}>
          <strong><bdi dir="ltr">{row.start} – {row.end}</bdi></strong>
          <dl>{([
            ['cashFlowOpening',row.opening],['finance_inflows',row.inflows],['cashFlowObligations',row.obligations],
            ['cashFlowEnd',row.closing],['cashFlowMinimum',row.minimum],
          ] as const).map(([key,value])=><div key={key}><dt>{t(key)}</dt><dd>{money(value)}</dd></div>)}</dl>
        </section>)}
      </div>
    </details>}
  </section>;
}
