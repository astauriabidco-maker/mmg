import { expect, test } from '@playwright/test';

const path = '/v2/workshop/internal-activities';
const permissions = ['PROD_VIEW', 'planning:start', 'planning:pause', 'planning:report_issue', 'planning:stop'];
const title = 'Déchargement des palettes fictives';

test('AUTRES : catégorie, création, affectation, connexion PIN, chrono et clôture', async ({ browser, baseURL }) => {
    const manager = await browser.newContext({ baseURL, serviceWorkers: 'block' });
    const worker = await browser.newContext({ baseURL, serviceWorkers: 'block' });
    const foldingTask = { id: 42, title: 'Pliage fictif dédié', category: 'folding',
        category_label: 'Pliage', type_label: 'Pliage de pièces', status: 'PENDING', assignee_id: 21,
        assignee: 'Recette interne', elapsed_seconds: 0, revision: 1 };
    try {
        await manager.addInitScript(() => {
            localStorage.setItem('token', 'synthetic-chief');
            localStorage.setItem('username', 'chef-synthetique');
            localStorage.setItem('role', 'WORKSHOP_LEAD');
            localStorage.setItem('roles', '["WORKSHOP_LEAD"]');
            localStorage.setItem('stations', '[]');
            localStorage.setItem('permissions', '["PROD_VIEW","PROD_EDIT","planning:assign"]');
        });
        let task;
        let startedAt;
        const mutations = [];
        const fixtures = async (route, mine) => {
            const req = route.request();
            if (!['fetch', 'xhr'].includes(req.resourceType())) return route.continue();
            const u = new URL(req.url());
            if (!u.pathname.startsWith('/api/')) return route.continue();
            const ep = u.pathname.replace(/^\/api(?=\/)/, '');
            const json = (body, status = 200) => route.fulfill({ json: body, status });
            if (ep === '/workshop-kiosk/operators') {
                expect(['AUTRES', 'PLIAGE']).toContain(u.searchParams.get('workshop'));
                return json([{ id: 21, display_name: 'Recette interne' }]);
            }
            if (ep === '/workshop-kiosk/token') {
                expect(req.postDataJSON()).toEqual({ operator_id: 21, pin: '1234' });
                return json({ access_token: 'synthetic-worker', username: 'test-interne',
                    display_name: 'Recette interne', role: 'OPERATOR', roles: ['OPERATOR'], permissions, stations: [] });
            }
            if (ep === path + '/catalog') return json({
                categories: [
                    { code: 'handling', label: 'Manutention et quai', types: [{ code: 'unloading', label: 'Déchargement' }] },
                    { code: 'folding', label: 'Pliage', types: [{ code: 'folding', label: 'Pliage de pièces' }] },
                ],
                operators: [{ id: 21, label: 'Recette interne', username: 'test-interne' }],
            });
            if (ep === path && req.method() === 'GET') {
                expect(u.searchParams.get('mine')).toBe(String(mine));
                if (!task || (mine && !task.assignee_id)) return json(mine ? [foldingTask] : []);
                const elapsed = task.status === 'IN_PROGRESS' ? Math.floor((Date.now() - startedAt) / 1000) : task.elapsed_seconds;
                const handling = { ...task, elapsed_seconds: elapsed };
                return json(mine ? [handling, foldingTask] : [handling]);
            }
            if (ep.startsWith(path)) {
                const data = req.postDataJSON();
                mutations.push([ep, data]);
                if (ep === path) {
                    task = { ...data, id: 41, category_label: 'Manutention et quai', type_label: 'Déchargement',
                        status: 'PENDING', assignee_id: null, elapsed_seconds: 0, revision: 1 };
                } else {
                    expect(data.revision).toBe(task.revision);
                    if (ep.endsWith('/assignment')) {
                        expect(data.operator_id).toBe(21);
                        Object.assign(task, { assignee_id: 21, assignee: 'Recette interne' });
                    } else if (ep.endsWith('/start')) {
                        startedAt = Date.now();
                        task.status = 'IN_PROGRESS';
                    } else if (ep.endsWith('/complete')) {
                        task.elapsed_seconds = Math.floor((Date.now() - startedAt) / 1000);
                        task.status = 'COMPLETED';
                    }
                    task.revision += 1;
                }
                return json(task, ep === path ? 201 : 200);
            }
            if (ep === '/v2/workshop/resources') return json({
                stations: [{ code: 'PLIAGE_COUPE', material: 'AUTRES', display_name: 'Coupe' }], operators: [], teams: [],
            });
            return json([]);
        };
        await manager.route('**/*', route => fixtures(route, false));
        await worker.route('**/*', route => fixtures(route, true));
        const office = await manager.newPage();
        await office.setViewportSize({ width: 1440, height: 900 });
        await office.goto('/manager?view=workshop-dispatch');
        const workshop = office.getByRole('combobox', { name: 'Atelier', exact: true });
        await expect(workshop.getByRole('option', { name: 'Atelier PLIAGE', exact: true })).toHaveCount(1);
        await workshop.selectOption('AUTRES');
        const form = office.getByRole('form', { name: 'Nouvelle activité interne' });
        await form.getByRole('combobox', { name: 'Catégorie', exact: true }).selectOption('handling');
        await form.getByRole('combobox', { name: 'Type de tâche', exact: true }).selectOption('unloading');
        await form.getByRole('textbox', { name: 'Intitulé', exact: true }).fill(title);
        await form.getByRole('spinbutton', { name: 'Durée estimée (minutes)', exact: true }).fill('30');
        await form.getByRole('button', { name: 'Créer la tâche', exact: true }).click();
        const assign = office.getByRole('form', { name: 'Affectation de ' + title });
        await assign.getByRole('combobox', { name: 'Opérateur', exact: true }).selectOption('21');
        await assign.getByRole('button', { name: 'Affecter', exact: true }).click();
        await expect(office.getByRole('article', { name: title, exact: true })).toContainText('Prête à démarrer');

        const kiosk = await worker.newPage();
        await kiosk.setViewportSize({ width: 1024, height: 768 });
        await kiosk.goto('/atelier');
        await kiosk.getByRole('button', { name: 'AUTRES', exact: true }).click();
        await kiosk.getByRole('button', { name: 'Recette interne', exact: true }).click();
        await kiosk.getByRole('textbox', { name: 'PIN personnel', exact: true }).fill('1234');
        await kiosk.getByRole('button', { name: 'Accéder à mes tâches', exact: true }).click();
        await expect(kiosk).toHaveURL(/\/workshop\/tasks\?atelier=AUTRES$/);
        const sheet = kiosk.getByRole('article', { name: 'Fiche de l’activité interne' });
        await expect(kiosk.getByRole('button', { name: /Pliage fictif dédié/ })).toHaveCount(0);
        await sheet.getByRole('button', { name: 'Démarrer', exact: true }).click();
        await expect(sheet.getByLabel('Chronomètre de l’activité')).not.toHaveText('00:00:00');
        await sheet.getByRole('button', { name: 'Terminer l’activité', exact: true }).click();
        await expect(sheet.getByRole('status')).toContainText('Le temps a été enregistré.');
        await expect(office.getByRole('region', { name: 'Activités terminées' }).getByRole('article', { name: title }))
            .toContainText('Terminée');
        await kiosk.getByRole('button', { name: 'Terminé sur cet écran', exact: true }).click();
        await kiosk.getByRole('button', { name: 'PLIAGE', exact: true }).click();
        await kiosk.getByRole('button', { name: 'Recette interne', exact: true }).click();
        await kiosk.getByRole('textbox', { name: 'PIN personnel', exact: true }).fill('1234');
        await kiosk.getByRole('button', { name: 'Accéder à mes tâches', exact: true }).click();
        await expect(kiosk).toHaveURL(/\/workshop\/tasks\?atelier=PLIAGE$/);
        await expect(kiosk.getByRole('heading', { name: 'Mes tâches de Pliage' })).toBeVisible();
        await expect(sheet.getByRole('heading', { name: foldingTask.title, exact: true })).toBeVisible();
        await expect(kiosk.getByRole('button', { name: new RegExp(title) })).toHaveCount(0);
        expect(mutations.map(([ep]) => ep)).toEqual([path, path + '/41/assignment', path + '/41/start', path + '/41/complete']);
        expect(mutations.every(([, data]) => !('order_id' in data) && !('quantity' in data))).toBe(true);
    } finally {
        await Promise.all([manager.close(), worker.close()]);
    }
});


test('Responsable Pliage : écran dédié, création et affectation sans accès aux autres modules', async ({ page }, testInfo) => {
    const title = 'Coupe de pièces fictives';
    let task;
    const requests = [];
    await page.addInitScript(() => {
        if (localStorage.getItem('signedOut')) return;
        localStorage.setItem('token', 'synthetic-pliage');
        localStorage.setItem('username', 'MOMO');
        localStorage.setItem('role', 'WORKSHOP_PLIAGE_LEAD');
        localStorage.setItem('roles', '["WORKSHOP_PLIAGE_LEAD"]');
        localStorage.setItem('stations', '["AUTRES_PLIAGE"]');
        localStorage.setItem('permissions', '[]');
    });
    await page.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const endpoint = url.pathname.replace('/api', '');
        requests.push(endpoint);
        if (endpoint === path + '/catalog') return route.fulfill({ json: {
            categories: [{ code: 'folding', label: 'Pliage', types: [{ code: 'cutting', label: 'Coupe' }, { code: 'folding', label: 'Pliage' }] }],
            operators: [
                { id: 21, label: 'Alice Fictive', username: 'alice', pliage_cutting: true },
                { id: 22, label: 'Bob Fictif', username: 'bob', pliage: true },
            ],
        } });
        if (endpoint === path && request.method() === 'GET') {
            expect(url.searchParams.get('mine')).toBe('false');
            return route.fulfill({ json: task ? [task] : [] });
        }
        const data = request.postDataJSON();
        if (endpoint === path) {
            expect(data).toMatchObject({ title, category: 'folding', activity_type: 'cutting' });
            task = { ...data, id: 401, status: 'PENDING', category_label: 'Pliage', type_label: 'Coupe de pièces', station_code: 'PLIAGE_COUPE', station_label: 'Coupe',
                elapsed_seconds: 0, revision: 1 };
            return route.fulfill({ json: task, status: 201 });
        }
        expect(endpoint).toBe(path + '/401/assignment');
        expect(data).toMatchObject({ operator_id: 21, revision: 1 });
        task = { ...task, assignee_id: 21, assignee: 'Alice Fictive', revision: 2 };
        return route.fulfill({ json: task });
    });
    await page.goto('/manager?view=workshop-dispatch');
    await expect(page).toHaveURL(/\/atelier\/pliage$/);
    await expect(page.getByRole('heading', { name: 'Atelier Pliage' })).toBeVisible();
    await expect(page.getByText('Responsable Pliage · MOMO')).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Catégorie', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Se déconnecter' })).toBeVisible();
    const form = page.getByRole('form', { name: 'Nouvelle activité interne' });
    const post = form.getByRole('combobox', { name: 'Poste' });
    await expect(post.locator('option')).toHaveText(['Choisir un poste', 'Coupe', 'Pliage']);
    await post.selectOption('cutting');
    await form.getByRole('textbox', { name: 'Intitulé' }).fill(title);
    await form.getByRole('button', { name: 'Créer la tâche' }).click();
    const assignment = page.getByRole('form', { name: 'Affectation de ' + title });
    const operator = assignment.getByRole('combobox', { name: 'Opérateur' });
    await expect(operator.locator('option')).toHaveText(['Choisir un opérateur', 'Alice Fictive · alice']);
    await operator.selectOption('21');
    await assignment.getByRole('button', { name: 'Affecter', exact: true }).click();
    const card = page.getByRole('article', { name: title });
    await expect(card).toContainText('Prête à démarrer');
    await expect(card).toContainText('Alice Fictive');
    await page.screenshot({ path: testInfo.outputPath('responsable-pliage.png'), fullPage: true });
    await page.goto('/stock');
    await expect(page).toHaveURL(/\/atelier\/pliage$/);
    expect(requests.every(endpoint => endpoint.startsWith(path))).toBe(true);
    await page.evaluate(() => localStorage.setItem('signedOut', 'true'));
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await expect(page).toHaveURL(/\/login$/);
});
