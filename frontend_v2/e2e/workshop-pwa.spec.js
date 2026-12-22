import {test,expect,chromium} from '@playwright/test';
import path from 'node:path';
test.skip(process.env.MMG_PWA_TESTS !== '1', 'Run with playwright.pwa.config.js after building the application');
const entry='/atelier?source=pwa';
async function workerReady(page){await expect.poll(async()=>{try{return await page.evaluate(()=>Boolean(navigator.serviceWorker.controller));}catch{return false;}},{timeout:10000}).toBe(true);}
test('PWA atelier : manifeste reconnu par Chrome, icônes et accueil PIN', async ({ page }) => {
    await page.goto(entry);
    await expect(page.getByRole('heading', { name: 'Bienvenue chez MMG' })).toBeVisible();
    await expect(page).toHaveTitle('MMG Atelier');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/atelier.webmanifest');
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/icons/mmg-atelier.svg?v=2');
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icons/mmg-atelier-192.png?v=2');

    const cdp = await page.context().newCDPSession(page);
    const result = await cdp.send('Page.getAppManifest');
    expect(result.errors).toEqual([]);
    const manifest = JSON.parse(result.data);
    expect(manifest.id).toBe('/atelier');
    expect(manifest.related_applications.map(app => app.id)).toEqual([
        'https://app.mmg-metal.fr/atelier', 'https://testbed.app.mmg-metal.fr/atelier',
    ]);
    expect(manifest.start_url).toBe(entry);
    expect(manifest.name).toBe('MMG Atelier');
    expect(manifest.display).toBe('standalone');
    expect(manifest.icons.map(({ src, purpose }) => [src, purpose])).toEqual([
        ['/icons/mmg-atelier.svg?v=2', 'any'],
        ['/icons/mmg-atelier-192.png?v=2', 'any'],
        ['/icons/mmg-atelier-512.png?v=2', 'any'],
        ['/icons/mmg-atelier-maskable-512.png?v=2', 'maskable'],
    ]);
    expect(manifest.shortcuts[0].icons[0].src).toBe('/icons/mmg-atelier-192.png?v=2');

    await workerReady(page);
    for (const { src, sizes } of manifest.icons) {
        const dimensions = await page.evaluate(async url => {
            const icon = new Image();
            icon.src = url;
            await icon.decode();
            return [icon.naturalWidth, icon.naturalHeight].join('x');
        }, src);
        if (sizes !== 'any') expect(dimensions).toBe(sizes);
        await expect.poll(() => page.evaluate(async url => Boolean(await caches.match(url)), src).catch(() => false)).toBe(true);
    }
    await expect.poll(async () => {
        const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
        return installabilityErrors.filter(error => error.errorId !== 'in-incognito');
    }).toEqual([]);
});

test('PWA générale conservée avec son identité et sa page de connexion', async ({ page }) => {
    await page.goto('/login');
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/icons/mmg-icon.svg');
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icons/mmg-icon-192.png');
    const manifest = await (await page.request.get('/manifest.webmanifest')).json();
    expect(manifest.id).toBe('/');
    expect(manifest.start_url).toBe('/login?source=pwa');
    expect(manifest.name).toBe('MMG Operations');
    expect(manifest.icons[0].src).toBe('/icons/mmg-icon.svg');
});
test('hors ligne : accueil PIN conservé sans créer de session ni opération', async ({ page }) => {
    await page.goto(entry);
    await expect(page.getByRole('heading', { name: 'Bienvenue chez MMG' })).toBeVisible();
    await workerReady(page);
    // Le premier contrôle par le service worker déclenche un rechargement du shell.
    await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/atelier.html'))).catch(() => false)).toBe(true);
    await page.context().setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Bienvenue chez MMG' })).toBeVisible();
    await page.getByRole('img', { name: 'MMG', exact: true }).evaluate(image => image.decode());
    expect(await page.evaluate(async () => (await fetch('/icons/mmg-atelier-192.png?v=2')).ok)).toBe(true);
    await page.getByRole('button', { name: 'PVC', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Qui êtes-vous ?', exact: true })).toBeVisible();
    await expect(page.getByLabel('PIN personnel', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('alert')).toContainText('liste des opérateurs est indisponible');
    await expect(page).toHaveTitle('MMG Atelier');
});
test.describe('parcours PWA avec services synthétiques uniquement',()=>{
 test.use({serviceWorkers:'block'});
 test('PIN → tâches → rechargement → accueil, aucune mutation métier',async({page})=>{
  const writes=[];await page.routeWebSocket(/\/ws\//,()=>{});await page.route('**/api/**',route=>{
   const request=route.request(),path=new URL(request.url()).pathname;
   if(path==='/api/workshop-kiosk/operators')return route.fulfill({contentType:'application/json',body:JSON.stringify([{id:1,display_name:'Opérateur synthétique'}])});
   if(path==='/api/workshop-kiosk/token')return route.fulfill({contentType:'application/json',body:JSON.stringify({access_token:'synthetic-atelier-pwa',username:'operator-a',display_name:'Opérateur synthétique',role:'OPERATOR',roles:['OPERATOR'],stations:['PVC_DEBIT'],permissions:['PROD_VIEW','planning:start','planning:stop','planning:pause','planning:report_issue']})});
   if(request.method()!=='GET'){writes.push(path);return route.abort();}
   if(path==='/api/v2/workshop/tasks')return route.fulfill({contentType:'application/json',body:JSON.stringify([{id:101,order_id:10,order_reference:'PWA-TEST',position_id:20,position_reference:'POSITION-A',station:'PVC_DEBIT',station_name:'Débit PVC',material:'PVC',assigned_to:'operator-a',status:'PAUSED',quantity:2,completed_quantity:1,available_quantity:1,active_seconds:35,priority:25}])});
   return route.fulfill({contentType:'application/json',body:'[]'});
  });
  await page.goto(entry);await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur synthétique',exact:true}).click();await page.getByLabel('PIN personnel',{exact:true}).fill('1234');await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();await expect(page.getByRole('heading',{name:'MMG Atelier',exact:true})).toBeVisible();await expect(page).toHaveTitle('MMG Atelier');
  await page.reload();await expect(page.getByRole('heading',{name:'MMG Atelier',exact:true})).toBeVisible();await expect(page).toHaveTitle('MMG Atelier');await expect(page.getByRole('region',{name:'Bilan de production'})).toContainText('Pièces bonnes1');await expect(page.getByRole('region',{name:'Bilan de production'})).toContainText('Restantes à faire1');
  await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).click();await expect(page.getByRole('heading',{name:'Bienvenue chez MMG'})).toBeVisible();expect(writes).toEqual([]);
 });
});

test('profil Chrome isolé non privé : installation proposée sans erreur',async({},info)=>{
 const context=await chromium.launchPersistentContext(path.join(info.outputDir,'chrome-profile'),{headless:true,...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH} : {channel:'chrome'})});
 try{
  const page=context.pages()[0]||await context.newPage();await page.goto(info.project.use.baseURL+entry);await expect(page.getByRole('heading',{name:'Bienvenue chez MMG'})).toBeVisible();await workerReady(page);const cdp=await context.newCDPSession(page);await expect.poll(async()=>{const r=await cdp.send('Page.getInstallabilityErrors');return r.installabilityErrors;}).toEqual([]);
  await info.attach('chrome-installability.json',{body:JSON.stringify(await cdp.send('Page.getInstallabilityErrors')),contentType:'application/json'});await page.screenshot({path:info.outputPath('atelier-pwa-ready.png'),fullPage:true});
 }finally{await context.close();}
});
