import {describeChangeoverEvidence} from './changeover-learning.mjs';
import {evaluateFrozenChangeover,qualificationEvidenceStatus} from './changeover-qualification.mjs';

export async function processChangeoverJobs({claim,read,publish,finish,
  evaluate=evaluateFrozenChangeover, evidenceStatus=qualificationEvidenceStatus}) {
  const jobs=await claim();
  for(const job of jobs) {
    let result, retry=false;
    try {
      const input=await read(job.lease);
      result={state:input.state};
      if(input.state==='ready') {
        result.learning=describeChangeoverEvidence(input.live,[job.metric])[job.metric];
        if(input.qualification) {
          const evidence=evidenceStatus(input.qualification,input.live);
          const evaluation=evaluate(input.qualification);
          Object.assign(result,{evidence,evaluation});
          if(publish&&evaluation.state==='qualified'&&evidence.state==='current') {
            result.publication=await publish(job,input.actor,input.qualification.protocol.revision,evaluation);
          }
        }
      }
    } catch(error) {
      // The database checks the policy and all revisions again immediately before
      // publishing. A winning correction supersedes this generation's result.
      const stale=error?.code==='40001';
      result={state:stale?'reassessment':'retry'};
      retry=!stale;
    }
    await finish(job.lease,result,retry);
  }
  return jobs.length;
}
