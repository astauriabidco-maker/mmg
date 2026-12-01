import { test, expect } from '@playwright/test';

async function setup(page, role = 'ADMIN', status = 200) {
    const writes = [];
    await page.addInitScript(role => {
        localStorage.setItem('token', 'synthetic-pin-test');
        localStorage.setItem('username', 'admin-synthetic');
        localStorage.setItem('role', role);
        localStorage.setItem('roles', JSON.stringify([role]));
        localStorage.setItem('permissions', JSON.stringify(['CONFIG_VIEW']));
        localStorage.setItem('stations', '[]');
    }, role);
    await page.route('**/*', route => {
        const request = route.request();
        if (!['fetch', 'xhr'].includes(request.resourceType())) return route.continue();
        const path = new URL(request.url()).pathname.replace(/^\/api/, '');
        let body = [];
        if (path === '/v2/config/users' && request.method() === 'GET') body = [
            { id: 21, username: 'operator-synthetic', role: 'OPERATOR', stations: [], access_mode: 'PIN' },
        ];
        if (path === '/v2/config/roles') body = [{ id: 1, name: 'OPERATOR', permissions: [] }];
        if (path === '/v2/config/users/21' && request.method() === 'PUT') {
            writes.push(request.postDataJSON());
            return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ id: 21 }) });
        }
        return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.goto('/manager?view=config');
    return writes;
}

test('modifier le PIN valide la confirmation et envoie uniquement le nouveau code', async ({ page }) => {
    const writes = await setup(page);
    await page.getByRole('button', { name: 'Modifier le PIN', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Modifier le PIN' });
    await dialog.getByLabel('Nouveau PIN', { exact: true }).fill('4826');
    await dialog.getByLabel('Confirmer le PIN', { exact: true }).fill('4825');
    await expect(dialog.getByRole('button', { name: 'Enregistrer le PIN' })).toBeDisabled();
    await dialog.getByLabel('Confirmer le PIN', { exact: true }).fill('4826');
    await dialog.getByRole('button', { name: 'Enregistrer le PIN' }).click();
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([{ pin: '4826' }]);
    await expect(page.getByRole('status')).toContainText('PIN modifié pour operator-synthetic');
});

test('un refus serveur conserve le formulaire et annuler efface le code', async ({ page }) => {
    const writes = await setup(page, 'ADMIN', 403);
    await page.getByRole('button', { name: 'Modifier le PIN', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Modifier le PIN' });
    await dialog.getByLabel('Nouveau PIN', { exact: true }).fill('4826');
    await dialog.getByLabel('Confirmer le PIN', { exact: true }).fill('4826');
    await dialog.getByRole('button', { name: 'Enregistrer le PIN' }).click();
    await expect(dialog.getByRole('alert')).toContainText('ne permet pas');
    await dialog.getByRole('button', { name: 'Annuler', exact: true }).click();
    await page.getByRole('button', { name: 'Modifier le PIN', exact: true }).click();
    await expect(page.getByLabel('Nouveau PIN', { exact: true })).toHaveValue('');
    expect(writes).toHaveLength(1);
});

test('consultation des utilisateurs sans droit de modification du PIN', async ({ page }) => {
    await setup(page, 'SUPER_ADMIN');
    await expect(page.getByRole('row').filter({ hasText: 'operator-synthetic' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Modifier le PIN', exact: true })).toHaveCount(0);
});
