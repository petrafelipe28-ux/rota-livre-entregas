import { expect, test } from '@playwright/test';

test('indicadores, filtros, perfis e mapa da demonstração', async ({ page }) => {
  const illustrated: string[] = [];
  page.on('request', request => { if (request.url().includes('demo-map.svg')) illustrated.push(request.url()); });
  await page.goto('/demo');
  await expect(page).toHaveURL(/mapa=guarulhos/);
  const cards = page.locator('.financial-stats article');
  const map = page.locator('.guarulhos-map [data-map-ready=true]');
  const profile = page.getByLabel('Alternar perfil demonstrativo');
  await expect(page.getByRole('button', { name: 'Ver mapa', exact: true })).toBeVisible();
  await expect(cards).toHaveCount(0);
  await page.getByRole('button', { name: 'Ver mapa', exact: true }).click();
  await expect(map).toBeVisible();
  await expect(cards).toHaveCount(4);
  const driverValues = await cards.locator('strong').allTextContents();
  const waves = page.getByLabel('Selecionar saída no mapa').filter({visible:true}).first();
  await waves.selectOption({ index: 1 });
  await expect(cards).toHaveCount(4);
  await page.getByRole('button', {name:'Voltar às minhas entregas'}).filter({visible:true}).first().click();
  await expect(cards).toHaveCount(0);
  await profile.selectOption('demo-manager');
  await expect(map).toBeVisible();
  await expect(cards).toHaveCount(5);
  for (const [i, label] of ['Total das NFs','1ª saída','2ª saída','Total de entregas','3ª saída'].entries()) {
    await expect(cards.nth(i)).toContainText(label);
    const value = cards.nth(i).locator('strong');
    await expect(value).toHaveCSS('white-space','nowrap');
    expect(await value.evaluate(el => el.scrollWidth <= el.parentElement!.clientWidth)).toBeTruthy();
  }
  await page.locator('.overview-control select').selectOption('completed');
  await expect(cards.filter({hasText:'Total de entregas'}).locator('strong')).toHaveText('0');
  await page.locator('.overview-control select').selectOption('all');
  await page.locator('.overview-control summary').click();
  await page.getByLabel('De', {exact:true}).fill('2099-01-01');
  await expect(cards.filter({hasText:'Total de entregas'}).locator('strong')).toHaveText('0');
  await page.getByRole('button',{name:'Limpar período'}).click();
  await expect(cards).toHaveCount(5);
  await page.locator('.overview-control summary').click();
  const menu = page.getByRole('button',{name:'Abrir menu'});
  if (await menu.isVisible()) await menu.click();
  await page.locator('.sidebar').getByRole('button',{name:/Rotas de entrega/}).click();
  await page.locator('.operation-driver-card').filter({hasText:'Ana Lima'}).click();
  await expect(cards.locator('strong')).toHaveText(driverValues);
  expect(illustrated).toEqual([]);
});

test('pacote preparado permite consultar as paradas após recarga offline', async ({ page, context }) => {
  await page.goto('/demo');
  const openMap = page.getByRole('button', {name:'Ver mapa',exact:true});
  await openMap.click();
  const prepare = page.getByRole('button',{name:'Preparar mapa offline'});
  await expect(prepare).toBeEnabled({timeout:20_000});
  const stops = page.locator('.stops-list [data-delivery-id]');
  const ids = await stops.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-delivery-id')));
  expect(ids.length).toBeGreaterThan(0);
  await prepare.click();
  await expect(page.getByRole('button',{name:'Apagar mapa offline'})).toBeVisible({timeout:30_000});
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await context.setOffline(true);
  await page.reload({waitUntil:'domcontentloaded'});
  await openMap.click();
  await expect(page.locator('.guarulhos-map [data-map-ready=true]')).toBeVisible({timeout:20_000});
  await expect(page.getByText('Modo offline',{exact:true})).toBeVisible();
  expect(await stops.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-delivery-id')))).toEqual(ids);
});
