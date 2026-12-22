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
    test('Bureau, matrice et détail par poste · ' + width, async ({page}) => {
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
            if (req.method() !== 'GET' && path.includes('/workshop/')) writes.push(path);
            const json = path.endsWith('/workshop/orders') ? [order] :
                path.endsWith('/workshop/orders/1') ? order :
                path.endsWith('/logistics/queue') ? {items:[]} :
                path.endsWith('/fleet/office') ? {vehicles:[]} :
                path.endsWith('/bureau-production') ? {days:[],weeks:[]} : [];
            return route.fulfill({json});
        });
        await page.goto('/bureau');
        await page.getByText('Atelier & Production',{exact:true}).click();
        await page.getByLabel('Choisir un atelier').selectOption('ALU');
        await page.getByText('Ouvrir',{exact:true}).click();
        await page.getByRole('button',{name:'002 · Débit · Retenue'}).click();
        await expect(page.getByRole('dialog')).toContainText('Ferrure de démonstration');
        await page.getByLabel('Fermer le détail').click();
        await page.getByText('Retour à la liste').click();
        await page.getByLabel('Actions de fabrication').getByText('Blocages').click();
        await page.getByText('Examiner',{exact:true}).click();
        await expect(page.getByText(/Ferrure de démonstration/)).toBeVisible();
        await page.getByText('Retour à la liste').click();
        await expect(page.getByLabel('Choisir un atelier')).toHaveValue('ALU');
        await page.getByText('Tous les dossiers',{exact:true}).click();
        for (const q of ['002','Client fictif','ALU-DEMO']) {
            await page.getByLabel('Rechercher un chantier').fill(q);
            await expect(page.getByRole('button',{name:'ALU-DEMO'})).toBeVisible();
        }
        await page.getByText('Mon Bureau',{exact:true}).click();
        await expect(page.getByText('Importer un chantier')).toBeVisible();
        expect(writes).toEqual([]);
    });
}

