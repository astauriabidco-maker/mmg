import { test, expect } from '@playwright/test';

for (const width of [390, 1024, 1366, 2560]) {
    for (const steel of [false, true]) {
        const material = steel ? 'ACIER' : 'VOLET_ROULANT';
        test('Chef ' + material + ' · affectation et Mes tâches · ' + width, async ({ page }, info) => {
            await page.setViewportSize({ width, height: width === 2560 ? 1440 : 768 });
            const role = steel ? 'WORKSHOP_ACIER_LEAD' : 'WORKSHOP_PVC_PLIAGE_LEAD';
            const user = { username: 'responsable', role, roles: [role], kiosk: true, managesShutters: !steel,
                stations: steel ? ['ACIER_DEBIT'] : ['AUTRES_PLIAGE', 'PVC_DEBIT', 'VR_PREPA'],
                permissions: ['PROD_VIEW', 'planning:start'], workshopOperatorEnabled: true, workshopAssignmentEnabled: true };
            await page.addInitScript(user => {
                sessionStorage.setItem('mmg-workshop-kiosk', '1');
                sessionStorage.setItem('mmg-kiosk-auth', JSON.stringify({user, token: 'synthetic'}));
            }, user);
            await page.routeWebSocket(/\/ws\//, () => {});
            await page.route('**/api/**', route => {
                const url = new URL(route.request().url());
                const current = url.searchParams.get('atelier_chef') || (steel ? 'ACIER' : 'PVC');
                const station = current === 'PVC' ? 'PVC_DEBIT' : user.stations.at(-1);
                const task = { id: 20, order_id: 3, order_reference: 'TEST-' + current, position_id: 7,
                    position_reference: '002', station, station_name: station, material: current, status: 'PENDING',
                    quantity: 1, completed_quantity: 0, available_quantity: 1, priority: 25 };
                let json = [];
                if (url.pathname.endsWith('/orders')) json = [{ id: 3, reference: task.order_reference,
                    status: 'TO_ASSIGN', priority: 25, revision: 1, positions: [
                        { id: 7, reference: '002', material: current, quantity: 1, operations: [task] }] }];
                if (url.pathname.endsWith('/resources')) json = { operators: [{username: user.username, stations: [station]}], stations: [] };
                if (url.pathname.endsWith('/tasks')) json = [{...task, assigned_to: user.username}];
                return route.fulfill({ json });
            });
            await page.goto(steel ? '/atelier/acier' : '/atelier/pvc');
            const button = name => page.getByRole('button', {name, exact: true});
            if (!steel) {
                await expect(button('Atelier Pliage')).toBeVisible();
                await button('Volet roulant').click();
            } else {
                await expect(page.getByRole('navigation', {name:'Ateliers autorisés'})).toHaveCount(0);
            }
            const card = page.getByRole('article', {name: 'Dossier reçu TEST-' + material});
            await expect(card).toBeVisible();
            await page.screenshot({path: info.outputPath('chef.png')});
            expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
            await card.getByRole('button', {name: 'Affecter les tâches'}).click();
            await page.locator('.ag-cell.ag-ready').click();
            await button('Moi · responsable').click();
            await expect(button('Vérifier l’affectation')).toBeEnabled();
            await button('Effacer la sélection').click();
            await button('Mes tâches').click();
            await expect(button('Démarrer')).toBeEnabled();
            await page.screenshot({path: info.outputPath('perso.png')});
            if (width >= 1024) expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(width === 2560 ? 1440 : 768);
            if (!steel) {
                await button('Atelier PVC').click();
                await expect(button('Démarrer')).toBeEnabled();
                await button('Affecter les tâches').click();
                await expect(page.getByRole('article', {name: 'Dossier reçu TEST-PVC'})).toBeVisible();
            }
        });
    }
}
