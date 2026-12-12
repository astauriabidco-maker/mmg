import { test, expect } from '@playwright/test';

const companyField = page => page.getByLabel('Nom de l’entreprise');
const saveButton = page => page.getByRole('button', { name: 'Enregistrer', exact: true });

async function prepare(page, baseURL, role = 'ADMIN') {
    const initialData = {
        revision: 0, company_name: null, siret: null, vat_number: null, contact_email: null,
        phone: null, billing_address: null, default_currency: null, default_tax_rate: null,
        invoice_footer: null, sales_terms: null, updated_by: null, updated_at: null,
    };
    const server = { data: initialData, writes: [], unexpectedWrites: [] };
    const origin = new URL(baseURL).origin;
    await page.addInitScript(activeRole => {
        for (const [key, value] of Object.entries({
            token: 'synthetic-settings-preview', username: 'admin-recette', role: activeRole,
            roles: JSON.stringify([activeRole]), stations: '[]', permissions: '["*"]',
        })) localStorage.setItem(key, value);
    }, role);
    await page.routeWebSocket(/.*/, socket => socket.close());
    await page.route('**/*', route => {
        const request = route.request();
        const url = new URL(request.url());
        const method = request.method();
        if (['fetch', 'xhr'].includes(request.resourceType()) || url.pathname.startsWith('/api/')) {
            const headers = {
                'access-control-allow-origin': origin,
                'access-control-allow-headers': 'authorization,content-type',
                'access-control-allow-methods': 'GET,PUT,OPTIONS',
            };
            if (method === 'OPTIONS') return route.fulfill({ status: 204, headers });
            if (url.pathname.endsWith('/v2/config/company-settings')) {
                if (method === 'GET') return route.fulfill({ json: server.data, headers });
                if (method === 'PUT') {
                    const body = request.postDataJSON();
                    server.writes.push(body);
                    if (body.revision !== server.data.revision) {
                        return route.fulfill({ status: 409, json: { detail: 'Conflit de révision' }, headers });
                    }
                    server.data = {
                        ...server.data, ...body, revision: body.revision + 1,
                        updated_at: '2026-12-12T08:30:00+00:00', updated_by: 'admin-recette',
                    };
                    return route.fulfill({ json: server.data, headers });
                }
            }
            if (method === 'GET') return route.fulfill({ json: [], headers });
            server.unexpectedWrites.push(url.pathname);
            return route.abort();
        }
        return method === 'GET' && url.origin === origin ? route.continue() : route.abort();
    });
    await page.goto('/manager?view=config');
    return server;
}

async function openCompany(page) {
    await page.getByRole('navigation', { name: 'Sections des paramètres' })
        .getByRole('button', { name: /Entreprise & documents/ }).click();
}

test('admin edits and saves a profile, then reopens it after a browser refresh', async ({ page, baseURL }, info) => {
    const server = await prepare(page, baseURL);
    await openCompany(page);
    await expect(companyField(page)).toHaveValue('');
    await expect(saveButton(page)).toBeDisabled();
    await companyField(page).fill('Atelier fictif de recette');
    await page.getByLabel('E-mail de contact').fill('contact@example.test');
    await page.getByLabel('Devise par défaut').selectOption('EUR');
    await page.getByLabel('Taux de TVA par défaut (%)').fill('12.34');
    await page.getByLabel('Mentions de facturation').fill('Mention fictive');
    await saveButton(page).click();
    await expect(page.getByText('Fiche entreprise enregistrée.')).toBeVisible();
    expect(server.writes).toEqual([expect.objectContaining({
        revision: 0, company_name: 'Atelier fictif de recette', contact_email: 'contact@example.test',
        default_currency: 'EUR', default_tax_rate: '12.34', invoice_footer: 'Mention fictive',
    })]);
    expect(server.writes[0]).not.toHaveProperty('updated_by');
    expect(server.unexpectedWrites).toEqual([]);
    await page.reload();
    await openCompany(page);
    await expect(companyField(page)).toHaveValue('Atelier fictif de recette');
    await expect(saveButton(page)).toBeDisabled();
    if (process.env.MMG_COMPANY_TESTBED) {
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: info.outputPath('fiche-entreprise-ordinateur.png'), animations: 'disabled' });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole('heading', { name: 'Identité visuelle & informations' }).scrollIntoViewIfNeeded();
        await page.screenshot({ path: info.outputPath('fiche-entreprise-mobile.png'), animations: 'disabled' });
    }
});

test('a concurrent edit keeps the draft until the admin explicitly reloads', async ({ page, baseURL }) => {
    const server = await prepare(page, baseURL);
    await openCompany(page);
    await companyField(page).fill('Mon brouillon');
    server.data = { ...server.data, company_name: 'Valeur de l’autre compte', revision: 1 };
    await saveButton(page).click();
    await expect(page.getByText(/Cette fiche a été modifiée/)).toBeVisible();
    await expect(companyField(page)).toHaveValue('Mon brouillon');
    await expect(saveButton(page)).toBeDisabled();
    await page.getByRole('button', { name: 'Abandonner les modifications et recharger' }).click();
    await expect(companyField(page)).toHaveValue('Valeur de l’autre compte');
    await expect(saveButton(page)).toBeDisabled();
    expect(server.unexpectedWrites).toEqual([]);
});

test('a manager sees the profile with a disabled form and no save action', async ({ page, baseURL }) => {
    const server = await prepare(page, baseURL, 'MANAGER');
    await openCompany(page);
    await expect(page.getByText('Seuls les administrateurs peuvent modifier cette fiche.')).toBeVisible();
    await expect(companyField(page)).toBeDisabled();
    await expect(saveButton(page)).toHaveCount(0);
    expect(server.writes).toEqual([]);
    expect(server.unexpectedWrites).toEqual([]);
});
