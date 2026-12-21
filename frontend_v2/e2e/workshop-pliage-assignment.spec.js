import { test, expect } from '@playwright/test';

const scenarios = [390, 1024, 1920].map(width => ({ width, delayed: false }));
scenarios.push({ width: 1024, delayed: true });

for (const { width, delayed } of scenarios) {
    const variant = delayed ? ' · retour tardif avec pause du chef' : '';
    test('PLIAGE · attribution personnelle et retrait avant démarrage · ' + width + variant, async ({ page }, info) => {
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
        const jobs = [item, folding];
        const calls = [];
        const requestIds = new Set();
        Object.assign(paused, { elapsed_seconds: 36, reason: 'Attente de matière' });
        if (delayed) Object.assign(paused, { assignee_id: me.id, assignee: me.label });
        const before = { ...paused };
        let respond, captured;
        const oldResponse = new Promise(resolve => { respond = resolve; });
        const snapshotReady = new Promise(resolve => { captured = resolve; });
        let holdNext = false;
        await page.routeWebSocket(/\/ws\//, () => {});
        await page.route('**/api/**', async route => {
            const req = route.request();
            const url = new URL(req.url());
            if (url.pathname.endsWith('/catalog')) return route.fulfill({ json: {
                operators: [me, {id: 9, label: 'Opérateur', username: 'poste', pliage_cutting: true}],
                categories: [{ code: 'folding', label: 'PLIAGE', types: [
                    {code:'cutting', label:'Coupe'}, {code:'folding', label:'Pliage'}] }],
            } });
            if (req.method() === 'GET') {
                const personal = url.searchParams.get('mine') === 'true';
                const json = [item, folding, paused].filter(row => !personal || row.assignee_id === me.id);
                if (personal && holdNext) {
                    holdNext = false;
                    const snapshot = structuredClone(json);
                    captured();
                    await oldResponse;
                    return route.fulfill({ json: snapshot });
                }
                return route.fulfill({ json });
            }
            const body = req.postDataJSON();
            const remove = url.pathname.endsWith('/unassign');
            calls.push([req.method(), url.pathname.split('/').slice(-2).join('/'), body.revision, body.operator_id]);
            const target = jobs.find(job => url.pathname.endsWith('/' + job.id + (remove ? '/unassign' : '/assignment')));
            expect(target, 'Seules les deux fiches fictives sont modifiables').toBeDefined();
            expect(req.method()).toBe(remove ? 'POST' : 'PATCH');
            expect(body.revision).toBe(target.revision);
            expect(body.request_id).toBeTruthy();
            expect(requestIds.has(body.request_id)).toBe(false);
            requestIds.add(body.request_id);
            expect(target.assignee_id).toBe(remove ? me.id : null);
            expect(body.operator_id).toBe(remove ? undefined : me.id);
            Object.assign(target, { revision: target.revision + 1, assignee_id: remove ? null : me.id,
                assignee: remove ? null : me.label });
            return route.fulfill({ json: target });
        });
        await page.goto('/atelier/pliage');
        const card = job => page.getByRole('article', {name: job.title, exact: true});
        const select = async job => {
            await page.locator('.ws-job').filter({ hasText: job.title }).click();
            await expect(card(job)).toBeVisible();
        };
        const take = 'Me l’attribuer';
        const release = 'Retirer l’affectation';
        const action = (root, name) => root.getByRole('button', {name, exact: true});
        const checkPaused = async () => {
            await select(paused);
            await expect(card(paused)).toContainText('En pause');
            await expect(card(paused)).toContainText('00:00:36');
            await expect(card(paused)).toContainText(before.reason);
            await expect(card(paused).getByRole('button')).toHaveCount(0);
            expect(paused).toEqual(before);
        };
        const mine = page.getByRole('navigation', {name: 'Mes activités internes'});
        const entry = job => mine.getByRole('button', {name: job.title + ' · Prête à démarrer', exact: true});
        await checkPaused();
        for (const job of jobs) {
            await select(job);
            await expect(action(card(job), take)).toBeEnabled();
            await expect(action(card(job), release)).toHaveCount(0);
        }
        await page.screenshot({fullPage: true, path: info.outputPath('libre.png')});
        for (const job of jobs) {
            await select(job);
            await action(card(job), take).click();
            await expect(action(card(job), release)).toBeEnabled();
            await expect(action(card(job), take)).toHaveCount(0);
            await expect(card(job)).toContainText('Opérateur Chef de recette');
            await checkPaused();
        }
        await page.screenshot({fullPage: true, path: info.outputPath('attribuee.png')});
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        if (delayed) {
            // Leave the first list request pending while the chef removes Coupe.
            holdNext = true;
            await action(page, 'Mes tâches').click();
            await snapshotReady;
            await action(page, 'Affecter les tâches').click();
            await select(item);
            await action(card(item), release).click();
            await expect(action(card(item), take)).toBeEnabled();
            await action(page, 'Mes tâches').click();
            respond();
            await expect(entry(folding)).toBeVisible();
            await expect(entry(item)).toHaveCount(0);
            await page.screenshot({fullPage: true, path: info.outputPath('apres-coupe.png')});
            await action(page, 'Affecter les tâches').click();
            await select(folding);
            await action(card(folding), release).click();
            await expect(action(card(folding), take)).toBeEnabled();
            await checkPaused();
            await action(page, 'Mes tâches').click();
            await expect(mine.getByRole('button')).toHaveCount(1);
            await expect(page.getByRole('heading', {name: paused.title})).toBeVisible();
            await expect(page.getByLabel('Chronomètre de l’activité')).toHaveText('00:00:36');
            await expect(action(page, 'Reprendre')).toBeEnabled();
            expect(paused).toEqual(before);
            await page.screenshot({fullPage: true, path: info.outputPath('pause-preservee.png')});
            expect(calls).toHaveLength(4);
            return;
        }
        await action(page, 'Mes tâches').click();
        await expect(mine.getByRole('button')).toHaveCount(2);
        for (const job of jobs) {
            await entry(job).click();
            await expect(page.getByRole('heading', {name: job.title})).toBeVisible();
            await expect(action(page, 'Démarrer')).toBeEnabled();
            await expect(page.getByLabel('Chronomètre de l’activité')).toHaveText('00:00:00');
            await page.screenshot({fullPage: true, path: info.outputPath(job.station_label + '.png')});
        }
        for (const job of jobs) {
            await action(page, 'Affecter les tâches').click();
            await select(job);
            await action(card(job), release).click();
            await expect(card(job)).toContainText('À affecter');
            await expect(action(card(job), take)).toBeEnabled();
            await checkPaused();
            await action(page, 'Mes tâches').click();
            await expect(entry(job)).toHaveCount(0);
            if (job === item) {
                await expect(entry(folding)).toBeVisible();
                await expect(page.getByRole('heading', {name: folding.title})).toBeVisible();
            } else {
                await expect(page.getByText('Aucune activité interne attribuée.')).toBeVisible();
            }
        }
        await action(page, 'Affecter les tâches').click();
        for (const job of jobs) { await select(job); await expect(action(card(job), take)).toBeEnabled(); }
        await checkPaused();
        await page.screenshot({fullPage: true, path: info.outputPath('retrait.png')});
        expect(calls).toEqual([
            ['PATCH', '21/assignment', 1, 8], ['PATCH', '22/assignment', 1, 8],
            ['POST', '21/unassign', 2, undefined], ['POST', '22/unassign', 2, undefined],
        ]);
    });
}
