import { test, expect } from '@playwright/test';

const stations = {
    ALU: ['ALU_DEBIT','Débit ALU','ALU_USINAGE','Usinage ALU'],
    PVC: ['PVC_DEBIT','Débit PVC','PVC_SOUDURE','Soudure PVC'],
    ACIER: ['ACIER_DEBIT','Débit ACIER','ACIER_ASSEMBLAGE','Assemblage ACIER'],
    VOLET_ROULANT: ['VR_PREPA','Préparation','VR_ASSEMBLAGE','Assemblage'],
    PLIAGE: ['PLIAGE_COUPE','Coupe','AUTRES_PLIAGE','Pliage'],
};
for (const [material, [station, label, next, nextLabel]] of Object.entries(stations)) {
    for (const [width, height] of [[1024,768],[2560,1440]]) {
        test(material + ' · tableau chef ' + width, async ({page},info) => {
            await page.setViewportSize({width,height});
            const role = ['ALU','ACIER'].includes(material) ? 'WORKSHOP_' + material + '_LEAD' : 'WORKSHOP_PVC_PLIAGE_LEAD';
            const user = {username:'chef-test',display_name:'Camille',role, roles:[role], kiosk:true, managesShutters:true,
                stations:[station,next], permissions:['PROD_VIEW','planning:start','planning:stop','planning:pause','planning:report_issue'],
                workshopOperatorEnabled:true,workshopAssignmentEnabled:true};
            await page.addInitScript(user => {
                sessionStorage.setItem('mmg-workshop-kiosk','1');
                sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic'}));
            },user);
            const operators = ['Camille','Alex','Jules','Sarah','Jean','Nora','Paul','Hors poste'].map((name,i) => ({
                id:i+1, full_name:name,label:name,username:i ? name.toLowerCase() : user.username, stations:i===7?[next]:[station,next],
                pliage:i!==7,pliage_cutting:i!==7,
            }));
            const orders = ['Résidence des Lilas','École du Parc','Les Terrasses','Maison des sports','Centre technique'].map((name,index) => ({
                id:index+1, reference:'AT-'+(30+index),commercial_reference:name,status:'TO_ASSIGN',priority:index===0?50:25,revision:1,
                positions:Array.from({length:index===0?6:2},(_,i) => ({
                    id:index*10+i+1, reference:'00'+(i+1), quantity:1,material,
                    operations:[station,next].map((code,j)=>({id:100*index+2*i+j+1,station:code,station_name:j?nextLabel:label,
                        material,quantity:1,completed_quantity:0, available_quantity:j?0:1,priority:25,status:'PENDING',assigned_to:null})),
                })),
            }));
            if (material==='ALU') {
                orders[0].positions[1].technical_hold={reasons:['Contrôle ferrure']};
                const tasks = orders[0].positions[2].operations;
                ['Assemblage','Vitrage','Contrôle','Emballage'].forEach((name,i) =>
                    tasks.push({...tasks[1],id:41+i,station:'ALU_TEST_'+i,station_name:name+' ALU'}));
            }
            const jobs = ['Équerres de fixation','Tôles de soubassement','Capots de protection','Plats de renfort','Profilés en U','Retour de tôle']
                .map((title,i) => ({id:i+1,title, revision:1,station_code:i%2?station:next,station_label:i%2?label:nextLabel,
                    category:'folding',type_label:i%2?'Coupe de pièces':'Pliage de pièces',
                    instructions:i?'Vérifier les cotes avant intervention.':'Plier 12 équerres à 90°. Vérifier la première pièce avec le gabarit avant de poursuivre la série.',
                    reason:i===1?'Tôle manquante':null,elapsed_seconds:[0,850,0,1440,1920,2000][i],estimated_minutes:[30,45,40,60,50,45][i],
                    status:['PENDING','BLOCKED','PENDING','IN_PROGRESS','IN_PROGRESS','COMPLETED'][i],
                    assignee_id:[null,2,null,4,1,3][i],assignee:[null,'Alex',null,'Sarah','Camille','Jules'][i]}));
            const writes=[];
            await page.routeWebSocket(/\/ws\//,()=>{});
            await page.route('**/api/**',route=>{
                const url=new URL(route.request().url());
                if (route.request().method()!=='GET') writes.push(url.pathname);
                const json=url.pathname.endsWith('/orders')?orders:url.pathname.endsWith('/resources')?{operators,stations:[]}:
                    url.pathname.endsWith('/catalog')?{operators,categories:[{code:'folding',types:[{code:'cutting',label:'Coupe'},{code:'folding',label:'Pliage'}]}]}:
                    url.pathname.endsWith('/internal-activities')?jobs.filter(j=>!url.searchParams.get('mine')||url.searchParams.get('mine')==='false'||j.assignee_id===1):[];
                return route.fulfill({json});
            });
            async function snap(name) {
                await page.evaluate(()=>document.fonts.ready);
                const size=await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight]);
                console.log(material,width,name,size);
                await page.screenshot({path:info.outputPath(material+'-'+width+'-'+name+'.png')});
                expect(size[0]).toBeLessThanOrEqual(width);
                expect.soft(size[1]).toBeLessThanOrEqual(height);
            }
            await page.goto('/atelier/'+(material==='VOLET_ROULANT'?'pvc':material.toLowerCase()));
            const btn=name=>page.getByRole('button',{name,exact:true});
            if (material==='VOLET_ROULANT') await btn('Volet roulant').click();
            if (material==='PLIAGE') {
                await page.locator('.ws-people button').filter({hasText:'Sarah'}).click();
                await snap('atelier');
                page.once('dialog',dialog=>dialog.accept());
                await page.locator('.ws-job').filter({hasText:'Tôles'}).click();
                await expect(page.getByText('Motif · Tôle manquante')).toBeVisible();
                await expect(btn('Lever le blocage')).toBeDisabled();
                await snap('blocage');
                await btn('Créer une tâche').click();
                await expect(page.getByRole('form',{name:'Nouvelle activité interne'})).toBeVisible();
                await btn('Annuler').click();
                await page.getByLabel('Filtrer par poste').selectOption(station);
                await page.locator('.ws-filters button').filter({hasText:'Terminées'}).click();
                await expect(page.locator('.ws-job')).toHaveCount(1);
                await btn('Mes tâches').click();
                await expect(btn('Signaler un blocage')).toBeVisible();
                await snap('personnel');
            } else {
                await expect(page.locator('.ws-order')).toHaveCount(4);
                await expect(page.locator('.ws-positions button')).toHaveCount(6);
                if (material==='ALU') await expect(page.getByText('Validation Bureau requise')).toBeVisible();
                await snap('atelier');
                await btn('Suivant').click();
                await expect(page.locator('.ws-order')).toHaveCount(1);
                await btn('Précédent').click();
                await page.locator('.ws-positions button').nth(2).click();
                if (material==='PVC') {
                    await expect(page.locator('.ag-summary')).toContainText('003');
                    await btn('Débit · 003 · Prêt').click();
                    await page.locator('.ag-people button').filter({hasText:'Sarah'}).click();
                    await expect(btn('Vérifier l’affectation')).toBeEnabled();
                    await snap('affectation');
                    await btn('Effacer la sélection').click();
                } else {
                    await expect(page.locator('.mmg-chief-task-editor')).toContainText('003');
                    await expect(page.locator('.ws-people')).not.toContainText('Hors poste');
                    await page.locator('.ws-people button').filter({hasText:'Sarah'}).click();
                    await expect(btn('Enregistrer l’affectation')).toBeEnabled();
                    await snap('affectation');
                    await btn('Annuler mes choix').click();
                    await btn('Affecter plusieurs positions').click();
                    await expect(btn('Affecter plusieurs positions')).toHaveAttribute('aria-pressed','true');
                    await btn('Affecter par commande').click();
                    await expect(btn('Affecter par commande')).toHaveAttribute('aria-pressed','true');
                }
                await btn('Retour aux commandes').click();
                await btn('Équipes et suivi').click();
                await expect(btn('Équipes et suivi')).toHaveAttribute('aria-pressed','true');
            }
            expect(writes).toEqual([]);
        });
    }
}
