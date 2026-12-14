# Backup lógico local do Rotas. Executar somente em computador Windows autorizado.
# Pré-requisitos: pg_dump, pg_dumpall, pg_restore e gpg já instalados;
# PGSERVICEFILE/PGPASSFILE e um recipient GPG validado fora do Git.
# Não configure credenciais no comando, neste arquivo ou nos logs.
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$BackupRoot,
  [Parameter(Mandatory=$true)][ValidatePattern('^[A-Za-z0-9_.-]{1,80}$')][string]$PgService,
  [Parameter(Mandatory=$true)][ValidatePattern('^(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$')][string]$RecipientFingerprint
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Este script foi preparado para Windows.' }
$root = [IO.Path]::GetFullPath($BackupRoot).TrimEnd('\')
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd('\')
if ($root.Equals($repo,[StringComparison]::OrdinalIgnoreCase) -or $root.StartsWith($repo+'\',[StringComparison]::OrdinalIgnoreCase)) {
  throw 'Escolha pasta de backup externa ao repositório.'
}
if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw 'A pasta autorizada precisa existir previamente.' }
if (-not $env:PGSERVICEFILE -or -not (Test-Path -LiteralPath $env:PGSERVICEFILE -PathType Leaf)) { throw 'Configure PGSERVICEFILE localmente.' }
if (-not $env:PGPASSFILE -or -not (Test-Path -LiteralPath $env:PGPASSFILE -PathType Leaf)) { throw 'Configure PGPASSFILE localmente.' }
foreach ($program in @('pg_dump','pg_dumpall','pg_restore','gpg')) {
  if (-not (Get-Command $program -CommandType Application -ErrorAction SilentlyContinue)) { throw "Utilitário indisponível: $program. Nenhuma instalação automática realizada." }
}
$oldService = $env:PGSERVICE
$oldPassword = $env:PGPASSWORD
$env:PGSERVICE = $PgService
Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$tag = 'rotas-' + $stamp + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)
$stage = Join-Path $root ('.work-'+$tag)
$encrypted = Join-Path $root ($tag+'.zip.gpg')
$partial = $encrypted+'.partial'
$hashTemp = $encrypted+'.sha256.partial'
try {
  New-Item -ItemType Directory -Path $stage | Out-Null
  # Remove permissões herdadas antes de gravar qualquer dado em texto claro.
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $system = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
  $acl = Get-Acl -LiteralPath $stage
  $acl.SetAccessRuleProtection($true,$false)
  foreach ($sid in @($identity,$system)) {
    $rule = [Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')
    $acl.SetAccessRule($rule)
  }
  Set-Acl -LiteralPath $stage -AclObject $acl
  $dump = Join-Path $stage 'database.dump'
  $globals = Join-Path $stage 'globals.sql'
  $listing = Join-Path $stage 'restore-list.txt'
  $manifest = Join-Path $stage 'manifest.json'
  $archive = Join-Path $stage 'bundle.zip'
  & pg_dump --no-password --format=custom "--file=$dump"
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $dump) -or (Get-Item -LiteralPath $dump).Length -le 0) { throw 'pg_dump falhou; nenhum backup foi publicado.' }
  & pg_restore --list "--file=$listing" $dump
  if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $listing).Length -le 0) { throw 'Não foi possível ler o catálogo do dump.' }
  & pg_dumpall --no-password --globals-only --no-role-passwords "--file=$globals"
  $globalsOk = ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $globals) -and (Get-Item -LiteralPath $globals).Length -gt 0)
  if (-not $globalsOk) { Remove-Item -LiteralPath $globals -Force -ErrorAction SilentlyContinue }
  $parts = @($dump,$listing)
  if ($globalsOk) { $parts += $globals }
  $files = @($parts | ForEach-Object {
    [ordered]@{ file=[IO.Path]::GetFileName($_); bytes=(Get-Item -LiteralPath $_).Length; sha256=(Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash }
  })
  [ordered]@{
    created_utc=(Get-Date).ToUniversalTime().ToString('o')
    type='logical-postgresql'
    globals_without_role_passwords=$globalsOk
    catalog_readable=$true
    restoration_tested=$false
    managed_auth_config_storage_vault='not_verified_separately'
    files=$files
  } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifest -Encoding UTF8
  $parts += $manifest
  Compress-Archive -LiteralPath $parts -DestinationPath $archive -CompressionLevel NoCompression
  # A impressão digital completa deve ser validada pelo responsável fora deste script.
  # Só a chave pública do destinatário é necessária no computador que agenda o backup.
  & gpg --batch --no-tty --trust-model always --recipient $RecipientFingerprint --output $partial --encrypt $archive
  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $partial) -or (Get-Item -LiteralPath $partial).Length -le 0) { throw 'Falha de criptografia; backup não publicado.' }
  $hash = (Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash.ToLowerInvariant()
  "$hash  $([IO.Path]::GetFileName($encrypted))" | Set-Content -LiteralPath $hashTemp -Encoding Ascii
  Move-Item -LiteralPath $partial -Destination $encrypted
  Move-Item -LiteralPath $hashTemp -Destination ($encrypted+'.sha256')
  Write-Output "Backup lógico criptografado criado: $encrypted"
  if (-not $globalsOk) { Write-Warning 'Globals indisponíveis: backup parcial da plataforma. Investigue antes da homologação.' }
  Write-Output 'Restauração integral, Storage, Vault, configurações Auth/SMTP e retenção ainda exigem verificação separada.'
} finally {
  Remove-Item -LiteralPath $partial,$hashTemp -Force -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
  if ($null -eq $oldService) { Remove-Item Env:PGSERVICE -ErrorAction SilentlyContinue } else { $env:PGSERVICE=$oldService }
  if ($null -ne $oldPassword) { $env:PGPASSWORD=$oldPassword }
}
