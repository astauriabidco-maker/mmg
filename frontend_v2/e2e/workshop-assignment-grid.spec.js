import { test, expect } from '@playwright/test';

const posts = ['Débit','Soudure','Assemblage','Vitrage','Contrôle','Emballage','Livraison'];
const stations = ['PVC_DEBIT','PVC_SOUDURE','PVC_ASSEMBLAGE','PVC_VITRAGE','PVC_CONTROLE','PVC_EMBALLAGE','PVC_LIVRAISON'];

async function setup(page, length = 6, longNames = false) {
    const role = 'WORKSHOP_PVC_PLIAGE_LEAD';
    const user = {username:'chef-test',display_name:'MOMO',role, roles:[role], kiosk:true, managesShutters:true,
        stations, permissions:['PROD_VIEW','planning:start','planning:stop','planning:pause','planning:report_issue'],
        workshopOperatorEnabled:true,workshopAssignmentEnabled:true};
    await page.addInitScript(user => {
        sessionStorage.setItem('mmg-workshop-kiosk','1');
        sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic'}));
    },user);
    const operators = ['MOMO','Aziz','Arikaran','Dirojan','Youssouf','Yannick'].map((name,i)=>({
        id:i+1, full_name:name,label:name,username:i ? name.toLowerCase() : user.username, stations:i===2?stations.slice(1):stations,
    }));
    if(longNames) operators[1].full_name='Recette Atelier fictif';
    const positions = Array.from({length},(_,i)=>({
        id:i+1,reference:String(i+1).padStart(longNames?10:3,'0'),quantity:i===3?2:1,material:'PVC',visual_url:'/test/'+i,
        operations:stations.map((station,j)=>({id:10*i+j+1,station,station_name:posts[j]+' PVC',
            material:'PVC',quantity:i===3?2:1,completed_quantity:0, available_quantity:j?0:1,priority:25,status:'PENDING',assigned_to:null})),
    }));
    Object.assign(positions[0].operations[0],{status:'COMPLETED',completed_quantity:1,available_quantity:0});
    positions[0].operations[1].available_quantity=1;
    positions[1].operations[1].assigned_to='aziz';
    positions[2].operations[2].status='BLOCKED';
    positions[4].operations[3].team='Équipe A';
    positions[5].operations[4].split_assignment=true;
    if(length>6) positions[6].technical_hold={reasons:['Contrôle ferrure']};
    const order = {id:37,reference:'AT-37',commercial_reference:'PVC · Résidence des Lilas',status:'TO_ASSIGN',priority:25,revision:1,positions};
    const writes=[];
    const png=await page.evaluate(()=>{
        const canvas=document.createElement('canvas');
        canvas.width=130;canvas.height=170;
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#cee8fa';ctx.strokeStyle='#234361';ctx.lineWidth=3;
        ctx.strokeRect(9,8,112,154);
        for (const x of [16,68]) {
            ctx.fillRect(x,15,46,140);ctx.strokeRect(x,15,46,140);
            ctx.beginPath();ctx.moveTo(x,15);ctx.lineTo(x+46,85);ctx.lineTo(x,155);ctx.stroke();
        }
        return canvas.toDataURL().split(',')[1];
    });
    await page.routeWebSocket(/\/ws\//,()=>{});
    await page.route('**/api/**',route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        if(path.endsWith('/visual'))return route.fulfill({contentType:'image/png',body:Buffer.from(png,'base64')});
        if(req.method()!=='GET'){
            const body=req.postDataJSON();
            writes.push({path,body,method:req.method()});
            if(path.endsWith('/selection-preview'))return route.fulfill({json:{...body,can_assign:true,free_task_ids:body.task_ids,revision:order.revision}});
            if(path.endsWith('/assign-selection')){
                for(const p of positions) for (const op of p.operations) if(body.task_ids.includes(op.id))op.assigned_to=body.assigned_to;
                return route.fulfill({json:{assigned_task_ids:body.task_ids,revision:++order.revision}});
            }
            return route.fulfill({status:400,json:{}});
        }
        return route.fulfill({json:path.endsWith('/orders')?[order]:path.endsWith('/resources')?{operators,stations:[]}:[]});
    });
    await page.goto('/atelier/pvc');
    await page.getByRole('button',{name:/Toutes/}).click();
    await page.locator('.ws-positions button:not(.ws-pager button)').first().click();
    await expect(page.locator('.ag-root')).toBeVisible();
    return writes;
}

for(const [width,height] of [[2560,1440],[1024,768]]) {
    test('PVC · affectation par poste '+width,async ({page},info)=>{
        await page.setViewportSize({width,height});
        const writes=await setup(page);
        const btn=name=>page.getByRole('button',{name});
        await btn(/^Débit · 002/).click();
        await expect(btn('Arikaran')).toBeDisabled();
        await btn(/^Débit · 002/).click();
        await btn(/^Débit 5 libre/).click();
        await btn('Moi · MOMO').click();
        await expect(page.locator('.ag-review')).toContainText('5 tâches · 5 positions · 6 pièces');
        await page.evaluate(()=>document.fonts.ready);
        await page.screenshot({path:info.outputPath('PVC-'+width+'-debit.png')});
        const bounds=await page.evaluate(()=>{
            const grid=document.querySelector('.ag-scroll');
            return [document.documentElement.scrollWidth,document.documentElement.scrollHeight,grid.scrollWidth-grid.clientWidth,grid.scrollHeight-grid.clientHeight];
        });
        expect.soft(bounds).toEqual([width,height,0,0]);
        await btn('Vérifier l’affectation').click();
        await expect(page.getByRole('dialog')).toContainText('002, 003, 004, 005, 006');
        expect(writes).toHaveLength(1);
        await page.screenshot({path:info.outputPath('PVC-'+width+'-confirmation.png')});
        await btn('Confirmer l’affectation').click();
        await expect(btn(/^Débit · 003 · MOMO/)).toBeVisible();
        const body={assigned_to:'chef-test',expected_revision:1,material:'PVC',task_ids:[11,21,31,41,51]};
        expect(writes).toEqual([{path:'/api/v2/workshop/orders/37/selection-preview',body,method:'POST'},
            {path:'/api/v2/workshop/orders/37/assign-selection',body,method:'PATCH'}]);
    });
}

test('PVC · tout le chantier préserve les attributions et les blocages sur chaque page',async({page})=>{
    const writes=await setup(page,8);
    const btn=name=>page.getByRole('button',{name});
    await btn('Tout le chantier').click();
    await expect(page.locator('.ag-review')).toContainText('44 tâches');
    await btn('Groupes de positions suivants').click();
    await btn(/^Débit · 007 · Bloqué/).click();
    await expect(page.getByRole('dialog')).toContainText('Contrôle ferrure');
    await btn('Fermer').click();
    await btn('Yannick').click();
    await btn('Vérifier l’affectation').click();
    expect(writes[0].body.task_ids).toEqual(Array.from({length:8},(_,i)=>stations.map((_,j)=>i*10+j+1))
        .flat().filter(id=>![1,12,23,44,55].includes(id)&&Math.floor(id/10)!==6));
    await btn('Fermer').click();
    await btn('Effacer la sélection').click();
    await btn('Fiche de la position 008').click();
    await btn('Sélectionner les postes libres').click();
    await expect(page.locator('.ag-review')).toContainText('7 tâches · 1 position');
    expect(writes).toHaveLength(1);
});

test('PVC · refus de la prévisualisation et choix conservé',async({page})=>{
    const writes=await setup(page);
    const btn=name=>page.getByRole('button',{name});
    await btn(/^Soudure · 001/).click();
    await btn('Yannick').click();
    await page.route('**/selection-preview',route=>route.fulfill({status:409,json:{detail:'Le dossier a changé.'}}));
    await btn('Vérifier l’affectation').click();
    await expect(page.locator('.ag-review')).toContainText('Le dossier a changé.');
    await expect(btn(/^Soudure · 001/)).toHaveAttribute('aria-pressed','true');
    await expect(btn('Confirmer l’affectation')).toHaveCount(0);
    expect(writes).toHaveLength(0);
});

test('PVC · références longues et sélection sur deux pages à 1024 px',async({page})=>{
    await page.setViewportSize({width:1024,height:768});
    const writes=await setup(page,8,true);
    await page.getByRole('button',{name:'Tout le chantier'}).click();
    await page.getByRole('button',{name:'Moi · MOMO'}).click();
    await expect(page.locator('.ag-review')).toContainText('44 tâches');
    await page.evaluate(()=>document.fonts.ready);
    expect(await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight])).toEqual([1024,768]);
    expect(await page.locator('.ag-matrix button').evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1 || n.scrollHeight>n.clientHeight+1).map(n=>n.innerText))).toEqual([]);
    expect(writes).toHaveLength(0);
});
