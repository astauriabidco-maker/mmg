import { expect, test } from '@playwright/test';

test('le Bureau propose une demande par e-mail avec une réponse générique', async ({ page }) => {
    await page.route('**/api/password-reset/request', async route => {
        expect(route.request().postDataJSON()).toEqual({ username: 'bureau-fictif' });
        await route.fulfill({ status: 202 });
    });
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Mot de passe oublié ?' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Bureau (Login)' }).click();
    await page.getByLabel("Nom d'utilisateur").fill('bureau-fictif');
    await page.getByRole('button', { name: 'Mot de passe oublié ?' }).click();
    await expect(page.getByLabel('Nom d’utilisateur')).toHaveValue('bureau-fictif');
    await page.getByRole('button', { name: 'Envoyer le lien' }).click();
    await expect(page.getByRole('status')).toContainText('Si ce compte Bureau dispose');
    await page.getByRole('button', { name: 'Retour à la connexion' }).click();
    await expect(page.getByRole('button', { name: 'Bureau (Login)' })).toHaveAttribute('aria-pressed', 'true');
});

test('le lien ouvre la réinitialisation et exige la confirmation du nouveau mot de passe', async ({ page }) => {
    const token = '12.' + 'x'.repeat(43);
    const password = 'nouveau secret fictif';
    let sends = 0;
    await page.route('**/api/password-reset/confirm', async route => {
        sends++;
        expect(route.request().postDataJSON()).toEqual({ token, password });
        await route.fulfill({ status: 204 });
    });
    await page.goto('/login#reinitialisation=' + token);
    await expect(page.getByRole('heading', { name: 'Nouveau mot de passe' })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    await page.getByLabel('Nouveau mot de passe', { exact: true }).fill(password);
    await page.getByLabel('Confirmer le mot de passe').fill('secret fictif différent');
    await page.getByRole('button', { name: 'Enregistrer mon mot de passe' }).click();
    await expect(page.getByRole('alert')).toContainText('doivent être identiques');
    expect(sends).toBe(0);
    await page.getByLabel('Confirmer le mot de passe').fill(password);
    await page.getByRole('button', { name: 'Enregistrer mon mot de passe' }).click();
    await expect(page.getByRole('status')).toContainText('Votre mot de passe a été modifié');
    await page.getByRole('button', { name: 'Retour à la connexion' }).click();
    await expect(page.getByLabel('Mot de passe', { exact: true })).toBeVisible();
    expect(sends).toBe(1);
});
