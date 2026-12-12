import {test,expect} from '@playwright/test';
async function home(page){await page.route('**/api/**',route=>new URL(route.request().url()).pathname==='/api/workshop-kiosk/operators'?route.fulfill({contentType:'application/json',body:JSON.stringify([{id:1,display_name:'Opérateur synthétique'}])}):route.abort());await page.goto('/atelier?source=pwa');await expect(page.getByRole('heading',{name:'Bienvenue chez MMG'})).toBeVisible();}
async function openPin(page){await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur synthétique',exact:true}).click();}
const invitation = page => page.getByRole('region',{name:'Installation de MMG Atelier'});
async function offer(page,outcome='dismissed',fail=false){await page.evaluate(({outcome,fail})=>{window.installCalls=0;const event=new Event('beforeinstallprompt',{cancelable:true});event.prompt=async()=>{window.installCalls++;if(fail)throw Error('Synthetic install failure');};event.userChoice=Promise.resolve({outcome});window.dispatchEvent(event);},{outcome,fail});}
test('accès Edge visible sans fausse promesse quand le navigateur ne propose pas de dialogue',async({page})=>{
 await home(page);await expect(page.getByRole('button',{name:'Installer MMG Atelier',exact:true})).toHaveCount(0);await page.getByText('Installation avec Microsoft Edge',{exact:true}).click();await expect(page.getByText('Plus d’outils → Applications → Installer ce site comme une application',{exact:true})).toBeVisible();await openPin(page);await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
});
test('installation uniquement après un clic, annulation explicite et accès au PIN',async({page})=>{
 await home(page);await offer(page);expect(await page.evaluate(()=>window.installCalls)).toBe(0);await page.getByRole('button',{name:'Installer MMG Atelier',exact:true}).click({timeout:5000});await expect(page.getByRole('status')).toContainText('Installation annulée');expect(await page.evaluate(()=>window.installCalls)).toBe(1);await expect(page.getByRole('button',{name:'Installer MMG Atelier',exact:true})).toHaveCount(0);await openPin(page);await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('');
});
test('confirmation reçue du navigateur : accès d’installation retiré',async({page})=>{
 await home(page);await offer(page,'accepted');await page.getByRole('button',{name:'Installer MMG Atelier',exact:true}).click({timeout:5000});await expect(page.getByRole('status')).toContainText('Demande d’installation acceptée');await page.evaluate(()=>window.dispatchEvent(new Event('appinstalled')));await expect(invitation(page)).toHaveCount(0);await page.reload();await expect(invitation(page)).toHaveCount(0);await page.goto('/atelier?installation=1');await expect(invitation(page)).toHaveCount(0);await page.goto('/atelier');await openPin(page);await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
});
test('échec du dialogue : aide disponible et aucune fausse confirmation',async({page})=>{
 await home(page);await offer(page,'dismissed',true);await page.getByRole('button',{name:'Installer MMG Atelier',exact:true}).click({timeout:5000});await expect(page.getByRole('status')).toContainText('Installation directe indisponible');await expect(page.getByText('Demande d’installation acceptée',{exact:true})).toHaveCount(0);
});
test('application autonome : pas de panneau d’installation sur la borne',async({page})=>{
 await page.addInitScript(()=>{const original=window.matchMedia.bind(window);window.matchMedia=query=>query==='(display-mode: standalone)'?{matches:true,media:query,addListener(){},removeListener(){},addEventListener(){},removeEventListener(){}}:original(query);});await home(page);await expect(page.getByRole('region',{name:'Installation de MMG Atelier'})).toHaveCount(0);
});


test('la fermeture replace le focus dans le parcours et reste mémorisée après rechargement', async ({page}) => {
 await home(page);
 await invitation(page).getByRole('button',{name:'Fermer l’invitation d’installation'}).click();
 await expect(invitation(page)).toHaveCount(0);
 await expect(page.getByRole('heading',{name:'Dans quel atelier travaillez-vous ?',exact:true})).toBeFocused();
 await page.reload();
 await expect(invitation(page)).toHaveCount(0);
 await page.goto('/atelier?installation=1');
 await expect(invitation(page)).toBeVisible();
});

test('une invitation vue ne revient pas au prochain accueil', async ({page}) => {
 await home(page);
 await expect(invitation(page)).toBeVisible();
 await openPin(page);
 await expect(invitation(page)).toHaveCount(0);
 await page.goto('/atelier');
 await expect(invitation(page)).toHaveCount(0);
});

for (const size of [{width:1920,height:1080},{width:1024,height:768},{width:390,height:844},{width:844,height:390}]) {
 test(`accueil centré et invitation dégagée à ${size.width}px`, async ({page},info) => {
    await page.setViewportSize(size);
    await home(page);
    const choices=page.getByRole('region',{name:'Choix de l’atelier'});
    const screen=await choices.boundingBox();
    const widget=await invitation(page).boundingBox();
    expect(Math.abs(screen.x+screen.width/2-size.width/2)).toBeLessThan(3);
    expect(screen.y+screen.height).toBeLessThan(widget.y);
    expect(widget.y+widget.height).toBeLessThanOrEqual(size.height);
    await page.screenshot({path:info.outputPath(`accueil-${size.width}.png`),fullPage:true});
    await invitation(page).getByRole('button',{name:'Fermer l’invitation d’installation'}).click();
    await page.screenshot({path:info.outputPath(`accueil-${size.width}-ferme.png`),fullPage:true});
 });
}


test('application déjà installée : aucune invitation pendant ni après la détection', async ({page}) => {
 await page.addInitScript(() => {
    navigator.getInstalledRelatedApps = () => new Promise(resolve => {
        window.reportInstalledAtelier = () => resolve([{platform:'webapp', id:new URL('/atelier', location.origin).href}]);
    });
 });
 await home(page);
 await expect(invitation(page)).toHaveCount(0);
 await page.evaluate(() => window.reportInstalledAtelier());
 await page.waitForFunction(() => localStorage.getItem('mmg-atelier-installed') === '1');
 await expect(invitation(page)).toHaveCount(0);
 await page.reload();
 await expect(invitation(page)).toHaveCount(0);
 await expect(page.getByRole('button',{name:'PVC',exact:true})).toBeVisible();
});
