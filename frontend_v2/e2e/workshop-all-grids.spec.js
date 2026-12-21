import {test, expect} from '@playwright/test';

const workshops = {
    ALU: ['KARAN','Débit','Usinage','Assemblage','Vitrage','Contrôle','Emballage'],
    ACIER: ['RAPHAEL','Débit','Assemblage','Contrôle'],
    VOLET_ROULANT: ['MOMO','Préparation','Assemblage','Contrôle'],
    PLIAGE: ['MOMO','Coupe','Pliage'],
};
for (const [material,[name,...posts]] of Object.entries(workshops)) {
    for (const [width,height] of [[1024,768],[2560,1440]]) {
        test(material+' · sélection et confirmation '+width,async({page},info)=>{
            await page.setViewportSize({width,height});
            const folding=material==='PLIAGE',shutters=material==='VOLET_ROULANT';
            const role=name==='MOMO'?'WORKSHOP_PVC_PLIAGE_LEAD':'WORKSHOP_'+material+'_LEAD';
            const stations=folding?['PLIAGE_COUPE','AUTRES_PLIAGE']:posts.map((post,i)=>
                shutters && i===0 ? 'VR_PREPA':(shutters?'VR':material)+'_'+post.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase());
            const user={username:'test-chef',display_name:name,role,roles:[role],kiosk:true,managesShutters:name==='MOMO',
                stations,permissions:['PROD_VIEW','planning:start','planning:stop','planning:pause','planning:report_issue'],
                workshopOperatorEnabled:true,workshopAssignmentEnabled:true};
            await page.addInitScript(user=>{
                sessionStorage.setItem('mmg-workshop-kiosk','1');
                sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic'}));
            },user);
            const names=material==='ACIER'?['Yannick','Youssouf','Salifou']:shutters?['Aziz','Arikaran','Dirojan','Youssouf','Yannick']:['Sanathan','Youssouf','Salifou','Yannick','Arikaran','Dirojan'];
            const operators=[name,...names].map((n,i)=>({id:i+1,username:i?n.toLowerCase():user.username,label:n,full_name:n,
                stations:i===2?stations.slice(1):stations,pliage:true,pliage_cutting:i!==2}));
            const positions=Array.from({length:6},(_,i)=>({id:i+1,reference:'00'+(i+1),quantity:i===3?2:1,material,visual_url:'/test/'+i,
                technical_hold:i===1?{reasons:['Contrôle Bureau']}:null,
                operations:stations.map((station,j)=>({id:10*i+j+1,station,station_name:posts[j]+' '+material.replace('_',' '),
                    quantity:i===3?2:1,material,completed_quantity:i===0&&!j?1:0,available_quantity:j?0:1,priority:25,
                    assigned_to:i===2&&!j?operators[1].username:null,status:i===0&&!j?'COMPLETED':'PENDING'}))}));
            const order={id:37,reference:'AT-37',commercial_reference:'Résidence des Lilas',status:'TO_ASSIGN',priority:25,revision:1,positions};
            const jobs=['Tôles de soubassement','Équerres de fixation','Profilés en U','Capots de protection','Plats de renfort','Retours de tôle','Habillage façade','Bavettes aluminium','Pièce suspendue'].map((title,i)=>({
                id:i+1,title,revision:1,estimated_minutes:20+5*i,instructions:'Vérifier la première pièce avec le gabarit.',
                category:'folding',type_label:posts[i%2],station_code:stations[i%2],station_label:posts[i%2],
                status:i===8?'PAUSED':'PENDING',elapsed_seconds:i===8?36:0,assignee_id:i===8?1:null,assignee:i===8?name:null,
            }));
            const sketches=await page.evaluate(material=>Array.from({length:6},(_,i)=>{
                const canvas=document.createElement('canvas');
                canvas.width=160;canvas.height=170;
                const ctx=canvas.getContext('2d');
                const left=i%2?12:32, w=160-2*left, h=i===3?112:150;
                ctx.lineWidth=3;
                ctx.strokeStyle='#32516b';ctx.fillStyle='#cee8fa';
                ctx.fillRect(left,8,w,h);ctx.strokeRect(left,8,w,h);
                ctx.strokeRect(left+6,14,w-12,h-12);
                ctx.beginPath();
                if (material==='ALU'){
                    ctx.moveTo(left+6,14);ctx.lineTo(80,8+h/2);ctx.lineTo(left+6,h+2);
                    if (i%2){ctx.moveTo(80,14);ctx.lineTo(80,h+2);}
                } else for(let j=12;j<h-10;j+=12){
                    if(material==='ACIER' && j<w-10){ctx.moveTo(left+j,14);ctx.lineTo(left+j,h+2);}
                    if(material==='VOLET_ROULANT'){ctx.moveTo(left+6,14+j);ctx.lineTo(160-left-6,14+j);}
                }
                ctx.stroke();
                return canvas.toDataURL().split(',')[1];
            }),material);
            const writes=[];
            await page.routeWebSocket(/\/ws\//,()=>{});
            await page.route('**/api/**',route=>{
                const req=route.request(),url=new URL(req.url()),path=url.pathname;
                if(path.endsWith('/visual'))return route.fulfill({contentType:'image/png',body:Buffer.from(sketches[Number(path.split('/').at(-2))-1],'base64')});
                if(req.method()!=='GET'){
                    const body=req.postDataJSON();
                    writes.push({body,method:req.method(),endpoint:path.split('/').pop(),scope:url.searchParams.get('atelier_chef')});
                    if(path.endsWith('/selection-preview'))return route.fulfill({json:{...body,can_assign:true,free_task_ids:body.task_ids,revision:1}});
                    if(path.endsWith('/assign-selection')){
                        for(const p of positions) for (const op of p.operations) if(body.task_ids.includes(op.id))op.assigned_to=body.assigned_to;
                        return route.fulfill({json:{assigned_task_ids:body.task_ids,revision:++order.revision}});
                    }
                    if(path.endsWith('/folding-selection')){
                        for(const job of jobs) if(body.tasks.some(t=>t.id===job.id))Object.assign(job,{assignee_id:1,assignee:name,revision:2});
                        return route.fulfill({json:{assigned_ids:body.tasks.map(t=>t.id)}});
                    }
                    return route.fulfill({status:400,json:{}});
                }
                const json=path.endsWith('/orders')?[order]:path.endsWith('/resources')?{operators,stations:[]}:
                    path.endsWith('/catalog')?{operators,categories:[{code:'folding',types:[{code:'cutting',label:'Coupe'},{code:'folding',label:'Pliage'}]}]}:
                    path.endsWith('/internal-activities')?jobs:[];
                return route.fulfill({json});
            });
            await page.goto('/atelier/'+(folding?'pliage?vue=affecter':shutters?'volet-roulant':material.toLowerCase()));
            const btn=n=>page.getByRole('button',{name:n});
            if(folding){
                await expect(page.locator('.fg-entry')).toHaveCount(8);
                await btn('Détails · Tôles de soubassement').click();
                await expect(page.getByRole('dialog')).toContainText('gabarit');
                await btn('Fermer').click();
                await btn('Toutes les tâches libres').click();
                await expect(page.locator('.ag-side')).toContainText('8 tâches');
                await btn('Effacer la sélection').click();
                await btn(/^Coupe · 4 tâches/).click();
                await btn(/^Équerres/).click();
            }else{
                await btn(/Toutes/).click();
                await page.locator('.ws-positions button').first().click();
                await expect(page.locator('.ag-position img')).toHaveCount(6);
                await btn('Tout le chantier').click();
                await expect(page.locator('.ag-review')).toContainText((5*posts.length-2)+' tâches');
                await btn('Effacer la sélection').click();
                await page.locator('.ag-post').first().click();
                await expect(page.locator('.ag-review')).toContainText('3 tâches · 3 positions · 4 pièces');
            }
            await btn('Moi · '+name).click();
            await expect(btn('Vérifier l’affectation')).toBeEnabled();
            await page.evaluate(()=>document.fonts.ready);
            await page.screenshot({path:info.outputPath(material+'-'+width+'.png')});
            expect.soft(await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight])).toEqual([width,height]);
            expect.soft(await page.locator('.ag-root button').evaluateAll(nodes=>nodes.filter(node=>{
                const {bottom,right,left}=node.getBoundingClientRect();
                return bottom>innerHeight+1||right>innerWidth+1||left<0;
            }).map(n=>n.innerText))).toEqual([]);
            await btn('Vérifier l’affectation').click();
            await expect(page.getByRole('dialog')).toContainText(name);
            expect(writes.some(w=>w.method==='PATCH')).toBe(false);
            await btn('Confirmer l’affectation').click();
            if(folding){
                await expect(page.locator('.ws-job').first()).toContainText(name);
                expect(writes).toHaveLength(1);
                expect(writes[0]).toMatchObject({method:'PATCH',endpoint:'folding-selection',body:{
                    operator_id:1,tasks:[1,2,3,5,7].map(id=>({id,revision:1}))}});
                expect(jobs[8]).toMatchObject({status:'PAUSED',revision:1,elapsed_seconds:36});
            } else {
                await expect(page.locator('.ag-review')).toContainText('3 tâches confiées à '+name);
                expect(writes.map(w=>w.endpoint)).toEqual(['selection-preview','assign-selection']);
                expect(writes[1].body).toEqual({assigned_to:'test-chef',expected_revision:1,material,task_ids:[31,41,51]});
                expect(writes.every(w=>w.scope===(shutters?material:null))).toBe(true);
            }
        });
    }
}
