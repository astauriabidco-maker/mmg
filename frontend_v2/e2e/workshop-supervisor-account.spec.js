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

test('la borne garde le même compte et demande le mot de passe avant les affectations', async ({ page }) => {
    await page.routeWebSocket(/\/ws\//, () => {});
    const assignmentReads = [];
    await page.route('**/api/**', async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        if (path.endsWith('/workshop-kiosk/operators')) return route.fulfill({ json: [{ id: 1, display_name: 'MOMO' }] });
        if (path.endsWith('/workshop-kiosk/token')) {
            return route.fulfill({ json: {
                access_token: 'pin-recette', username, display_name: 'MOMO', role, roles: [role],
                permissions, stations, supervisor_operator: true,
            } });
        }
        if (path.endsWith('/workshop-kiosk/supervisor-session')) {
            expect(request.headers().authorization).toBe('Bearer pin-recette');
            return request.postDataJSON().password === 'synthetique-bureau' ?
                route.fulfill({ json: { access_token: 'chef-recette', expires_in: 300 } }) :
                route.fulfill({ status: 401, json: {} });
        }
        if (path.endsWith('/workshop/orders')) assignmentReads.push(request.headers().authorization);
        if (path.endsWith('/workshop/resources')) return route.fulfill({ json: { operators: [], stations: [], pvc_responsibles: ['MOMO'] } });
        if (path.endsWith('/workshop/tasks')) return route.fulfill({ json: [task] });
        return route.fulfill({ json: [] });
    });
    await page.goto('/atelier');
    await page.getByRole('button', { name: 'PVC', exact: true }).click();
    await page.getByRole('button', { name: 'MOMO', exact: true }).click();
    await page.getByLabel('PIN personnel', { exact: true }).fill('4891');
    await page.getByRole('button', { name: 'Accéder à mes tâches' }).click();
    await expect(page.getByRole('heading', { name: 'Position P1' })).toBeVisible();
    await page.goto('/atelier/pvc');
    await expect(page).toHaveURL(/\/workshop\/tasks$/);
    expect(assignmentReads).toEqual([]);

    await page.getByRole('button', { name: 'Affecter les tâches', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Ouvrir les affectations' });
    await modal.getByLabel('Mot de passe chef').fill('erreur-synthetique');
    await modal.getByRole('button', { name: 'Ouvrir', exact: true }).click();
    await expect(modal.getByRole('alert')).toHaveText('Mot de passe chef incorrect.');
    await modal.getByLabel('Mot de passe chef').fill('synthetique-bureau');
    await modal.getByRole('button', { name: 'Ouvrir', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Mon espace chef d’atelier' })).toBeVisible();
    await expect(page.getByText('Responsable PVC : MOMO')).toBeVisible();
    expect(assignmentReads).toContain('Bearer chef-recette');
    await page.getByRole('button', { name: 'Mes tâches', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Position P1' })).toBeVisible();
    await page.goto('/atelier/pvc');
    await expect(page).toHaveURL(/\/workshop\/tasks$/);
});

test('la session Bureau du chef propose ses tâches PVC et Pliage dans le même espace', async ({ page }) => {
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
        return route.fulfill({ json: [] });
    });
    await page.goto('/atelier/pvc');
    await page.getByRole('button', { name: 'Mes tâches', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Position P1' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Démarrer', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'AUTRES · Pliage', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Mes tâches de Pliage' })).toBeVisible();
    await page.getByRole('button', { name: 'Affecter les tâches', exact: true }).click();
    await expect(page).toHaveURL(/\/atelier\/pliage$/);
});
