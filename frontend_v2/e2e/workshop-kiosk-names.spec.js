import {test,expect} from '@playwright/test';
// Entirely synthetic operators, PINs and production responses. Never a real backend.
const people=[{id:11,display_name:'Alice Martin'},{id:12,display_name:'Benoît Durand'}];
async function mock(page,options={}) {
 const calls=[];
 await page.routeWebSocket(/\/ws\//,()=>{});
 await page.route('**/api/**',async route=>{
  const r=route.request(),path=new URL(r.url()).pathname;calls.push({path,method:r.method(),body:r.postData()});
  const reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
  if(path==='/api/workshop-kiosk/operators')return reply(options.people||people,options.directoryError?503:200);
  if(path==='/api/workshop-kiosk/token'){
   const body=r.postDataJSON();expect(Object.keys(body).sort()).toEqual(['operator_id','pin']);
   if(options.hold)await options.hold;
   if(options.tokenError)return reply({detail:'Indisponible'},options.tokenError);
   if(!((body.operator_id===11&&body.pin==='1111')||(body.operator_id===12&&body.pin==='2222')))return reply({detail:'Accès impossible'},401);
   return reply({access_token:'synthetic-names-'+body.operator_id,username:body.operator_id===11?'operator-a':'operator-b',display_name:body.operator_id===11?'Alice Martin':'Benoît Durand',role:'OPERATOR',roles:['OPERATOR'],stations:['PVC_PACKAGING'],permissions:['PROD_VIEW','planning:start','planning:stop','planning:pause','planning:report_issue']});
  }
  if(r.method()!=='GET')throw Error('Unexpected business mutation '+path);
  if(path==='/api/v2/workshop/tasks')return reply([{id:101,order_id:10,order_reference:'KIOSK-TEST',position_id:20,position_reference:'POSITION-A',station:'PVC_PACKAGING',station_name:'Emballage PVC',material:'PVC',assigned_to:r.headers().authorization?.includes('12')?'operator-b':'operator-a',active_operator:null,status:'PAUSED',quantity:2,completed_quantity:1,available_quantity:1,active_seconds:35,priority:25}]);
  return reply([]);
 });return calls;
}
const writes=calls=>calls.filter(c=>c.method!=='GET'&&c.path!=='/api/workshop-kiosk/token');
async function choose(page,name='Alice Martin'){await page.getByRole('button',{name,exact:true}).click();await expect(page.getByLabel('PIN personnel',{exact:true})).toBeFocused();}
async function enter(page,pin='1111'){await page.getByLabel('PIN personnel',{exact:true}).fill(pin);await page.getByRole('button',{name:'Accéder à mes tâches',exact:true}).click();}

test('sélection du nom puis PIN lié, accès aux tâches et retour sans mutation',async({page},info)=>{
 const calls=await mock(page);await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();
 await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveCount(0);
 await expect(page.getByText('Atelier PVC',{exact:true})).toHaveCSS('color',/rgb\((?:101, 59, 144|213, 193, 255)\)/);
 await choose(page);
 await expect(page.getByText('Atelier PVC',{exact:true})).toHaveCSS('color',/rgb\((?:101, 59, 144|213, 193, 255)\)/);
 await expect(page.getByRole('heading',{name:'Alice Martin',exact:true})).toBeVisible();await enter(page);
 await expect(page.getByRole('heading',{name:'MMG Atelier',exact:true})).toBeVisible();
 await expect(page.getByRole('img',{name:'MMG',exact:true})).toBeVisible();
 const summary=page.getByRole('region',{name:'Bilan de production'});await expect(summary).toContainText('Restantes à faire1');
 await expect(page.getByRole('button',{name:'Reprendre',exact:true})).toBeVisible();
 await page.screenshot({path:info.outputPath('taches.png'),fullPage:true});
 expect(calls.filter(c=>c.path.endsWith('/token'))).toHaveLength(1);
 expect(JSON.parse(calls.find(c=>c.path.endsWith('/token')).body)).toEqual({operator_id:11,pin:'1111'});
 await page.getByRole('button',{name:'Terminé sur cet écran',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Dans quel atelier travaillez-vous ?',exact:true})).toBeVisible();await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>sessionStorage.getItem('mmg-kiosk-auth'))).toBeNull();expect(writes(calls)).toEqual([]);
});

test('PIN d’un autre opérateur refusé puis changement avec effacement des chiffres',async({page})=>{
 const calls=await mock(page);await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await choose(page);await enter(page,'2222');
 await expect(page.getByRole('alert')).toContainText('PIN non reconnu pour cet opérateur');await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('');
 await page.getByLabel('PIN personnel',{exact:true}).fill('12');await page.getByRole('button',{name:'Changer d’opérateur',exact:true}).click();await expect(page.getByRole('heading',{name:'Qui êtes-vous ?',exact:true})).toBeFocused();
 await choose(page,'Benoît Durand');await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('');await enter(page,'2222');await expect(page.getByText('Benoît Durand · Mon espace atelier',{exact:true})).toBeVisible();expect(writes(calls)).toEqual([]);
});

test('annuler pendant la connexion ne laisse aucune session tardive',async({page})=>{
 let release;const hold=new Promise(resolve=>{release=resolve;});const calls=await mock(page,{hold});
 await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await choose(page);await enter(page);await expect.poll(()=>calls.filter(c=>c.path.endsWith('/token')).length).toBe(1);
 await page.getByRole('button',{name:'Changer d’opérateur',exact:true}).click();release();
 await expect(page.getByRole('heading',{name:'Qui êtes-vous ?',exact:true})).toBeVisible();await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveCount(0);
 expect(await page.evaluate(()=>sessionStorage.getItem('mmg-kiosk-auth'))).toBeNull();expect(writes(calls)).toEqual([]);
});

test('liste indisponible : réessai, aucun accès PIN sans sélection',async({page})=>{
 await mock(page,{directoryError:true});await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('liste des opérateurs est indisponible');await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveCount(0);
 await page.route('**/api/workshop-kiosk/operators?*',route=>route.fulfill({contentType:'application/json',body:JSON.stringify(people)}));await page.getByRole('button',{name:'Réessayer la liste',exact:true}).click();await choose(page);
});
test('liste vide : demande au responsable sans faux compte ni formulaire PIN',async({page})=>{
 await mock(page,{people:[]});await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await expect(page.getByText('Aucun opérateur disponible pour cet atelier. Contactez le responsable de l’atelier.',{exact:true})).toBeVisible();await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveCount(0);
});
test('compte devenu indisponible et limitation : aucune connexion de substitution',async({page})=>{
 const calls=await mock(page,{tokenError:429});await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();await choose(page);await enter(page);
 await expect(page.getByRole('alert')).toContainText('Trop de tentatives');await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('');expect(await page.evaluate(()=>sessionStorage.getItem('mmg-kiosk-auth'))).toBeNull();expect(writes(calls)).toEqual([]);
});

test('l’accueil présente le logo MMG puis les six ateliers', async ({ page }, info) => {
    for (const viewport of [
        { width: 2560, height: 1440 }, { width: 1366, height: 768 }, { width: 1024, height: 768 },
        { width: 390, height: 844 }, { width: 844, height: 390 },
    ]) {
        await page.setViewportSize(viewport);
        await page.goto('/atelier');
        const welcome = page.getByRole('heading', { name: 'Bienvenue chez MMG', exact: true });
        const logo = welcome.getByRole('img', { name: 'MMG', exact: true });
        await expect(logo).toBeVisible();
        await logo.evaluate(image => image.decode());
        const night = await page.locator('.mmg-kiosk-home').evaluate(element => getComputedStyle(element).colorScheme === 'dark');
        await expect(welcome.locator('span')).toHaveCSS('color', night ? 'rgb(244, 248, 255)' : 'rgb(149, 40, 38)');
        const question = page.getByRole('heading', { name: 'Dans quel atelier travaillez-vous ?', exact: true });
        const imageBox = await logo.boundingBox();
        const questionBox = await question.boundingBox();
        expect(imageBox.y + imageBox.height).toBeLessThan(questionBox.y);
        const choices = page.getByRole('region', { name: 'Choix de l’atelier' });
        await expect(choices.getByRole('button')).toHaveText(['ALU','PVC','ACIER','VOLET ROULANT','PLIAGE','AUTRES']);
        const lastChoice = await choices.getByRole('button', { name: 'AUTRES', exact: true }).boundingBox();
        expect(lastChoice.y + lastChoice.height).toBeLessThanOrEqual(viewport.height);
        if (viewport.width >= 844) {
            const aluminium = await choices.getByRole('button', { name: 'ALU', exact: true }).boundingBox();
            const shutters = await choices.getByRole('button', { name: 'VOLET ROULANT', exact: true }).boundingBox();
            const folding = await choices.getByRole('button', { name: 'PLIAGE', exact: true }).boundingBox();
            if (viewport.height >= 768) {
                expect(aluminium.height).toBeGreaterThanOrEqual(140);
                expect(aluminium.width).toBeGreaterThanOrEqual(300);
            }
            expect(shutters.y).toBeGreaterThan(aluminium.y);
            expect(folding.y).toBe(shutters.y);
            expect(lastChoice.y).toBe(shutters.y);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        const colors = night ? [
            ['ALU', 'rgb(74, 225, 240)'], ['PVC', 'rgb(189, 155, 255)'],
            ['ACIER', 'rgb(150, 186, 255)'], ['VOLET ROULANT', 'rgb(100, 232, 182)'],
            ['PLIAGE', 'rgb(255, 174, 159)'], ['AUTRES', 'rgb(255, 220, 101)'],
        ] : [
            ['ALU', 'rgb(6, 107, 159)'], ['PVC', 'rgb(101, 59, 144)'],
            ['ACIER', 'rgb(40, 60, 81)'], ['VOLET ROULANT', 'rgb(0, 104, 92)'],
            ['PLIAGE', 'rgb(149, 40, 38)'], ['AUTRES', 'rgb(255, 255, 255)'],
        ];
        for (const [name, background] of colors) {
            const choice = choices.getByRole('button', { name, exact: true });
            await expect(choice).toHaveCSS('background-color', background);
            const foreground = night ? 'rgb(7, 24, 44)' : name === 'AUTRES' ? 'rgb(7, 83, 121)' : 'rgb(255, 255, 255)';
            await expect(choice).toHaveCSS('color', foreground);
            await expect(choice.locator('.mmg-kiosk-workshop-icon')).toBeVisible();
        }
        const marks = await choices.locator('.mmg-kiosk-workshop-icon').evaluateAll(icons => icons.map(icon => icon.innerHTML));
        expect(new Set(marks).size).toBe(6);
        await page.screenshot({ path: info.outputPath('accueil-' + viewport.width + '.png'), fullPage: true });
    }
});

for(const [width,height] of [[320,740],[390,844],[768,1024],[1080,1920],[1024,600],[1280,800],[1366,768],[1920,1080],[2560,1440]]){
 test('noms et pavé tactile responsive '+width+'x'+height,async({page},info)=>{
  const many=[...people,...Array.from({length:10},(_,i)=>({id:30+i,display_name:'Opérateur synthétique '+(i+1)}))];
  const calls=await mock(page,{people:many});await page.setViewportSize({width,height});await page.goto('/atelier');await page.getByRole('button',{name:'PVC',exact:true}).click();
  const person=page.getByRole('button',{name:'Alice Martin',exact:true});await expect(person).toBeVisible();expect((await person.boundingBox()).height).toBeGreaterThanOrEqual(108);
  const logo = page.getByRole('img', { name: 'MMG', exact: true });
  await expect(logo).toBeVisible();
  await expect(person).toHaveCSS('color', 'rgb(213, 193, 255)');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if([1080,1920].includes(width))await page.screenshot({path:info.outputPath('operator-names-'+width+'-synthetic.png'),fullPage:true});
  await page.getByRole('searchbox',{name:'Chercher mon nom',exact:true}).fill('Alice');await expect(page.locator('.mmg-kiosk-person')).toHaveCount(1);
  await choose(page);await expect(page.getByRole('button',{name:'Accéder à mes tâches',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'1',exact:true}).click();await page.getByRole('button',{name:'2',exact:true}).click();await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('12');
  await page.getByRole('button',{name:'Effacer le dernier chiffre',exact:true}).click();await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('1');
  await expect(logo).toBeVisible();
  await expect(page.getByRole('heading',{name:'Alice Martin'})).toHaveCSS('color', 'rgb(213, 193, 255)');
  const key = await page.getByRole('button',{name:'1',exact:true}).boundingBox();
  expect(key.height).toBeGreaterThanOrEqual(68);
  const submit = await page.getByRole('button',{name:'Accéder à mes tâches'}).boundingBox();
  expect(submit.height).toBeGreaterThanOrEqual(72);
  if (width >= 1024) {
    expect(key.width).toBeGreaterThan(135);
    expect(submit.y + submit.height).toBeLessThanOrEqual(height);
  }
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  if([1080,1920].includes(width))await page.screenshot({path:info.outputPath('operator-selected-'+width+'-synthetic.png'),fullPage:true});
  expect(calls.filter(c=>c.path.endsWith('/token'))).toEqual([]);expect(writes(calls)).toEqual([]);
 });
}


test('la borne ouvre les six ateliers avant toute lecture de noms et filtre la liste au changement', async ({page}) => {
 const seen=[];
 await page.route('**/api/workshop-kiosk/operators?*', route => {
    const workshop = new URL(route.request().url()).searchParams.get('workshop');
    seen.push(workshop);
    return route.fulfill({json: workshop === 'ALU' ? [people[0]] : workshop === 'PVC' ? [people[1]] : []});
 });
 await page.setViewportSize({width:390,height:844});
 await page.goto('/atelier');
 const entry=page.getByRole('region',{name:'Choix de l’atelier'});
 await expect(entry.getByRole('button')).toHaveText(['ALU','PVC','ACIER','VOLET ROULANT','PLIAGE','AUTRES']);
 expect(seen).toEqual([]);
 await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveCount(0);
 await page.screenshot({path:test.info().outputPath('atelier-390.png'),fullPage:true});
 await page.setViewportSize({width:1920,height:1080});
 await page.screenshot({path:test.info().outputPath('atelier-1920.png'),fullPage:true});
 await entry.getByRole('button',{name:'ALU',exact:true}).click();
 await expect(page.getByRole('button',{name:'Alice Martin',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Benoît Durand',exact:true})).toHaveCount(0);
 await choose(page);
 await page.getByLabel('PIN personnel',{exact:true}).fill('12');
 await page.getByRole('button',{name:'Changer d’opérateur',exact:true}).click();
 await page.getByRole('button',{name:'Changer d’atelier',exact:true}).click();
 await expect(entry.getByRole('heading')).toBeFocused();
 await entry.getByRole('button',{name:'PVC',exact:true}).click();
 await expect(page.getByRole('button',{name:'Benoît Durand',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Alice Martin',exact:true})).toHaveCount(0);
 await choose(page,'Benoît Durand');
 await expect(page.getByLabel('PIN personnel',{exact:true})).toHaveValue('');
 expect(seen[0]).toBe('ALU');
 expect(seen.at(-1)).toBe('PVC');
});
