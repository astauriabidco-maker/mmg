import {test,expect} from '@playwright/test';
async function toggleOptions(page){if(await page.locator('.operator-options-dialog').getAttribute('open')===null)await page.getByRole('button',{name:'Options',exact:true}).click();else await page.getByRole('button',{name:'Fermer les options',exact:true}).click();}
// PINs, identities and all workshop responses below are synthetic.
async function mock(page, sockets=[]) {
 const calls=[];
 await page.routeWebSocket(/\/ws\//,socket=>sockets.push(socket));
 await page.route('**/api/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;calls.push({path,method:request.method(),body:request.postData()});
  if(path==='/api/workshop-kiosk/operators') return route.fulfill({contentType:'application/json',body:JSON.stringify([{id:1,display_name:'Opérateur A'},{id:2,display_name:'Opérateur B'}])});
  if(path==='/api/workshop-kiosk/token') {
   const pin=request.postDataJSON().pin;expect(Object.keys(request.postDataJSON()).sort()).toEqual(['operator_id','pin']);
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
async function enter(page, pin='1234', openWork=true) {
    const workshop = page.getByRole('button',{name:'PVC',exact:true});
    await expect(workshop.or(page.getByRole('region',{name:'Choix de l’opérateur'})).or(page.getByLabel('PIN personnel',{exact:true})).first()).toBeVisible();
    if (await workshop.isVisible()) await workshop.click();
    if (await page.getByLabel('PIN personnel',{exact:true}).count()===0) await page.getByRole('button',{name:pin==='9999'?'Opérateur B':'Opérateur A',exact:true}).click();
    await page.getByLabel('PIN personnel',{exact:true}).fill(pin);
    await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();
    await expect(page.locator('main.mmg-operator-kiosk')).toBeVisible();
    if (!openWork) return;
    const resume=page.getByRole('region',{name:'Travail en cours'});
    await expect(resume.or(page.getByRole('region',{name:'Opération sélectionnée'})).or(page.getByRole('dialog',{name:'Action de production'})).first()).toBeVisible();
    if(await resume.isVisible()) await resume.getByRole('button',{name:/^Revenir à ma position$|^Revenir à mon lot$/}).click();
}
const mutations=calls=>calls.filter(c=>c.method!=='GET'&&c.path!=='/api/workshop-kiosk/token');
test('borne : PIN seul, retour accueil sans arrêt et reprise du brouillon personnel',async({page},info)=>{
 const calls=await mock(page);await page.setViewportSize({width:1920,height:1080});await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur A',exact:true}).click();
 await expect(page.getByLabel('Identifiant',{exact:true})).toHaveCount(0);
 const key=await page.getByRole('button',{name:'1',exact:true}).boundingBox();expect(key.height).toBeGreaterThanOrEqual(64);
 await page.screenshot({path:info.outputPath('kiosk-home-1920.png'),fullPage:true});
 await enter(page);await expect(page.getByRole('button',{name:'Terminé sur cet écran',exact:true})).toBeVisible();expect((await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).boundingBox()).height).toBeGreaterThanOrEqual(64);expect((await page.getByRole('button',{name:'Pause avec motif',exact:true}).boundingBox()).height).toBeGreaterThanOrEqual(64);
 await page.getByRole('button',{name:'Déclarer une quantité terminée',exact:true}).click();await page.getByLabel('Quantité terminée maintenant',{exact:true}).fill('1');
 await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).click();await expect(page.getByRole('heading',{name:'Bienvenue chez MMG'})).toBeVisible();
 expect(mutations(calls)).toEqual([]);await expect(page.getByText('POSITION-A',{exact:false})).toHaveCount(0);
 await enter(page,'1234',false);
 const resume=page.getByRole('region',{name:'Travail en cours'});
 await expect(resume).toContainText('Position POSITION-A');
 await expect(resume.getByLabel('Temps du travail en cours')).toHaveText(/00:00:3[5-9]/);
 await resume.getByRole('button',{name:'Revenir à ma position',exact:true}).click();
 await expect(page.getByLabel('Quantité terminée maintenant',{exact:true})).toHaveValue('1');
 await page.screenshot({path:info.outputPath('kiosk-partial-draft-1920.png'),fullPage:true});expect(mutations(calls)).toEqual([]);
});
test('borne : le collègue suivant ne voit pas le brouillon précédent',async({page})=>{
 const calls=await mock(page);await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur A',exact:true}).click();await enter(page);
 await page.getByRole('button',{name:'Déclarer une quantité terminée',exact:true}).click();await page.getByLabel('Quantité terminée maintenant',{exact:true}).fill('1');
 await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).click();await enter(page,'9999');
 await expect(page.getByRole('heading',{name:'Position POSITION-B',exact:true})).toBeVisible();await expect(page.getByLabel('Quantité terminée maintenant',{exact:true})).toHaveCount(0);await expect(page.getByText('POSITION-A',{exact:false})).toHaveCount(0);expect(mutations(calls)).toEqual([]);
});
test('borne opérateur · retour après 15 minutes sans interaction, sans pause ni déclaration', async ({page}) => {
    await page.clock.install();
    const calls = await mock(page);
    await page.goto('/atelier');
    await enter(page);
    const screen = page.locator('main.mmg-operator-kiosk');
    await page.clock.fastForward(91_000);
    await expect(screen).toBeVisible();
    await toggleOptions(page);
    await expect(page.getByText(/15 min sans interaction/)).toBeVisible();
    await toggleOptions(page);
    await page.clock.fastForward(14 * 60_000);
    await expect(screen).toBeVisible();
    await page.keyboard.press('Tab');
    await page.clock.fastForward(14 * 60_000);
    await expect(screen).toBeVisible();
    await page.clock.fastForward(62_000);
    await expect(page.getByRole('heading', {name:'Bienvenue chez MMG'})).toBeVisible();
    expect(await page.evaluate(()=>sessionStorage.getItem('mmg-kiosk-auth'))).toBeNull();
    expect(mutations(calls)).toEqual([]);
});

for (const workshop of ['AUTRES','PLIAGE']) {
    test('borne opérateur · délai et activité souris en ' + workshop, async ({page}) => {
        await page.clock.install();
        const calls = await mock(page);
        await page.goto('/atelier');
        await page.getByRole('button',{name:workshop,exact:true}).click();
        await page.getByRole('button',{name:'Opérateur A',exact:true}).click();
        await page.getByLabel('PIN personnel',{exact:true}).fill('1234');
        await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();
        const exit = page.getByRole('button',{name:'Terminé sur cet écran'});
        await expect(exit).toBeVisible();
        await page.mouse.move(30,40);
        await page.clock.fastForward(14 * 60_000);
        await expect(exit).toBeVisible();
        await page.mouse.move(150,160);
        await page.clock.fastForward(2 * 60_000);
        await expect(exit).toBeVisible();
        await page.clock.fastForward(13 * 60_000 + 2_000);
        await expect(page.getByRole('heading',{name:'Bienvenue chez MMG'})).toBeVisible();
        expect(mutations(calls)).toEqual([]);
    });
}
test('borne : erreur PIN générique et nouvelle saisie sans identité exposée',async({page})=>{
 const calls=await mock(page);await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur A',exact:true}).click();await page.getByLabel('PIN personnel',{exact:true}).fill('0000');await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();await expect(page.getByRole('alert')).toContainText('PIN non reconnu');await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('');expect(mutations(calls)).toEqual([]);
});

test('borne : quitter une connexion en attente empêche toute connexion tardive',async({page})=>{
 await mock(page);let release;const hold=new Promise(resolve=>{release=resolve;});
 await page.route('**/api/workshop-kiosk/token',async route=>{await hold;try{await route.fulfill({contentType:'application/json',body:JSON.stringify({access_token:'synthetic-late',username:'operator-a',role:'OPERATOR',roles:['OPERATOR'],permissions:['PROD_VIEW'],stations:[]})});}catch{/* Navigation aborted this request. */}});
 await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur A',exact:true}).click();await page.getByLabel('PIN personnel',{exact:true}).fill('1234');await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();await page.goto('/login');release();
 await expect(page.getByRole('heading',{name:'MMG Make Metal',exact:true})).toBeVisible();expect(await page.evaluate(()=>sessionStorage.getItem('mmg-kiosk-auth'))).toBeNull();
});
test('borne : accueil tactile 2560 pleine largeur sans débordement',async({page},info)=>{
 await mock(page);await page.setViewportSize({width:2560,height:1440});await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur A',exact:true}).click();await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect((await page.locator('.mmg-kiosk-home').boundingBox()).width).toBe(2560);await page.screenshot({path:info.outputPath('kiosk-home-2560.png'),fullPage:true});
});


for(const width of [1920,2560])test(`borne poste validé ${width} : objectifs, fiches et historique sans mutation`,async({page},info)=>{
 const calls=await mock(page);await page.setViewportSize({width,height:1440});const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Paris'}).format(new Date());
 let history=false;await page.route('**/api/v2/workshop/production-goals',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([{id:701,label:'Portes et ensembles fictifs',operator_name:'operator-a',station:'PVC_DEBIT',starts_on:today,ends_on:today,completed_quantity:6,target_quantity:10,percent:60,remaining_quantity:4,state:'current',archived:history}])}));
 await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur A',exact:true}).click();await enter(page);const detail=page.getByRole('region',{name:'Opération sélectionnée'}),goals=page.locator('.operator-goals-slot');
 await expect(goals.getByRole('progressbar')).toHaveAttribute('value','6');await expect(goals).toContainText('6 / 10');
 await expect(detail.getByRole('button',{name:'Déclarer une quantité terminée',exact:true})).toBeVisible();await expect(detail.getByLabel('Temps actif',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:/^Mes fiches/}).click();await expect(page.getByRole('dialog',{name:'Mes fiches'})).toBeVisible();const task=page.getByRole('button',{name:/^KIOSK-TEST \/ POSITION-A/});expect(await task.evaluate(el=>{el.classList.add('border-red-400');return getComputedStyle(el).backgroundColor })).toBe('rgb(149, 40, 38)');
 await task.evaluate(el=>{el.classList.remove('border-red-400');el.classList.add('border-orange-400');});
 await expect(task).toHaveCSS('background-color','rgb(168, 74, 7)');
 await page.getByRole('button',{name:'Fermer les fiches',exact:true}).click();
 history=true;await toggleOptions(page);await page.getByRole('button',{name:'Actualiser',exact:true}).click();await toggleOptions(page);await expect(goals).toContainText('Aucun objectif défini');await goals.getByRole('button',{name:'Voir les objectifs',exact:true}).click();
 await page.getByRole('dialog',{name:'Détail des objectifs'}).getByRole('button',{name:'Historique',exact:true}).click();await expect(page.getByRole('dialog',{name:'Détail des objectifs'}).getByRole('progressbar')).toHaveAttribute('value','6');await page.getByRole('button',{name:'Fermer les objectifs',exact:true}).click();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(mutations(calls)).toEqual([]);await page.screenshot({path:info.outputPath(`kiosk-workstation-${width}.png`),fullPage:true});
});
test('objectifs indisponibles : erreur et réessai conservés sans faux état vide',async({page})=>{
 const calls=await mock(page);await page.setViewportSize({width:1920,height:1080});await page.route('**/api/v2/workshop/production-goals',route=>route.fulfill({status:503,contentType:'application/json',body:'{}'}));await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur A',exact:true}).click();await enter(page);
 const goals=page.locator('.operator-goals-slot');await expect(goals.locator('.operator-goal-summary').getByText(/Objectifs indisponibles/)).toBeVisible();await goals.getByRole('button',{name:'Voir les objectifs',exact:true}).click();await expect(page.getByRole('dialog',{name:'Détail des objectifs'}).getByRole('button',{name:'Réessayer les objectifs',exact:true})).toBeVisible();await expect(page.getByRole('dialog',{name:'Détail des objectifs'}).getByRole('region',{name:'Objectifs de production',exact:true})).not.toHaveAttribute('data-operator-empty','true');expect(mutations(calls)).toEqual([]);
});

for (const [width,height] of [[320,740],[390,844],[768,1024],[1080,1920],[1280,800],[1920,1080],[2560,1440],[3840,2160]]) {
 test(`borne pleine page ${width}x${height} : PIN puis fiche partielle sans mutation`,async({page},info)=>{
  const calls=await mock(page);await page.setViewportSize({width,height});
  await page.route('**/api/v2/workshop/tasks?*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([{id:101,order_id:10,order_reference:'KIOSK-TEST',position_id:20,position_reference:'POSITION-A',station:'PVC_PACKAGING',station_name:'Emballage PVC',material:'PVC',assigned_to:'operator-a',active_operator:null,status:'PAUSED',quantity:2,completed_quantity:1,available_quantity:1,active_seconds:35,priority:25,autonomous_allowed:false,visual_url:'/api/v2/workshop/positions/20/visual',width:900,height:1100,bureau_spec:{opening:'Ouvrant test à droite'}}])}));
  await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await page.getByRole('button',{name:'Opérateur A',exact:true}).click();
  const visual=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=480;c.height=700;const x=c.getContext('2d');x.fillStyle='#fff';x.fillRect(0,0,480,700);x.strokeStyle='#253f36';x.lineWidth=8;x.strokeRect(40,40,400,620);return c.toDataURL('image/png').split(',')[1];});
  await page.route('**/api/v2/workshop/positions/20/visual',route=>route.fulfill({contentType:'image/png',body:Buffer.from(visual,'base64')}));await expect(page.getByLabel('PIN personnel',{exact:true})).toBeVisible();
  const home=await page.locator('.mmg-kiosk-home').boundingBox();expect(home.x).toBe(0);expect(home.width).toBe(width);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if(width===1080) await page.screenshot({path:info.outputPath('pin-portrait-synthetic.png'),fullPage:true});
  await enter(page);
  const main=page.locator('main.mmg-operator-kiosk'),detail=page.getByRole('region',{name:'Opération sélectionnée'}),summary=detail.getByRole('region',{name:'Bilan de production'}),resume=detail.getByRole('button',{name:'Reprendre',exact:true});
  await expect(summary).toContainText('Pièces bonnes1');await expect(summary).toContainText('Restantes à faire1');await expect(resume).toBeVisible();
  await expect(detail.getByRole('img',{name:'Plan de la position POSITION-A',exact:true})).toBeVisible();
  const box=await main.boundingBox();expect(box.x).toBe(0);expect(box.width).toBe(width);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const end=await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).boundingBox();expect(end.height).toBeGreaterThanOrEqual(64);
  await toggleOptions(page);const options=await page.locator('.operator-options-dialog .operator-sync').boundingBox();expect(options.x).toBeGreaterThanOrEqual(0);expect(options.x+options.width).toBeLessThanOrEqual(width);await expect(page.getByRole('button',{name:'Actualiser',exact:true})).toBeVisible();await toggleOptions(page);
  if(width>=768) { const b=await resume.boundingBox();expect(b.y+b.height).toBeLessThan(height); }
  if(width===1080) { expect((await detail.boundingBox()).width).toBeGreaterThan(width-100); }
  await page.screenshot({path:info.outputPath(`operator-fluid-${width}x${height}-synthetic.png`),fullPage:true});
  if(width===1920) {
   await page.setViewportSize({width:1080,height:1920});await expect(summary).toContainText('Restantes à faire1');
   expect((await main.boundingBox()).width).toBe(1080);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   await page.setViewportSize({width:1920,height:1080});expect((await main.boundingBox()).width).toBe(1920);
  }
  expect(mutations(calls)).toEqual([]);await expect(detail.getByText('En pause',{exact:true})).toBeVisible();
  await expect(detail.getByLabel('Temps actif',{exact:true})).toHaveText('00:00:35');
 });
}

for(const size of [{width:1920,height:1080},{width:2560,height:1440},{width:768,height:1024},{width:1024,height:768}])for(const mode of ['ready','running','blocked'])test(`borne trois états ${size.width} : ${mode}`,async({page},info)=>{
 const calls=await mock(page);await page.setViewportSize(size);const good=mode==='ready'?0:2;
 await page.route('**/api/v2/workshop/tasks?*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([{id:101,order_id:10,order_reference:'KIOSK-TEST',position_id:20,position_reference:'POSITION-A',station:'PVC_DEBIT',station_name:'Débit PVC',material:'PVC',assigned_to:'operator-a',active_operator:mode==='running'?'operator-a':null,status:mode==='blocked'?'ISSUE':mode==='running'?'IN_PROGRESS':'PENDING',quantity:5,completed_quantity:good,available_quantity:5-good,scrap_quantity:mode==='blocked'?1:0,issue_notes:mode==='blocked'?'Recette temporaire entièrement fictive : contrôle de la remontée du blocage chef vers la vue opérateur. À lever après les captures et vérification de la qualité.':null,active_seconds:35,priority:25,autonomous_allowed:mode==='running',visual_url:'/api/v2/workshop/positions/20/visual',order_priority:50,due_date:'2099-12-31',revision:3,next_operation:{id:103,station:'PVC_SOUDURE',station_name:'Soudure fictive',status:'PENDING',assigned_to:'operator-b',quantity:5,completed_quantity:0,available_quantity:good},bureau_spec:{instructions:'Consigne de démonstration : contrôler la finition.'}}].concat(mode==='blocked'?[{id:102,order_id:11,order_reference:'ACTIVE-SYNTHETIC',position_reference:'0000000003',station:'PVC_DEBIT',station_name:'Débit PVC',assigned_to:'operator-a',active_operator:'operator-a',status:'IN_PROGRESS',quantity:1,completed_quantity:0,available_quantity:1,timer_monitors:[{kind:'operator',username:'operator-a',due_at:'2020-01-01T00:00:00Z',threshold_seconds:7200}]}]:[]))}));
 const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=500;c.height=500;const x=c.getContext('2d');x.fillStyle='#fffefb';x.fillRect(0,0,500,500);x.strokeStyle='#285d50';x.lineWidth=6;x.strokeRect(80,40,340,400);x.strokeRect(100,60,140,360);x.strokeRect(260,60,140,360);x.fillStyle='#285d50';x.font='16px sans-serif';x.fillText('Croquis entièrement fictif',150,480);return c.toDataURL('image/png').split(',')[1]});
 await page.route('**/api/v2/workshop/positions/20/visual',route=>route.fulfill({contentType:'image/png',body:Buffer.from(png,'base64')}));
 await page.route('**/api/v2/workshop/production-goals',route=>route.fulfill({contentType:'application/json',body:JSON.stringify([{id:701,label:'Portes fictives',operator_name:'operator-a',station:'PVC_DEBIT',starts_on:'2026-01-01',ends_on:'2099-12-31',completed_quantity:10+good,target_quantity:20,percent:(10+good)*5,remaining_quantity:10-good,state:'active',archived:false}].concat(size.width>=1920?[{id:702,label:'Ensembles fictifs',operator_name:'operator-a',station:'PVC_DEBIT',starts_on:'2026-01-01',ends_on:'2099-12-31',completed_quantity:6,target_quantity:10,percent:60,remaining_quantity:4,state:'active',archived:false}]:[]))}));
 await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await enter(page);await expect(page.locator('main.mmg-operator-kiosk')).toBeVisible();if(mode==='blocked'){await page.getByRole('button',{name:'Mes fiches (2)',exact:true}).click();await page.locator('.operator-task-views button').filter({hasText:'En attente'}).click();await page.getByLabel(/^KIOSK-TEST \/ POSITION-A Débit PVC/).click();}const detail=page.getByRole('region',{name:'Opération sélectionnée'}),summary=detail.getByRole('region',{name:'Bilan de production'});
 await expect(detail.getByRole('img',{name:'Plan de la position POSITION-A',exact:true})).toBeVisible();await expect(summary.locator('.operator-good strong')).toHaveText(String(good));await expect(summary.locator('.operator-scrap strong')).toHaveText(mode==='blocked'?'1':'0');
 const mainButton=detail.getByRole('button',{name:mode==='blocked'?'En attente du contrôle du chef':mode==='running'?'Déclarer une quantité terminée':'Démarrer',exact:true});await expect(mainButton).toBeVisible();
 if(mode==='blocked'){
  await expect(detail.locator('.operator-block-state')).toHaveCSS('background-color','rgb(252, 235, 234)');
  await expect(page.locator('.operator-global-warnings').getByRole('alert')).toHaveCount(0);
  const review = detail.getByRole('region',{name:'Temps de l’opération'}).getByRole('button',{name:'Vérifier le chrono',exact:true});
  await expect(review).toBeVisible();
  await review.click();
  const reviewDialog = page.getByRole('dialog',{name:'Chronomètres à vérifier',exact:true});
  await expect(reviewDialog.getByRole('alert')).toContainText('ACTIVE-SYNTHETIC / 0000000003');
  await expect(reviewDialog.getByRole('alert')).toContainText('120 min');
  await reviewDialog.getByRole('button',{name:'Fermer',exact:true}).click();
  await expect(review).toBeFocused();
 }
 else {
  await expect(page.getByRole('button',{name:'Vérifier le chrono',exact:true})).toHaveCount(0);
  await expect(mainButton).toHaveCSS('background-color','rgb(6, 107, 159)');
 }
 const badge = detail.locator('.operator-status [data-workshop-signal="' + ({ready:'ready',running:'running',blocked:'blocked'}[mode]) + '"]');
 await expect(badge).toHaveCSS('background-color', {ready:'rgb(6, 107, 159)',running:'rgb(99, 59, 145)',blocked:'rgb(149, 40, 38)'}[mode]);
 await expect(badge.locator('svg')).toHaveAttribute('aria-hidden','true');
 if(mode==='running'){
  await expect(detail.getByRole('button',{name:'Pause avec motif',exact:true})).toHaveCSS('background-color','rgb(168, 74, 7)');
  await expect(detail.getByRole('button',{name:'Lancer un cycle autonome',exact:true})).toHaveCSS('background-color','rgb(99, 59, 145)');
  await expect(detail.getByRole('button',{name:'Signaler un blocage',exact:true})).toHaveCSS('background-color','rgb(149, 40, 38)');
 }
 if(mode==='blocked')await expect(mainButton).toBeDisabled();else await expect(mainButton).toBeEnabled();const box=await mainButton.boundingBox();expect(box.y+box.height).toBeLessThan(size.height);expect(box.height).toBeGreaterThanOrEqual(64);
 if(size.width>=1920){const layout=await page.locator('.operator-reference-workspace').boundingBox(),support=await page.locator('.operator-production-pane').boundingBox();for(const selector of ['.operator-production-pane','[aria-label="Fiche technique de la position"]']){const column=await page.locator(selector).boundingBox();expect(Math.abs(column.y+column.height-support.y-support.height)).toBeLessThanOrEqual(1);}expect(Math.abs(layout.y+layout.height-support.y-support.height)).toBeLessThanOrEqual(1);const supportChildren=await page.locator('.operator-goals-slot').evaluate(el=>[...el.children].filter(x=>x.getBoundingClientRect().height>0).map(x=>({top:x.getBoundingClientRect().top,bottom:x.getBoundingClientRect().bottom})));for(const child of supportChildren){expect(child.top).toBeGreaterThanOrEqual(layout.y);expect(child.bottom).toBeLessThanOrEqual(size.height-16);}}if(size.width>=1920){const overflow=await page.evaluate(()=>({document:document.documentElement.scrollHeight-innerHeight,main:document.querySelector('main').scrollHeight-document.querySelector('main').clientHeight}));expect(overflow.document).toBeLessThanOrEqual(1);expect(overflow.main).toBeLessThanOrEqual(1);await expect(page.getByRole('region',{name:'Consignes du bureau'})).toBeVisible();await expect(page.getByRole('region',{name:'Relais vers le poste suivant'})).toBeVisible();await expect(page.getByLabel('Temps actif',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Voir les objectifs',exact:true})).toBeVisible();await expect(page.getByRole('link')).toHaveCount(0);}if(size.width>900){const m=await page.evaluate(()=>({main:document.querySelector('main').scrollHeight-document.querySelector('main').clientHeight,panels:[...document.querySelectorAll('.operator-technical-panel,.operator-production-pane')].map(e=>({overflow:e.scrollHeight-e.clientHeight,bottom:e.getBoundingClientRect().bottom})),buttons:[...document.querySelectorAll('main button')].map(e=>e.getBoundingClientRect()).filter(r=>r.height&&r.width).map(r=>r.bottom)}));expect(m.main).toBeLessThanOrEqual(1);for(const panel of m.panels){expect(panel.overflow).toBeLessThanOrEqual(1);expect(panel.bottom).toBeLessThanOrEqual(size.height-10);}expect(Math.max(...m.buttons)).toBeLessThanOrEqual(size.height);}const exitBox=await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).boundingBox();expect(exitBox.width).toBeGreaterThanOrEqual(180);expect(exitBox.height).toBeLessThanOrEqual(88);const headerBox=await page.locator('.operator-page-header').boundingBox();expect(headerBox.height).toBeLessThan(240);await expect(page.locator('.operator-goals-slot').getByRole('progressbar').first()).toHaveAttribute('value',String(10+good));expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(mutations(calls)).toEqual([]);await page.screenshot({path:info.outputPath(`kiosk-integrated-${size.width}-${mode}-synthetic.png`),fullPage:true});
 if(size.width>=1920){await page.route('**/api/v2/workshop/production-goals',route=>route.fulfill({contentType:'application/json',body:'[]'}));await toggleOptions(page);await page.getByRole('button',{name:'Actualiser',exact:true}).click();await toggleOptions(page);await expect(page.locator('.operator-goal-summary').getByText('Aucun objectif défini au bureau pour cette période.',{exact:true})).toBeVisible();const layout=await page.locator('.operator-reference-workspace').boundingBox(),support=await page.locator('.operator-production-pane').boundingBox();for(const selector of ['.operator-production-pane','[aria-label="Fiche technique de la position"]']){const column=await page.locator(selector).boundingBox();expect(Math.abs(column.y+column.height-support.y-support.height)).toBeLessThanOrEqual(1);}expect(Math.abs(layout.y+layout.height-support.y-support.height)).toBeLessThanOrEqual(1);expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(1);if(mode==='running'){for(const name of ['Lancer un cycle autonome','Pause avec motif']){const b=await page.getByRole('button',{name,exact:true}).boundingBox();expect(b.y+b.height).toBeLessThanOrEqual(size.height-16);}}await page.screenshot({path:info.outputPath(`kiosk-bottom-${size.width}-${mode}-empty-synthetic.png`),fullPage:true});}
});

for (const viewport of [{width:2560,height:1440},{width:1024,height:768}]) test('borne : une part démarre pendant le travail du collègue et contrôle son quota à ' + viewport.width, async ({page},info) => {
    await mock(page);
    await page.setViewportSize(viewport);
    let ownRunning=false, ownGood=0;
    const mutations=[];
    await page.route(/\/v2\/workshop\/tasks(?:\?.*)?$/, route => route.fulfill({json:[{
        id:101, order_id:10, order_reference:'KIOSK-PARTS', position_id:20, position_reference:'P1',
        station:'PVC_DEBIT', station_name:'Débit PVC', material:'PVC', assigned_to:null,
        active_operator:'operator-b', status:'IN_PROGRESS', split_assignment:true, quantity:10,
        completed_quantity:ownGood, available_quantity:10-ownGood, active_seconds:70, priority:25,
        my_quantity_share:{operator:'operator-a',quantity:6,completed_quantity:ownGood,remaining_quantity:6-ownGood,scrap_quantity:0,active_seconds:12,running:ownRunning},
        active_operators:[{username:'operator-b',responsible:false}, ...ownRunning ? [{username:'operator-a',responsible:false}] : []],
    }]}));
    await page.route(/\/v2\/workshop\/tasks\/101\/(start|complete)$/, async route => {
        const action = new URL(route.request().url()).pathname.split('/').at(-1);
        const body = route.request().postDataJSON(); mutations.push({action, body});
        if (action === 'start') ownRunning = true;
        else { ownGood = body.quantity; ownRunning = false; }
        await route.fulfill({json:action === 'complete' ? {
            split_assignment:true, status:'IN_PROGRESS', quantity:10, remaining_quantity:4,
            production_report:{quantity:body.quantity,scrap_quantity:0},
            quantity_shares:[{operator:'operator-a',remaining_quantity:0},{operator:'operator-b',remaining_quantity:4}],
            next_operation:{id:201,station_name:'Usinage ALU',available_quantity:6},
        } : {}});
    });

    await page.goto('/atelier');
    await page.getByRole('button',{name:'PVC',exact:true}).click();
    await enter(page);
    const detail = page.getByRole('region',{name:'Opération sélectionnée'});
    await expect(page.getByRole('region',{name:'Travail en cours'})).toHaveCount(0);
    const nextAction = detail.getByRole('region',{name:'Prochaine action'});
    await expect(nextAction.getByText('Votre part · 6 pièces',{exact:true})).toBeVisible();
    await expect(nextAction.getByRole('button',{name:'Reprendre ma part',exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(1);
    await expect(detail.getByRole('progressbar',{name:'Avancement de votre part'})).toHaveAttribute('max','6');
    await expect(detail.getByLabel('Temps actif',{exact:true})).toHaveText('00:00:12');
    await nextAction.getByRole('button',{name:'Reprendre ma part',exact:true}).click();
    await detail.getByRole('button',{name:'Déclarer une quantité terminée',exact:true}).click();
    const dialog = page.getByRole('dialog',{name:'Action de production'});
    await dialog.getByLabel('Quantité terminée maintenant',{exact:true}).fill('7');
    const confirm = dialog.getByRole('button',{name:/Enregistrer|Confirmer|Valider/});
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel('Quantité terminée maintenant',{exact:true}).fill('6');
    await confirm.click();
    await expect(nextAction.getByRole('status')).toContainText('Déclaration enregistrée · 6 pièces bonnes · Votre part est terminée · Usinage ALU : 6 pièces disponibles');
    await expect(detail.getByRole('button',{name:'Part terminée',exact:true})).toBeDisabled();
    const overflow = await detail.getByRole('region',{name:'Production et actions'}).evaluate(el=>Math.max(el.scrollHeight-el.clientHeight,el.getBoundingClientRect().bottom-innerHeight));
    expect(overflow).toBeLessThanOrEqual(1);
    expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(1);
    await expect(detail.getByText(/Position entière 6 \/ 10 bonnes/)).toBeVisible();
    expect(mutations.map(item=>item.action)).toEqual(['start','complete']);
    expect(mutations[1].body.quantity).toBe(6);
    await page.screenshot({path:info.outputPath('borne-part-6-terminee.png')});
});


test('borne : une position répartie est distinguée de l’attente amont dans le lot', async ({page},info) => {
    const calls = await mock(page);
    const base = {order_id:10, order_reference:'KIOSK-LOT-PARTS', station:'PVC_DEBIT', station_name:'Débit PVC',
        material:'PVC', assigned_to:'operator-a', status:'PENDING', quantity:2, completed_quantity:0,
        available_quantity:2, active_seconds:0};
    await page.route('**/api/v2/workshop/tasks?*', route=>route.fulfill({json:[
        {...base,id:101,position_id:20,position_reference:'L1'},
        {...base,id:102,position_id:21,position_reference:'L2'},
        {...base,id:103,position_id:22,position_reference:'P3',split_assignment:true,assigned_to:null,
            my_quantity_share:{operator:'operator-a',quantity:1,remaining_quantity:1,completed_quantity:0,active_seconds:0}},
        {...base,id:104,position_id:23,position_reference:'AMONT',available_quantity:0},
    ]}));
    await page.setViewportSize({width:1024,height:768});
    await page.goto('/atelier');
    await page.getByRole('button',{name:'PVC',exact:true}).click();
    await enter(page);
    await page.getByRole('button',{name:/^Mes fiches/}).click();
    const taskDrawer=page.getByRole('dialog',{name:'Mes fiches'});
    const sharedTask=taskDrawer.getByRole('button',{name:/KIOSK-LOT-PARTS \/ P3.*Votre part : 1 pièce$/});
    await expect(sharedTask.getByText('Votre part : 1 pièce',{exact:true})).toBeVisible();
    await expect(taskDrawer.getByRole('button',{name:/Lot · Débit PVC · 2 positions prêtes/})).toBeVisible();
    await sharedTask.click();
    const nextAction=page.getByRole('region',{name:'Prochaine action'});
    await expect(nextAction.getByRole('button',{name:'Démarrer ma part',exact:true})).toBeVisible();
    await expect(nextAction.getByText('Votre part · 1 pièce',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:/^Mes fiches/}).click();
    await taskDrawer.getByRole('button',{name:'Lot · Débit PVC · 2 positions prêtes',exact:true}).click();
    const lot=page.getByRole('region',{name:'Lot de chantier au poste'});
    const split=lot.getByRole('row').filter({has:page.getByRole('rowheader',{name:'P3',exact:true})});
    await expect(split.getByRole('cell',{name:'Répartie entre opérateurs',exact:true})).toBeVisible();
    await expect(split.getByRole('checkbox',{name:'Inclure la position P3'})).toBeDisabled();
    const upstream=lot.getByRole('row').filter({has:page.getByRole('rowheader',{name:'AMONT',exact:true})});
    await expect(upstream.getByRole('cell',{name:'En attente amont',exact:true})).toBeVisible();
    await expect(lot.getByRole('button',{name:'Démarrer le lot (2 positions)',exact:true})).toBeEnabled();
    expect(mutations(calls)).toEqual([]);
    await page.screenshot({path:info.outputPath('borne-lot-partage.png')});
});


for (const viewport of [{width:2560,height:1440},{width:1024,height:768}]) test('borne : retour direct au lot en cours à ' + viewport.width, async ({page},info) => {
    const calls = await mock(page);
    const lot={lot_id:'synthetic-active-lot',anchor_task_id:101,task_ids:[101,102],operator:'operator-a',elapsed_seconds:91};
    const base={order_id:10,order_reference:'AT-LOT-FICTIF',station:'PVC_DEBIT',station_name:'Débit PVC',material:'PVC',assigned_to:'operator-a',status:'IN_PROGRESS',quantity:2,completed_quantity:0,available_quantity:2,active_seconds:0};
    await page.addInitScript(()=>sessionStorage.setItem('mmg-kiosk-draft:operator-a',JSON.stringify({selectedId:103,savedAt:Date.now()})));
    await page.route(/\/v2\/workshop\/tasks(?:\?.*)?$/, route=>route.fulfill({json:[
        {...base,id:102,position_id:22,position_reference:'L2',active_lot:lot,active_operator:null},
        {...base,id:103,order_id:11,order_reference:'DOSSIER-PRET',position_id:23,position_reference:'AUTRE',status:'PENDING',active_operator:null},
        {...base,id:101,position_id:21,position_reference:'L1',active_lot:lot,active_operator:'operator-a'},
    ]}));
    await page.setViewportSize(viewport);
    await page.goto('/atelier');
    await enter(page,'1234',false);
    const resume=page.getByRole('region',{name:'Travail en cours'});
    const go=resume.getByRole('button',{name:'Revenir à mon lot',exact:true});
    await expect(resume).toContainText('Lot de 2 positions');
    await expect(resume).toContainText('AT-LOT-FICTIF · Débit PVC');
    await expect(resume.getByLabel('Temps du travail en cours')).toHaveText(/00:01:3[1-9]/);
    await expect(page.getByRole('heading',{name:'Position AUTRE',exact:true})).toHaveCount(0);
    const bounds=await go.boundingBox();
    expect(bounds.height).toBeGreaterThanOrEqual(80);
    expect(bounds.y+bounds.height).toBeLessThan(viewport.height);
    expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(1);
    await page.screenshot({path:info.outputPath('retour-lot-borne.png')});
    await go.click();
    const active=page.getByRole('region',{name:'Lot de chantier au poste'});
    await expect(active.getByRole('heading',{name:'AT-LOT-FICTIF · Débit PVC'})).toBeVisible();
    await expect(active.getByText(/^Temps du lot : 00:01:3/)).toBeVisible();
    await expect(active.getByRole('rowheader',{name:'L1',exact:true})).toBeVisible();
    await expect(active.getByRole('rowheader',{name:'L2',exact:true})).toBeVisible();
    await expect(active.getByRole('button',{name:/^Démarrer le lot/})).toHaveCount(0);
    expect(mutations(calls)).toEqual([]);
});

test('borne : retour à la part active avec son temps personnel', async ({page},info) => {
    const calls=await mock(page);
    await page.route(/\/v2\/workshop\/tasks(?:\?.*)?$/, route=>route.fulfill({json:[{
        id:101,order_id:10,order_reference:'AT-PARTAGE-FICTIF',position_id:20,position_reference:'P3',
        station:'PVC_DEBIT',station_name:'Débit PVC',material:'PVC',status:'IN_PROGRESS',split_assignment:true,
        active_operator:'operator-b',active_operators:[{username:'operator-a',responsible:false},{username:'operator-b',responsible:false}],
        active_seconds:208,quantity:10,completed_quantity:4,available_quantity:6,
        my_quantity_share:{operator:'operator-a',quantity:6,remaining_quantity:6,completed_quantity:0,active_seconds:57,running:true},
    }]}));
    await page.setViewportSize({width:2560,height:1440});
    await page.goto('/atelier');
    await enter(page,'1234',false);
    const resume=page.getByRole('region',{name:'Travail en cours'});
    await expect(resume).toContainText('Position P3');
    await expect(resume.getByLabel('Temps du travail en cours')).toHaveText(/00:00:5[7-9]|00:01:0[0-4]/);
    const go=resume.getByRole('button',{name:'Revenir à ma position',exact:true});
    expect((await go.boundingBox()).height).toBeGreaterThanOrEqual(80);
    await page.screenshot({path:info.outputPath('retour-position-borne.png')});
    await go.click();
    const position=page.getByRole('region',{name:'Opération sélectionnée'});
    await expect(position.getByRole('heading',{name:'Position P3',exact:true})).toBeVisible();
    await expect(position.getByRole('button',{name:'Déclarer une quantité terminée',exact:true})).toBeEnabled();
    await expect(position.getByLabel('Temps actif',{exact:true})).toHaveText(/00:00:5[7-9]|00:01:0[0-4]/);
    expect(mutations(calls)).toEqual([]);
});


for (const viewport of [{width:2560,height:1440},{width:1024,height:768}]) test('borne : blocage levé et reprise manuelle de la part à ' + viewport.width, async ({page},info) => {
    const sockets=[];
    const calls=await mock(page,sockets);
    const commands=[];
    let status='ISSUE';
    const reference='P3';
    await page.route(/\/v2\/workshop\/tasks(?:\?.*)?$/, route=>route.fulfill({json:[{
        id:101,order_id:13,order_reference:'AT-FICTIF',position_id:20,position_reference:reference,
        station:'PVC_DEBIT',station_name:'Débit PVC',material:'PVC',status,split_assignment:true,
        quantity:10,completed_quantity:9,scrap_quantity:1,available_quantity:1,
        active_operator:status==='IN_PROGRESS'?'operator-a':null,
        active_operators:status==='IN_PROGRESS'?[{username:'operator-a',responsible:false}]:[],
        issue_notes:'Un défaut fictif entraîne un rebut.',
        my_quantity_share:{operator:'operator-a',quantity:6,completed_quantity:5,remaining_quantity:1,scrap_quantity:1,active_seconds:24,running:status==='IN_PROGRESS'},
        ...(status==='PAUSED'?{block_release:{id:64,rework_quantity:1}}:{}),
    }]}));
    await page.route(/\/v2\/workshop\/tasks\/101\/start$/, route=>{
        commands.push(route.request().postDataJSON());
        status='IN_PROGRESS';
        return route.fulfill({json:{}});
    });
    await page.setViewportSize(viewport);
    await page.goto('/atelier');
    await enter(page);
    const detail=page.getByRole('region',{name:'Opération sélectionnée'});
    const next=detail.getByRole('region',{name:'Prochaine action'});
    await expect(next.getByRole('button',{name:'En attente du contrôle du chef',exact:true})).toBeDisabled();
    await expect(next.getByText('Blocage levé',{exact:true})).toHaveCount(0);

    status='PAUSED';
    await expect.poll(()=>sockets.length).toBeGreaterThan(0);
    sockets.at(-1).send('refresh');
    const resume=next.getByRole('button',{name:'Reprendre ma part',exact:true});
    await expect(next.getByRole('status')).toHaveText('Blocage levé · 1 pièce à refaire');
    await expect(resume).toBeEnabled();
    await expect(detail.getByLabel('Temps actif',{exact:true})).toHaveText('00:00:24');
    expect(commands).toEqual([]);
    expect(mutations(calls)).toEqual([]);
    const panel=detail.getByRole('region',{name:'Production et actions'});
    expect(await panel.evaluate(el=>Math.max(el.scrollHeight-el.clientHeight,el.getBoundingClientRect().bottom-innerHeight))).toBeLessThanOrEqual(1);
    expect(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)).toBeLessThanOrEqual(1);
    await page.screenshot({path:info.outputPath('blocage-leve-borne.png')});

    await resume.click();
    await expect(next.getByRole('button',{name:'Déclarer une quantité terminée',exact:true})).toBeEnabled();
    await expect(next.getByText('Blocage levé',{exact:true})).toHaveCount(0);
    expect(commands).toHaveLength(1);
});
