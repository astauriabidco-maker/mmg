import {test,expect} from '@playwright/test';
// PINs, identities and all workshop responses below are synthetic.
async function mock(page) {
 const calls=[];
 await page.routeWebSocket(/\/ws\//,()=>{});
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;calls.push({path,method:request.method(),body:request.postData()});
  if(path==='/api/workshop-kiosk/token') {
   const pin=request.postDataJSON().pin;expect(Object.keys(request.postDataJSON())).toEqual(['pin']);
   if(!['1234','9999'].includes(pin))return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({detail:'Accès impossible'})});
   const username=pin==='1234'?'operator-a':'operator-b';return route.fulfill({contentType:'application/json',body:JSON.stringify({access_token:`synthetic-${username}`,username,display_name:username,role:'OPERATOR',roles:['OPERATOR'],stations:['PVC_DEBIT'],permissions:['PROD_VIEW','planning:start','planning:stop','planning:pause','planning:report_issue']})});
  }
  if(request.method()!=='GET')throw new Error(`Unexpected production mutation ${path}`);
  if(path==='/api/v2/workshop/tasks') {
   const username=(request.headers().authorization||'').includes('operator-b')?'operator-b':'operator-a';
   return route.fulfill({contentType:'application/json',body:JSON.stringify([{id:username==='operator-a'?101:202,order_id:10,order_reference:'KIOSK-TEST',position_id:20,position_reference:username==='operator-a'?'POSITION-A':'POSITION-B',station:'PVC_DEBIT',station_name:'Débit PVC',material:'PVC',assigned_to:username,active_operator:username,status:'IN_PROGRESS',quantity:2,completed_quantity:1,available_quantity:1,active_seconds:35,priority:25}])});
  }
  return route.fulfill({contentType:'application/json',body:'[]'});
 });return calls;
}
async function enter(page,pin='1234') {await page.getByLabel('PIN personnel',{exact:true}).fill(pin);await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();await expect(page.getByRole('heading',{name:'Mes tâches opérateur',exact:true})).toBeVisible();}
const mutations=calls=>calls.filter(c=>c.method!=='GET'&&c.path!=='/api/workshop-kiosk/token');
test('borne : PIN seul, retour accueil sans arrêt et reprise du brouillon personnel',async({page},info)=>{
 const calls=await mock(page);await page.setViewportSize({width:1920,height:1080});await page.goto('/atelier');
 await expect(page.getByLabel('Identifiant',{exact:true})).toHaveCount(0);
 const key=await page.getByRole('button',{name:'1',exact:true}).boundingBox();expect(key.height).toBeGreaterThanOrEqual(64);
 await page.screenshot({path:info.outputPath('kiosk-home-1920.png'),fullPage:true});
 await enter(page);await expect(page.getByRole('button',{name:'Terminé sur cet écran',exact:true})).toBeVisible();expect((await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).boundingBox()).height).toBeGreaterThanOrEqual(64);expect((await page.getByRole('button',{name:'Pause avec motif',exact:true}).boundingBox()).height).toBeGreaterThanOrEqual(64);
 await page.getByRole('button',{name:'Déclarer une quantité terminée',exact:true}).click();await page.getByLabel('Quantité terminée maintenant',{exact:true}).fill('1');
 await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).click();await expect(page.getByRole('heading',{name:'Bienvenue à l’atelier'})).toBeVisible();
 expect(mutations(calls)).toEqual([]);await expect(page.getByText('POSITION-A',{exact:false})).toHaveCount(0);
 await enter(page);await expect(page.getByLabel('Quantité terminée maintenant',{exact:true})).toHaveValue('1');
 await page.screenshot({path:info.outputPath('kiosk-partial-draft-1920.png'),fullPage:true});expect(mutations(calls)).toEqual([]);
});
test('borne : le collègue suivant ne voit pas le brouillon précédent',async({page})=>{
 const calls=await mock(page);await page.goto('/atelier');await enter(page);
 await page.getByRole('button',{name:'Déclarer une quantité terminée',exact:true}).click();await page.getByLabel('Quantité terminée maintenant',{exact:true}).fill('1');
 await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).click();await enter(page,'9999');
 await expect(page.getByRole('heading',{name:'KIOSK-TEST / POSITION-B',exact:true})).toBeVisible();await expect(page.getByLabel('Quantité terminée maintenant',{exact:true})).toHaveCount(0);await expect(page.getByText('POSITION-A',{exact:false})).toHaveCount(0);expect(mutations(calls)).toEqual([]);
});
test('borne : retour automatique après inactivité sans pause ni déclaration',async({page})=>{
 await page.clock.install();const calls=await mock(page);await page.goto('/atelier');await enter(page);await page.clock.fastForward(91000);
 await expect(page.getByRole('heading',{name:'Bienvenue à l’atelier'})).toBeVisible();expect(mutations(calls)).toEqual([]);
});
test('borne : erreur PIN générique et nouvelle saisie sans identité exposée',async({page})=>{
 const calls=await mock(page);await page.goto('/atelier');await page.getByLabel('PIN personnel',{exact:true}).fill('0000');await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();await expect(page.getByRole('alert')).toContainText('PIN non reconnu');await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('');expect(mutations(calls)).toEqual([]);
});

test('borne : quitter une connexion en attente empêche toute connexion tardive',async({page})=>{
 await mock(page);let release;const hold=new Promise(resolve=>{release=resolve;});
 await page.route('**/api/workshop-kiosk/token',async route=>{await hold;try{await route.fulfill({contentType:'application/json',body:JSON.stringify({access_token:'synthetic-late',username:'operator-a',role:'OPERATOR',roles:['OPERATOR'],permissions:['PROD_VIEW'],stations:[]})});}catch{/* Navigation aborted this request. */}});
 await page.goto('/atelier');await page.getByLabel('PIN personnel',{exact:true}).fill('1234');await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();await page.goto('/login');release();
 await expect(page.getByRole('heading',{name:'MMG Industrie',exact:true})).toBeVisible();expect(await page.evaluate(()=>sessionStorage.getItem('mmg-kiosk-auth'))).toBeNull();
});
test('borne : accueil tactile 2560 sans étirement ni débordement',async({page},info)=>{
 await mock(page);await page.setViewportSize({width:2560,height:1440});await page.goto('/atelier');await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect((await page.locator('.mmg-kiosk-home').boundingBox()).width).toBeLessThanOrEqual(1280);await page.screenshot({path:info.outputPath('kiosk-home-2560.png'),fullPage:true});
});
