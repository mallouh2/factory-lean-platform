import {NextResponse} from 'next/server';

export const changeoverHeaders = {'Cache-Control':'private, no-store'};

export function changeoverError(error:string,status:number) {
  return NextResponse.json({error},{status,headers:changeoverHeaders});
}

export function changeoverRpcUnavailable(error:{code:string;message:string}|null) {
  return error?.code === 'PGRST202' || (error?.code === '42501'
    && error.message === 'Public RPC execution not granted'
    && process.env.SUPABASE_PUBLISHABLE_KEY === 'local-preview-public-not-a-hosted-key'
    && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.SUPABASE_URL ?? ''));
}
