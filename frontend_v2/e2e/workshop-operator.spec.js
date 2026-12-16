import { expect, test } from '@playwright/test';
async function toggleOptions(page){if(await page.locator('.operator-options-dialog').getAttribute('open')===null)await page.getByRole('button',{name:'Options',exact:true}).click();else await page.getByRole('button',{name:'Fermer les options',exact:true}).click();}

// Entirely synthetic workshop data. No client PDF or live backend is used.
const permissions = ['PROD_VIEW', 'planning:start', 'planning:pause', 'planning:stop', 'planning:report_issue'];
const makeTask = overrides => ({
    id: 101, order_id: 10, order_reference: 'ATELIER-TEST', position_id: 20,
    position_reference: 'POS-TEST-A', description: 'Ouvrage synthétique de recette',
    station: 'PVC_DEBIT', station_name: 'Débit PVC', team: 'Équipe test',
    assigned_to: 'operator-a', active_operator: null, status: 'PENDING', quantity: 5, completed_quantity: 0,
    available_quantity: 5, active_seconds: 0, priority: 2, width: 900, height: 1100,
    material: 'PVC', color: 'Blanc test', visual_url: null, notes: 'Données fictives', bureau_spec: { opening: 'Ouverture fictive à droite' },
    order_notes: 'Précision bureau synthétique : contrôler la finition.', order_priority: 50,
    due_date: '2026-12-10', revision: 1, updated_by: 'bureau-test', updated_at: '2026-11-24T09:00:00Z',
    ...overrides,
});
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function session(page, username = 'operator-a', granted = permissions) {
    await page.addInitScript(({ username, granted }) => {
        localStorage.setItem('token', `synthetic-${username}`);
        localStorage.setItem('username', username);
        localStorage.setItem('role', 'OPERATOR');
        localStorage.setItem('roles', JSON.stringify(['OPERATOR']));
        localStorage.setItem('stations', JSON.stringify([{ code: 'PVC_DEBIT', display_name: 'Débit PVC' }]));
        localStorage.setItem('permissions', JSON.stringify(granted));
    }, { username, granted });
}

async function mockWorkshop(page, tasks, options = {}) {
    const state = { tasks: structuredClone(tasks), commands: [], reads: 0, failOnce: options.failOnce, validation: options.validation, sockets: [], responses: new Map(), loseAfterCommit: options.loseAfterCommit };
    // Simulate the existing refresh protocol without connecting to a real websocket.
    await page.routeWebSocket(/\/ws\//, socket => { state.sockets.push(socket); if (options.closeSockets) socket.close(); });
    await page.route('**/api/**', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname === '/api/v2/workshop/tasks' && request.method() === 'GET') {
            expect(url.searchParams.get('mine')).toBe('true');
            state.reads += 1;
            return json(route, state.tasks);
        }
        if (url.pathname === '/api/v2/workshop/positions/20/technical-documents') {
            return json(route, options.documents || []);
        }
        if (url.pathname === '/api/v2/workshop/positions/20/technical-documents/751' && options.documents) {
            state.pdfAuthorization = request.headers().authorization;
            return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4' });
        }
        const action = url.pathname.match(/^\/api\/v2\/workshop\/tasks\/(\d+)\/(start|pause|complete|issue|machine-start|machine-stop|join|leave)$/);
        if (action && request.method() === 'POST') {
            const body = request.postDataJSON();
            state.commands.push({ id: Number(action[1]), action: action[2], body });
            expect(body.request_id).toMatch(/^[0-9a-f-]{36}$/i);
            if (options.holdMutation) await options.holdMutation;
            if (state.validation) return json(route, { detail: [{ loc: ['body', 'quantity'], msg: 'Quantité supérieure au disponible', type: 'value_error' }] }, 422);
            if (state.failOnce) { state.failOnce = false; return json(route, { detail: 'Connexion interrompue, réessayez.' }, 503); }
            if (state.responses.has(body.request_id)) return json(route, state.responses.get(body.request_id));
            const task = state.tasks.find(item => item.id === Number(action[1]));
            if (action[2] === 'join') {
                task.active_operators.push({ username: 'operator-a', responsible: false });
                task.operator_times = [...(task.operator_times || []), { username: 'operator-a', active_seconds: 0, running: true }];
            }
            if (action[2] === 'leave') {
                task.active_operators = task.active_operators.filter(person => person.username !== 'operator-a');
                task.operator_times = task.operator_times.map(person => person.username === 'operator-a' ? { ...person, active_seconds: 10, running: false } : person);
            }
            if (action[2] === 'start') { task.status = 'IN_PROGRESS'; task.active_operator = 'operator-a'; }
            if (action[2] === 'machine-start') {
                task.active_operator = null; task.active_seconds = 125;
                task.machine_running = true; task.machine_seconds = 0;
                task.machine_operator = 'operator-a'; task.machine_name = body.machine_name.trim().toUpperCase();
            }
            if (action[2] === 'machine-stop') {
                task.machine_running = false; task.machine_seconds = 30; task.status = 'PAUSED';
            }
            if (action[2] === 'pause') { task.active_operator = null; task.status = 'PAUSED'; task.active_seconds = 125; }
            if (action[2] === 'issue') { task.active_operator = null; task.status = 'ISSUE'; task.issue_notes = body.reason; }
            if (action[2] === 'complete') {
                task.active_operator = null;
                task.completed_quantity += body.quantity;
                task.available_quantity -= body.quantity;
                task.scrap_quantity = (task.scrap_quantity || 0) + (body.scrap_quantity || 0);
                if (body.scrap_quantity) {
                    task.last_scrap = { quantity: body.scrap_quantity, reason: body.scrap_reason, by: 'operator-a', at: new Date().toISOString() };
                    task.issue_notes = `${body.scrap_quantity} rebut(s) : ${body.scrap_reason}`;
                }
                task.status = body.scrap_quantity ? 'ISSUE' : task.completed_quantity === task.quantity ? 'DONE' : 'PAUSED';
                task.production_report = { quantity: body.quantity, scrap_quantity: body.scrap_quantity || 0 };
                task.remaining_quantity = Math.max(0, task.quantity - task.completed_quantity);
                if (task.next_operation) task.next_operation.available_quantity += body.quantity;
                task.active_seconds = 125;
            }
            if (['pause', 'issue', 'complete', 'machine-start'].includes(action[2]) && task.active_operators) {
                task.active_operators = [];
                task.operator_times = task.operator_times.map(person => ({ ...person, running: false }));
            }
            state.responses.set(body.request_id, structuredClone(task));
            if (state.loseAfterCommit) { state.loseAfterCommit = false; return json(route, { detail: 'Réponse perdue après enregistrement fictif' }, 503); }
            return json(route, task);
        }
        // No legacy stop/stock consumption request is expected from this screen.
        if (request.method() !== 'GET') throw new Error(`Unexpected mutation: ${request.method()} ${url.pathname}`);
        return json(route, []);
    });
    return state;
}

const selected = page => page.locator('[aria-label="Opération sélectionnée"]');
const openTasks=async page=>{if(!await page.locator('.operator-task-dialog').evaluate(el=>el.open))await page.getByRole('button',{name:/^Mes fiches/}).click();};
const choose = async (page, reference) => {
    if(!await page.locator('.operator-task-dialog').evaluate(el=>el.open))await page.getByRole('button',{name:/^Mes fiches/}).click();
    await page.getByRole('button', { name: /Toutes les tâches/ }).click();
    await page.getByRole('region', { name: 'Mes opérations' }).getByRole('button', { name: new RegExp(reference) }).click();
    
};

test('cycle autonome : temps séparés, autre commande possible et contrôle humain avant quantité', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-11-27T10:00:00Z') });
    await session(page);
    const state = await mockWorkshop(page, [
        makeTask({ autonomous_allowed: true, status: 'IN_PROGRESS', active_operator: 'operator-a', active_seconds: 120 }),
        makeTask({ id: 102, order_reference: 'AUTRE-COMMANDE', position_reference: 'POS-TEST-B' }),
    ]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Lancer un cycle autonome' }).click();
    await selected(page).getByLabel('Identifiant de la machine').fill('SOUDEUSE-TEST');
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(selected(page).getByText(/Cycle autonome en cours sur SOUDEUSE-TEST/)).toBeVisible();
    await expect(selected(page).getByRole('button', { name: 'Déclarer une quantité terminée' })).toHaveCount(0);
    await page.clock.runFor(3000);
    await expect(selected(page).getByLabel('Temps actif')).toHaveText('00:02:05');
    await expect(selected(page).getByLabel('Temps machine autonome', { exact: true })).toHaveText('00:00:03');
    await choose(page, 'POS-TEST-B');
    await expect(selected(page).getByRole('button', { name: 'Démarrer', exact: true })).toBeEnabled();
    await selected(page).getByRole('button', { name: 'Démarrer', exact: true }).click();
    await expect.poll(() => state.commands.length).toBe(2);
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Terminer le cycle machine' }).click();
    await expect(selected(page).getByRole('button', { name: 'Reprendre', exact: true, includeHidden: true })).toBeDisabled();
    await expect(selected(page).locator('.operator-good strong')).toHaveText('0');
    await page.reload();
    await choose(page, 'POS-TEST-A');
    await expect(selected(page).getByLabel('Temps actif')).toHaveText('00:02:05');
    await expect(selected(page).getByLabel('Temps machine autonome', { exact: true })).toHaveText('00:00:30');
    expect(state.commands.map(command => command.action)).toEqual(['machine-start', 'start', 'machine-stop']);
});

test('aucune commande de cycle autonome sans habilitation de l’opération', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a' })]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await expect(selected(page).getByRole('button', { name: 'Lancer un cycle autonome' })).toHaveCount(0);
    expect(state.commands).toEqual([]);
});

test('participant : rejoindre et quitter sans pouvoir doubler les pièces ou son temps', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [
        makeTask({ assigned_to: 'operator-b', active_operator: 'operator-b', status: 'IN_PROGRESS',
            participant_usernames: ['operator-a'], active_operators: [{ username: 'operator-b', responsible: true }],
            operator_times: [{ username: 'operator-b', active_seconds: 60, running: true }] }),
        makeTask({ id: 102, position_reference: 'POS-TEST-B' }),
    ]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Rejoindre la tâche', exact: true }).click();
    await expect(selected(page).getByRole('button', { name: 'Quitter la tâche', exact: true })).toBeEnabled();
    await expect(selected(page).getByRole('button', { name: 'Déclarer une quantité terminée' })).toHaveCount(0);
    await expect(selected(page).getByRole('button', { name: 'Pause avec motif', includeHidden: true })).toBeDisabled();
    await choose(page, 'POS-TEST-B');
    await expect(selected(page).getByRole('button', { name: 'Démarrer', exact: true, includeHidden: true })).toBeDisabled();
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Quitter la tâche', exact: true }).click();
    await selected(page).getByLabel('Motif de départ').fill('Aide terminée');
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(selected(page).getByRole('button', { name: 'Rejoindre la tâche', exact: true })).toBeEnabled();
    await choose(page, 'POS-TEST-B');
    await expect(selected(page).getByRole('button', { name: 'Démarrer', exact: true })).toBeEnabled();
    expect(state.commands.map(command => command.action)).toEqual(['join', 'leave']);
    expect(state.tasks[0].completed_quantity).toBe(0);
});

test('responsable : une seule déclaration ferme les chronomètres de toute l’équipe', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a',
        autonomous_allowed: true, participant_usernames: ['operator-b'],
        active_operators: [{ username: 'operator-a', responsible: true }, { username: 'operator-b', responsible: false }],
        operator_times: [{ username: 'operator-a', active_seconds: 60, running: true }, { username: 'operator-b', active_seconds: 30, running: true }] })]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await expect(selected(page).getByRole('button', { name: 'Lancer un cycle autonome', includeHidden: true })).toBeDisabled();
    await selected(page).getByRole('button', { name: 'Déclarer une quantité terminée' }).click();
    await expect(selected(page).getByText(/arrêtera les chronomètres de tous les participants/)).toBeVisible();
    await selected(page).getByLabel('Quantité terminée maintenant', { exact: false }).fill('5');
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(selected(page).locator('.operator-good strong')).toHaveText('5');
    expect(state.commands).toHaveLength(1);
    expect(state.tasks[0].active_operators).toEqual([]);
});

test('deux opérateurs au même poste gardent leur identité, leur temps et leurs actions', async ({ browser }) => {
    const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
    try {
        const [a, b] = await Promise.all(contexts.map(context => context.newPage()));
        const tasks = [
            makeTask({ id: 102, position_reference: 'POS-TEST-B', assigned_to: null, active_operator: 'operator-b', status: 'IN_PROGRESS', active_seconds: 420 }),
            makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a', active_seconds: 120 }),
        ];
        await session(a);
        await session(b, 'operator-b');
        const stateA = await mockWorkshop(a, tasks);
        const stateB = await mockWorkshop(b, tasks);
        await a.goto('/workshop/tasks');
        await b.goto('/workshop/tasks');
        await expect(selected(a).getByRole('heading', { name: 'Position POS-TEST-A', exact: true })).toBeVisible();
        await choose(a, 'POS-TEST-B');
        await choose(b, 'POS-TEST-B');
        await expect(selected(a).getByRole('button', { name: 'Pause avec motif', includeHidden: true })).toBeDisabled();
        await expect(selected(a).getByLabel('Temps actif')).toHaveText('00:07:00');
        await expect(selected(b).getByRole('button', { name: 'Pause avec motif' })).toBeEnabled();
        await choose(a, 'POS-TEST-A');
        await selected(a).getByRole('button', { name: 'Pause avec motif' }).click();
        await selected(a).getByLabel('Motif de pause').selectOption('Changement d’outil');
        await selected(a).getByRole('button', { name: 'Confirmer', exact: true }).click();
        await expect.poll(() => stateA.commands.length).toBe(1);
        expect(stateA.commands[0]).toMatchObject({ id: 101, action: 'pause', body: { reason: 'Changement d’outil' } });
        expect(stateB.commands).toEqual([]);
        await expect(selected(a).getByLabel('Temps actif')).toHaveText('00:02:05');
    } finally {
        await Promise.all(contexts.map(context => context.close()));
    }
});

test('une quantité partielle respecte l’amont, reste partielle et survit au rechargement', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a', active_seconds: 120, available_quantity: 2 })]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Déclarer une quantité terminée' }).click();
    const input = selected(page).getByLabel('Quantité terminée maintenant', { exact: false });
    await expect(input).toHaveAttribute('max', '2');
    await input.fill('3');
    await expect(selected(page).getByRole('button', { name: 'Confirmer', exact: true, includeHidden: true })).toBeDisabled();
    await input.fill('2');
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(selected(page).locator('.operator-good strong')).toHaveText('2');
    expect(state.commands[0]).toMatchObject({ id: 101, action: 'complete', body: { quantity: 2 } });
    expect(state.tasks[0].status).toBe('PAUSED');
    await expect(selected(page).getByRole('button', { name: 'Reprendre', exact: true, includeHidden: true })).toBeDisabled();
    await page.reload();
    await choose(page, 'POS-TEST-A');
    await expect(selected(page).locator('.operator-good strong')).toHaveText('2');
    await expect(selected(page).getByLabel('Temps actif')).toHaveText('00:02:05');
    expect(state.commands).toHaveLength(1);
});

test('le snapshot inclut déjà le temps ouvert ; reload et refresh ne le doublent pas', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-01-01T10:00:00Z'));
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a', active_seconds: 120 })]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await expect(selected(page).getByLabel('Temps actif')).toHaveText('00:02:00');
    await page.clock.setFixedTime(new Date('2026-01-01T10:00:03Z'));
    await expect(selected(page).getByLabel('Temps actif')).toHaveText('00:02:03');
    state.tasks[0].active_seconds = 125;
    const reads = state.reads;
    state.sockets.at(-1).send('refresh');
    await expect.poll(() => state.reads).toBeGreaterThan(reads);
    await expect(selected(page).getByLabel('Temps actif')).toHaveText('00:02:05');
    await page.reload();
    await choose(page, 'POS-TEST-A');
    await expect(selected(page).getByLabel('Temps actif')).toHaveText('00:02:05');
});

test('réessayer conserve request_id et le contenu exact, sans double clic', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask()], { failOnce: true });
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Démarrer', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Connexion interrompue');
    await expect(selected(page).getByRole('button', { name: 'Démarrer', exact: true, includeHidden: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Réessayer la même action' }).click();
    await expect(page.getByText('Action enregistrée.', { exact: true })).toBeVisible();
    expect(state.commands).toHaveLength(2);
    expect(state.commands[1]).toEqual(state.commands[0]);
    await expect(selected(page).getByRole('button', { name: 'Pause avec motif' })).toBeEnabled();
});

test('une requête en attente désactive les actions et empêche un second envoi', async ({ page }) => {
    await session(page);
    let release;
    const holdMutation = new Promise(resolve => { release = resolve; });
    const state = await mockWorkshop(page, [makeTask()], { holdMutation });
    try {
        await page.goto('/workshop/tasks');
        await choose(page, 'POS-TEST-A');
        const start = selected(page).getByRole('button', { name: 'Démarrer', exact: true });
        await start.click();
        await expect.poll(() => state.commands.length).toBe(1);
        await expect(start).toBeDisabled();
        await start.evaluate(button => { button.click(); button.click(); });
        expect(state.commands).toHaveLength(1);
        await expect(page.locator('.operator-task-choice')).toBeDisabled();
    } finally { release(); }
    await expect(page.getByText('Action enregistrée.', { exact: true })).toBeVisible();
    expect(state.commands).toHaveLength(1);
});

test('le polling reprend quand le websocket reste indisponible', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
    await session(page);
    const state = await mockWorkshop(page, [makeTask()], { closeSockets: true });
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await expect(page.getByText('Synchronisation périodique', { exact: true })).toBeVisible();
    const reads = state.reads;
    state.tasks[0].completed_quantity = 1;
    state.tasks[0].available_quantity = 4;
    await page.clock.runFor(16000);
    await expect.poll(() => state.reads).toBeGreaterThan(reads);
    await expect(selected(page).locator('.operator-good strong')).toHaveText('1');
});

test('motif obligatoire, erreur Pydantic lisible, hors ligne et permissions existantes', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a' })], { validation: true });
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Signaler un blocage' }).click();
    await expect(selected(page).getByRole('button', { name: 'Confirmer', exact: true, includeHidden: true })).toBeDisabled();
    await selected(page).getByLabel('Raison du blocage').selectOption('Défaut qualité');
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('body / quantity : Quantité supérieure au disponible');
    expect(state.commands[0]).toMatchObject({ action: 'issue', body: { reason: 'Défaut qualité' } });
    state.validation = false;
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(selected(page).getByText('Défaut qualité')).toBeVisible();
    await expect(selected(page).getByRole('button', { name: 'En attente du contrôle du chef', exact: true })).toBeDisabled();
    await expect(selected(page).getByText('Opération bloquée · contrôle du chef requis', { exact: true })).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(page.getByText('Hors ligne — actions indisponibles')).toBeVisible();
    await expect(selected(page).getByRole('button', { name: 'Signaler un blocage', includeHidden: true })).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await toggleOptions(page);
    await expect(page.getByRole('button', { name: 'Actualiser', exact: true })).toBeEnabled();
});

for (const status of ['ISSUE', 'BLOCKED']) {
    test(`${status} exige une levée du chef même avec toutes les permissions`, async ({ page }) => {
        await session(page, 'operator-a', ['*']);
        const state = await mockWorkshop(page, [makeTask({ status, issue_notes: 'Contrôle chef nécessaire' })]);
        await page.goto('/workshop/tasks');
        await choose(page, 'POS-TEST-A');
        const resume = selected(page).getByRole('button', { name: 'En attente du contrôle du chef', exact: true });
        await expect(resume).toBeDisabled();
        await expect(selected(page).getByText('Opération bloquée · contrôle du chef requis', { exact: true })).toBeVisible();
        await resume.evaluate(button => button.click());
        expect(state.commands).toHaveLength(0);
        // The chef changes server state elsewhere; no unblock mutation belongs on this screen.
        state.tasks[0].status = 'PENDING';
        state.tasks[0].issue_notes = null;
        state.sockets.at(-1).send('refresh');
        await expect(selected(page).getByRole('button', { name: 'Démarrer', exact: true })).toBeEnabled();
    });
}

for (const mode of ['pause', 'complete']) {
    test(`les précisions bureau se rafraîchissent sans perdre la saisie ${mode}`, async ({ page }) => {
        await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
        await session(page);
        const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a' })], { closeSockets: true });
        await page.goto('/workshop/tasks');
        await choose(page, 'POS-TEST-A');
        const office = selected(page).getByRole('region', { name: 'Consignes du bureau' });
        await expect(office).toContainText('Précision bureau synthétique');
        const position = selected(page).getByRole('region', { name: 'Fiche technique de la position' });
        await expect(office).toContainText('Précision bureau synthétique');
        await expect(position).not.toContainText('Données fictives');
        await position.getByRole('button', { name: 'Voir les caractéristiques', exact: true }).click();
        const sheet = page.getByRole('dialog', { name: 'Position POS-TEST-A', exact: true });
        await expect(sheet).toContainText('Ouverture fictive à droite');
        await expect(sheet).toContainText('Aucun plan approuvé pour l’atelier');
        await sheet.getByRole('button', { name: 'Retour à la tâche', exact: true }).click();
        await expect(office).not.toContainText('Données fictives');
        await selected(page).getByRole('button', { name: mode === 'pause' ? 'Pause avec motif' : 'Déclarer une quantité terminée' }).click();
        const field = selected(page).getByLabel(mode === 'pause' ? 'Motif de pause' : 'Quantité terminée maintenant', { exact: false });
        const draft = mode === 'pause' ? 'Réglage du poste' : '2';
        if (mode === 'pause') await field.selectOption(draft); else await field.fill(draft);
        Object.assign(state.tasks[0], {
            order_notes: 'Urgence bureau synthétique : finition à vérifier avant sortie.',
            order_priority: 100, due_date: '2026-12-11', revision: 2,
            updated_by: 'bureau-test-2', updated_at: '2026-11-24T10:00:00Z',
        });
        await page.clock.runFor(16000);
        await expect(office).toContainText('Urgence bureau synthétique');
        await expect(office).toContainText('11/12/2026');
        await expect(office).toContainText('Révision 2');
        await expect(field).toHaveValue(draft);
        expect(state.commands).toHaveLength(0);
    });
}

test('PROD_VIEW seul permet la consultation sans actions et garde les filtres et la sortie legacy', async ({ page }) => {
    await session(page, 'operator-a', ['PROD_VIEW']);
    await mockWorkshop(page, [makeTask(), makeTask({ id: 102, position_reference: 'POS-TEST-B', station: 'ASSEMBLY', station_name: 'Assemblage', team: 'Équipe B' })]);
    await page.goto('/workshop/tasks');
    await openTasks(page);
    await page.getByRole('combobox', { name: 'Poste', exact: true }).selectOption('ASSEMBLY');
    await expect(page.getByRole('region', { name: 'Mes opérations' }).getByRole('button', {name: /ATELIER-TEST \/ /})).toHaveCount(1);
    await choose(page, 'POS-TEST-B');
    await expect(selected(page).getByRole('button', { name: 'Démarrer', exact: true, includeHidden: true })).toBeDisabled();
    await expect(selected(page).getByRole('button', { name: 'Signaler un blocage', includeHidden: true })).toBeDisabled();
    await toggleOptions(page);await expect(page.getByRole('button', { name: 'Postes atelier',exact:true })).toBeVisible();await toggleOptions(page);
    await expect(page.getByRole('button', { name: 'Déconnexion' })).toBeVisible();
});

for (const [device, viewport] of [
    ['desktop', { width: 1440, height: 1000 }],
    ['mobile', { width: 390, height: 844 }],
]) {
    test(`capture synthétique du succès opérateur — ${device}`, async ({ page }, testInfo) => {
        await page.setViewportSize(viewport);
        await session(page);
        await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a', active_seconds: 120 })]);
        await page.goto('/workshop/tasks');
        await choose(page, 'POS-TEST-A');
        await selected(page).getByRole('button', { name: 'Déclarer une quantité terminée' }).click();
        await selected(page).getByLabel('Quantité terminée maintenant', { exact: false }).fill('2');
        await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
        await expect(selected(page).getByRole('region',{name:'Prochaine action'}).getByRole('status')).toContainText('Déclaration enregistrée · 2 pièces bonnes · 3 pièces à faire');
        await expect(selected(page).locator('.operator-good strong')).toHaveText('2');
        await expect(selected(page).getByRole('button', { name: 'Reprendre', exact: true })).toBeEnabled();
        const screenshot = testInfo.outputPath(`workshop-operator-success-${device}.png`);
        await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });
        await testInfo.attach(`Succès opérateur ${device}`, { path: screenshot, contentType: 'image/png' });
    });
}

test('la déconnexion arrête polling et reconnexion même après un événement online', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') });
    await session(page);
    const state = await mockWorkshop(page, [makeTask()], { closeSockets: true });
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await expect(page.getByText('Synchronisation périodique', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Déconnexion', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Mes tâches opérateur', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
    const reads = state.reads;
    const sockets = state.sockets.length;
    await page.evaluate(() => {
        window.dispatchEvent(new Event('offline'));
        window.dispatchEvent(new Event('online'));
    });
    await page.clock.runFor(65000);
    expect(state.reads).toBe(reads);
    expect(state.sockets).toHaveLength(sockets);
});


test('alerte chronomètre persistante hors filtre sans arrêt ni quantité automatiques', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a', active_seconds: 8000,
        timer_monitors: [{ kind: 'operator', username: 'operator-a', due_at: '2020-01-01T00:00:00Z', threshold_seconds: 7200 }],
    }), makeTask({ id: 102, position_reference: 'POS-TEST-B', station: 'ASSEMBLY', station_name: 'Assemblage' })]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await expect(page.getByRole('alert').filter({ hasText: 'Chronomètre à vérifier' })).toContainText('operator-a');
    await openTasks(page);
    await page.getByRole('combobox', { name: 'Poste', exact: true }).selectOption('ASSEMBLY');
    await expect(page.getByRole('alert').filter({ hasText: 'Chronomètre à vérifier' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('alert').filter({ hasText: 'Chronomètre à vérifier' })).toBeVisible();
    expect(state.commands).toHaveLength(0);
    expect(state.tasks[0].completed_quantity).toBe(0);
});

test('nouvelle consigne bureau signalée sans effacer le brouillon de quantité', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-11-27T10:00:00Z') });
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a' })], { closeSockets: true });
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Déclarer une quantité terminée' }).click();
    await selected(page).getByLabel('Quantité terminée maintenant', { exact: false }).fill('2');
    state.tasks[0].order_priority = 100;
    await page.clock.runFor(16000);
    await expect(selected(page).getByRole('alert')).toContainText('Consignes modifiées');
    await expect(selected(page).getByLabel('Quantité terminée maintenant', { exact: false })).toHaveValue('2');
    await selected(page).getByRole('button', { name: 'Consignes relues' }).click();
    await expect(selected(page).getByRole('alert')).toHaveCount(0);
    expect(state.commands).toHaveLength(0);
});


test('consignes du chantier avant démarrage et alerte si le texte seul change', async ({ page }, info) => {
    await page.setViewportSize({ width: 2560, height: 1440 });
    await page.clock.install({ time: new Date('2026-11-27T10:00:00Z') });
    await session(page);
    const general = 'Protéger les angles avant manutention.';
    const initial = 'Vérifier le sens d’ouverture avant le débit.';
    const revised = 'Présenter la paumelle gauche avant le débit.';
    const final = 'Prévenir le chef avant de déplacer le lot.';
    const state = await mockWorkshop(page, [
        makeTask({ order_notes: general, bureau_spec: { instructions: initial } }),
        makeTask({ id: 102, position_id: 21, position_reference: 'POS-TEST-B',
            order_notes: general, bureau_spec: { instructions: 'Vérifier la cote du second ouvrant.' } }),
        makeTask({ id: 103, order_id: 11, order_reference: 'SANS-CONSIGNE', position_id: 22,
            position_reference: 'POS-TEST-C', order_notes: null }),
    ], { closeSockets: true });
    await page.goto('/workshop/tasks');
    await openTasks(page);
    const list = page.getByRole('region', { name: 'Mes opérations' });
    const preview = list.getByRole('complementary', { name: 'Consigne du Bureau' });
    await expect(preview).toHaveCount(1);
    await expect(preview).toContainText('Position POS-TEST-A');
    await expect(preview).toContainText(initial);
    await expect(preview).toContainText('Position POS-TEST-B');
    await expect(preview).toContainText(general);
    await page.screenshot({ path: info.outputPath('consignes-liste-chantiers-synthetique.png'), fullPage: false });
    await choose(page, 'POS-TEST-A');
    const task = selected(page);
    const action = task.getByRole('region', { name: 'Prochaine action' });
    const notes = action.getByRole('region', { name: 'Consignes du bureau' });
    await expect(notes.locator('.operator-instruction-text p')).toHaveText(['Position · ' + initial, 'Chantier · ' + general]);
    const noteBox = await notes.boundingBox();
    const startBox = await action.getByRole('button', { name: 'Démarrer', exact: true }).boundingBox();
    expect(noteBox.y + noteBox.height).toBeLessThan(startBox.y);
    await expect(task.getByRole('alert').filter({ hasText: 'Consigne mise à jour' })).toHaveCount(0);

    state.tasks[0].bureau_spec.instructions = revised;
    await page.clock.runFor(16000);
    const alert = task.getByRole('alert').filter({ hasText: 'Consigne mise à jour' });
    await expect(alert).toBeVisible();
    await expect(notes).toContainText(revised);
    await page.screenshot({ path: info.outputPath('consigne-mise-a-jour-synthetique.png'), fullPage: false });
    await notes.getByRole('button', { name: 'Consignes relues' }).click();
    await expect(alert).toHaveCount(0);

    state.tasks[0].order_notes = final;
    await page.clock.runFor(16000);
    await expect(alert).toBeVisible();
    await expect(notes).toContainText(final);
    await expect(action.getByRole('button', { name: 'Démarrer', exact: true })).toBeEnabled();
    state.tasks[1].bureau_spec.instructions = 'Contrôler le second ouvrant après correction.';
    await page.clock.runFor(16000);
    await choose(page, 'POS-TEST-B');
    await expect(alert).toBeVisible();
    await expect(notes).toContainText('Contrôler le second ouvrant après correction.');
    expect(state.commands).toHaveLength(0);
});


test('réponse perdue après enregistrement : même requête, pièces comptées une seule fois', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a' })], { loseAfterCommit: true });
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button', { name: 'Déclarer une quantité terminée' }).click();
    await selected(page).getByLabel('Quantité terminée maintenant', { exact: false }).fill('2');
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Réponse perdue');
    await expect(page.getByText('Déclaration enregistrée',{exact:true})).toHaveCount(0);
    await page.getByRole('button', { name: 'Réessayer la même action' }).click();
    await expect(selected(page).getByRole('region',{name:'Prochaine action'}).getByRole('status')).toContainText('Déclaration enregistrée · 2 pièces bonnes');
    expect(state.commands).toHaveLength(2);
    expect(state.commands[1]).toEqual(state.commands[0]);
    expect(state.tasks[0].completed_quantity).toBe(2);
    await page.reload();
    await choose(page, 'POS-TEST-A');
    await expect(selected(page).locator('.operator-good strong')).toHaveText('2');
});


test('clôture qualité : bonnes, rebut motivé et reste séparés sans double déclaration', async ({ page }, testInfo) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a' })]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    const next = selected(page).getByRole('region', { name: 'Prochaine action', exact: true });
    await next.getByRole('button', { name: 'Déclarer une quantité terminée' }).click();
    const form = selected(page).getByRole('group', { name: 'Déclaration de production' });
    await form.getByLabel('Quantité terminée maintenant', { exact: false }).fill('2');
    await form.getByLabel('Rebuts de cette déclaration').fill('1');
    await expect(selected(page).getByRole('button', { name: 'Confirmer', exact: true, includeHidden: true })).toBeDisabled();
    await form.getByLabel('Motif du rebut').fill('Défaut fictif de soudure');
    await expect(form).toContainText('3 pièce(s) bonne(s) restant à produire');
    await page.screenshot({ path: testInfo.outputPath('operator-quality-report.png'), fullPage: true });
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(selected(page).getByText('Opération bloquée · contrôle du chef requis')).toBeVisible();
    expect(state.commands).toHaveLength(1);
    expect(state.commands[0].body).toMatchObject({ quantity: 2, scrap_quantity: 1, scrap_reason: 'Défaut fictif de soudure' });
    await page.reload();
    await choose(page, 'POS-TEST-A');
    await expect(selected(page).getByLabel('Bilan de production')).toContainText('Pièces bonnes');
    expect(state.tasks[0].completed_quantity).toBe(2);
    expect(state.tasks[0].scrap_quantity).toBe(1);
    await expect(selected(page).getByRole('region', { name: 'Prochaine action', exact: true })).toContainText('En attente du contrôle du chef');
});


test('l’opérateur ouvre une fiche approuvée depuis sa position', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask()], { documents: [
        { id: 751, title: 'Fiche de coupe fictive', version: '2', position_id: 20 },
    ] });
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    await selected(page).getByRole('button',{name:'Documents',exact:true}).click();
    const documents = selected(page).getByRole('region', { name: 'Documents techniques' });
    await documents.getByRole('button', { name: /Fiche de coupe fictive.*Version 2/ }).click();
    const pdf = page.getByRole('dialog', { name: 'Fiche de coupe fictive', exact: true });
    await expect(pdf.getByRole('link', { name: 'Ouvrir dans un onglet' })).toHaveAttribute('href', /^blob:/);
    await expect(pdf.getByRole('button', { name: 'Valider pour l’atelier' })).toHaveCount(0);
    expect(state.pdfAuthorization).toBe('Bearer synthetic-operator-a');
    await pdf.getByRole('button', { name: 'Fermer le PDF' }).click();
    await expect(documents).toBeVisible();
});

test('un opérateur polyvalent peut ouvrir le poste suivant sur sa position sans démarrage automatique', async ({ page }) => {
    await session(page);
    const next = makeTask({ id: 102, station: 'PVC_SOUDURE', station_name: 'Soudure PVC', available_quantity: 5 });
    const state = await mockWorkshop(page, [makeTask({
        status: 'DONE', completed_quantity: 5, available_quantity: 0,
        next_operation: { id: next.id, station_name: next.station_name, assigned_to: next.assigned_to, available_quantity: 5, status: 'PENDING' },
    }), next]);
    await page.goto('/workshop/tasks');
    await openTasks(page);
    const list = page.getByRole('region', { name: 'Mes opérations' });
    await expect(list.getByRole('button', {name: /ATELIER-TEST \/ /}).first()).toContainText('Soudure PVC');
    await page.getByLabel('Poste', { exact: true }).selectOption('PVC_DEBIT');
    await choose(page, 'Débit PVC');
    const relay = selected(page).getByRole('region', { name: 'Relais vers le poste suivant' });
    await expect(relay).toContainText('5 pièce(s)');
    await relay.getByRole('button', { name: 'Passer au poste suivant' }).click();
    await expect(page.getByLabel('Poste', { exact: true })).toHaveValue('');
    await expect(selected(page).getByRole('button', { name: 'Démarrer', exact: true })).toBeEnabled();
    expect(state.commands).toHaveLength(0);
    await selected(page).getByRole('button', { name: 'Démarrer', exact: true }).click();
    await expect.poll(() => state.commands.map(command => [command.id, command.action])).toEqual([[102, 'start']]);
});

test('la déclaration partielle affiche le relais vers l’autre opérateur sans ouvrir sa tâche', async ({ page }) => {
    await session(page);
    const state = await mockWorkshop(page, [makeTask({ status: 'IN_PROGRESS', active_operator: 'operator-a',
        next_operation: { id: 102, station_name: 'Soudure PVC', assigned_to: 'operator-b', available_quantity: 0, status: 'PENDING' },
    })]);
    await page.goto('/workshop/tasks');
    await choose(page, 'Débit PVC');
    const relay = selected(page).getByRole('region', { name: 'Relais vers le poste suivant' });
    await expect(relay).toContainText('operator-b · Attente de pièces');
    await selected(page).getByRole('button', { name: 'Déclarer une quantité terminée' }).click();
    await selected(page).getByLabel('Quantité terminée maintenant', { exact: false }).fill('2');
    state.tasks[0].next_operation.available_quantity = 2;
    await selected(page).getByRole('button', { name: 'Confirmer', exact: true }).click();
    await expect(relay).toContainText('operator-b · Prête à démarrer');
    await expect(relay).toContainText('2 pièce(s)');
    await expect(relay.getByRole('button', { name: 'Passer au poste suivant' })).toHaveCount(0);
    expect(state.commands.map(command => [command.id, command.action])).toEqual([[101, 'complete']]);
});


test('accueil simplifié : travail prêt, groupes commande et historique sans mutation', async ({page}) => {
    await session(page);
    const state = await mockWorkshop(page,[makeTask({quantity:2,available_quantity:1}),makeTask({id:102,position_reference:'POS-FINI',status:'DONE',completed_quantity:2,quantity:2}),makeTask({id:103,position_reference:'POS-ATTENTE',available_quantity:0})]);
    await page.goto('/workshop/tasks');
    await expect(selected(page).getByRole('heading',{name:'Position POS-TEST-A',exact:true})).toBeVisible();
    await expect(selected(page).getByRole('button',{name:'Démarrer',exact:true})).toBeVisible();
    await openTasks(page);
    await expect(page.getByRole('heading',{name:'Commande ATELIER-TEST',exact:true})).toBeVisible();
    await expect(page.getByRole('region',{name:'Mes opérations'}).getByRole('button',{name:/POS-FINI/})).toHaveCount(0);
    await page.getByRole('button',{name:/Terminées/}).click();
    await expect(page.getByRole('region',{name:'Mes opérations'}).getByRole('button',{name:/POS-FINI/})).toBeVisible();
    await page.getByRole('button',{name:/En attente/}).click();
    await expect(page.getByRole('region',{name:'Mes opérations'}).getByRole('button',{name:/POS-ATTENTE/})).toBeVisible();
    expect(state.commands).toEqual([]);
});
for(const [kind,label,motif] of [['pause','Motif de pause','Changement d’outil'],['issue','Raison du blocage','Pièce manquante']]) {
    test(`motif sélectionné ${kind} : contrat conservé et aucune quantité`,async({page})=>{
        await session(page);const state=await mockWorkshop(page,[makeTask({status:'IN_PROGRESS',active_operator:'operator-a'})]);
        await page.goto('/workshop/tasks');
        await selected(page).getByRole('button',{name:kind==='pause'?'Pause avec motif':'Signaler un blocage',exact:true}).click();
        const reason=selected(page).getByRole('combobox',{name:label,exact:true});
        await expect(reason).toBeFocused();
        await expect(selected(page).getByRole('button',{name:'Confirmer',exact:true})).toBeDisabled();
        await reason.selectOption(motif);
        await selected(page).getByRole('button',{name:'Confirmer',exact:true}).click();
        await expect.poll(()=>state.commands.length).toBe(1);
        expect(state.commands[0]).toMatchObject({action:kind,body:{reason:motif}});
        expect(state.commands[0].body).not.toHaveProperty('quantity');
        expect(state.tasks[0].assigned_to).toBe('operator-a');expect(state.tasks[0].completed_quantity).toBe(0);
        if(kind==='issue') await expect(selected(page).getByText('Opération bloquée · contrôle du chef requis',{exact:true})).toBeVisible();
    });
}
for(const width of [320,390,768,1024,1280,1440]) {
    test(`vue simplifiée tactile ${width} : action visible sans débordement`,async({page},testInfo)=>{
        await page.setViewportSize({width,height:900});await session(page);
        const state=await mockWorkshop(page,[makeTask({quantity:2,available_quantity:1})]);
        await page.goto('/workshop/tasks');
        const start=selected(page).getByRole('button',{name:'Démarrer',exact:true});await expect(start).toBeVisible();
        const box=await start.boundingBox();expect(box.height).toBeGreaterThanOrEqual(60);expect(box.y+box.height).toBeLessThan(900);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
        expect(state.commands).toEqual([]);
        if([390,1440].includes(width)) await page.screenshot({path:testInfo.outputPath(`operator-simple-${width}.png`),fullPage:true});
    });
}


for(const size of [{width:1920,height:1080},{width:2560,height:1440},{width:768,height:1024},{width:1024,height:768}])for(const mode of ['ready','running','blocked']){
 test(`poste 27 pouces et tablette ${size.width}x${size.height} : ${mode}`,async({page},info)=>{
  await page.setViewportSize(size);await session(page);
  const blocked=mode==='blocked',good=mode==='ready'?0:2;
  const state=await mockWorkshop(page,[makeTask({status:blocked?'ISSUE':mode==='running'?'IN_PROGRESS':'PENDING',active_operator:mode==='running'?'operator-a':null,completed_quantity:good,available_quantity:5-good,scrap_quantity:blocked?1:0,issue_notes:blocked?'Défaut qualité synthétique : contrôle chef requis.':null,quantity:5,visual_url:'/api/v2/workshop/positions/20/visual',due_date:'2099-12-31',bureau_spec:{opening:'Ouvrant droit fictif',instructions:'Contrôler la finition avant fabrication.'},next_operation:{id:102,station_name:'Soudure PVC',assigned_to:'operator-b',available_quantity:good,status:'PENDING'}})]);
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=600;c.height=500;const x=c.getContext('2d');x.fillStyle='#fffefb';x.fillRect(0,0,600,500);x.strokeStyle='#285d50';x.lineWidth=5;x.strokeRect(120,40,360,400);x.strokeRect(140,60,160,360);x.strokeRect(320,60,140,360);x.font='18px sans-serif';x.fillStyle='#285d50';x.fillText('Croquis entièrement fictif',190,480);return c.toDataURL('image/png').split(',')[1]});
  await page.route('**/api/v2/workshop/positions/20/visual',route=>route.fulfill({contentType:'image/png',body:Buffer.from(png,'base64')}));
  await page.route('**/api/v2/workshop/production-goals',route=>json(route,[{id:701,label:'Portes et ensembles fictifs',operator_name:'operator-a',station:'PVC_DEBIT',starts_on:'2026-01-01',ends_on:'2099-12-31',completed_quantity:10+good,target_quantity:20,percent:(10+good)*5,remaining_quantity:10-good,state:'active',archived:false}]));
  await page.goto('/workshop/tasks');const detail=selected(page);await expect(detail.getByRole('img',{name:'Plan de la position POS-TEST-A',exact:true})).toBeVisible();
  const summary=detail.getByRole('region',{name:'Bilan de production'});await expect(summary.locator('.operator-good strong')).toHaveText(String(good));await expect(summary.locator('.operator-remaining strong')).toHaveText(String(5-good));await expect(summary.locator('.operator-scrap strong')).toHaveText(blocked?'1':'0');
  await expect(detail.getByRole('progressbar',{name:'Avancement de l’opération'})).toHaveAttribute('value',String(good));
  const button=detail.getByRole('button',{name:blocked?'En attente du contrôle du chef':mode==='running'?'Déclarer une quantité terminée':'Démarrer',exact:true});await expect(button).toBeVisible();if(blocked)await expect(button).toBeDisabled();else await expect(button).toBeEnabled();
  const b=await button.boundingBox();expect(b.height).toBeGreaterThanOrEqual(64);expect(b.y+b.height).toBeLessThan(size.height);
  const drawing=await detail.getByRole('region',{name:'Fiche technique de la position'}).boundingBox(),action=await detail.getByRole('region',{name:'Prochaine action'}).boundingBox();if(size.width>900)expect(drawing.x+drawing.width).toBeLessThan(action.x);else expect(action.y).toBeLessThan(drawing.y);
  await expect(page.locator('.operator-goals-slot').getByRole('progressbar')).toHaveAttribute('value',String(10+good));
  await expect(page.locator('.operator-time-followup')).toBeVisible();await expect(detail.getByLabel('Temps actif',{exact:true})).toBeVisible();await expect(detail.getByRole('region',{name:'Relais vers le poste suivant'})).toContainText('operator-b');
  await page.getByRole('button',{name:/^Mes fiches/}).click();await expect(page.getByRole('dialog',{name:'Mes fiches'})).toBeVisible();await expect(page.getByRole('button',{name:/Toutes les tâches/})).toBeVisible();await page.getByRole('button',{name:'Fermer les fiches',exact:true}).click();
  if(size.width>900){const metrics=await page.evaluate(()=>({document:document.documentElement.scrollHeight-innerHeight,main:document.querySelector('main').scrollHeight-document.querySelector('main').clientHeight,panels:[...document.querySelectorAll('.operator-technical-panel,.operator-production-pane')].map(e=>({bottom:e.getBoundingClientRect().bottom,overflow:e.scrollHeight-e.clientHeight})),buttons:[...document.querySelectorAll('main button')].map(e=>e.getBoundingClientRect()).filter(r=>r.height&&r.width).map(r=>r.bottom)}));expect(metrics.document).toBeLessThanOrEqual(1);expect(metrics.main).toBeLessThanOrEqual(1);for(const panel of metrics.panels){expect(panel.overflow).toBeLessThanOrEqual(1);expect(panel.bottom).toBeLessThanOrEqual(size.height-10);}expect(Math.max(...metrics.buttons)).toBeLessThanOrEqual(size.height);}
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(state.commands).toEqual([]);
  if (size.width === 1024 && mode === 'blocked') {
      state.tasks[0].bureau_spec.instructions = 'Contrôler la finition avant la reprise.';
      state.sockets.at(-1).send('refresh');
      await expect(detail.getByRole('alert').filter({ hasText: 'Consigne mise à jour' })).toBeVisible();
      const bounds = await button.boundingBox();
      expect(bounds.y + bounds.height).toBeLessThan(size.height);
      const overflow = await page.locator('.operator-production-pane').evaluate(element => element.scrollHeight - element.clientHeight);
      expect(overflow).toBeLessThanOrEqual(1);
  }
  await page.screenshot({path:info.outputPath(`operator-integrated-${size.width}-${mode}-synthetic.png`),fullPage:true});
 });
}

async function lotFlow(page, options={}) {
 await session(page,'operator-a',options.permissions||permissions);
 const state=await mockWorkshop(page,[0,1,2,3].map(n=>makeTask({id:101+n,position_id:20+n,position_reference:'LOT-P'+(n+1),quantity:2,available_quantity:2,completed_quantity:0})));
 const calls=[],cache=new Map();let lost=false;
 await page.route('**/api/v2/workshop/task-lots/**',async route=>{
  const request=route.request(),body=request.postDataJSON(),tail=new URL(request.url()).pathname.split('/task-lots/')[1];
  calls.push({path:tail,body});expect(body.request_id).toMatch(/^[a-f0-9-]{36}$/i);
  const json=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)});
  if(cache.has(body.request_id))return json(cache.get(body.request_id));
  if(tail==='start'){
   const lot={lot_id:body.request_id,anchor_task_id:body.task_ids[0],task_ids:body.task_ids,order_id:10,station:'PVC_DEBIT',operator:'operator-a',elapsed_seconds:35,started_at:new Date().toISOString()};
   state.tasks.forEach(t=>{if(body.task_ids.includes(t.id)){t.status='IN_PROGRESS';t.active_lot=lot;t.active_operator=t.id===lot.anchor_task_id?'operator-a':null;}});
   cache.set(body.request_id,lot);return json(lot);
  }
  const action=tail.split('/')[1];const lot=state.tasks.find(t=>t.active_lot)?.active_lot;
  const members=state.tasks.filter(t=>lot.task_ids.includes(t.id));
  for(const task of members){
   if(action==='report'){const row=body.rows.find(r=>r.task_id===task.id);task.completed_quantity+=row.quantity;task.available_quantity-=row.quantity;task.status=row.scrap_quantity?'ISSUE':task.completed_quantity===task.quantity?'DONE':'PAUSED';}
   if(action==='pause')task.status='PAUSED';
   if(action==='issue'){task.status=task.id===body.task_id?'ISSUE':'PAUSED';if(task.id===body.task_id)task.issue_notes=body.reason;}
   task.active_lot=null;task.active_operator=null;
  }
  const result={lot_id:lot.lot_id,action};cache.set(body.request_id,result);
  if(options.lost&&action==='report'&&!lost){lost=true;return json({detail:'Réponse perdue après enregistrement synthétique'},503);}
  return json(result);
 });
 await page.goto('/workshop/tasks');
 await page.getByRole('button',{name:/^Mes fiches/}).click();await page.getByRole('button',{name:'Lots du chantier',exact:true}).click();const panel=page.getByRole('region',{name:'Lot de chantier au poste',exact:true});await expect(panel).toBeVisible();
 return {state,calls,panel};
}

test('lot : un démarrage pour quatre positions et déclaration partielle distincte',async({page},info)=>{
 const {state,calls,panel}=await lotFlow(page);
 await expect(panel.getByRole('checkbox')).toHaveCount(4);expect(calls).toEqual([]);
 await panel.getByRole('button',{name:'Démarrer le lot (4 positions)',exact:true}).click();
 await expect(panel.getByRole('status').filter({hasText:'Lot en cours'})).toContainText('Lot en cours');expect(calls).toHaveLength(1);
 expect(calls[0].body.task_ids).toEqual([101,102,103,104]);expect(state.commands).toEqual([]);
 await panel.getByRole('button',{name:'Consulter LOT-P3',exact:true}).click();
 await expect(page.getByRole('region',{name:'Opération sélectionnée'}).getByRole('heading',{name:'Position LOT-P3',exact:true})).toBeVisible();
 expect(calls).toHaveLength(1);await openTasks(page);await page.getByRole('button',{name:'Lots du chantier',exact:true}).click();
 await panel.getByRole('button',{name:'Déclarer les quantités par position',exact:true}).click();
 await panel.getByLabel('Pièces bonnes LOT-P1',{exact:true}).fill('1');await panel.getByLabel('Pièces bonnes LOT-P2',{exact:true}).fill('2');
 await panel.getByLabel('Rebuts LOT-P1',{exact:true}).fill('1');await panel.getByLabel('Motif du rebut LOT-P1',{exact:true}).fill('Recette : défaut fictif');
 await panel.getByRole('button',{name:'Confirmer le résultat du lot',exact:true}).click();
 await expect(panel.getByRole('status')).toContainText('Déclaration du lot enregistrée');
 await expect(panel.getByRole('row').filter({has:page.getByRole('rowheader',{name:'LOT-P1',exact:true})})).toContainText('1 pièce bonne · 1 rebut');
 await expect(panel.getByRole('row').filter({has:page.getByRole('rowheader',{name:'LOT-P2',exact:true})})).toContainText('2 pièces bonnes');
 await expect(panel.getByRole('row').filter({has:page.getByRole('rowheader',{name:'LOT-P3',exact:true})})).toContainText('Aucune pièce déclarée');
 expect(state.tasks.map(t=>t.completed_quantity)).toEqual([1,2,0,0]);expect(state.tasks.map(t=>t.assigned_to)).toEqual(Array(4).fill('operator-a'));
 expect(calls).toHaveLength(2);expect(state.commands).toEqual([]);
 await page.screenshot({path:info.outputPath('station-lot-partial-synthetic.png'),fullPage:true});
});

test('lot : réponse de déclaration perdue, rechargement et même requête sans doublon',async({page})=>{
 const {state,calls,panel}=await lotFlow(page,{lost:true});
 await panel.getByRole('button',{name:/Démarrer le lot/}).click();await panel.getByRole('button',{name:'Déclarer les quantités par position',exact:true}).click();await panel.getByLabel('Pièces bonnes LOT-P1',{exact:true}).fill('1');
 await panel.getByRole('button',{name:'Confirmer le résultat du lot',exact:true}).click();await expect(panel.getByRole('status').filter({hasText:'Résultat non confirmé'})).toBeVisible();
 expect(state.tasks[0].completed_quantity).toBe(1);const original=calls[1];
 await page.reload();await openTasks(page);await page.getByRole('button',{name:'Lots du chantier',exact:true}).click();const restored=page.getByRole('region',{name:'Lot de chantier au poste',exact:true});
 await restored.getByRole('button',{name:'Vérifier et réessayer la même action du lot',exact:true}).click();await expect(restored.getByRole('status')).toContainText('Déclaration du lot enregistrée');
 await expect(restored.getByRole('row').filter({has:page.getByRole('rowheader',{name:'LOT-P1',exact:true})})).toContainText('1 pièce bonne');
 expect(calls[2]).toEqual(original);expect(state.tasks[0].completed_quantity).toBe(1);expect(state.commands).toEqual([]);
});

test('lot : blocage ciblé et reprise des trois autres positions sans déclaration',async({page})=>{
 const {state,calls,panel}=await lotFlow(page);await panel.getByRole('button',{name:/Démarrer le lot/}).click();
 await panel.getByRole('button',{name:'Signaler une position bloquée',exact:true}).click();await panel.getByLabel('Position bloquée',{exact:true}).selectOption('102');await panel.getByLabel('Motif du blocage',{exact:true}).selectOption('Pièce manquante');
 await panel.getByRole('button',{name:'Confirmer le résultat du lot',exact:true}).click();
 await expect(panel.getByRole('checkbox',{name:'Inclure la position LOT-P2',exact:true})).toBeDisabled();
 await panel.getByRole('button',{name:'Démarrer le lot (3 positions)',exact:true}).click();await expect(panel.getByRole('status').filter({hasText:'Lot en cours'})).toContainText('Lot en cours');
 expect(calls[2].body.task_ids).toEqual([101,103,104]);expect(state.tasks.map(t=>t.completed_quantity)).toEqual([0,0,0,0]);expect(state.commands).toEqual([]);
});

test('lot : consultation seule sans droit de démarrer ni déclaration',async({page})=>{
 const {calls,panel}=await lotFlow(page,{permissions:['PROD_VIEW']});await expect(panel.getByRole('button',{name:/Démarrer le lot/})).toBeDisabled();expect(calls).toEqual([]);
});

for(const [width,height] of [[320,900],[390,900],[768,1024],[1080,1920],[1280,900],[1920,1080],[2560,1440]]){
 test('lot tactile sans débordement à '+width+'px',async({page},info)=>{
  await page.setViewportSize({width,height});const {state,calls,panel}=await lotFlow(page);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const start=await panel.getByRole('button',{name:/Démarrer le lot/}).boundingBox();expect(start.height).toBeGreaterThanOrEqual(56);
  expect(calls).toEqual([]);expect(state.commands).toEqual([]);
  if([390,1920].includes(width))await page.screenshot({path:info.outputPath('station-lot-ready-'+width+'-synthetic.png'),fullPage:true});
 });
}


test('lot : brouillon de quantités conservé après rechargement sans déclaration',async({page})=>{
 const {state,calls,panel}=await lotFlow(page);await panel.getByRole('button',{name:/Démarrer le lot/}).click();await panel.getByRole('button',{name:'Déclarer les quantités par position',exact:true}).click();await panel.getByLabel('Pièces bonnes LOT-P2',{exact:true}).fill('1');
 await page.reload();await openTasks(page);await page.getByRole('button',{name:'Lots du chantier',exact:true}).click();const restored=page.getByRole('region',{name:'Lot de chantier au poste',exact:true});await expect(restored.getByLabel('Pièces bonnes LOT-P2',{exact:true})).toHaveValue('1');expect(calls).toHaveLength(1);expect(state.tasks.map(t=>t.completed_quantity)).toEqual([0,0,0,0]);
});

for(const size of [{width:1920,height:1080},{width:2560,height:1440}])test(`lot et poste complet sans contenu coupé ${size.width}`,async({page},info)=>{
 await session(page);await page.addInitScript(({permissions})=>{sessionStorage.setItem('mmg-workshop-kiosk','1');sessionStorage.setItem('mmg-kiosk-auth',JSON.stringify({token:'synthetic-kiosk-only',user:{username:'operator-a',display_name:'Recette fictive',kiosk:true,role:'OPERATOR',roles:['OPERATOR'],stations:['PVC_DEBIT'],permissions}}));},{permissions});await page.setViewportSize(size);
 const state=await mockWorkshop(page,[makeTask({status:'IN_PROGRESS',active_operator:'operator-a',quantity:1,available_quantity:1,autonomous_allowed:true,visual_url:'/api/v2/workshop/positions/20/visual',system_type:'Gamme fictive',timer_monitors:[{kind:'operator',username:'operator-a',due_at:'2020-01-01T00:00:00Z',threshold_seconds:7200}],next_operation:{id:201,station:'PVC_SOUDURE',station_name:'Soudure PVC',status:'PENDING',assigned_to:'operator-a',available_quantity:0}}),...['2','3'].map((n)=>makeTask({id:100+Number(n),position_id:20+Number(n),position_reference:'POS-'+n,status:'DONE',completed_quantity:1,quantity:1,available_quantity:0}))]);
 const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=500;c.height=500;const x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,500,500);x.strokeStyle='#285d50';x.lineWidth=5;x.strokeRect(80,40,340,400);x.fillStyle='#285d50';x.font='16px sans-serif';x.fillText('Plan entièrement fictif',150,480);return c.toDataURL('image/png').split(',')[1]});
 await page.route('**/api/v2/workshop/positions/20/visual',route=>route.fulfill({contentType:'image/png',body:Buffer.from(png,'base64')}));
 await page.goto('/workshop/tasks');await page.getByRole('button',{name:'Revenir à ma position',exact:true}).click();await expect(page.getByRole('region',{name:'Lot de chantier au poste',exact:true})).not.toBeVisible();await expect(page.getByRole('img',{name:'Plan de la position POS-TEST-A',exact:true})).toBeVisible();
 const result=await page.evaluate(()=>{const selectors=['[aria-label="Fiche technique de la position"]','.operator-production-pane'];return {document:document.documentElement.scrollHeight-innerHeight,main:document.querySelector('main').scrollHeight-document.querySelector('main').clientHeight,bottoms:selectors.map(s=>document.querySelector(s).getBoundingClientRect().bottom),buttons:[...document.querySelectorAll('main button')].map(e=>e.getBoundingClientRect()).filter(r=>r.height&&r.width).map(r=>r.bottom)}});
 expect(result.document).toBeLessThanOrEqual(1);expect(result.main).toBeLessThanOrEqual(1);expect(Math.max(...result.bottoms)-Math.min(...result.bottoms)).toBeLessThanOrEqual(1);expect(Math.max(...result.bottoms,...result.buttons)).toBeLessThanOrEqual(size.height-16);expect(state.commands).toEqual([]);await page.screenshot({path:info.outputPath('lot-poste-'+size.width+'-synthetic.png'),fullPage:false});
});


test('raccourci rebut : formulaire existant, zéro bonne pièce, aucune écriture avant confirmation',async({page})=>{
 await session(page);const state=await mockWorkshop(page,[makeTask({status:'IN_PROGRESS',active_operator:'operator-a'})]);await page.goto('/workshop/tasks');await page.getByRole('button',{name:'Déclarer un rebut',exact:true}).click();await expect(page.getByLabel('Quantité terminée maintenant',{exact:true})).toHaveValue('0');await page.getByLabel('Rebuts de cette déclaration',{exact:true}).fill('1');await page.getByLabel('Motif du rebut',{exact:true}).fill('Défaut entièrement fictif');expect(state.commands).toEqual([]);await page.getByRole('button',{name:'Confirmer',exact:true}).click();await expect(page.getByRole('button',{name:'En attente du contrôle du chef',exact:true})).toBeDisabled();await expect(selected(page).getByRole('region',{name:'Prochaine action'}).getByRole('status')).toContainText('Déclaration enregistrée · 1 rebut · 5 pièces à faire · Contrôle du chef requis');expect(state.commands).toHaveLength(1);expect(state.commands[0].body).toMatchObject({quantity:0,scrap_quantity:1,scrap_reason:'Défaut entièrement fictif'});expect(state.tasks[0].completed_quantity).toBe(0);
});
test('recherche référence et préparation accessoire restent accessibles sans mutation',async({page})=>{
 await session(page);const state=await mockWorkshop(page,[makeTask({bureau_spec:{opening:'À droite',accessory_preparation:'Préparation accessoire fictive',instructions:'Consigne fictive'}}),makeTask({id:102,position_reference:'AUTRE-POSITION'})]);await page.goto('/workshop/tasks');await page.getByLabel('Rechercher une référence',{exact:true}).fill('AUTRE-POSITION');await page.getByRole('button',{name:'Rechercher',exact:true}).click();await expect(page.locator('.operator-task-choice:visible')).toHaveCount(1);await page.locator('.operator-drawer-search input').fill('');await expect(page.locator('.operator-task-choice:visible')).toHaveCount(2);await page.getByRole('button',{name:'Fermer les fiches',exact:true}).click();await choose(page,'POS-TEST-A');await page.getByRole('button',{name:'Détails',exact:true}).click();await expect(page.getByRole('dialog',{name:'Consignes et suivi'})).toContainText('Préparation accessoire fictive');expect(state.commands).toEqual([]);
});

const steelSheet = {
    position_reference: 'B1', internal_order_reference: 'AT-10',
    material: 'ACIER', quantity: 2, system_type: 'Gamme de recette acier', bureau_spec: { opening: 'Vue de face' },
};
const aluSheet = {
    position_reference: 'BAT D', internal_order_reference: 'AT-3', material: 'ALU', quantity: 1,
    width: 1010, height: 2100, system_type: 'Cortizo COR 70 INDUSTRIAL',
    bureau_spec: { opening: 'Ouverture extérieure · DIN G · plan annexe en vue extérieure' },
};
for (const { viewport, position, dimensions, material, quantity } of [
    { viewport: { width: 2560, height: 1440 }, position: steelSheet, dimensions: /900 × 1\s100\smm/, material: 'Acier', quantity: '2 pièces' },
    { viewport: { width: 1920, height: 1080 }, position: steelSheet, dimensions: /900 × 1\s100\smm/, material: 'Acier', quantity: '2 pièces' },
    { viewport: { width: 1024, height: 768 }, position: aluSheet, dimensions: /1\s010 × 2\s100\smm/, material: 'Aluminium', quantity: '1 pièce' },
]) {
    test(`le croquis ${position.position_reference} ouvre sa fiche sans défilement en ${viewport.width} × ${viewport.height}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await session(page);
        const source = '/api/v2/workshop/positions/20/visual?v=recette';
        const state = await mockWorkshop(page, [makeTask({
            ...position, status: 'IN_PROGRESS', active_operator: 'operator-a',
            color: 'RAL 7016', position_type: 'FABRICATION', visual_url: source,
        })]);
        const png = await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 750;
            canvas.height = 700;
            const context = canvas.getContext('2d');
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.strokeStyle = '#152833';
            context.lineWidth = 6;
            context.strokeRect(90, 50, 490, 530);
            context.strokeRect(120, 80, 430, 470);
            context.fillStyle = '#152833';
            context.font = '32px sans-serif';
            context.fillText('900 mm', 280, 640);
            context.fillText('1100 mm', 600, 330);
            return canvas.toDataURL('image/png').split(',')[1];
        });
        let visualAuthorization;
        await page.route('**/api/v2/workshop/positions/20/visual?*', route => {
            visualAuthorization = route.request().headers().authorization;
            return route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') });
        });
        await page.goto('/workshop/tasks');
        const trigger = selected(page).getByRole('button', { name: 'Voir le croquis et les caractéristiques' });
        await trigger.locator('img').click();
        const sheet = page.getByRole('dialog', { name: `Position ${position.position_reference}` });
        await expect(sheet).toBeVisible();
        await expect(sheet.getByText(`Fiche technique · ${position.internal_order_reference} · ${position.material}`)).toBeVisible();
        for (const value of [quantity, material, 'RAL 7016', position.system_type, 'Fabrication', position.bureau_spec.opening]) {
            await expect(sheet.getByText(value, { exact: true })).toBeVisible();
        }
        await expect(sheet.locator('.position-sheet-dimensions')).toHaveText(dimensions);
        const plan = sheet.getByRole('img', { name: `Croquis coté de la position ${position.position_reference}` });
        await expect.poll(() => plan.evaluate(image => image.naturalWidth)).toBe(750);
        expect(visualAuthorization).toBe('Bearer synthetic-operator-a');

        for (const view of ['Vue entière', 'Agrandir']) {
            await sheet.getByRole('button', { name: view }).click();
            await expect(sheet.getByRole('button', { name: view })).toHaveAttribute('aria-pressed', 'true');
            const geometry = await sheet.evaluate(dialog => {
                const fits = element => {
                    const { x, y, right, bottom } = element.getBoundingClientRect();
                    return x >= 0 && y >= 0 && right <= innerWidth && bottom <= innerHeight;
                };
                const drawing = dialog.querySelector('.position-sheet-drawing');
                const properties = dialog.querySelector('.position-sheet-properties');
                const buttons = [...dialog.querySelectorAll('button')];
                return {
                    overflow: [dialog.scrollWidth - dialog.clientWidth, dialog.scrollHeight - dialog.clientHeight],
                    bothPanelsVisible: fits(drawing) && fits(properties)
                        && drawing.getBoundingClientRect().right < properties.getBoundingClientRect().left
                        && drawing.getBoundingClientRect().bottom === properties.getBoundingClientRect().bottom,
                    controlsVisible: buttons.every(button => fits(button) && button.getBoundingClientRect().height >= 54),
                    contentVisible: [...dialog.querySelectorAll('dd,dt,.position-sheet-dimensions,.position-sheet-viewer img')].every(fits),
                };
            });
            expect(geometry.overflow, 'La fiche ne déborde pas de la fenêtre').toEqual([0, 0]);
            expect(geometry.bothPanelsVisible).toBe(true);
            expect(geometry.controlsVisible).toBe(true);
            expect(geometry.contentVisible).toBe(true);
        }
        await sheet.getByRole('button', { name: 'Vue entière' }).click();
        if (viewport.width === 2560) await page.screenshot({ path: test.info().outputPath('fiche-B1-synthetique.png') });
        await sheet.getByRole('button', { name: 'Retour à la tâche' }).click();
        await expect(sheet).toBeHidden();
        await expect(trigger).toBeFocused();
        await trigger.press('Enter');
        await expect(sheet).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(sheet).toBeHidden();
        await expect(trigger).toBeFocused();
        expect(state.commands).toEqual([]);
    });
}

test('tablette paysage : croquis et coupes approuvées partagent la fiche technique', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await session(page);
    const path = '/api/v2/workshop/positions/20/visual';
    const requests = [];
    const state = await mockWorkshop(page, [makeTask({
        position_reference: 'ALU-RECETTE', material: 'ALU', quantity: 1, width: 1010, height: 2100,
        system_type: 'Gamme aluminium de recette', color: 'RAL 7016',
        visual_url: path + '?v=main', details_visual_url: path + '?detail=true&v=detail',
        bureau_spec: { opening: 'Ouverture extérieure · DIN G · plan annexe en vue extérieure' },
    })]);
    const png = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        canvas.width = 220;
        canvas.height = 300;
        const drawing = canvas.getContext('2d');
        drawing.strokeRect(10, 10, 200, 280);
        return canvas.toDataURL('image/png').split(',')[1];
    });
    await page.route('**/api/v2/workshop/positions/20/visual?*', route => {
        const url = new URL(route.request().url());
        requests.push({ detail: url.searchParams.get('detail') === 'true',
            authorization: route.request().headers().authorization });
        return route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') });
    });

    await page.goto('/workshop/tasks');
    const task = selected(page);
    await expect(task.getByLabel('Repères de la position')).toHaveText('1 pièce · ALU · 1010 × 2100 mm');
    await expect(task.getByText('Gamme aluminium de recette', { exact: true })).toBeHidden();
    await task.getByRole('button', { name: 'Voir le croquis et les caractéristiques' }).click();
    const sheet = page.getByRole('dialog', { name: 'Position ALU-RECETTE' });
    await expect(sheet.getByRole('img', { name: 'Croquis coté de la position ALU-RECETTE' })).toBeVisible();
    expect(requests.map(request => request.detail)).toEqual([false]);

    await sheet.getByRole('button', { name: 'Coupes et détails', exact: true }).click();
    const image = sheet.getByRole('img', { name: 'Coupes et détails de la position ALU-RECETTE' });
    await expect.poll(() => image.evaluate(element => element.naturalWidth)).toBe(220);
    await sheet.getByRole('button', { name: 'Agrandir', exact: true }).click();
    await expect(sheet.getByText('Gamme aluminium de recette', { exact: true })).toBeVisible();
    expect(await sheet.evaluate(dialog =>
        dialog.scrollWidth === dialog.clientWidth && dialog.scrollHeight === dialog.clientHeight
        && [...dialog.querySelectorAll('button, dd, dt, .position-sheet-viewer img')].every(element => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0
                && rect.right <= innerWidth && rect.bottom <= innerHeight;
        }),
    )).toBe(true);
    expect(requests).toEqual([
        { detail: false, authorization: 'Bearer synthetic-operator-a' },
        { detail: true, authorization: 'Bearer synthetic-operator-a' },
    ]);
    await page.screenshot({path: test.info().outputPath('coupes-aluminium-recette-locale.png')});
    await sheet.getByRole('button', { name: 'Croquis', exact: true }).click();
    await expect(sheet.getByRole('img', { name: 'Croquis coté de la position ALU-RECETTE' })).toBeVisible();
    expect(state.commands).toEqual([]);
});

test('la date et la priorité atelier sont visibles en ouvrant une fiche sans consigne', async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await session(page);
    const state = await mockWorkshop(page, [
        makeTask({ order_notes: null, order_priority: 25, priority: 25, due_date: '2026-12-18' }),
        makeTask({ id: 102, position_id: 21, position_reference: 'POS-TEST-B',
            order_notes: null, order_priority: 0, priority: 0, due_date: null }),
    ]);
    await page.goto('/workshop/tasks');
    await choose(page, 'POS-TEST-A');
    const schedule = selected(page).locator('dl[aria-label="Planning de la commande"]');
    const details = page.getByRole('dialog', { name: 'Consignes et suivi' });
    await expect(schedule).toHaveText(/Fin atelier\s*18\/12\/2026\s*Priorité commande\s*Normale/);
    await expect(details).toBeHidden();
    await expect(schedule).toBeInViewport();
    await choose(page, 'POS-TEST-B');
    await expect(schedule).toHaveText(/Fin atelier\s*Non renseignée\s*Priorité commande\s*Basse/);
    expect(state.commands).toEqual([]);
});
