import {test,expect} from '@playwright/test';
async function home(page){await page.route('**/api/**',route=>new URL(route.request().url()).pathname==='/api/workshop-kiosk/operators'?route.fulfill({contentType:'application/json',body:JSON.stringify([{id:1,display_name:'Opérateur synthétique'}])}):route.abort());await page.goto('/atelier?source=pwa');await expect(page.getByRole('heading',{name:'Bienvenue à l’atelier'})).toBeVisible();await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur synthétique',exact:true}).click();}
async function offer(page,outcome='dismissed',fail=false){await page.evaluate(({outcome,fail})=>{window.installCalls=0;const event=new Event('beforeinstallprompt',{cancelable:true});event.prompt=async()=>{window.installCalls++;if(fail)throw Error('Synthetic install failure');};event.userChoice=Promise.resolve({outcome});window.dispatchEvent(event);},{outcome,fail});}
test('accès Edge visible sans fausse promesse quand le navigateur ne propose pas de dialogue',async({page})=>{
 await home(page);await expect(page.getByRole('button',{name:'Installer MMG Atelier',exact:true})).toHaveCount(0);await page.getByText('Installation avec Microsoft Edge',{exact:true}).click();await expect(page.getByText('Plus d’outils → Applications → Installer ce site comme une application',{exact:true})).toBeVisible();await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
});
test('installation uniquement après un clic, annulation explicite et PIN conservé',async({page})=>{
 await home(page);await page.getByLabel('PIN personnel',{exact:true}).fill('12');await offer(page);expect(await page.evaluate(()=>window.installCalls)).toBe(0);await page.getByRole('button',{name:'Installer MMG Atelier',exact:true}).click({timeout:5000});await expect(page.getByRole('status')).toContainText('Installation annulée');expect(await page.evaluate(()=>window.installCalls)).toBe(1);await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('12');await expect(page.getByRole('button',{name:'Installer MMG Atelier',exact:true})).toHaveCount(0);
});
test('confirmation reçue du navigateur : accès d’installation retiré',async({page})=>{
 await home(page);await offer(page,'accepted');await page.getByRole('button',{name:'Installer MMG Atelier',exact:true}).click({timeout:5000});await expect(page.getByRole('status')).toContainText('Demande d’installation acceptée');await page.evaluate(()=>window.dispatchEvent(new Event('appinstalled')));await expect(page.getByRole('region',{name:'Installation de MMG Atelier'})).toHaveCount(0);await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
});
test('échec du dialogue : aide disponible et aucune fausse confirmation',async({page})=>{
 await home(page);await offer(page,'dismissed',true);await page.getByRole('button',{name:'Installer MMG Atelier',exact:true}).click({timeout:5000});await expect(page.getByRole('status')).toContainText('Installation directe indisponible');await expect(page.getByText('Demande d’installation acceptée',{exact:true})).toHaveCount(0);
});
test('application autonome : pas de panneau d’installation sur la borne',async({page})=>{
 await page.addInitScript(()=>{const original=window.matchMedia.bind(window);window.matchMedia=query=>query==='(display-mode: standalone)'?{matches:true,media:query,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}}:original(query);});await home(page);await expect(page.getByRole('region',{name:'Installation de MMG Atelier'})).toHaveCount(0);
});
