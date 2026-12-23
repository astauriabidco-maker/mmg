import { test, expect } from '@playwright/test';
test('Bureau · enlèvement externe puis preuve, sans tournée',async({page})=>{
    await page.addInitScript(()=>{
        localStorage.setItem('token','synthetic');
        localStorage.setItem('role','ADMIN');
        localStorage.setItem('username','bureau');
        localStorage.setItem('roles','["ADMIN"]');
        localStorage.setItem('permissions','["PROD_VIEW","SALES_EDIT","planning:assign"]');
    });
    let row={note_id:81,reference:'BL-AT-FICTIF',status:'READY',next_action:'ASSIGN_ROUTE',workshop_lines:[{id:1,quantity:2}],client_name:'Recette',delivery_address:'Adresse fictive'};
    const writes=[];
    await page.route('**/api/**',route=>{
        const req=route.request(),path=new URL(req.url()).pathname;
        if(req.method()==='POST'){
            writes.push(path.split('/').pop());
            row={...row,pickup:{proof:'TEST 1'},status:'IN_TRANSIT',next_action:'COLLECT_SIGNATURE'};
        }
        return route.fulfill({json:path.endsWith('/queue')?{items:[row],summary:{}}:[]});
    });
    await page.goto('/manager?view=logistics&logisticsMenu=ship');
    await expect(page.getByRole('button',{name:'Livraison MMG'}).first()).toBeVisible();
    await page.getByRole('button',{name:'Enlèvement externe'}).click();
    const modal=page.getByRole('dialog');
    await modal.getByRole('textbox').fill('TEST 1');
    await modal.getByText('Confirmer l’enlèvement').click();
    await page.getByRole('button',{name:'Confirmer la réception'}).click();
    await modal.getByRole('textbox').fill('TEST 2');
    await modal.getByText('Confirmer la livraison').click();
    await expect.poll(()=>writes).toEqual(['pickup','receipt']);
});
