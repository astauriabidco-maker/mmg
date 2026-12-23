import { test, expect } from '@playwright/test';

for (const width of [1024, 2560]) {
    test('Bureau · visa ciblé et motif obligatoire · '+width, async ({page}) => {
        await page.setViewportSize({width, height:width===1024?768:1440});
        await page.addInitScript(() => {
            localStorage.setItem('token','synthetic');
            localStorage.setItem('role','ADMIN');
            localStorage.setItem('username','bureau');
            localStorage.setItem('roles',JSON.stringify(['ADMIN']));
            localStorage.setItem('permissions',JSON.stringify(['PROD_VIEW','SALES_EDIT','planning:assign']));
        });
        const order={id:38, reference:'AT-38', status:'AWAITING_VISA',revision:4,
            positions:[1,2].map(id=>({id,reference:'P'+id,quantity:1,material:'ALU',operations:[{
                id:20+id, station:'ALU_DEBIT', station_name:'Débit ALU', quantity:1, completed_quantity:1, status:'DONE'
            }]}))};
        const writes=[];
        await page.routeWebSocket(/\/ws\//,()=>{});
        await page.route('**/api/**', route=>{
            const req=route.request(), path=new URL(req.url()).pathname;
            if(req.method()==='POST'&&path.endsWith('/supervision')){
                const body=req.postDataJSON();
                writes.push(body);
                order.visa={approved:false,position_visas:{1:{bureau:true,by:'bureau',checks:body.checks}}};
                return route.fulfill({json:{revision:++order.revision}});
            }
            return route.fulfill({json:path.endsWith('/orders')?[order]:path.endsWith('/resources')?{operators:[],stations:[]}:[]});
        });
        await page.goto('/manager?view=workshop-dispatch');
        await page.locator('.sv-launch').first().click();
        const dlg=page.locator('.mmg-sv');
        await dlg.locator('.sv-row').filter({hasText:'P2'}).click();
        await expect(dlg.locator('.sv-row[aria-pressed=true]')).toHaveCount(1);
        for(const box of await dlg.locator('.sv-check').all())await box.click();
        const sign=dlg.getByRole('button',{name:'Apposer mon visa',exact:true});
        await expect(sign).toBeDisabled();
        await dlg.getByLabel(/Motif obligatoire/).fill('Remplacement du chef absent');
        await sign.click();
        await expect(dlg.getByRole('alertdialog')).toContainText('ALU · P1');
        await dlg.getByRole('button',{name:'Confirmer',exact:true}).click();
        await expect.poll(()=>writes.length).toBe(1);
        expect(writes[0]).toMatchObject({position_ids:[1],action:'approve',note:'Remplacement du chef absent'});
        await expect(dlg.locator('.sv-row').filter({hasText:'P1'})).toBeDisabled();
    });
}
