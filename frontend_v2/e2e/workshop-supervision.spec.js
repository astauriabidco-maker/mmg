import {test, expect} from '@playwright/test';

for(const [width,height] of [[1024,768],[2560,1440]]){
    test('Supervision · transfert, blocage et visa '+width,async({page},info)=>{
        await page.setViewportSize({width,height});
        const stations=['ALU_DEBIT','ALU_USINAGE'];
        const user={username:'test-chef',display_name:'KARAN',role:'WORKSHOP_ALU_LEAD',roles:['WORKSHOP_ALU_LEAD'],
            kiosk:true,stations,permissions:['PROD_VIEW','planning:start','planning:stop','planning:pause','planning:report_issue'],
            workshopOperatorEnabled:true,workshopAssignmentEnabled:true};
        await page.addInitScript(user=>{
            sessionStorage.setItem('mmg-workshop-kiosk','1');
            sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic'}));
        },user);
        const operators=['KARAN','Sanathan','Yannick','Youssouf','Salifou','Arikaran','Dirojan'].map((full_name,i)=>({
            username:i?full_name.toLowerCase():user.username, full_name, stations
        }));
        const positions=Array.from({length:6},(_,i)=>({id:i+1,reference:'00'+(i+1),quantity:i===2?10:1,material:'ALU',width:840,height:1450,
            operations:stations.map((station,j)=>({id:i*10+j+1,station,station_name:j?'Usinage ALU':'Débit ALU',
                quantity:i===2?10:1,completed_quantity:i===2&&!j?4:0,available_quantity:j?0:1,priority:25,
                assigned_to:!j?'sanathan':null,issue_notes:i===3&&!j?'Traverse manquante':null,
                status:i===3&&!j?'ISSUE':i===2&&!j?'PAUSED':'PENDING'}))}));
        const order={id:37,reference:'AT-37',status:'IN_PROGRESS',priority:25,revision:1,positions};
        const sketches=await page.evaluate(()=>Array.from({length:6},(_,i)=>{
            const canvas=document.createElement('canvas');
            canvas.width=130;canvas.height=155;
            const ctx=canvas.getContext('2d');
            ctx.fillStyle='#cee8fa';ctx.strokeStyle='#32516b';ctx.lineWidth=3;
            ctx.fillRect(15,6,100,140);ctx.strokeRect(15,6,100,140);
            ctx.strokeRect(20,11,90,130);
            ctx.beginPath();ctx.moveTo(20,11);ctx.lineTo(110,76);ctx.lineTo(20,141);
            if(i%2===0){ctx.moveTo(65,11);ctx.lineTo(65,141);}
            ctx.stroke();return canvas.toDataURL().split(',')[1];
        }));
        for(const p of positions)p.visual_url='/v2/workshop/positions/'+p.id+'/visual';
        positions[2].operations[0].operator_times=[{username:'sanathan',active_seconds:5100}];
        positions[3].operations[0].incident={by:'sanathan',at:'2026-12-21T08:18:00Z'};
        const writes=[];
        await page.routeWebSocket(/\/ws\//,()=>{});
        await page.route('**/api/**',route=>{
            const req=route.request(),path=new URL(req.url()).pathname;
            if(path.endsWith('/supervision')&&req.method()==='GET')return route.fulfill({json:[{
                action:'transfer',by:'KARAN',at:new Date().toISOString(),positions:['001'],stations:[stations[0]],
                previous:['ancien_compte'],display_names:{ancien_compte:'Alice Recette'}}]});
            if(path.endsWith('/visual'))return route.fulfill({contentType:'image/png',
                body:Buffer.from(sketches[Number(path.split('/').at(-2))-1],'base64')});
            if(req.method()!=='GET'){
                if(!path.endsWith('/supervision'))return route.fulfill({status:403});
                const body=req.postDataJSON();
                writes.push(body);
                if(body.action==='transfer')positions[2].operations[0].assigned_to=body.operator;
                if(body.action==='resolve')positions[3].operations[0].status='PAUSED';
                if(body.action==='approve'){order.visa={approved:true,checks:body.checks,by:'KARAN',at:new Date().toISOString(),revision:order.revision+1};order.status='DONE';}
                return route.fulfill({json:{revision:++order.revision}});
            }
            return route.fulfill({json:path.endsWith('/orders')?[order]:path.endsWith('/resources')?{operators,stations:[]}:[]});
        });
        const btn=name=>page.getByRole('button',{name});
        const dlg=page.locator('.mmg-sv');
        async function snap(tag){
            await expect(dlg).toBeVisible();
            await page.evaluate(()=>document.fonts.ready);
            await expect(dlg.locator('.sv-row img').first()).toBeVisible();
            await page.screenshot({path:info.outputPath(tag+'.png')});
            expect.soft(await dlg.evaluate(d=>[d,...d.querySelectorAll('section')].map(e=>[e.scrollWidth-e.clientWidth,e.scrollHeight-e.clientHeight]))).toEqual([[0,0],[0,0],[0,0]]);
        }
        await page.goto('/atelier/alu');
        positions[5].technical_hold={reasons:['Contrôle de cote']};
        await page.reload();
        await expect(btn(/2 Blocages/)).toBeVisible();
        await btn(/2 Blocages/).click();
        await expect(page.getByText('1 atelier · 1 Bureau')).toBeVisible();
        delete positions[5].technical_hold;
        await page.reload();
        await expect(btn(/1 Blocages/)).toBeVisible();
        await btn(/Toutes/).click();
        await page.locator('.ws-positions button').first().click();
        await btn(/^Débit · 003/).click();
        await expect(dlg.getByText('Options du poste')).toBeVisible();
        await dlg.getByRole('button',{name:/Yannick/}).click();
        await snap('affecter');
        await dlg.getByText('Réaffecter',{exact:true}).click();
        await dlg.getByText('Confirmer',{exact:true}).click();
        await expect(dlg).toContainText('Décision enregistrée');
        expect(writes[0]).toMatchObject({operator:'yannick',task_ids:[21],expected_revision:1});
        await dlg.getByText('Fermer',{exact:true}).click();
        await btn(/^Débit · 004/).click();
        await expect(dlg).toContainText('Traverse manquante');
        await dlg.locator('select').selectOption({label:'Matériel disponible'});
        await snap('blocage');
        await dlg.getByText('Lever le blocage',{exact:true}).click();
        await dlg.getByText('Confirmer',{exact:true}).click();
        await expect(dlg).toContainText('Reprise manuelle');
        expect(writes[1]).toMatchObject({action:'resolve',note:'Matériel disponible',expected_revision:2});
        positions.forEach(p=>p.operations.forEach(t=>Object.assign(t,{status:'DONE',completed_quantity:t.quantity})));
        Object.assign(positions[0].operations[0],{assigned_to:'ancien_compte',assigned_display_name:'Alice Recette'});
        order.status='AWAITING_VISA';order.revision++;
        await page.reload();
        await btn(/À viser/).click();
        await btn(/Visa avant livraison/).first().click();
        await expect(dlg.getByText('Apposer mon visa')).toBeDisabled();
        for(const check of await dlg.locator('.sv-check').all())await check.click();
        await snap('visa');
        await dlg.getByText('Apposer mon visa').click();
        await dlg.getByText('Confirmer',{exact:true}).click();
        await expect(dlg).toContainText('Bon à livrer');
        expect(writes[2].checks).toHaveLength(3);
        await expect(dlg.locator('.sv-validated li')).toHaveCount(3);
        await expect(dlg).toContainText('6 positions');
        const firstCard=dlg.locator('.sv-row').first();
        await expect(firstCard).toContainText('Alice Recette');
        await expect(firstCard).not.toContainText('ancien_compte');
        await snap('visa-accorde');
        await dlg.getByText('Historique',{exact:true}).click();
        const log=dlg.getByRole('alertdialog');
        await expect(log).toContainText('Débit ALU');
        await expect(log).toContainText('Alice Recette');
        await expect(log).not.toContainText('ancien_compte');
        await log.getByRole('button',{name:'Retour'}).click();
        await expect(firstCard).toContainText('Alice Recette');
    });
}

test('Bureau · retirer une affectation et vérifier la reprise avant visa',async({page})=>{
    await page.setViewportSize({width:1512,height:900});
    await page.addInitScript(()=>{
        localStorage.setItem('token','synthetic');
        localStorage.setItem('role','ADMIN');
        localStorage.setItem('username','bureau');
        localStorage.setItem('roles',JSON.stringify(['ADMIN']));
        localStorage.setItem('permissions',JSON.stringify(['PROD_VIEW','SALES_EDIT','planning:assign']));
    });
    const task={id:22,station:'ALU_DEBIT',station_name:'Débit ALU',assigned_to:'test',quantity:1,completed_quantity:0,status:'PENDING'};
    const order={id:11,reference:'AT-11',status:'TO_ASSIGN',revision:4,positions:[{id:1,reference:'P1',quantity:1,material:'ALU',operations:[task]}]};
    const decisions=[];
    await page.routeWebSocket(/\/ws\//,()=>{});
    await page.route('**/api/**',route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        if(req.method()==='POST'&&path.endsWith('/supervision')){
            const body=req.postDataJSON();
            decisions.push(body);
            if(body.action==='remove')task.assigned_to=null;
            if(body.action==='rework')order.visa={rework:{note:body.note,positions:['P1'],stations:['ALU_DEBIT']}};
            if(body.action==='corrected')order.visa={};
            return route.fulfill({json:{revision:++order.revision}});
        }
        return route.fulfill({json:path.endsWith('/orders')?[order]:path.endsWith('/resources')?{
            operators:[{username:'test',stations:['ALU_DEBIT']}],stations:[]}:[]});
    });
    await page.goto('/manager?view=workshop-dispatch');
    const dlg=page.locator('.mmg-sv');
    const click=label=>dlg.getByRole('button',{name:label,exact:true}).click();
    await page.locator('.sv-launch').first().click();
    await click('Retirer l’affectation');
    await click('Confirmer');
    await expect(dlg).toContainText('Décision enregistrée');
    expect(decisions[0]).toMatchObject({action:'remove',task_ids:[22]});
    order.status='AWAITING_VISA';order.revision++;task.status='DONE';task.completed_quantity=1;
    await page.reload();
    await page.locator('.sv-launch').first().click();
    await click('Demander une reprise');
    await dlg.locator('.sv-row').click();
    await dlg.getByLabel('Opérateur habilité').selectOption('test');
    await dlg.locator('textarea').fill('Revoir la poignée');
    await click('Demander une reprise');
    await click('Confirmer');
    await expect(dlg).toContainText('Reprise demandée');
    await expect(dlg.locator('.sv-check')).toHaveCount(0);
    await dlg.locator('textarea').fill('Correction vérifiée');
    await click('Confirmer la correction');
    await click('Confirmer');
    await expect(dlg.locator('.sv-check')).toHaveCount(3);
    expect(decisions.map(d=>d.action)).toEqual(['remove','rework','corrected']);
});

for(const width of [1024,2560]){
 test('V1 · bureau et preuve photo '+width,async({page},info)=>{
    await page.setViewportSize({width,height:width===1024?768:1440});
    await page.addInitScript(()=>{
        localStorage.setItem('token','synthetic');
        localStorage.setItem('role','ADMIN');
        localStorage.setItem('username','bureau');
        localStorage.setItem('roles',JSON.stringify(['ADMIN']));
        localStorage.setItem('permissions',JSON.stringify(['PROD_VIEW','SALES_EDIT','planning:assign']));
    });
    let config={revision:0,catalog:Object.fromEntries(['PVC','ALU','ACIER','PLIAGE','VOLET_ROULANT'].map(code=>[code,['Dimensions','Ferrures','Vitrage','Consignes','Emballage'].map((label,i)=>({label,id:'id'+i,required:true,photo:false}))]))};
    await page.routeWebSocket(/\/ws\//,()=>{});
    await page.route('**/api/**',route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        if(path.endsWith('/quality-settings')){
            if(req.method()==='PUT')config={...req.postDataJSON(),revision:1};
            return route.fulfill({json:config});
        }
        return route.fulfill({json:path.endsWith('/resources')?{operators:[],stations:[]}:[]});
    });
    await page.goto('/manager?view=workshop-dispatch');
    await page.getByText('Qualité atelier',{exact:true}).click();
    await page.getByLabel('Photo requise · Dimensions').click();
    await page.screenshot({path:info.outputPath('bureau.png')});
    await page.getByRole('button',{name:'Enregistrer',exact:true}).click();
    await expect.poll(()=>config.revision).toBe(1);
    expect(config.catalog.ALU[0].photo).toBe(true);
    expect(config.catalog.PVC[0].photo).toBe(false);
 });
 test('V1 · reprise prioritaire à la borne '+width,async({page},info)=>{
    await page.setViewportSize({width,height:width===1024?768:1440});
    await page.addInitScript(()=>{
        const user={username:'test',role:'OPERATOR',roles:['OPERATOR'],stations:['ALU_DEBIT'],kiosk:true,permissions:['PROD_VIEW','planning:start','planning:stop']};
        sessionStorage.setItem('mmg-workshop-kiosk','1');
        sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic'}));
    });
    const job={order_id:12,operator:'test',state:'ASSIGNED',material:'ALU',quantity:1,positions:['A1'],stations:['ALU_DEBIT'],reference:'AT-12',revision:4,note:'Joint à contrôler'};
    await page.routeWebSocket(/\/ws\//,()=>{});
    await page.route('**/api/**',route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        if(path.endsWith('/rework')){
            const body=req.postDataJSON();
            expect(body.expected_revision).toBe(job.revision);
            Object.assign(job,{state:body.action==='start'?'RUNNING':'SUBMITTED',revision:job.revision+1,started_at:new Date().toISOString(),correction:body.note});
            return route.fulfill({json:job});
        }
        return route.fulfill({json:path.endsWith('/reworks')?[job]:[]});
    });
    await page.goto('/workshop/tasks?atelier=ALU');
    const btn=name=>page.getByRole('button',{name});
    await btn(/Reprise prioritaire/).click();
    await btn('Démarrer la reprise').click();
    await page.getByLabel('Correction effectuée').fill('Joint remplacé');
    await page.screenshot({path:info.outputPath('reprise.png')});
    await btn('Renvoyer au contrôle').click();
    await expect(page.getByText(/Correction envoyée/)).toBeVisible();
    expect(job.quantity).toBe(1);
 });
}
