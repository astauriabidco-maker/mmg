import { expect, test } from '@playwright/test';
async function toggleOptions(page){if(await page.locator('.operator-options-dialog').getAttribute('open')===null)await page.getByRole('button',{name:'Options',exact:true}).click();else await page.getByRole('button',{name:'Fermer les options',exact:true}).click();}
const station = { code: 'PVC_DEBIT', display_name: 'Débit PVC' };
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date());
const json = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });

async function mock(page) {
    const task = { id: 101, order_id: 10, order_reference: 'AT-FICTIF', position_id: 20, position_reference: 'PORTE-1',
        description: 'Porte synthétique', position_type: 'FABRICATION', material: 'PVC', quantity: 4, completed_quantity: 1,
        available_quantity: 3, status: 'PENDING', station: 'PVC_DEBIT', station_name: 'Débit PVC', assigned_to: 'alice',
        priority: 100, order_priority: 100, due_date: today(), active_seconds: 0, width: 900, height: 2100 };
    const orders = [{ id: 10, reference: 'AT-FICTIF', status: 'IN_PROGRESS', priority: 100, due_date: today(), revision: 1,
        positions: [{ id: 20, reference: 'PORTE-1', description: 'Porte synthétique', quantity: 4, material: 'PVC', operations: [task] }] }];
    const state = { goals: [], writes: [] };
    await page.addInitScript(() => {
        const role = localStorage.getItem('recipeRole') || 'ADMIN';
        localStorage.setItem('token', 'synthetic-goals');
        localStorage.setItem('username', role === 'OPERATOR' ? 'alice' : 'bureau');
        localStorage.setItem('role', role); localStorage.setItem('roles', JSON.stringify([role]));
        localStorage.setItem('permissions', JSON.stringify(role === 'ADMIN' ? ['*'] : ['PROD_VIEW', 'planning:start', 'planning:stop', ...(role === 'WORKSHOP_LEAD' ? ['planning:assign'] : [])]));
        localStorage.setItem('stations', JSON.stringify([{ code: 'PVC_DEBIT', display_name: 'Débit PVC' }]));
    });
    await page.routeWebSocket(/\/ws\//, () => {});
    await page.route('**/api/**', route => {
        const path = new URL(route.request().url()).pathname.replace('/api', '');
        if (path === '/v2/workshop/resources') return json(route, { stations: [station], operators: [{ username: 'alice', full_name: 'Alice fictive', stations: ['PVC_DEBIT'] }], teams: [] });
        if (path === '/v2/workshop/orders') return json(route, orders);
        if (path === '/v2/workshop/tasks') return json(route, [task]);
        if (path === '/v2/workshop/production-goals') {
            if (route.request().method() === 'POST') {
                const body = route.request().postDataJSON(); state.writes.push(body);
                state.goals.push({ ...body, id: 1, operator_name: 'Alice fictive', ends_on: body.starts_on, completed_quantity: 1, remaining_quantity: 3, percent: 25, state: 'active', archived: false });
                return json(route, { id: 1 }, 201);
            }
            return json(route, state.goals);
        }
        if (path === '/v2/workshop/production-goals/1/archive') {
            state.goals[0].archived = true; return json(route, { id: 1, archived: true });
        }
        if (route.request().method() !== 'GET') throw new Error(`Unexpected write ${path}`);
        return json(route, []);
    });
    return state;
}

for (const width of [1440, 390]) test(`objectifs bureau, chef et opérateur · ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    const state = await mock(page);
    await page.goto('/manager?view=workshop-dispatch');
    const goals = page.getByRole('region', { name: 'Objectifs de production', exact: true });
    await goals.getByRole('button', { name: 'Définir un objectif', exact: true }).click();
    const form = page.getByRole('form', { name: 'Définir un objectif de production' });
    await form.getByLabel('Type d’ouvrage / objectif').fill('Portes et ensembles coulissants');
    await form.getByRole('combobox', { name: 'Opérateur', exact: true }).selectOption('alice');
    await form.getByRole('combobox', { name: 'Poste', exact: true }).selectOption('PVC_DEBIT');
    await form.getByLabel('Quantité cible').fill('4');
    await form.getByRole('checkbox').check();
    await form.getByRole('button', { name: 'Partager l’objectif avec l’atelier' }).click();
    await expect(goals.getByRole('progressbar')).toHaveAttribute('value', '1');
    expect(state.writes[0].position_ids).toEqual([20]);
    await page.screenshot({ path: `${(process.env.BUILD_PROOFS_DIR || test.info().outputDir)}/goals-bureau-${width}.png`, fullPage: true });
    await page.evaluate(() => localStorage.setItem('recipeRole', 'WORKSHOP_LEAD'));
    await page.reload();
    await expect(goals.getByRole('progressbar')).toHaveAttribute('value', '1');
    await expect(goals.getByRole('button', { name: 'Définir un objectif', exact: true })).toHaveCount(0);
    await page.screenshot({ path: `${(process.env.BUILD_PROOFS_DIR || test.info().outputDir)}/goals-chef-${width}.png`, fullPage: true });
    await page.evaluate(() => localStorage.setItem('recipeRole', 'OPERATOR'));
    await page.goto('/workshop/tasks');
    await expect(goals.getByRole('progressbar')).toHaveAttribute('value', '1');
    await expect(goals.getByRole('paragraph').filter({ hasText: /^25 %$/ })).toBeVisible();
    await expect(goals.getByRole('button', { name: 'Archiver', exact: true })).toHaveCount(0);
    await page.getByRole('button',{name:/^Mes fiches/}).click();
    const task = page.getByRole('button', { name: /AT-FICTIF \/ PORTE-1/ });
    await expect(task).toHaveClass(/border-red-400/);
    await expect(task).toHaveCSS('background-color', 'rgb(163, 45, 53)');
    await expect(task.getByText(/Risque de retard/)).toBeVisible();
    await page.screenshot({ path: `${(process.env.BUILD_PROOFS_DIR || test.info().outputDir)}/goals-progress-${width}.png`, fullPage: true });
    state.goals[0] = { ...state.goals[0], completed_quantity: 4, remaining_quantity: 0, percent: 100, state: 'complete' };
    await page.getByRole('button',{name:'Fermer les fiches',exact:true}).click();
    await toggleOptions(page);
    await page.getByRole('button', { name: 'Actualiser', exact: true }).click();
    await toggleOptions(page);
    await expect(goals.getByRole('progressbar')).toHaveAttribute('value', '4', { timeout: 20000 });
    await expect(goals.getByText('Objectif atteint', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
    await page.getByRole('button',{name:/^Mes fiches/}).click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await task.locator('.mmg-urgency-pulse').first().evaluate(el => getComputedStyle(el).animationName)).toBe('none');
    await page.screenshot({ path: `${(process.env.BUILD_PROOFS_DIR || test.info().outputDir)}/goals-operator-${width}.png`, fullPage: true });
});
