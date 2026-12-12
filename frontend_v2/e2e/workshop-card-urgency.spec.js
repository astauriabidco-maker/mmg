import { expect, test } from '@playwright/test';

// Synthetic orders only. No live API, credentials, assignment or quantity write.
function makeOrder(id, reference, priority, due_date, status = 'IN_PROGRESS', completed = 1) {
    return { id, reference, status, priority, due_date, revision: 1,
        positions: [{ id: id * 10, reference: 'POS-SYN', material: 'PVC', quantity: 4, visual_url: null,
            operations: [{ id: id * 100, station: 'PVC_DEBIT', station_name: 'Débit PVC',
                assigned_to: 'operator-synthetic', quantity: 4, completed_quantity: completed,
                available_quantity: 4 - completed, priority: 0, status: status === 'DONE' ? 'DONE' : 'PENDING' }] }] };
}
async function setup(page, permissions = ['PROD_VIEW', 'planning:assign']) {
    await page.clock.install({ time: new Date('2026-12-04T10:00:00Z') });
    const state = { writes: [], orders: [
        makeOrder(1, 'SYN-ORANGE', 100, '2026-12-05'),
        makeOrder(2, 'SYN-RISQUE', 100, '2026-12-04'),
        makeOrder(3, 'SYN-RETARD', 25, '2026-12-03'),
        makeOrder(4, 'SYN-NORMAL', 25, '2026-12-10'),
        makeOrder(5, 'SYN-TERMINE', 100, '2026-12-03', 'DONE', 4),
        makeOrder(6, 'SYN-BROUILLON', 100, '2026-12-03', 'DRAFT', 0),
    ] };
    await page.addInitScript(granted => {
        localStorage.setItem('token', 'synthetic-chief');
        localStorage.setItem('username', 'chief-synthetic');
        localStorage.setItem('role', 'WORKSHOP_LEAD');
        localStorage.setItem('roles', JSON.stringify(['WORKSHOP_LEAD']));
        localStorage.setItem('permissions', JSON.stringify(granted));
        localStorage.setItem('stations', JSON.stringify([{ code: 'PVC_DEBIT', display_name: 'Débit PVC' }]));
    }, permissions);
    await page.routeWebSocket(/\/ws\//, () => {});
    await page.route('**/api/**', route => {
        const request = route.request();
        const path = new URL(request.url()).pathname.replace('/api', '');
        if (request.method() !== 'GET') {
            state.writes.push(path);
            throw new Error('Unexpected business mutation: ' + path);
        }
        let data = [];
        if (path === '/v2/workshop/orders') data = state.orders;
        if (path === '/v2/workshop/resources') data = { operators: [], teams: [], stations: [{ code: 'PVC_DEBIT', display_name: 'Débit PVC' }] };
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
    });
    await page.goto('/manager?view=workshop-dispatch');
    await expect(page.getByRole('heading', { name: 'Mon atelier', exact: true })).toBeVisible();
    await page.getByText('Filtres complémentaires', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Dossiers', exact: true }).selectOption({ label: 'Inclure l’historique' });
    return state;
}
const card = (page, reference) => page.getByRole('article', { name: 'Dossier reçu ' + reference, exact: true });
async function color(page, reference, tone, background, border) {
    const row = card(page, reference);
    await expect(row).toHaveAttribute('data-urgency', tone);
    await expect(row).toHaveCSS('background-color', background);
    await expect(row).toHaveCSS('border-top-color', border);
    const signal = row.locator('.mmg-workshop-badge[data-workshop-signal-tone="' + tone + '"]').first();
    await expect(signal).toHaveCSS('background-color', border);
    await expect(signal).toHaveCSS('color', 'rgb(255, 255, 255)');
    await expect(signal.locator('svg')).toHaveAttribute('aria-hidden', 'true');
}
for (const width of [1440, 390]) test('cartes chef : urgences visibles en Kanban et liste · ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const state = await setup(page);
    for (const layout of ['Kanban', 'Liste']) {
        await page.getByRole('group', { name: 'Affichage des commandes', exact: true }).getByRole('button', { name: layout, exact: true }).click();
        await color(page, 'SYN-ORANGE', 'warning', 'rgb(255, 235, 210)', 'rgb(168, 74, 7)');
        await expect(card(page, 'SYN-ORANGE').getByText('Échéance demain', { exact: true })).toBeVisible();
        await color(page, 'SYN-RISQUE', 'critical', 'rgb(255, 229, 226)', 'rgb(149, 40, 38)');
        await expect(card(page, 'SYN-RISQUE').getByText('Opération prioritaire à risque de retard', { exact: true })).toBeVisible();
        await color(page, 'SYN-RETARD', 'critical', 'rgb(255, 229, 226)', 'rgb(149, 40, 38)');
        for (const reference of ['SYN-NORMAL', 'SYN-TERMINE', 'SYN-BROUILLON']) {
            await expect(card(page, reference)).toBeVisible();
            expect(await card(page, reference).getAttribute('data-urgency')).toBeNull();
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
        await page.screenshot({ path: (process.env.BUILD_PROOFS_DIR || info.outputDir) + '/cards-' + width + '-' + layout + '.png', fullPage: true });
    }
    expect(state.writes).toEqual([]);
});
test('cartes chef : actualisation du risque puis clôture, y compris en consultation', async ({ page }) => {
    const state = await setup(page, ['PROD_VIEW']);
    await expect(page.getByText('Consultation uniquement : vous ne disposez pas du droit de répartir les tâches.', { exact: true })).toBeVisible();
    await color(page, 'SYN-ORANGE', 'warning', 'rgb(255, 235, 210)', 'rgb(168, 74, 7)');
    state.orders[0].due_date = '2026-12-04';
    await page.getByRole('button', { name: 'Actualiser', exact: true }).click();
    await color(page, 'SYN-ORANGE', 'critical', 'rgb(255, 229, 226)', 'rgb(149, 40, 38)');
    state.orders[0].positions[0].operations[0].completed_quantity = 2;
    await page.getByRole('button', { name: 'Actualiser', exact: true }).click();
    await color(page, 'SYN-ORANGE', 'warning', 'rgb(255, 235, 210)', 'rgb(168, 74, 7)');
    state.orders[0].status = 'DONE';
    state.orders[0].positions[0].operations[0].status = 'DONE';
    state.orders[0].positions[0].operations[0].completed_quantity = 4;
    await page.getByRole('button', { name: 'Actualiser', exact: true }).click();
    await expect(card(page, 'SYN-ORANGE')).not.toHaveAttribute('data-urgency', /critical|warning/);
    await expect(card(page, 'SYN-ORANGE').getByText('Urgente', { exact: true })).toHaveCount(0);
    expect(state.writes).toEqual([]);
});
