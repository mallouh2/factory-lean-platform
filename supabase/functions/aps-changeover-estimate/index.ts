import {createChangeoverEstimateHandler} from './handler.mjs';

declare const Deno:{env:{get(key:string):string|undefined};serve(fn:(request:Request)=>Promise<Response>):void};

Deno.serve(createChangeoverEstimateHandler({url:Deno.env.get('SUPABASE_URL'),
  key:Deno.env.get('SUPABASE_ANON_KEY'),service:Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}));
