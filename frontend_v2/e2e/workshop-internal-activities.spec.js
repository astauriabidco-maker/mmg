import { expect, test } from '@playwright/test';

const path = '/v2/workshop/internal-activities';
const permissions = ['PROD_VIEW', 'planning:start', 'planning:pause', 'planning:report_issue', 'planning:stop'];
const title = 'Déchargement des palettes fictives';

test('AUTRES : catégorie, création, affectation, connexion PIN, chrono et clôture', async ({ browser, baseURL }) => {
    const manager = await browser.newContext({ baseURL });
    const worker = await browser.newContext({ baseURL });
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
            const ep = u.pathname.replace(/^\/api(?=\/)/, '');
            const json = (body, status = 200) => route.fulfill({ json: body, status });
            if (ep === '/workshop-kiosk/operators') {
                expect(u.searchParams.get('workshop')).toBe('AUTRES');
                return json([{ id: 21, display_name: 'Recette interne' }]);
            }
            if (ep === '/workshop-kiosk/token') {
                expect(req.postDataJSON()).toEqual({ operator_id: 21, pin: '1234' });
                return json({ access_token: 'synthetic-worker', username: 'test-interne',
                    display_name: 'Recette interne', role: 'OPERATOR', roles: ['OPERATOR'], permissions, stations: [] });
            }
            if (ep === path + '/catalog') return json({
                categories: [{ code: 'handling', label: 'Manutention et quai', types: [{ code: 'unloading', label: 'Déchargement' }] }],
                operators: [{ id: 21, label: 'Recette interne', username: 'test-interne' }],
            });
            if (ep === path && req.method() === 'GET') {
                expect(u.searchParams.get('mine')).toBe(String(mine));
                if (!task || (mine && !task.assignee_id)) return json([]);
                const elapsed = task.status === 'IN_PROGRESS' ? Math.floor((Date.now() - startedAt) / 1000) : task.elapsed_seconds;
                return json([{ ...task, elapsed_seconds: elapsed }]);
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
            if (ep === '/v2/workshop/resources') return json({ stations: [], operators: [], teams: [] });
            return json([]);
        };
        await manager.route('**/*', route => fixtures(route, false));
        await worker.route('**/*', route => fixtures(route, true));
        const office = await manager.newPage();
        await office.setViewportSize({ width: 1440, height: 900 });
        await office.goto('/manager?view=workshop-dispatch');
        await office.getByRole('button', { name: 'Atelier AUTRES', exact: true }).click();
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
        await sheet.getByRole('button', { name: 'Démarrer', exact: true }).click();
        await expect(sheet.getByLabel('Chronomètre de l’activité')).not.toHaveText('00:00:00');
        await sheet.getByRole('button', { name: 'Terminer l’activité', exact: true }).click();
        await expect(sheet.getByRole('status')).toContainText('Le temps a été enregistré.');
        await expect(office.getByRole('region', { name: 'Activités terminées' }).getByRole('article', { name: title }))
            .toContainText('Terminée');
        expect(mutations.map(([ep]) => ep)).toEqual([path, path + '/41/assignment', path + '/41/start', path + '/41/complete']);
        expect(mutations.every(([, data]) => !('order_id' in data) && !('quantity' in data))).toBe(true);
    } finally {
        await Promise.all([manager.close(), worker.close()]);
    }
});
