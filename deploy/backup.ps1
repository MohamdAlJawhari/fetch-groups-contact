# Contact Export: daily database backup (T39). Run from Windows Task Scheduler (see deploy/README.md).
# The password comes from %APPDATA%\postgresql\pgpass.conf of the account that runs the task, never from this file.
param(
  [string]$PgBin = 'C:\Program Files\PostgreSQL\17\bin',
  [string]$Database = 'contact_export',
  [string]$User = 'postgres',
  [string]$BackupDir = 'C:\backups\contact-export',
  [string]$CopyTo = '',          # an off-server folder, e.g. \\nas\backups\contact-export (empty = skip)
  [int]$KeepDays = 14
)
$ErrorActionPreference = 'Stop'

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$file = Join-Path $BackupDir ('contact_export-{0}.dump' -f (Get-Date -Format 'yyyy-MM-dd_HHmm'))

& (Join-Path $PgBin 'pg_dump.exe') --host=localhost --username=$User --no-password --format=custom --file=$file $Database
if ($LASTEXITCODE -ne 0) {
  Remove-Item -Force -ErrorAction SilentlyContinue $file
  throw "pg_dump failed with exit code $LASTEXITCODE"
}

$cutoff = (Get-Date).AddDays(-$KeepDays)
$targets = @($BackupDir)
if ($CopyTo) {
  New-Item -ItemType Directory -Force -Path $CopyTo | Out-Null
  Copy-Item -Path $file -Destination $CopyTo
  $targets += $CopyTo
}
foreach ($dir in $targets) {
  Get-ChildItem -Path $dir -Filter 'contact_export-*.dump' |
    Where-Object { $_.LastWriteTime -lt $cutoff } |
    Remove-Item -Force
}
Write-Output "Backup written: $file"
