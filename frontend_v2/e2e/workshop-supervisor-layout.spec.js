import { test, expect } from '@playwright/test';

for (const [width, height] of [[1025,851],[1152,852],[1440,960],[1280,720],[1366,900],[1920,1080],[1512,805],[1024,768],[2560,1440],[768,1024],[390,844],[844,390]]) {
    test('Chef ALU · commandes et tâches ' + width, async ({ page }, info) => {
        await page.setViewportSize({width,height});
        const role = 'WORKSHOP_ALU_LEAD';
        const user = {username:'chef-test', display_name:'Chef de recette', role, roles:[role], kiosk:true,
            stations:['ALU_DEBIT'], permissions:['PROD_VIEW','planning:start','planning:pause','planning:stop'],
            workshopOperatorEnabled:true, workshopAssignmentEnabled:true };
        await page.addInitScript(user => {
            sessionStorage.setItem('mmg-workshop-kiosk','1');
            sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({user,token:'synthetic-alu'}));
        }, user);
        const task = {id:11, order_id:3, order_reference:'ALU-EXEMPLE-03', position_id:7,
            position_reference:'002', station:'ALU_DEBIT', station_name:'Débit ALU', material:'ALU',
            assigned_to:null,status:'PENDING',quantity:1,completed_quantity:0,available_quantity:1,priority:25,
            order_priority:25, width:1370, height:1550, bureau_spec:{instructions:'Vérifier les cotes et le sens d’ouverture avant le débit. Consigne de démonstration.'}};
        const orders = [3,4,5].map(id=>({id,reference:'ALU-EXEMPLE-0'+id,status:'TO_ASSIGN',priority:25,revision:1,
            positions:[{id:7+id,reference:'002',material:'ALU',quantity:1,operations:[{...task,id:11+id}]}]}));
        await page.routeWebSocket(/\/ws\//, () => {});
        await page.route('**/api/**', route => {
            const path=new URL(route.request().url()).pathname;
            if(path.endsWith('/workshop/orders')) return route.fulfill({json:orders});
            if(path.endsWith('/workshop/resources')) return route.fulfill({json:{operators:[{username:user.username,full_name:user.display_name,stations:user.stations}],stations:[]}});
            if(path.endsWith('/workshop/tasks')) return route.fulfill({json:[{...task,assigned_to:user.username}]});
            return route.fulfill({json:[]});
        });
        await page.goto('/atelier/alu');
        const modes=page.getByRole('navigation',{name:'Mode de travail'});
        const card=page.getByRole('article',{name:'Dossier reçu ALU-EXEMPLE-03'});
        await expect(card).toBeVisible();
        const header=page.locator('.mmg-supervisor-header');
        await expect(header.getByRole('button',{name:'Mes tâches', exact:true})).toBeVisible();
        await expect(page.getByRole('button',{name:'Actualiser',exact:true})).toBeVisible();
        await expect(page.getByRole('navigation',{name:'Ateliers autorisés'})).toHaveCount(0);
        const top=(await card.boundingBox()).y;
        console.log(width,'first card',top,'banner',(await header.boundingBox()).height);
        await page.screenshot({path:info.outputPath('chef-'+width+'.png')});
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        if(width>=901) expect(top).toBeLessThan(260);
        await page.locator('.mmg-coordination-extra-filters > summary').click();
        await expect(page.getByRole('combobox',{name:'Dossiers'})).toBeVisible();
        await page.locator('.mmg-coordination-extra-filters > summary').click();
        await card.getByRole('button',{name:'Affecter les tâches'}).click();
        await expect(page.getByRole('button',{name:'Retour aux commandes'})).toBeVisible();
        await page.locator('.ag-cell.ag-ready').click();
        const personal=page.getByRole('button',{name:'Moi · Chef de recette'});
        await personal.click();
        const save=page.getByRole('button',{name:'Vérifier l’affectation'});
        await expect(save).toBeEnabled();
        if(width>=901) await expect(save).toBeInViewport({ratio:1});
        await page.screenshot({path:info.outputPath('repartition-'+width+'.png')});
        await page.getByRole('button',{name:'Effacer la sélection'}).click();
        await expect(save).toBeDisabled();
        await modes.getByRole('button',{name:'Mes tâches',exact:true}).click();
        await expect(page.getByRole('heading',{name:'Position 002'})).toBeVisible();
        await expect(page.getByRole('button',{name:'Démarrer',exact:true})).toBeEnabled();
        await expect(page.getByRole('region',{name:'Consignes du bureau'})).toContainText('Vérifier les cotes');
        await page.screenshot({path:info.outputPath('taches-'+width+'.png')});
        const measures=await page.evaluate(()=>[document.documentElement.scrollWidth,document.documentElement.scrollHeight,
            ...Array.from(document.querySelectorAll('.operator-technical-panel,.operator-production-pane'),p=>p.scrollHeight-p.clientHeight)]);
        console.log(width,'task dimensions and overflow',measures);
        expect(measures[0]).toBeLessThanOrEqual(width);
        if(width>=901) {
            expect(measures[1]).toBeLessThanOrEqual(height);
            expect(Math.max(...measures.slice(2))).toBeLessThanOrEqual(1);
        }
    });
}
