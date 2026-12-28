import {test,expect} from '@playwright/test';

const work = (id,material,extra={})=>({
    id,material,status:'PENDING',station:material+'_DEBIT',station_name:'Débit',assigned_to:'test',
    order_id:id,order_reference:'FICTIF-'+material,position_reference:'00'+id,quantity:2,
    available_quantity:2,completed_quantity:0,order_priority:25,...extra,
});
const job = {id:1,title:'Tâche fictive',type_label:'Nettoyage',category:'cleaning',elapsed_seconds:0,assignee_id:3,status:'PENDING'};
const lot = {lot_id:'synthetic',operator:'test',task_ids:[1,2],anchor_task_id:1,elapsed_seconds:150};

async function queue(page,{operator=true,partial=false}={}) {
    const role=operator?'OPERATOR':'WORKSHOP_PVC_PLIAGE_LEAD';
    const user={username:'test',role,roles:[role],kiosk:true,permissions:['PROD_VIEW','planning:start','planning:pause'],
        stations:['PVC_DEBIT'],managesShutters:!operator,workshopOperatorEnabled:!operator,workshopAssignmentEnabled:!operator};
    const writes=[];
    await page.addInitScript(user=>{
        sessionStorage.setItem('mmg-workshop-kiosk','1');
        sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic'}));
    },user);
    await page.routeWebSocket(/\/ws\//,()=>{});
    await page.route('**/api/**',route=>{
        const url=new URL(route.request().url());
        if (route.request().method()!=='GET') writes.push(url.pathname);
        let json=[];
        if (url.pathname.endsWith('/tasks')) {
            if (url.searchParams.get('mine')!=='true') return route.fulfill({status:403,json:{}});
            json=url.searchParams.get('atelier_chef')==='VOLET_ROULANT'?[work(7,'VOLET_ROULANT')]:
                operator?[work(4,'ALU',{priority:100}),work(1,'PVC',{active_lot:lot,status:'IN_PROGRESS'}),
                    work(2,'PVC',{active_lot:lot,status:'IN_PROGRESS',order_id:1}),
                    work(3,'ACIER',{technical_hold:true,status:'ISSUE'})]:[work(6,'PVC')];
        }
        if (url.pathname.endsWith('/internal-activities')) {
            if (partial) return route.fulfill({status:503,json:{}});
            json=[job,{...job,id:4,category:'folding',title:'Coupe fictive',type_label:'Coupe'},
                {...job,id:7,category:'DELIVERY_MMG',title:'BL fictif',instructions:'Créneau fictif'}];
        }
        return route.fulfill({json});
    });
    await page.goto(operator?'/workshop/tasks?atelier=AUTRES':'/atelier/volet-roulant/mes-taches');
    return writes;
}

for(const width of [1024,2560]) test('File unique, lot, activités et livraison · '+width,async({page})=>{
    await page.setViewportSize({width,height:width===1024?768:1440});
    const writes=await queue(page);
    const rows=page.getByRole('region',{name:'Mes affectations'}).locator('.pq-row');
    await expect(rows).toHaveCount(6);
    const selected=page.locator('.pq-filters button[aria-pressed=true]').first();
    await expect(selected).toHaveCSS('background-color','rgb(0, 88, 135)');
    await expect(selected).toHaveCSS('color','rgb(255, 255, 255)');
    await expect(selected.locator('strong')).toHaveCSS('color','rgb(255, 255, 255)');
    await expect(rows.nth(0)).toContainText('Lot 001, 002');
    await expect(rows.nth(1)).toContainText('Urgente');
    await expect(page.getByRole('progressbar')).toHaveAttribute('max','4');
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole('button',{name:/Voir les 2 positions/}).click();
    await expect(page.getByRole('dialog')).toContainText('Position 002');
    await page.getByRole('button',{name:'Fermer',exact:true}).click();
    await page.getByRole('button',{name:/AUTRES 2/}).click();
    await expect(rows).toHaveCount(2);
    await expect(page.getByRole('button',{name:'Revenir à mon lot'})).toBeVisible();
    await rows.filter({hasText:'BL fictif'}).click();
    await page.getByRole('button',{name:'Voir le créneau'}).click();
    await expect(page.getByRole('article')).toContainText('Créneau fictif');
    await expect(page.getByRole('button',{name:'Démarrer',exact:true})).toHaveCount(0);
    await page.getByRole('button',{name:'Toutes mes tâches'}).click();
    await page.locator('.pq-row').filter({hasText:'Nettoyage'}).click();
    await page.getByRole('button',{name:'Ouvrir la tâche'}).click();
    await expect(page.getByRole('article')).toContainText('Tâche fictive');
    expect(writes).toEqual([]);
});

test('Les deux gammes du chef et ses seules activités personnelles',async({page})=>{
    const writes=await queue(page,{operator:false});
    await expect(page.locator('.pq-row')).toHaveCount(5);
    await page.locator('.pq-row').filter({hasText:'FICTIF-PVC'}).click();
    await page.getByRole('button',{name:'Ouvrir la fiche'}).click();
    await expect(page).toHaveURL(/atelier\/pvc\/mes-taches/);
    await expect(page.locator('.operator-technical-panel')).toContainText('FICTIF-PVC');
    await page.getByRole('button',{name:'Toutes mes tâches'}).click();
    await page.locator('.pq-row').filter({hasText:'FICTIF-VOLET_ROULANT'}).click();
    await page.getByRole('button',{name:'Ouvrir la fiche'}).click();
    await expect(page).toHaveURL(/atelier\/volet-roulant\/mes-taches/);
    await expect(page.locator('.operator-technical-panel')).toContainText('FICTIF-VOLET_ROULANT');
    expect(writes).toEqual([]);
});

test('Une source indisponible laisse la fabrication visible',async({page})=>{
    await queue(page,{partial:true});
    await expect(page.getByRole('alert')).toContainText('Liste partielle');
    await expect(page.getByRole('button',{name:'Revenir à mon lot'})).toBeVisible();
});
