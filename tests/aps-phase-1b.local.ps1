param([switch]$Installed)

$ErrorActionPreference = 'Stop'

$repo = Join-Path $PSScriptRoot '..'
$pg = 'D:/FactoryLean/Preview/review-20261108/pgsql/bin/psql.exe'
$arguments = @('-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1',
  '-p', '29719', '-U', 'quality_fixture', '-d', 'factory_lean_quality_local')
$migration = Get-Content -Raw -LiteralPath (Join-Path $repo 'supabase/migrations/20261125110000_aps_combined_order_execution.sql')
$fixture = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'aps-combined-order-foundation.local.sql')

if ($migration -notmatch '(?is)\Abegin;.+commit;\s*\z' -or $fixture -notmatch '(?is)\Abegin;|\r?\nbegin;') {
  throw 'Unexpected migration or fixture transaction boundary'
}
$guard = @'
begin;
set local lock_timeout='5s';
set local statement_timeout='45s';
do $guard$
begin
  if inet_server_addr() is distinct from '127.0.0.1'::inet
    or inet_server_port() is distinct from 29719
    or current_database()<>'factory_lean_quality_local'
    or lower(replace(current_setting('data_directory'),chr(92),'/'))<>'d:/factorylean/preview/review-20261108/data'
    or to_regclass('private.aps_combined_order_drafts') is null
  then raise exception 'Expected the canonical local preview database'; end if;
end $guard$;
'@

$phaseCheck = if ($Installed) { 'is null' } else { 'is not null' }
$schemaGuard = @'
do $phase$
begin
  if to_regprocedure('public.aps_confirm_combined_order(uuid,uuid)') @CHECK@
  then raise exception 'Unexpected Phase 1B installation state'; end if;
end $phase$;
'@ -replace '@CHECK@', $phaseCheck
$ddl = if ($Installed) { '' } else { $migration -replace '(?i)\Abegin;' -replace '(?i)commit;\s*\z' }
$checks = $fixture -replace '(?m)^begin;\s*$'
foreach ($mode in @('legacy','manufactured')) {
  @($guard, $schemaGuard, $ddl, "set local test.aps_execution='on'; set local test.aps_posting_mode='$mode';", $checks) -join "`n" |
    & $pg @arguments
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
