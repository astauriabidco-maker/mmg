import { test, expect } from '@playwright/test';

const people=['Aïcha Diallo','Lucas Moreau','Marie Legrand','Mehdi Bernard','Hugo Lefèvre','Nora Robert','Amine Petit','Alice Martin'].map((full_name,i)=>({id:i+1,username:'op'+i,full_name,stations:['PVC_CUTTING','PVC_WELDING']}));
const orders=['IN_PROGRESS','ISSUE','PAUSED','PENDING','IN_PROGRESS','PENDING','BLOCKED','PENDING'].map((status,i)=>{
 const who=i===6?null:'op'+(i===7?0:i);
 const station_name=['Débit PVC','Soudure','Assemblage','Vitrage','Débit PVC','Emballage','Vitrage','Soudure'][i];
 const op={id:100+i,status,team:i%2?'Sud':'Nord',station:'PVC_CUTTING',station_name,assigned_to:who,material:'PVC',issue_notes:i===1?'Contrôler la dimension du dormant':'Vitrage manquant',quantity:12,completed_quantity:i===0?7:2,available_quantity:10,priority:25};
 return {id:i+1,reference:'OF-20'+(41+i),commercial_reference:'DEV-25'+(14+i),status:'TO_ASSIGN',positions:[{id:20+i,reference:'P0'+(i+1),quantity:12,material:'PVC',operations:[op]}]};
});
const user={username:'chef-test',display_name:'Camille',role:'WORKSHOP_PVC_PLIAGE_LEAD',roles:['WORKSHOP_PVC_PLIAGE_LEAD'],permissions:['PROD_VIEW'],kiosk:true,workshopOperatorEnabled:true,workshopAssignmentEnabled:true,managesShutters:true,stations:[]};
async function visit(page){
 await page.addInitScript(user=>{sessionStorage.setItem('mmg-workshop-kiosk','1');sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic'}))},user);
 await page.routeWebSocket('**/*',ws=>ws.close());
 await page.route('**/api/**',route=>{
 const url=new URL(route.request().url());
 if(route.request().method()!=='GET')throw Error('Écriture inattendue');
 return route.fulfill({json:url.pathname.endsWith('/orders')?orders:url.pathname.endsWith('/resources')?{operators:people,stations:[],teams:['Nord','Sud']}:[]});
 });
 await page.goto('/atelier/pvc?vue=equipe');
 await page.getByText('Aïcha Diallo',{exact:true}).first().waitFor();
 await page.evaluate(()=>document.fonts.ready);
}

test('Suivi équipe · recherche, filtres, avancement et retour au même opérateur', async ({page})=>{
    await visit(page);
    const roster=page.getByRole('region',{name:'Coordination des équipes'});
    const rows=roster.getByRole('article');
    const search=roster.getByRole('searchbox');
    await expect(rows).toHaveCount(8);
    await expect(roster.getByText('Vitrage manquant')).toBeVisible();
    await roster.getByRole('button',{name:/En cours 2/}).click();
    await expect(rows).toHaveCount(2);
    await search.fill('aicha');
    await expect(rows).toHaveCount(1);
    await expect(rows.getByRole('progressbar')).toHaveAttribute('value','7');
    await rows.getByRole('button').click();
    const job=rows.getByRole('button',{name:/DEV-2521/});
    await expect(job).toBeVisible();
    await job.click();
    await page.getByRole('button',{name:'Retour à mon équipe'}).click();
    await expect(job).toBeFocused();
    await expect(search).toHaveValue('aicha');
    await search.fill('introuvable');
    await roster.getByRole('button',{name:'Réinitialiser les filtres'}).click();
    await expect(rows).toHaveCount(8);
    await roster.getByLabel('Équipe des tâches').selectOption('Sud');
    await roster.getByRole('button',{name:/Avec blocage 1/}).click();
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('Lucas Moreau');
    await roster.getByRole('button',{name:'Ouvrir pour traiter'}).click();
    await expect(page.getByRole('dialog')).toBeVisible();
});
test('Suivi équipe · affichage étroit et recherche de poste',async({page})=>{
    await page.setViewportSize({width:390,height:844});
    await visit(page);
    await expect(page.getByText('Vitrage manquant')).not.toBeVisible();
    await page.getByText('2 blocages à traiter').click();
    await expect(page.getByText('Vitrage manquant')).toBeVisible();
    await page.getByRole('searchbox').fill('vitrage');
    await expect(page.locator('.wt article')).toHaveCount(1);
    await expect(page.getByText('Vitrage manquant')).toBeVisible();
    for(const width of [320,390,768,1024,1366,1920]){
        await page.setViewportSize({width,height:800});
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    }
});

test('Pliage · afficher le blocage en premier puis retrouver une tâche par opérateur',async({page},info)=>{
    await visit(page);
    await page.route('**/api/**/internal-activities**',route=>{
        const tasks=['IN_PROGRESS','BLOCKED','PENDING'].map((status,i)=>({
            id:i+1,status,category:'folding',title:['Traverses','Tôles','Équerres'][i],station_code:'PLIAGE_COUPE',
            station_label:'Coupe',type_label:'Coupe de pièces',elapsed_seconds:[835,1200,undefined][i],
            assignee_id:i===2?null:i+1,assignee:i===2?null:people[i].full_name,revision:1,reason:i===1?'Tôle manquante':null,
        }));
        return route.fulfill({json:route.request().url().includes('catalog')?{operators:[],categories:[{code:'folding',types:[{label:'Coupe'}]}]}:tasks});
    });
    await page.getByRole('button',{name:'Atelier Pliage'}).click();
    const jobs=page.locator('.ws-job');
    await expect(jobs.first()).toContainText('Tôles');
    await expect(jobs.first()).toContainText('00:20:00');
    await expect(jobs.last()).toContainText('Durée indisponible');
    await page.screenshot({path:info.outputPath('pliage.png')});
    await page.getByRole('searchbox').fill('aicha');
    await expect(jobs).toHaveCount(1);
    await expect(jobs).toContainText('Traverses');
});
test('Suivi équipe · ressources absentes, les blocages restent accessibles', async({page})=>{
    await page.clock.install();
    await visit(page);
    await page.route('**/api/**/resources',route=>route.fulfill({status:503,json:{}}));
    await page.reload();
    await page.clock.fastForward(15000);
    await expect(page.getByText('Contrôler la dimension du dormant')).toBeVisible();
    await expect(page.getByText(/Liste des opérateurs indisponible/)).toBeVisible({timeout:9000});
});

test('Deux dossiers pour une personne · distinguer la tâche en cours et la validation Bureau', async({page})=>{
    await visit(page);
    const mixed=structuredClone(orders);
    mixed[7].positions[0].technical_hold={reasons:['Contrôle des cotes']};
    await page.route('**/api/**/orders*',route=>route.fulfill({json:mixed}));
    await page.reload();
    await page.getByRole('searchbox').fill('Aicha');
    const card=page.getByRole('article',{name:'Suivi de op0'});
    await expect(card).toContainText('Débit PVC');
    await expect(page.getByText('Contrôle des cotes')).toBeVisible();
    await page.getByRole('button',{name:/Avec blocage 1/}).click();
    await expect(card).toContainText('Validation Bureau');
    await expect(card).toContainText('Soudure');
    await page.getByRole('button',{name:/En cours 1/}).click();
    await expect(card).toContainText('Débit PVC');
});
