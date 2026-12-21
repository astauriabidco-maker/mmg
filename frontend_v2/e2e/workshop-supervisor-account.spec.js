import { test, expect } from '@playwright/test';

const role = 'WORKSHOP_PVC_PLIAGE_LEAD';
const username = 'momo-fictif';
const permissions = ['PROD_VIEW', 'planning:start', 'planning:pause', 'planning:stop'];
const stations = ['PVC_DEBIT', 'AUTRES_PLIAGE'];
const task = {
    id: 101, order_id: 1, order_reference: 'PVC-FICTIF', position_id: 1,
    position_reference: 'P1', station: 'PVC_DEBIT', station_name: 'Débit PVC',
    material: 'PVC', assigned_to: username, status: 'PENDING',
    quantity: 1, completed_quantity: 0, available_quantity: 1,
};

test('un seul PIN ouvre les tâches et les affectations du chef sur la borne', async ({ page }) => {
    await page.clock.install();
    await page.routeWebSocket(/\/ws\//, () => {});
    const assignmentReads = [];
    const signIns = [];
    await page.route('**/api/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith('/workshop-kiosk/operators')) {
            expect(new URL(request.url()).searchParams.get('workshop')).toBe('PLIAGE');
            return route.fulfill({ json: [{ id: 1, display_name: 'MOMO' }] });
        }
        if (path.endsWith('/workshop-kiosk/token')) {
            signIns.push(path);
            expect(request.postDataJSON()).toEqual({ operator_id: 1, pin: '4891' });
            return route.fulfill({ json: {
                access_token: 'pin-recette', username, display_name: 'MOMO', role, roles: [role],
                permissions, stations, supervisor_operator: true, workshop_assignment: true,
            } });
        }
        if (request.method() !== 'GET') throw new Error('Un seul appel de connexion PIN est attendu.');
        if (path.endsWith('/workshop/orders')) assignmentReads.push(request.headers().authorization);
        if (path.endsWith('/workshop/resources')) return route.fulfill({ json: { operators: [], stations: [], pvc_responsibles: ['MOMO'] } });
        if (path.endsWith('/internal-activities/catalog')) {
            expect(request.headers().authorization).toBe('Bearer pin-recette');
            return route.fulfill({ json: {
                operators: [{ id: 1, username, label: 'MOMO', pliage: true }],
                categories: [{ code: 'folding', label: 'Pliage', types: [{ code: 'folding', label: 'Pliage' }] }],
            } });
        }
        if (path.endsWith('/workshop/tasks')) return route.fulfill({ json: [task] });
        return route.fulfill({ json: [] });
    });
    await page.goto('/atelier');
    await page.getByRole('button', { name: 'PLIAGE', exact: true }).click();
    await page.getByRole('button', { name: 'MOMO', exact: true }).click();
    await page.getByLabel('PIN personnel', { exact: true }).fill('4891');
    await page.getByRole('button', { name: 'Accéder à mes tâches' }).click();
    await expect(page.getByRole('heading', { name: /Que voulez-vous faire.*Pliage/ })).toBeVisible();
    await page.getByRole('button', { name: /Mes tâches personnelles/ }).click();
    await expect(page).toHaveURL(/\/atelier\/pliage\/mes-taches$/);
    await expect(page.getByRole('heading', { name: 'Mes tâches de Pliage' })).toBeVisible();
    await page.getByRole('button', { name: 'Atelier PVC', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Position P1' })).toBeVisible();

    const modes = page.getByRole('navigation', { name: 'Mode de travail' });
    await modes.getByRole('button', { name: 'Affecter les tâches', exact: true }).click();
    await expect(page.getByText('Responsable PVC : MOMO')).toBeVisible();
    expect(assignmentReads).toContain('Bearer pin-recette');
    await expect(page.getByLabel('Mot de passe chef')).toHaveCount(0);
    await page.getByRole('button', { name: 'Atelier Pliage', exact: true }).click();
    await expect(page.getByText('Créer une tâche de pliage')).toBeVisible();
    await modes.getByRole('button', { name: 'Mes tâches', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Mes tâches de Pliage' })).toBeVisible();
    expect(signIns).toEqual(['/api/workshop-kiosk/token']);
    await modes.getByRole('button', { name: 'Affecter les tâches', exact: true }).click();
    await page.clock.fastForward(91000);
    await expect(page.getByRole('heading', { name: 'Bienvenue chez MMG' })).toBeVisible();
});

test('la session Bureau du chef garde les couleurs MMG en PVC et au Pliage', async ({ page }, info) => {
    await page.addInitScript(({ identity, rights, posts, assignedRole }) => {
        localStorage.setItem('token', 'synthetic-chief-office');
        localStorage.setItem('username', identity);
        localStorage.setItem('role', assignedRole);
        localStorage.setItem('roles', JSON.stringify([assignedRole]));
        localStorage.setItem('permissions', JSON.stringify(rights));
        localStorage.setItem('stations', JSON.stringify(posts));
        localStorage.setItem('mmg-workshop-operator', '1');
    }, { identity: username, rights: permissions, posts: stations, assignedRole: role });
    await page.routeWebSocket(/\/ws\//, () => {});
    await page.route('**/api/**', route => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith('/workshop/resources')) return route.fulfill({ json: { operators: [], stations: [], pvc_responsibles: ['MOMO'] } });
        if (path.endsWith('/workshop/tasks')) return route.fulfill({ json: [task] });
        if (path.endsWith('/internal-activities/catalog')) {
            return route.fulfill({ json: {
                operators: [{ id: 1, username, label: 'MOMO', pliage: true }],
                categories: [{ code: 'folding', label: 'Pliage', types: [{ code: 'folding', label: 'Pliage' }] }],
            } });
        }
        return route.fulfill({ json: [] });
    });
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.goto('/atelier/pvc');
    const header = page.locator('.mmg-supervisor-header');
    const modes = page.getByRole('navigation', { name: 'Mode de travail' });
    const officialLogo = header.getByRole('img', { name: 'MMG Make Metal' });
    const affect = modes.getByRole('button', { name: 'Affecter les tâches', exact: true });
    const mine = modes.getByRole('button', { name: 'Mes tâches', exact: true });
    await expect(officialLogo).toBeVisible();
    await expect(officialLogo).toHaveJSProperty('naturalWidth', 528);
    await expect(affect).toHaveCSS('background-color', 'rgb(6, 107, 159)');
    await mine.click();
    await expect(page.getByRole('heading', { name: 'Position P1' })).toBeVisible();
    const start = page.getByRole('button', { name: 'Démarrer', exact: true });
    await expect(start).toBeEnabled();
    await expect(mine).toHaveCSS('background-color', 'rgb(6, 107, 159)');
    await expect(start).toHaveCSS('background-color', 'rgb(6, 107, 159)');
    await page.screenshot({ path: info.outputPath('chef-pvc-27-pouces.png') });

    await page.getByRole('button', { name: 'Atelier Pliage', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Mes tâches de Pliage' })).toBeVisible();
    await affect.click();
    await expect(page).toHaveURL(/\/atelier\/pliage$/);
    for (const [width, height] of [[1024, 768], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await expect(officialLogo).toBeVisible();
        await expect(affect).toHaveCSS('background-color', 'rgb(6, 107, 159)');
        await expect(mine).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await page.screenshot({ path: info.outputPath(`chef-pliage-${width}.png`) });
    }
});
