$ErrorActionPreference = 'Stop'
$package = Get-ChildItem $env:TEMP -Directory -Filter 'rota-livre-pg-*' | Where-Object { Test-Path (Join-Path $_.FullName 'package/native/bin/initdb.exe') } | Select-Object -First 1
if (-not $package) { throw 'PostgreSQL descartável não encontrado.' }
$bin = Join-Path $package.FullName 'package/native/bin'
$node = Join-Path $env:TEMP 'rota-livre-node-24.22.1/node.exe'
$lab = Join-Path $env:TEMP ('rotas-territorial-concurrency-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $lab | Out-Null
$env:ROTAS_TERRITORIAL_TEST_PASSWORD = [guid]::NewGuid().ToString()
$env:ROTAS_TERRITORIAL_POSTGRES_JS = ([uri](Join-Path $package.FullName 'client/package/src/index.js')).AbsoluteUri
$data = Join-Path $lab 'data'
$passwordFile = Join-Path $lab 'pw'
[IO.File]::WriteAllText($passwordFile,$env:ROTAS_TERRITORIAL_TEST_PASSWORD)
& (Join-Path $bin 'initdb.exe') -D $data -U postgres -A scram-sha-256 "--pwfile=$passwordFile" --encoding=UTF8 --locale=C > (Join-Path $lab 'init.log')
if ($LASTEXITCODE -ne 0) { throw 'Falha ao inicializar PostgreSQL descartável.' }
& (Join-Path $bin 'pg_ctl.exe') -D $data -l (Join-Path $lab 'server.log') -o '-h 127.0.0.1 -p 55483 -c cluster_name=rotas_territorial_concurrency_lab' -w start
if ($LASTEXITCODE -ne 0) { throw 'Falha ao iniciar PostgreSQL descartável.' }
try {
  & $node scripts/test-territorial-concurrency.mjs
  if ($LASTEXITCODE -ne 0) { throw 'Falha no ensaio de concorrência territorial.' }
} finally { & (Join-Path $bin 'pg_ctl.exe') -D $data -m fast -w stop }
