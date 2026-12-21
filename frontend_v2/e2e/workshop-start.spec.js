import { test, expect } from '@playwright/test';

const shops = { PVC:'pvc', PLIAGE:'pliage', VOLET_ROULANT:'volet-roulant', ALU:'alu', ACIER:'acier' };
for (const [workshop, path] of Object.entries(shops)) {
    for (const [width, height] of [[1024,768],[2560,1440],[390,844]]) {
        test(workshop + ' accueil ' + width, async ({page},info) => {
            await page.setViewportSize({width,height});
            const multi = ['PVC','PLIAGE','VOLET_ROULANT'].includes(workshop);
            const folding = workshop === 'PLIAGE';
            const role = multi ? 'WORKSHOP_PVC_PLIAGE_LEAD' : 'WORKSHOP_' + workshop + '_LEAD';
            const user = {username:'chef-test',display_name: multi ? 'MOMO' : workshop === 'ALU' ? 'KARAN' : 'RAPHAEL',
                role,roles:[role],permissions:['PROD_VIEW'], kiosk:true, workshopOperatorEnabled:true,
                workshopAssignmentEnabled:true,managesShutters:multi,stations:[]};
            await page.addInitScript(user => {
                sessionStorage.setItem('mmg-workshop-kiosk','1');
                sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic'}));
            }, user);
            const ops = ['PENDING','IN_PROGRESS','BLOCKED','COMPLETED'].map((status,i) => ({
                id:i+1, status, material:workshop, station:'TEST', station_name:'Test', category:'folding', station_code:'PLIAGE_COUPE', station_label:'Coupe', revision:1,
                assigned_to:i ? user.username : null, assignee_id:i ? 1 : null, title:'Essai ' + i,
                quantity:1, completed_quantity:0, available_quantity:1, position_reference:'1',order_reference:'TEST',
            }));
            const orders=ops.map(op=>({id:op.id,reference:'Test '+op.id, status:'TO_ASSIGN',
                positions:[{id:op.id,reference:'1',material:workshop,quantity:1,operations:[op]}]}));
            const writes=[];
            await page.routeWebSocket(/\/ws\//,()=>{});
            await page.route('**/api/**',route=>{
                const url=new URL(route.request().url());
                if (route.request().method()!=='GET') writes.push(url.pathname);
                const json=url.pathname.endsWith('/orders')?orders:url.pathname.endsWith('/resources')?{operators:[],stations:[]}:
                    url.pathname.endsWith('/catalog')?{operators:[],categories:[]}:
                    url.pathname.endsWith('/internal-activities')?url.searchParams.get('mine')==='true'?ops.slice(1):ops:
                    url.pathname.endsWith('/tasks')?[...ops.slice(1),{...ops[0],material:'OTHER'}]:[];
                return route.fulfill({json});
            });
            await page.goto('/workshop/tasks?atelier='+workshop);
            const btn=name=>page.getByRole('button',{name});
            await expect(page).toHaveURL(new RegExp('/atelier/'+path+'[?]vue=accueil$'));
            const assign=btn(/Affecter des tâches/);
            const team=btn(/Suivre mon équipe/);
            const personal=btn(/Mes tâches personnelles/);
            await expect(assign).toContainText(folding?'1 tâche à affecter':'1 dossier à répartir');
            await expect(team).toContainText('1 tâche en cours · 1 blocage');
            await expect(personal).toContainText('2 tâches à terminer');
            await expect(btn('Atelier PVC')).toHaveCount(multi?1:0);
            await page.evaluate(()=>document.fonts.ready);
            await page.screenshot({path:info.outputPath(workshop+'-'+width+'.png')});
            expect(await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight])).toEqual([width,height]);
            for (const action of [assign,team,personal]) await expect(action).toBeInViewport({ratio:1});
            if (workshop==='PVC') {
                await btn('Atelier Pliage').click();
                await expect(assign).toContainText('1 tâche à affecter');
                await btn('Atelier PVC').click();
            }
            await assign.click();
            if(folding) await expect(page.locator('.fg-entry')).toHaveCount(1);
            else await expect(page.locator('.ws-order')).toHaveCount(1);
            await btn('Accueil').click();
            await team.click();
            if(folding) await expect(page.locator('.ws-job')).toHaveCount(3);
            else await expect(page.getByRole('heading',{name:'Qui fait quoi'})).toBeVisible();
            await btn('Accueil').click();
            await personal.click();
            await expect(page).toHaveURL(new RegExp('/atelier/'+path+'/mes-taches$'));
            await btn('Accueil').click();
            await expect(assign).toBeVisible();
            expect(writes).toEqual([]);
        });
    }
}
