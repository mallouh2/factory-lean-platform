import {notFound} from 'next/navigation';
import ChangeoverDemo from '@/features/ChangeoverDemo';

export default async function Page({searchParams}:{searchParams:Promise<{lang?:string;view?:string;case?:string}>}) {
  if(process.env.NODE_ENV!=='development' || process.env.SUPABASE_PUBLISHABLE_KEY!=='local-preview-public-not-a-hosted-key'
    || !/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.SUPABASE_URL??'')) notFound();
  const {lang,view,case:review}=await searchParams;
  return <ChangeoverDemo lang={lang==='ar'?'ar':'en'} view={view==='restart'?'restart':view==='planning'?'planning':'matrix'}
    walkthrough={review==='lifecycle'}/>;
}
