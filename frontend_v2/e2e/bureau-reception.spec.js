import {test, expect} from '@playwright/test';

const order = {
    id: 1, reference: 'ALU-DEMO', atelier_reference: 'AT-1', client_name: 'Client fictif',
    status: 'IN_PROGRESS', priority: 25, revision: 1, visa: {},
    positions: [{
        id: 11, reference: '002', material: 'ALU', quantity: 1, width: 900, height: 2100,
        technical_hold: {reasons: ['Ferrure de démonstration']},
        operations: [{id: 11, station: 'Débit', status: 'PENDING', quantity: 1, completed_quantity: 0, scrap_quantity: 0}],
    }],
};

for (const width of [1024, 2560]) {
    test('Bureau, réception et retenues · ' + width, async ({page}) => {
        await page.setViewportSize({width, height: width === 1024 ? 768 : 1440});
        await page.addInitScript(() => {
            localStorage.setItem('role','ADMIN');
            localStorage.setItem('username','demo');
            localStorage.setItem('permissions','["*"]');
            localStorage.setItem('token','fictif');
        });
        await page.routeWebSocket(/\/ws\//, socket => socket.close());
        const writes = [];
        await page.route('**/*', route => {
            const req = route.request();
            if (!['fetch','xhr'].includes(req.resourceType())) return route.fallback();
            const path = new URL(req.url()).pathname;
            if (req.method() !== 'GET' && (path.includes('/workshop/')||path.endsWith('/confirm'))) writes.push(path);
            if(path.endsWith('/manufacturing-preview')){
                const body=req.postDataBuffer().toString();
                expect(body).toContain('name="plan"; filename="plan.pdf"');
                expect(body).toContain('name="workshop_ticket"; filename="bon.pdf"');
                return route.fulfill({json:{reference:'NOUVEL-IMPORT',client_name:'Exemple',positions:[{...order.positions[0],technical_hold:null}]}});
            }
            const json = path.endsWith('/workshop/orders') ? [order,{...order,id:2,reference:'PVC-DEMO',status:'DRAFT',bureau_blocker_count:2,positions:[{...order.positions[0],reference:'003',material:'PVC',technical_hold:null}]}] :
                path.endsWith('/workshop/orders/1') ? order :
                path.endsWith('/logistics/queue') ? {items:[]} :
                path.endsWith('/fleet/office') ? {vehicles:[]} :
                path.endsWith('/bureau-production') ? {days:[],weeks:[]} : [];
            return route.fulfill({json});
        });
        await page.goto('/bureau');
        await page.getByText('Dossiers à traiter',{exact:true}).click();
        await page.getByLabel('Statut du dossier').selectOption('fix');
        await expect(page.locator('.br-row strong').filter({hasText:'PVC-DEMO'})).toBeVisible();
        await page.getByRole('button',{name:/Retenues en atelier/}).click();
        await page.getByLabel('Rechercher un dossier').fill('002');
        await page.getByRole('button',{name:'Examiner ALU-DEMO'}).click();
        await expect(page.getByText(/Ferrure de démonstration/).first()).toBeVisible();
        await page.getByText('Retour à la liste').click();
        await expect(page.getByLabel('Rechercher un dossier')).toHaveValue('002');
        await page.getByText('Mon Bureau',{exact:true}).click();
        await page.getByText('Importer un chantier',{exact:true}).click();
        await page.locator('.br-drop input').setInputFiles(['bon.pdf','plan.pdf'].map(name=>({name,mimeType:'application/pdf',buffer:Buffer.from(name)})));
        await expect(page.locator('.receipt-slot').first()).toContainText('plan.pdf');
        await page.getByText('Extraire et prévisualiser').click();
        await expect(page.locator('.br-cards')).toContainText('Position 002');
        expect(writes).toEqual([]);
    });
}

