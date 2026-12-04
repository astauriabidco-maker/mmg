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
test('borne : accueil tactile 2560 pleine largeur sans débordement',async({page},info)=>{
 await mock(page);await page.setViewportSize({width:2560,height:1440});await page.goto('/atelier');await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect((await page.locator('.mmg-kiosk-home').boundingBox()).width).toBe(2560);await page.screenshot({path:info.outputPath('kiosk-home-2560.png'),fullPage:true});
});

for(const width of [1920,2560]) {
 test(`borne alignée ${width} : tâches, fiche et objectifs sans action métier`,async({page},info)=>{
  const calls=await mock(page);await page.setViewportSize({width,height:1080});
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'}).format(new Date());
  await page.route('**/api/v2/workshop/production-goals',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([{id:701,label:'Fenêtres PVC — objectif du jour',operator_name:'operator-a',station:'PVC_DEBIT',starts_on:today,ends_on:today,completed_quantity:6,target_quantity:10,percent:60,remaining_quantity:4,state:'current',archived:false}])}));
  await page.goto('/atelier');await enter(page);
  const list=page.getByRole('region',{name:'Mes opérations'}),detail=page.getByRole('region',{name:'Opération sélectionnée'}),goals=page.getByRole('complementary',{name:'Mes objectifs de production'});
  await expect(goals.getByRole('progressbar')).toHaveAttribute('value','6');
  const a=await list.boundingBox(),b=await detail.boundingBox(),c=await goals.boundingBox();expect(a.x).toBeLessThan(b.x);expect(b.x).toBeLessThan(c.x);expect(Math.abs(a.y-b.y)).toBeLessThan(2);expect(Math.abs(c.y-b.y)).toBeLessThan(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await expect(goals).toContainText('60 %');await expect(goals).toContainText('Reste 4');
  const action=await detail.getByRole('button',{name:'Déclarer une quantité terminée',exact:true}).boundingBox();expect(action.y+action.height).toBeLessThan(1080);
  const header=page.locator('.operator-page-header'),support=page.locator('.operator-support-grid');
  expect((await header.getByRole('button',{name:'Actualiser',exact:true}).boundingBox()).height).toBeGreaterThanOrEqual(48);
  expect((await header.getByRole('button',{name:'Terminé sur cet écran',exact:true}).boundingBox()).height).toBeGreaterThanOrEqual(64);
  const guidance=await detail.getByRole('region',{name:'Consignes du bureau'}).boundingBox(),times=await detail.getByRole('region',{name:'Temps de l’opération'}).boundingBox();
  expect(Math.abs(guidance.y-times.y)).toBeLessThan(2);expect(times.x).toBeGreaterThan(guidance.x);
  await detail.getByText('Affectation et priorité du poste',{exact:true}).click();await expect(detail.getByText(/Affecté à : operator-a/)).toBeVisible();await detail.getByText('Affectation et priorité du poste',{exact:true}).click();
  expect(mutations(calls)).toEqual([]);
  await header.screenshot({path:info.outputPath(`operator-header-${width}.png`)});await support.screenshot({path:info.outputPath(`operator-support-${width}.png`)});
  await page.screenshot({path:info.outputPath(`operator-aligned-goals-${width}.png`),fullPage:true});
  expect(await page.getByRole('button',{name:/^KIOSK-TEST \/ POSITION-A/}).evaluate(el=>{el.classList.add('border-red-400');return getComputedStyle(el).backgroundColor;})).toBe('rgb(255, 241, 242)');

 });
}

for(const width of [1920,2560]) {
 test(`objectifs vides ${width} : bandeau compact et historique conservé`,async({page},info)=>{
  const calls=await mock(page);await page.setViewportSize({width,height:1080});
  await page.route('**/api/v2/workshop/tasks?*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([1,2,3].map(n=>({id:100+n,order_id:10,order_reference:'KIOSK-TEST',position_id:20+n,position_reference:`POSITION-${n}`,station:'PVC_DEBIT',station_name:'Débit PVC',material:'PVC',assigned_to:'operator-a',status:'PAUSED',quantity:2,completed_quantity:1,available_quantity:1,active_seconds:35,priority:25})))}));
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'}).format(new Date());
  await page.route('**/api/v2/workshop/production-goals',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([{id:701,label:'Objectif synthétique archivé',operator_name:'operator-a',station:'PVC_DEBIT',starts_on:today,ends_on:today,completed_quantity:6,target_quantity:10,percent:60,remaining_quantity:4,state:'complete',archived:true}])}));
  await page.goto('/atelier');await enter(page);
  const detail=page.getByRole('region',{name:'Opération sélectionnée'}),goals=page.getByRole('complementary',{name:'Mes objectifs de production'}),panel=goals.getByRole('region',{name:'Objectifs de production',exact:true});
  await expect(panel).toHaveAttribute('data-operator-empty','true');await expect(goals).toContainText('Aucun objectif défini');
  await expect(page.getByRole('region',{name:'Mes opérations'}).locator('.operator-task-choice')).toHaveCount(3);await expect(detail.getByRole('button',{name:'Reprendre',exact:true})).toBeVisible();await expect(detail.getByText('En pause',{exact:true})).toBeVisible();
  const a=await detail.boundingBox(),b=await goals.boundingBox();expect(a.width).toBeGreaterThan(1100);expect(Math.abs(a.x-b.x)).toBeLessThan(2);expect(Math.abs(a.width-b.width)).toBeLessThan(2);expect(b.y).toBeGreaterThanOrEqual(a.y+a.height);expect(b.y-a.y-a.height).toBeLessThan(24);expect(b.height).toBeLessThan(160);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:info.outputPath(`operator-empty-goals-${width}.png`),fullPage:true});
  await goals.getByRole('button',{name:'Historique',exact:true}).click();await expect(goals.getByRole('progressbar')).toHaveAttribute('value','6');await expect(panel).not.toHaveAttribute('data-operator-empty','true');expect((await goals.boundingBox()).x).toBeGreaterThan((await detail.boundingBox()).x);
  await goals.getByRole('button',{name:'En cours et à venir',exact:true}).click();await expect(panel).toHaveAttribute('data-operator-empty','true');expect(mutations(calls)).toEqual([]);
 });
}
test('objectifs indisponibles : erreur et réessai conservés sans faux état vide',async({page})=>{
 const calls=await mock(page);await page.setViewportSize({width:1920,height:1080});await page.route('**/api/v2/workshop/production-goals',route=>route.fulfill({status:503,contentType:'application/json',body:'{}'}));await page.goto('/atelier');await enter(page);
 const goals=page.getByRole('complementary',{name:'Mes objectifs de production'});await expect(goals.getByText(/Objectifs indisponibles/)).toBeVisible();await expect(goals.getByRole('button',{name:'Réessayer les objectifs',exact:true})).toBeVisible();await expect(goals.getByRole('region',{name:'Objectifs de production',exact:true})).not.toHaveAttribute('data-operator-empty','true');expect(mutations(calls)).toEqual([]);
});

for(const [width,height] of [[1512,893],[1920,1080],[2560,1440]]) {
 test(`essentiel tactile ${width}x${height} : croquis, quantités et Reprendre visibles sans défilement`,async({page},info)=>{
  const calls=await mock(page);await page.setViewportSize({width,height});
  await page.route('**/api/v2/workshop/tasks?*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([{id:101,order_id:10,order_reference:'KIOSK-TEST',position_id:20,position_reference:'POSITION-A',station:'PVC_PACKAGING',station_name:'Emballage PVC',material:'PVC',assigned_to:'operator-a',status:'PAUSED',quantity:2,completed_quantity:1,available_quantity:1,active_seconds:35,priority:25,width:480,height:700,visual_url:'/api/v2/workshop/positions/20/visual',bureau_spec:{opening:'Ouvrant à droite',instructions:'Contrôler la protection avant emballage.'}}])}));
  await page.goto('/atelier');
  const visual=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=480;c.height=700;const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,480,700);x.strokeStyle='#253f36';x.lineWidth=8;x.strokeRect(40,40,400,620);x.beginPath();x.moveTo(40,40);x.lineTo(440,660);x.lineTo(40,660);x.stroke();return c.toDataURL('image/png').split(',')[1];});
  await page.route('**/api/v2/workshop/positions/20/visual',route=>route.fulfill({contentType:'image/png',body:Buffer.from(visual,'base64')}));await enter(page);
  const detail=page.getByRole('region',{name:'Opération sélectionnée'}),summary=detail.getByRole('region',{name:'Bilan de production'}),resume=detail.getByRole('button',{name:'Reprendre',exact:true}),plan=detail.getByRole('img',{name:'Plan de la position POSITION-A',exact:true});
  await expect(plan).toBeVisible();await expect(summary).toContainText('1Pièces faites');await expect(summary).toContainText('1Restantes à faire');await expect(detail.getByText('En pause',{exact:true})).toBeVisible();await expect(detail.getByLabel('Temps actif',{exact:true})).toHaveText('00:00:35');
  for(const item of [summary,resume,plan,detail.getByRole('button',{name:'Agrandir le schéma',exact:true})]){const r=await item.boundingBox();expect(r.y).toBeGreaterThanOrEqual(0);expect(r.y+r.height).toBeLessThan(height);}
  const a=await detail.getByRole('region',{name:'Prochaine action'}).boundingBox(),b=await detail.getByRole('region',{name:'Fiche technique de la position'}).boundingBox();expect(b.x).toBeGreaterThan(a.x);expect(Math.abs(a.y-b.y)).toBeLessThan(2);expect((await resume.boundingBox()).height).toBeGreaterThanOrEqual(72);expect((await plan.boundingBox()).height).toBeGreaterThanOrEqual(160);expect(await page.evaluate(()=>scrollY)).toBe(0);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:info.outputPath(`operator-essential-${width}.png`),fullPage:true});expect(mutations(calls)).toEqual([]);
 });
}

for (const [width,height] of [[320,740],[390,844],[768,1024],[1080,1920],[1280,800],[1920,1080],[2560,1440],[3840,2160]]) {
 test(`borne pleine page ${width}x${height} : PIN puis fiche partielle sans mutation`,async({page},info)=>{
  const calls=await mock(page);await page.setViewportSize({width,height});
  await page.route('**/api/v2/workshop/tasks?*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([{id:101,order_id:10,order_reference:'KIOSK-TEST',position_id:20,position_reference:'POSITION-A',station:'PVC_PACKAGING',station_name:'Emballage PVC',material:'PVC',assigned_to:'operator-a',active_operator:null,status:'PAUSED',quantity:2,completed_quantity:1,available_quantity:1,active_seconds:35,priority:25,visual_url:'/api/v2/workshop/positions/20/visual',width:900,height:1100,bureau_spec:{opening:'Ouvrant test à droite'}}])}));
  await page.goto('/atelier');
  const visual=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=480;c.height=700;const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,480,700);x.strokeStyle='#253f36';x.lineWidth=8;x.strokeRect(40,40,400,620);return c.toDataURL('image/png').split(',')[1];});
  await page.route('**/api/v2/workshop/positions/20/visual',route=>route.fulfill({contentType:'image/png',body:Buffer.from(visual,'base64')}));await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
  const home=await page.locator('.mmg-kiosk-home').boundingBox();expect(home.x).toBe(0);expect(home.width).toBe(width);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if(width===1080) await page.screenshot({path:info.outputPath('pin-portrait-synthetic.png'),fullPage:true});
  await enter(page);
  const main=page.locator('main.mmg-operator-kiosk'),detail=page.getByRole('region',{name:'Opération sélectionnée'}),summary=detail.getByRole('region',{name:'Bilan de production'}),resume=detail.getByRole('button',{name:'Reprendre',exact:true});
  await expect(summary).toContainText('1Pièces faites');await expect(summary).toContainText('1Restantes à faire');await expect(resume).toBeVisible();
  await expect(detail.getByRole('img',{name:'Plan de la position POSITION-A',exact:true})).toBeVisible();
  const box=await main.boundingBox();expect(box.x).toBe(0);expect(box.width).toBe(width);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const end=await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).boundingBox();expect(end.height).toBeGreaterThanOrEqual(64);
  if(width>=768) { const b=await resume.boundingBox();expect(b.y+b.height).toBeLessThan(height); }
  if(width===1080) { const a=await detail.boundingBox(),b=await page.getByRole('region',{name:'Mes opérations'}).boundingBox();expect(a.y).toBeLessThan(b.y);expect(a.width).toBeGreaterThan(width-100); }
  await page.screenshot({path:info.outputPath(`operator-fluid-${width}x${height}-synthetic.png`),fullPage:true});
  if(width===1920) {
   await page.setViewportSize({width:1080,height:1920});await expect(summary).toContainText('1Restantes à faire');
   expect((await main.boundingBox()).width).toBe(1080);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.setViewportSize({width:1920,height:1080});expect((await main.boundingBox()).width).toBe(1920);
  }
  expect(mutations(calls)).toEqual([]);await expect(detail.getByText('En pause',{exact:true})).toBeVisible();
  await expect(detail.getByLabel('Temps actif',{exact:true})).toHaveText('00:00:35');
 });
}
