import { NextRequest, NextResponse } from 'next/server';
import { authenticatedClient, authorize, verifyOrigin } from '@/services/authorization';
import { historyError, historyUuid } from '@/services/history-response';
import {changeoverHeaders as headers,changeoverError as responseError,changeoverRpcUnavailable as temporarilyUnavailable} from '@/services/changeover-response';
import type { ChangeoverSettings } from '@/types/changeover-settings';

export async function GET(request: NextRequest) {
  try {
    const factory = historyUuid(request.nextUrl.searchParams.get('factory'));
    const context = await authenticatedClient();
    await authorize(factory,'factory','view',context);
    await authorize(factory,'lean','view',context);
    const { data, error } = await context.db.rpc('aps_changeover_settings_read',{p_factory:factory});
    if (temporarilyUnavailable(error)) {
      return NextResponse.json({ available:false },{headers});
    }
    if (error) throw error;
    return NextResponse.json({ available:true, settings:data },{headers});
  } catch (error) {
    return historyError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    verifyOrigin(request);
    const factory = historyUuid(request.nextUrl.searchParams.get('factory'));
    const context = await authenticatedClient();
    await authorize(factory,'factory','edit',context);
    await authorize(factory,'lean','view',context);
    await authorize(factory,'lean_standards','edit',context);
    const body = await request.json().catch(()=>null);
    if (!body || !Number.isSafeInteger(body.revision) || body.revision < 0
      || !Number.isSafeInteger(body.reviewDays) || body.reviewDays < 1 || body.reviewDays > 2_147_483_647
      || !['manual','assisted'].includes(body.mode) || typeof body.line !== 'string') {
      return responseError('changeoverSettingsInvalid',400);
    }
    const line = historyUuid(body.line).toLowerCase();
    const read = async () => context.db.rpc('aps_changeover_settings_read',{p_factory:factory});
    const {data,error:readError} = await read();
    if (temporarilyUnavailable(readError)) return responseError('changeoverUnavailable',503);
    if (readError) throw readError;
    const settings = data as ChangeoverSettings;
    // Only pilot preferences are writable until evidence and advisory reads are installed.
    if (settings.planning_enabled || settings.automatic_opt_in || settings.adoption_mode === 'automatic') {
      return responseError('changeoverSettingsRestricted',409);
    }
    const replay = (current: ChangeoverSettings) =>
      current.revision === body.revision + 1 && !current.planning_enabled && !current.automatic_opt_in
      && current.line_id === line && current.adoption_mode === body.mode && current.review_days === body.reviewDays;
    if (replay(settings)) return NextResponse.json({settings},{headers});
    if (settings.revision !== body.revision) return responseError('changeoverSettingsStale',409);
    const saved = await context.db.rpc('aps_changeover_settings_save',{
      p_factory:factory,p_expected:body.revision,p_line:line,p_enabled:false,p_mode:body.mode,p_opt_in:false,
      p_review_days:body.reviewDays,p_time_policy:settings.time_policy_version??null,p_scrap_policy:settings.scrap_policy_version??null,
    });
    if (saved.error?.code === '40001') {
      const current = await read();
      if (current.error) throw current.error;
      if (replay(current.data)) return NextResponse.json({settings:current.data},{headers});
      return responseError('changeoverSettingsStale',409);
    }
    if (saved.error?.code === '22023') return responseError('changeoverLineInvalid',400);
    if (saved.error) throw saved.error;
    return NextResponse.json({settings:saved.data},{headers});
  } catch (error) {
    if (error instanceof Error && error.message === 'invalid_origin') return responseError('permissionError',403);
    return historyError(error);
  }
}
