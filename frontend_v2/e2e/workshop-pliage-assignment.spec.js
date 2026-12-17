import { test, expect } from '@playwright/test';

for (const width of [390, 1024, 1920]) {
    test('PLIAGE · attribution personnelle et retrait avant démarrage · ' + width, async ({ page }, info) => {
        await page.setViewportSize({ width, height: width === 1920 ? 1080 : 768 });
        const role = 'WORKSHOP_PVC_PLIAGE_LEAD';
        const user = { username: 'responsable', display_name: 'Chef de recette', role, roles: [role], kiosk: true,
            permissions: ['PROD_VIEW', 'planning:start'], stations: ['AUTRES_PLIAGE', 'PLIAGE_COUPE', 'PVC_DEBIT'],
            workshopOperatorEnabled: true, workshopAssignmentEnabled: true, managesShutters: true };
        await page.addInitScript(user => {
            sessionStorage.setItem('mmg-workshop-kiosk', '1');
            sessionStorage.setItem('mmg-kiosk-auth', JSON.stringify({user, token: 'synthetic'}));
        }, user);
        const me = { id: 8, label: user.display_name, username: user.username, pliage_cutting: true, pliage: true };
        const item = { id: 21, revision: 1, title: 'Coupe de démonstration', category: 'folding',
            type_label: 'Coupe de pièces', station_label: 'Coupe', station_code: 'PLIAGE_COUPE',
            elapsed_seconds: 0, status: 'PENDING', assignee_id: null, assignee: null };
        const folding = { ...item, id: 22, title: 'Pliage de démonstration', station_label: 'Pliage',
            station_code: 'AUTRES_PLIAGE', type_label: 'Pliage de pièces' };
        const paused = { ...item, id: 23, title: 'Coupe suspendue', status: 'PAUSED', assignee_id: 9, assignee: 'Opérateur' };
        const calls = [];
        await page.routeWebSocket(/\/ws\//, () => {});
        await page.route('**/api/**', async route => {
            const req = route.request();
            const url = new URL(req.url());
            if (url.pathname.endsWith('/catalog')) return route.fulfill({ json: {
                operators: [me, {id: 9, label: 'Opérateur', username: 'poste', pliage_cutting: true}],
                categories: [{ code: 'folding', label: 'PLIAGE', types: [
                    {code:'cutting', label:'Coupe'}, {code:'folding', label:'Pliage'}] }],
            } });
            if (req.method() === 'GET') return route.fulfill({
                json: [item, folding, paused].filter(row => url.searchParams.get('mine') === 'false' || row.assignee_id === me.id),
            });
            const body = req.postDataJSON();
            const remove = url.pathname.endsWith('/unassign');
            calls.push([req.method(), url.pathname.split('/').slice(-2).join('/'), body.revision, body.operator_id]);
            Object.assign(item, { revision: item.revision + 1, assignee_id: remove ? null : me.id,
                assignee: remove ? null : me.label });
            return route.fulfill({ json: item });
        });
        await page.goto('/atelier/pliage');
        const card = page.getByRole('article', {name: item.title});
        const take = 'Me l’attribuer';
        const release = 'Retirer l’affectation';
        const action = (root, name) => root.getByRole('button', {name, exact: true});
        await expect(action(page.getByRole('article', {name: folding.title}), take)).toBeVisible();
        await expect(page.getByRole('article', {name: paused.title}).getByRole('button')).toHaveCount(0);
        await expect(action(card, take)).toBeEnabled();
        await expect(action(card, release)).toHaveCount(0);
        await page.screenshot({path: info.outputPath('libre.png')});
        await action(card, take).click();
        await expect(action(card, release)).toBeEnabled();
        await expect(action(card, take)).toHaveCount(0);
        await expect(card).toContainText('Opérateur Chef de recette');
        await page.screenshot({path: info.outputPath('attribuee.png')});
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await action(page, 'Mes tâches').click();
        await expect(page.getByRole('heading', {name: item.title})).toBeVisible();
        await expect(action(page, 'Démarrer')).toBeEnabled();
        await action(page, 'Affecter les tâches').click();
        await action(card, release).click();
        await expect(card).toContainText('À affecter');
        await expect(action(card, take)).toBeEnabled();
        await action(page, 'Mes tâches').click();
        await expect(page.getByText('Aucune activité interne attribuée.')).toBeVisible();
        expect(calls).toEqual([['PATCH', '21/assignment', 1, 8], ['POST', '21/unassign', 2, undefined]]);
    });
}
