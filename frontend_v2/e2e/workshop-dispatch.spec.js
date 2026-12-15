import { expect, test } from '@playwright/test';

// Entirely synthetic workshop data. No PDF or customer-derived fixtures.
const permissions = ['PROD_VIEW', 'PROD_EDIT', 'SALES_EDIT', 'planning:assign'];
const makeOrders = () => [{
    id: 901, reference: 'AT-SYN-901', client_name: 'Démonstration synthétique', status: 'TO_ASSIGN',
    priority: 0, due_date: '2026-12-01', notes: 'Contrôler la finition', revision: 3,
    positions: [{ id: 911, reference: 'P-SYN-01', description: 'Cadre de démonstration', quantity: 8,
        width: 1200, height: 900, material: 'ALU', color: 'Gris', system_type: 'SYN',
        visual_url: '/v2/workshop/positions/911/visual', source_page: 1, notes: 'Note de fabrication fictive',
        operations: [{ id: 921, station: 'CUT', station_name: 'Débit', status: 'PENDING', assigned_to: null,
            team: null, priority: 0, quantity: 8, completed_quantity: 3, active_seconds: 121, estimated_minutes: 40, issue_notes: null }],
    }, { id: 912, position_type: 'ACCESSORY', reference: 'ACC-SYN-01', description: 'Accessoire synthétique sans dimensions', quantity: 8, operations: [] }],
}, { id: 902, reference: 'AT-SYN-902', client_name: 'Bureau synthétique', status: 'DRAFT', priority: 25,
    due_date: null, notes: 'À vérifier au bureau', revision: 1,
    positions: [{ id: 913, reference: 'P-SYN-02', description: 'Ouvrage synthétique', quantity: 1, width: 500, height: 500, operations: [] }],
}];

async function mockWorkshop(page, options = {}) {
    const state = { orders: makeOrders(), writes: [], reads: 0, previews: [], visualHeaders: null, visualRequests: [], failOrders: false, conflict: false, listModes: [], resourceReads: 0, ...options };
    await page.addInitScript(({ permissions, roles, stations }) => {
        localStorage.setItem('token', 'synthetic-workshop-token');
        localStorage.setItem('username', 'chef-synthetique');
        localStorage.setItem('role', roles[0]);
        localStorage.setItem('roles', JSON.stringify(roles));
        localStorage.setItem('stations', JSON.stringify(stations));
        localStorage.setItem('permissions', JSON.stringify(permissions));
        window.__workshopBlobs = { created: [], revoked: [] };
        const create = URL.createObjectURL.bind(URL);
        const revoke = URL.revokeObjectURL.bind(URL);
        URL.createObjectURL = blob => { const value = create(blob); window.__workshopBlobs.created.push(value); return value; };
        URL.revokeObjectURL = value => { window.__workshopBlobs.revoked.push(value); revoke(value); };
    }, { permissions: options.permissions || permissions, roles: options.roles || ['WORKSHOP_LEAD'], stations: options.stations || [] });
    // Mock both same-origin /api and configured API origins. No backend calls escape.
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        const path = url.pathname.replace(/^\/api(?=\/)/, '');
        const apiRequest = ['fetch', 'xhr'].includes(request.resourceType());
        if (!apiRequest) return route.continue();
        const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (/^\/v2\/workshop\/positions\/\d+\/visual$/.test(path))state.visualRequests.push(path);
        if (path === '/v2/workshop/orders' && request.method() === 'GET') {
            state.reads++;
            const office = url.searchParams.get('bureau') === 'true'; state.listModes.push(office);
            const orders = office && state.officeIdentities ? state.orders.map(order => ({ ...order, ...state.officeIdentities[order.id] })) : office ? state.orders : state.orders.map(({client_name,commercial_reference,...order})=>({...order,...(state.coordinationIdentities?.[order.id]||{})}));
            return json(state.failOrders ? { detail: 'Service temporairement indisponible' } : orders, state.failOrders ? 503 : 200);
        }
        const orderAssignment=path.match(/^\/v2\/workshop\/orders\/(\d+)\/(assignment-preview|assign)$/);
        if(orderAssignment){
            const order=state.orders.find(item=>item.id===Number(orderAssignment[1]));const body=request.postDataJSON();
            if(order.revision!==body.expected_revision)return json({detail:'Le dossier a changé'},409);
            const operator=(state.operatorResources||[{username:'synthetic-cut',stations:['CUT']},{username:'synthetic-helper',stations:['CUT']},{username:'synthetic-fit',stations:['FIT']}]).find(operator=>operator.username===body.assigned_to);
            const rows=order.positions.filter(position=>body.material==='ALL'||position.material===body.material).flatMap(position=>(position.operations||[]).map(task=>{
                const free=['PENDING','PAUSED'].includes(task.status)&&!task.assigned_to&&!task.team&&!task.participant_usernames?.length;
                const decision=!free?'PRESERVED':operator?.stations.includes(task.station)?'FREE':'INCOMPATIBLE';
                return {task_id:task.id,position_reference:position.reference,material:position.material,station:task.station,station_name:task.station_name,assigned_to:task.assigned_to,decision,reason:decision==='FREE'?'Poste libre à attribuer':decision==='PRESERVED'?'Affectation ou état conservé':'Habilitation manquante'};
            }));
            const plan={revision:order.revision,rows,material:body.material,free_task_ids:rows.filter(row=>row.decision==='FREE').map(row=>row.task_id),preserved_task_ids:rows.filter(row=>row.decision==='PRESERVED').map(row=>row.task_id),incompatible_task_ids:rows.filter(row=>row.decision==='INCOMPATIBLE').map(row=>row.task_id)};plan.can_assign=Boolean(plan.free_task_ids.length)&&!plan.incompatible_task_ids.length;
            if(orderAssignment[2]==='assignment-preview'){state.previews.push(body);return json(plan);}
            if(!plan.can_assign)return json({detail:'Aucune affectation enregistrée : habilitation manquante'},422);
            state.writes.push({path,body});for(const position of order.positions)for(const task of position.operations||[])if(plan.free_task_ids.includes(task.id))task.assigned_to=body.assigned_to;order.revision++;
            if(state.assignmentResponseLost)return json({detail:'Réponse perdue après enregistrement synthétique'},503);
            return json({...plan,assigned_task_ids:plan.free_task_ids,revision:order.revision});
        }
        if (path === '/v2/workshop/orders/901/technical-revision') {
            const body = request.postDataJSON(); state.writes.push({path,body});
            if (state.conflict) return json({detail:'Révision obsolète, rechargez le dossier'},409);
            state.orders[0].status = 'DRAFT'; state.orders[0].revision++; state.orders[0].technical_revision={reason:body.reason,by:'bureau-synthetique'};
            for(const change of body.positions) state.orders[0].positions.find(p=>p.id===change.position_id).bureau_spec = {opening:change.opening};
            return json(state.orders[0]);
        }
        if (/^\/v2\/workshop\/positions\/\d+\/technical-documents$/.test(path)) return json(state.publishedDocuments || []);
        const detailMatch = path.match(/^\/v2\/workshop\/orders\/(\d+)$/);
        if (detailMatch && request.method() === 'GET' && url.searchParams.get('bureau') === 'true') {
            return json(state.orders.find(order => order.id === Number(detailMatch[1])));
        }
        if (/^\/v2\/workshop\/orders\/\d+\/technical-documents$/.test(path)) {
            if (request.method() === 'GET') return json(state.documents || []);
            state.upload = request.postData();
            const document = { id: 751, title: 'Fiche de coupe fictive', version: '1', position_id: 911, status: 'PENDING' };
            state.documents = [document];
            return json(document, 201);
        }
        if (path === '/v2/workshop/orders/901/technical-document-source') {
            return json({ page_count: 3, suggestions: [{ position_id: 911, page: 2, left: 0, top: 9, right: 0, bottom: 11, annex: true }] });
        }
        if (path === '/v2/workshop/orders/901/technical-documents/from-source') {
            state.sourceSheet = request.postDataJSON();
            const document = { id: 751, title: state.sourceSheet.title, version: '1', position_id: 911, status: 'PENDING' };
            state.documents = [document];
            return json(document, 201);
        }
        if (path === '/v2/workshop/orders/901/technical-documents/751') {
            if (request.method() === 'GET') return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4' });
            state.documentReview = request.postDataJSON();
            state.documents[0].status = 'APPROVED';
            return json(state.documents[0]);
        }
        if (path.endsWith('/bureau-assessment') && state.assessment) return json(state.assessment);
        if (path.endsWith('/bureau-transmit') && state.assessment) {
            const body = request.postDataJSON(); state.writes.push({ path, body });
            state.orders[0].status = 'TO_ASSIGN';
            return json(state.orders[0]);
        }
        if (path === '/v2/workshop/tasks/921/quantity-shares' && request.method() === 'PATCH') {
            const order = state.orders[0], body = request.postDataJSON();
            if (body.expected_revision !== order.revision) return json({ detail: 'Le dossier a changé' }, 409);
            state.writes.push({path, body});
            const task = order.positions[0].operations[0];
            task.split_assignment = true;
            task.quantity_shares = body.shares.map(part => ({...part, remaining_quantity:part.quantity, completed_quantity:0, scrap_quantity:0, active_seconds:0, running:false}));
            order.revision++;
            return json(task);
        }
        if (path === '/v2/workshop/production-goals') return json(state.failGoals ? {detail:'Service temporairement indisponible'} : state.goals || [], state.failGoals ? 503 : 200);

        if(path.match(/^\/v2\/workshop\/orders\/\d+\/station-assignment(?:-preview)?$/)){
            const order=state.orders[0],body=request.postDataJSON();
            if(body.expected_revision!==order.revision)return json({detail:'Le dossier a changé'},409);
            const selected=order.positions.flatMap(position=>(position.operations||[]).map(task=>({...task,position_reference:position.reference}))).filter(task=>body.task_ids.includes(task.id));
            const rows=selected.map(t=>({task_id:t.id,position_reference:t.position_reference,assigned_to:t.assigned_to,decision:t.assigned_to?'PRESERVED':'FREE'}));
            const plan={revision:order.revision,rows,free_task_ids:rows.filter(r=>r.decision==='FREE').map(r=>r.task_id),preserved_task_ids:rows.filter(r=>r.decision==='PRESERVED').map(r=>r.task_id),can_assign:rows.some(r=>r.decision==='FREE')};
            if(path.endsWith('-preview')){state.previews.push(body);return json(plan);}
            state.writes.push({path,body});
            for(const position of order.positions)for(const task of position.operations)if(plan.free_task_ids.includes(task.id))task.assigned_to=body.assigned_to;
            order.revision++;return json({...plan,revision:order.revision,assigned_task_ids:plan.free_task_ids});
        }

        if (path === '/v2/workshop/resources') { state.resourceReads++; return json({
            stations: [{ code: 'CUT', display_name: 'Débit', material: 'ALU', order_index: 1 }],
            operators: state.operatorResources || [{ username: 'synthetic-cut', full_name: 'Opérateur débit fictif', stations: ['CUT'] },
                { username: 'synthetic-helper', full_name: 'Aide débit fictif', stations: ['CUT'] },
                { username: 'synthetic-fit', full_name: 'Opérateur montage fictif', stations: ['FIT'] }], teams: [],
            pvc_responsibles: state.pvcResponsibles || [],
        }); }
        if (path === '/v2/workshop/positions/911/visual' || path.endsWith('/atelier-suggestion')) {
            state.visualHeaders = request.headers();
            return route.fulfill({ contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64') });
        }
        if (path === '/v2/workshop/orders/901/bureau-review' && request.method() === 'POST') {
            const body = request.postDataJSON(); state.writes.push({ path, body });
            const order = state.orders[0];
            if (body.expected_revision !== order.revision) return json({ detail: 'Révision périmée' }, 409);
            order.bureau_review = { review: body.review, by: 'chef-synthetique', at: new Date().toISOString() };
            order.bureau_blockers = Object.values(body.review.document).every(Boolean) && body.review.positions.every(row =>
                row.checks.quantity && row.checks.configuration && (row.checks.accessories ? row.accessory_preparation : row.checks.visual && row.checks.dimensions && row.checks.opening && row.opening && row.technical_document)) ? [] : ['Contrôles incomplets'];
            order.revision++;
            return json(order);
        }
        if (path === '/v2/workshop/orders/901/release') {
            state.writes.push({ path });
            if (state.orders[0].bureau_blockers?.length) return json({ detail: 'Contrôle bureau incomplet' }, 422);
            state.orders[0].status = 'TO_ASSIGN'; return json(state.orders[0]);
        }
        if (path === '/v2/workshop/positions/911/assign' && request.method() === 'PATCH') {
            const body = request.postDataJSON(); state.writes.push({ path, body });
            const order = state.orders[0];
            if (order.revision !== body.expected_revision) return json({ detail: 'Révision périmée' }, 409);
            const task = order.positions[0].operations[0];
            task.assigned_to = body.assigned_to;
            order.revision++;
            return json({ assigned_task_ids: [task.id], revision: order.revision });
        }
        if (path === '/v2/workshop/tasks/921/assign' && request.method() === 'PATCH') {
            const body = request.postDataJSON(); state.writes.push({ path, body });
            Object.assign(state.orders[0].positions[0].operations[0], body);
            state.orders[0].revision++;
            return json(state.orders[0].positions[0].operations[0]);
        }
        if (path === '/v2/workshop/tasks/921/timer-stop' && request.method() === 'POST') {
            const body = request.postDataJSON(); state.writes.push({ path, body });
            const operation = state.orders[0].positions[0].operations[0];
            Object.assign(operation, { status: 'PAUSED', timer_monitors: [], timer_review: { by: 'chef-synthetique', at: new Date().toISOString(), reason: body.reason } });
            return json(operation);
        }
        if (path === '/v2/workshop/tasks/921/block' && request.method() === 'POST') {
            const body=request.postDataJSON();state.writes.push({path,body});
            if(state.blockFailure)return json({detail:'Confirmation temporairement indisponible'},503);
            const task=state.orders[0].positions[0].operations[0];task.status='ISSUE';task.issue_notes=body.reason;
            return json(task);
        }
        if (path === '/v2/workshop/tasks/921/unblock' && request.method() === 'POST') {
            const body = request.postDataJSON(); state.writes.push({ path, body });
            if (state.unblockStatus) return json({ detail: 'Levée du blocage refusée' }, state.unblockStatus);
            const operation = state.orders[0].positions[0].operations[0];
            operation.status = 'PAUSED';
            operation.issue_notes = `${operation.issue_notes || ''}\nRésolution synthétique : ${body.reason}`;
            state.orders[0].revision++;
            return json(operation);
        }
        if (path === '/v2/workshop/orders/901' && request.method() === 'PATCH') {
            const body = request.postDataJSON(); state.writes.push({ path, body });
            if (state.conflict) return json({ detail: 'Révision périmée' }, 409);
            Object.assign(state.orders[0], body, { revision: state.orders[0].revision + 1 });
            return json(state.orders[0]);
        }
        if (path === '/v2/workshop/orders/902/release') {
            state.writes.push({ path }); if (state.releaseFailure) return json({ detail: 'Transmission indisponible' }, 503); state.orders[1].status = 'TO_ASSIGN';
            return json(state.orders[1]);
        }
        if (state.pvcResponsibles && path === '/v2/workshop/internal-activities/catalog') return json({
            categories: [{ code: 'folding', label: 'Pliage', types: [{ code: 'folding', label: 'Pliage de pièces' }] }],
            operators: [],
        });
        if (state.pvcResponsibles && path === '/v2/workshop/internal-activities' && request.method() === 'GET') return json([]);
        return json({ detail: 'API hors du scénario synthétique' }, 404);
    });
    await page.goto('/manager?view=workshop-dispatch');
    const office = (options.roles || ['WORKSHOP_LEAD']).every(role => role !== 'WORKSHOP_LEAD') && (options.permissions || permissions).some(p => ['SALES_EDIT', '*'].includes(p));
    if (!office && options.coordination && !options.guided && !options.heading &&
        (options.roles || ['WORKSHOP_LEAD']).includes('WORKSHOP_LEAD')) {
        await page.getByRole('button',{name:'Vue classique',exact:true}).click();
    }
    if(!office && !options.coordination){
        await expect(page.getByRole('heading',{name:'Mon atelier',exact:true})).toBeVisible();
        if(page.viewportSize().width<=1180)await page.locator('.mmg-chief-mobile-options>summary').click();
        await page.getByRole('button',{name:'Vue détaillée',exact:true}).click();
    }
    const title = options.heading || (office ? 'Préparation bureau' : options.coordination ? 'Mon atelier' : 'Répartition des commandes');
    await expect(page.getByRole('region', { name: title, exact: true }).getByRole('heading', { name: title, level: 2, exact: true })).toBeVisible();
    if(!office&&!options.coordination&&!options.compactDetail)await expandDetail(page);
    return state;
}
async function expandDetail(page) {
 const summary=page.locator('.mmg-detail-order').filter({hasText:'AT-SYN-901'}).locator(':scope > summary');
 if(await summary.count()&&await summary.locator('..').getAttribute('open')===null)await summary.click();
 for(const row of await page.locator('.mmg-detail-order[open] .mmg-detail-position').all())if(await row.getAttribute('open')===null)await row.locator(':scope > summary').click();
 for(const row of await page.locator('.mmg-detail-order[open] .mmg-detail-operation').all())if(await row.getAttribute('open')===null)await row.locator(':scope > summary').click();
}


test('tous les dossiers arrivent, groupes bureau/répartition et quantités par poste', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 1000 });
    await mockWorkshop(page);
    await expect(page.getByRole('heading', { name: 'Commandes atelier', level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'À valider au bureau', exact: true }).locator('.mmg-detail-order > summary').filter({hasText:'AT-SYN-902'})).toBeVisible();
    await expect(page.getByRole('region', { name: 'À répartir', exact: true }).locator('.mmg-detail-order > summary').filter({hasText:'AT-SYN-901'})).toBeVisible();
    await expect(page.getByText('3 / 8 unités réalisées · 40 min estimées')).toBeVisible();
    await expect(page.getByText('Temps actif enregistré : 2 min')).toBeVisible();
    const accessory = page.getByRole('article', { name: 'Position ACC-SYN-01', exact: true });
    await expect(accessory.getByText('Largeur × hauteur (mm)')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Agrandir le schéma' })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('dispatch-desktop.png'), fullPage: true });
    await page.getByLabel('Rechercher', { exact: true }).fill('introuvable');
    await expect(page.getByText('Aucun dossier ne correspond aux filtres.')).toBeVisible();
    await page.getByLabel('Rechercher', { exact: true }).clear();
    await page.getByLabel('État', { exact: true }).selectOption('DRAFT');
    await expect(page.getByRole('article', { name: 'Commande AT-SYN-901', exact: true })).toHaveCount(0);
});

test('répartition responsive mobile', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockWorkshop(page);
    await expect(page.getByRole('heading', { name: 'Commandes atelier', level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Agrandir le schéma' })).toBeVisible();
    await expect(page.getByLabel('Opérateur autorisé')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('dispatch-mobile.png'), fullPage: true });
});

test('affectation habilitée, priorité numérique et estimation explicite', async ({ page }) => {
    const state = await mockWorkshop(page);
    const form = page.getByRole('form', { name: 'Affectation Débit' });
    await expect(form.getByLabel('Opérateur autorisé')).toBeEnabled();
    await expect(form.getByRole('option', { name: 'Opérateur montage fictif' })).toHaveCount(0);
    await form.getByLabel('Opérateur autorisé').selectOption('synthetic-cut');
    await form.getByLabel('Équipe', { exact: true }).fill('Équipe synthétique');
    await form.getByLabel('Priorité opération').selectOption('50');
    await form.getByLabel('Estimation totale (min)').fill('60');
    await form.getByRole('button', { name: 'Enregistrer l’affectation' }).click();
    await expect.poll(() => state.writes.length).toBe(1);
    expect(state.writes[0].body).toEqual({ assigned_to: 'synthetic-cut', team: 'Équipe synthétique', priority: 50, estimated_minutes: 60, autonomous_allowed: false, participant_usernames: [] });
    await expect(form.getByText('Affectation enregistrée')).toBeVisible();
});

test('le chef affecte un responsable et un participant habilité, avec autorisation machine explicite', async ({ page }) => {
    const state = await mockWorkshop(page);
    const form = page.getByRole('form', { name: 'Affectation Débit' });
    await form.getByLabel('Opérateur autorisé').selectOption('synthetic-cut');
    await form.getByRole('checkbox', { name: 'Aide débit fictif', exact: true }).check();
    await form.getByRole('checkbox', { name: 'Autoriser un cycle machine autonome' }).check();
    await form.getByRole('button', { name: 'Enregistrer l’affectation' }).click();
    await expect.poll(() => state.writes.length).toBe(1);
    expect(state.writes[0].body).toMatchObject({ assigned_to: 'synthetic-cut', participant_usernames: ['synthetic-helper'], autonomous_allowed: true });
    await expect(form.getByText('Affectation enregistrée')).toBeVisible();
});

test('notes bureau, conflit de révision et release dédié', async ({ page }) => {
    const state = await mockWorkshop(page, { conflict: true });
    await page.getByRole('article', { name: 'Commande AT-SYN-901', exact: true }).getByRole('button', { name: 'Notes bureau et révision' }).click();
    const dialog = page.getByRole('dialog', { name: 'Dossier AT-SYN-901' });
    await expect(dialog.getByText('Notes privées du bureau · Révision 3')).toBeVisible();
    await dialog.getByLabel('Notes bureau', { exact: true }).fill('Nouvelle note synthétique');
    await dialog.getByLabel('Priorité dossier').selectOption('100');
    await dialog.getByRole('button', { name: 'Enregistrer le dossier' }).click();
    await expect(dialog.getByRole('alert')).toContainText('modifié au bureau');
    expect(state.writes[0].body).toMatchObject({ expected_revision: 3, priority: 100 });
    await expect(dialog.getByRole('button', { name: 'Enregistrer le dossier' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Recharger la version actuelle' }).click();
    await page.locator('.mmg-detail-order').filter({hasText:'AT-SYN-902'}).locator(':scope > summary').click();
    await page.getByRole('button', { name: 'Valider et mettre à répartir' }).click();
    await expect(page.getByRole('region', { name: 'À répartir', exact: true }).locator('.mmg-detail-order > summary').filter({hasText:'AT-SYN-902'})).toBeVisible();
    expect(state.writes.some(write => write.path.endsWith('/902/release'))).toBe(true);
});

test('lecture seule et bureau sans droit d’affectation', async ({ page }) => {
    await mockWorkshop(page, { permissions: ['PROD_VIEW', 'SALES_EDIT'] });
    await page.locator('.mmg-detail-order').filter({hasText:'AT-SYN-902'}).locator(':scope > summary').click();
    await expect(page.getByRole('button', { name: 'Valider et mettre à répartir' })).toBeVisible();
    await expandDetail(page);
    await expect(page.getByLabel('Opérateur autorisé')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Enregistrer l’affectation' })).toBeDisabled();
});

test('consultation seule sans actions bureau ni import', async ({ page }) => {
    await mockWorkshop(page, { permissions: ['PROD_VIEW', 'planning:assign'] });
    await expect(page.getByRole('heading', { name: 'Commandes atelier', level: 1, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Valider et mettre à répartir' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Importer un PDF' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Notes bureau et révision' })).toHaveCount(0);
    await expect(page.getByText('Démonstration synthétique')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Enregistrer le dossier' })).toHaveCount(0);
});

test('enregistrement bureau transmet zéro et la révision attendue', async ({ page }) => {
    const state = await mockWorkshop(page);
    await page.getByRole('article', { name: 'Commande AT-SYN-901', exact: true }).getByRole('button', { name: 'Notes bureau et révision' }).click();
    const dialog = page.getByRole('dialog', { name: 'Dossier AT-SYN-901' });
    await dialog.getByLabel('Notes bureau', { exact: true }).fill('Note bureau synthétique enregistrée');
    await dialog.getByRole('button', { name: 'Enregistrer le dossier' }).click();
    await expect(dialog).not.toBeVisible();
    expect(state.writes[0].body).toEqual({ expected_revision: 3, priority: 0, due_date: '2026-12-01', notes: 'Note bureau synthétique enregistrée' });
    await expect(page.getByText('Note bureau synthétique enregistrée', { exact: true })).toHaveCount(0);
    await page.getByRole('article', { name: 'Commande AT-SYN-901', exact: true }).getByRole('button', { name: 'Notes bureau et révision' }).click();
    await expect(dialog.getByLabel('Notes bureau', { exact: true })).toHaveValue('Note bureau synthétique enregistrée');
});

test('schéma privé authentifié, zoom, Escape et libération du blob', async ({ page }) => {
    const state = await mockWorkshop(page);
    const position = page.getByRole('article', { name: 'Position P-SYN-01', exact: true });
    await position.getByRole('button', { name: 'Agrandir le schéma' }).click();
    expect(state.visualHeaders?.authorization).toBe('Bearer synthetic-workshop-token');
    const dialog = page.getByRole('dialog', { name: 'Schéma P-SYN-01', exact: true });
    await expect(dialog.getByRole('img')).toBeVisible();
    await dialog.getByLabel('Zoom').selectOption('2');
    await expect(dialog.getByRole('img')).toHaveAttribute('style', /200%/);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    expect(await page.evaluate(() => window.__workshopBlobs.created.length)).toBeGreaterThanOrEqual(1);
    await page.getByLabel('Rechercher', { exact: true }).fill('introuvable');
    await expect.poll(() => page.evaluate(() => window.__workshopBlobs.created.every(source=>window.__workshopBlobs.revoked.includes(source)))).toBe(true);
});

test('polling bureau conserve le brouillon local ouvert', async ({ page }) => {
    const state = await mockWorkshop(page);
    await page.getByRole('article', { name: 'Commande AT-SYN-901', exact: true }).getByRole('button', { name: 'Notes bureau et révision' }).click();
    const dialog = page.getByRole('dialog', { name: 'Dossier AT-SYN-901' });
    await dialog.getByLabel('Notes bureau', { exact: true }).fill('Brouillon local');
    state.orders[0].notes = 'Modification bureau reçue'; state.orders[0].revision = 4;
    const reads = state.reads;
    await expect.poll(() => state.reads, { timeout: 12000 }).toBeGreaterThan(reads);
    await expect(page.getByText('Modification bureau reçue', { exact: true })).toHaveCount(0);
    await expect(dialog.getByLabel('Notes bureau', { exact: true })).toHaveValue('Brouillon local');
    await expect(dialog.getByText('Notes privées du bureau · Révision 3')).toBeVisible();
});

test('erreur de chargement récupérable et état vide', async ({ page }) => {
    const state = await mockWorkshop(page, { failOrders: true });
    await expect(page.getByRole('button', { name: 'Réessayer les commandes' })).toBeVisible({ timeout: 15000 });
    state.failOrders = false; state.orders = [];
    await page.getByRole('button', { name: 'Réessayer les commandes' }).click();
    await expect(page.getByText('Aucune commande atelier reçue pour le moment.')).toBeVisible();
});

for (const status of ['ISSUE', 'BLOCKED']) {
    test(`levée ${status} avec motif obligatoire et historique conservé`, async ({ page }) => {
        const orders = makeOrders();
        Object.assign(orders[0].positions[0].operations[0], { status, issue_notes: 'Contrôle synthétique nécessaire' });
        const state = await mockWorkshop(page, { orders, permissions: ['PROD_VIEW', 'planning:unblock'] });
        const position = page.getByRole('article', { name: 'Position P-SYN-01', exact: true });
        await position.getByRole('button', { name: 'Lever le blocage', exact: true }).click();
        const form = position.getByRole('form', { name: 'Levée du blocage Débit' });
        await expect(form.getByRole('button', { name: 'Confirmer la levée du blocage' })).toBeDisabled();
        await form.getByLabel('Motif de levée du blocage').fill('   ');
        await expect(form.getByRole('button', { name: 'Confirmer la levée du blocage' })).toBeDisabled();
        await form.getByLabel('Motif de levée du blocage').fill('  Contrôle synthétique terminé  ');
        await form.getByRole('button', { name: 'Confirmer la levée du blocage' }).click();
        await expect(position.getByText('Blocage levé. La reprise reste une action opérateur.', { exact: true })).toBeVisible();
        await expect(position.getByText('Incident précédent : Contrôle synthétique nécessaire', { exact: true })).toBeVisible();
        await expect(position.getByText('Motif de levée : Contrôle synthétique terminé', { exact: true })).toBeVisible();
        await expect(position.getByRole('button', { name: 'Lever le blocage', exact: true })).toHaveCount(0);
        await expect(position.getByText('En pause', { exact: true })).toBeVisible();
        expect(state.writes).toHaveLength(1);
        expect(state.writes[0].path).toBe('/v2/workshop/tasks/921/unblock');
        expect(state.writes[0].body.reason).toBe('Contrôle synthétique terminé');
        expect(state.writes[0].body.request_id).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
    });
}

test('levée interdite sans permission, même pour le bureau commercial', async ({ page }) => {
    const orders = makeOrders();
    Object.assign(orders[0].positions[0].operations[0], { status: 'ISSUE', issue_notes: 'Incident synthétique conservé' });
    await mockWorkshop(page, { orders, permissions: ['PROD_VIEW', 'SALES_EDIT', 'planning:assign'] });
    await expect(page.getByText('Incident : Incident synthétique conservé', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Lever le blocage', exact: true })).toHaveCount(0);
});

test('erreur de levée affichée, contexte conservé et même request_id au nouvel essai', async ({ page }) => {
    const orders = makeOrders();
    Object.assign(orders[0].positions[0].operations[0], { status: 'BLOCKED', issue_notes: 'Vérification synthétique' });
    const state = await mockWorkshop(page, { orders, unblockStatus: 503 });
    await page.getByRole('button', { name: 'Lever le blocage', exact: true }).click();
    const form = page.getByRole('form', { name: 'Levée du blocage Débit' });
    await form.getByLabel('Motif de levée du blocage').fill('Résolution synthétique');
    await form.getByRole('button', { name: 'Confirmer la levée du blocage' }).click();
    await expect(form.getByRole('alert')).toContainText('Levée du blocage refusée');
    await expect(page.getByText('Incident : Vérification synthétique', { exact: true })).toBeVisible();
    state.unblockStatus = null;
    await form.getByRole('button', { name: 'Confirmer la levée du blocage' }).click();
    await expect(page.getByText('Blocage levé. La reprise reste une action opérateur.', { exact: true })).toBeVisible();
    expect(state.writes).toHaveLength(2);
    expect(state.writes[1].body.request_id).toBe(state.writes[0].body.request_id);
});


test('le chef voit une session longue et peut arrêter avec motif sans toucher aux pièces', async ({ page }) => {
    const orders = makeOrders();
    Object.assign(orders[0].positions[0].operations[0], {
        status: 'IN_PROGRESS', active_operator: 'synthetic-cut',
        timer_monitors: [{ kind: 'operator', username: 'synthetic-cut', due_at: '2020-01-01T00:00:00Z', threshold_seconds: 7200 }],
    });
    const state = await mockWorkshop(page, { orders });
    await expect(page.getByRole('alert').filter({ hasText: 'Chronomètre à vérifier' })).toBeVisible();
    await page.getByRole('button', { name: 'Vérifier et arrêter le chronomètre' }).click();
    const form = page.getByRole('form', { name: 'Arrêt justifié du chronomètre' });
    await expect(form.getByRole('button', { name: 'Confirmer l’arrêt justifié' })).toBeDisabled();
    await form.getByLabel('Motif de vérification').fill('Oubli fictif contrôlé par le chef');
    await form.getByRole('button', { name: 'Confirmer l’arrêt justifié' }).click();
    await expect(page.getByLabel('Dernière vérification du chronomètre')).toContainText('Oubli fictif contrôlé par le chef');
    expect(state.orders[0].positions[0].operations[0].completed_quantity).toBe(3);
    expect(state.writes.filter(write => write.path.endsWith('/timer-stop'))).toHaveLength(1);
    await page.reload();
    await page.getByRole('button',{name:'Vue détaillée',exact:true}).click();
    await expandDetail(page);
    await expect(page.getByLabel('Dernière vérification du chronomètre')).toContainText('Temps conservés');
    await expect(page.getByText('Chronomètre à vérifier', { exact: true })).toHaveCount(0);
});


test('grand écran chef : retard, blocage, machine et retour au dossier', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    const orders = makeOrders();
    orders[0].due_date = '2020-01-01';
    orders[0].status = 'IN_PROGRESS';
    const operation = orders[0].positions[0].operations[0];
    Object.assign(operation, { status: 'ISSUE', issue_notes: 'Défaut fictif à contrôler', available_quantity: 5 });
    orders[0].positions[0].operations.push({ ...operation, id: 922, station: 'FIT', station_name: 'Assemblage', status: 'IN_PROGRESS', machine_running: true, machine_name: 'SYN-MACHINE', machine_operator: 'synthetic-fit', machine_seconds: 120, issue_notes: null });
    await mockWorkshop(page, { orders });
    await page.locator('.mmg-detail-supervision > summary').click();
    const board = page.getByRole('region', { name: 'Pilotage atelier en direct', exact: true });
    await board.getByRole('button', { name: 'Vue grand écran' }).click();
    await expect(board.getByRole('button', { name: 'Quitter le grand écran' })).toHaveAttribute('aria-pressed', 'true');
    await expect(board.getByRole('region', { name: 'Retards à traiter' })).toContainText('AT-SYN-901');
    await expect(board.getByRole('region', { name: 'Blocages à lever' })).toContainText('Défaut fictif à contrôler');
    await expect(board.getByRole('region', { name: 'Machines autonomes' })).toContainText('SYN-MACHINE');
    await page.screenshot({ path: testInfo.outputPath('workshop-large-screen.png'), fullPage: true });
    await page.keyboard.press('Escape');
    await expect(board.getByRole('button', { name: 'Vue grand écran' })).toBeVisible();
    await board.getByRole('region', { name: 'Blocages à lever' }).getByRole('button').click();
    await expect(page.getByLabel('Rechercher', { exact: true })).toHaveValue('AT-SYN-901');
    await expect(page.getByRole('article', { name: 'Commande AT-SYN-901', exact: true })).toBeVisible();
});


test('contrôle bureau : brouillon conservé et transmission bloquée avant validation de chaque position', async ({ page }) => {
    const orders = makeOrders();
    orders[0].status = 'DRAFT'; orders[0].bureau_control_required = true;
    orders[0].positions = [orders[0].positions[0]];
    orders[0].bureau_blockers = ['Contrôles incomplets'];
    const state = await mockWorkshop(page, { orders });
    await page.getByRole('button', { name: 'Contrôle bureau (1 blocage(s))' }).click();
    const dialog = page.getByRole('dialog', { name: 'Contrôle bureau AT-SYN-901' });
    await expect(dialog.getByRole('button', { name: 'Valider et transmettre à l’atelier' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Enregistrer les contrôles' }).click();
    await expect(dialog).toContainText('point(s) bloquant(s)');
    expect(state.writes.some(write => write.path.endsWith('/release'))).toBe(false);
    const group = dialog.getByRole('group', { name: /Contrôle bureau/ });
    for (const checkbox of await group.getByRole('checkbox').all()) await checkbox.check();
    await group.getByLabel('Ouverture et vue de référence').fill('Fictif extérieur DIN G, vue extérieure');
    await group.getByLabel('Plan ou document technique vérifié').fill('Plan fictif page 1');
    await dialog.getByRole('button', { name: 'Enregistrer les contrôles' }).click();
    await expect(dialog.getByRole('button', { name: 'Valider et transmettre à l’atelier' })).toBeEnabled();
    await dialog.getByRole('button', { name: 'Valider et transmettre à l’atelier' }).click();
    await expect(dialog).toHaveCount(0);
    expect(state.orders[0].status).toBe('TO_ASSIGN');
    expect(state.writes.filter(write => write.path.endsWith('/release'))).toHaveLength(1);
});

test('contrôle par exception : une ouverture manquante, un plan proposé et une seule transmission', async ({ page }) => {
    const orders = makeOrders();
    const [position] = orders[0].positions;
    Object.assign(orders[0], { status: 'DRAFT', bureau_control_required: true, bureau_blocker_count: 1,
        source_id: 'a'.repeat(64), positions: [position] });
    const state = await mockWorkshop(page, { orders, roles: ['TECHNICO_COMMERCIAL'], permissions: ['SALES_EDIT'], assessment: { document_issues: [], positions: [{
        id: position.id, reference: position.reference, accessory: false, source_index: 0,
        automatic_crop: { page: 0 }, suggested_specs: {}, source_comparison: {}, source_uncertain: false,
        opening: '', technical_document: 'Page 1', accessory_preparation: '', resolution: '', atelier_crop: null,
    }] } });
    await page.getByRole('button', { name: 'Contrôle bureau', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Contrôle bureau AT-SYN-901' });
    const transmit = dialog.getByRole('button', { name: 'Valider et transmettre à l’atelier' });
    const authorize = dialog.getByRole('checkbox', { name: /J’autorise la fabrication/ });
    await expect(transmit).toBeDisabled();
    await expect(authorize).toBeDisabled();
    await expect(dialog.getByRole('img', { name: 'Plan atelier proposé pour P-SYN-01' })).toBeVisible();
    await dialog.getByText(/P-SYN-01 · 8 ouvrage/).click();
    await dialog.getByLabel('Ouverture et point de vue').pressSequentially('OF fictif, vue intérieure');
    await expect(dialog.getByLabel('Ouverture et point de vue')).toHaveValue('OF fictif, vue intérieure');
    await expect(transmit).toBeDisabled();
    await authorize.check();
    await transmit.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText('Dossier transmis au chef d’atelier. Il est maintenant à répartir.', { exact: false })).toBeVisible();
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].body.authorized_and_visuals_checked).toBe(true);
});


test('le bureau joint un PDF à une position et autorise sa diffusion après aperçu', async ({ page }) => {
    const state = await mockWorkshop(page, { permissions: ['PROD_VIEW', 'SALES_EDIT'] });
    const order = page.getByRole('article', { name: 'Commande AT-SYN-901' });
    await order.getByRole('button', { name: 'Documents techniques', exact: true }).click();
    const form = page.getByRole('form', { name: 'Joindre une fiche technique' });
    await form.getByLabel('Titre technique').fill('Fiche de coupe fictive');
    await form.getByLabel('Rattachement').selectOption({ label: 'Position P-SYN-01' });
    await form.getByLabel('Fiche technique PDF').setInputFiles({
        name: 'fiche-fictive.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4'),
    });
    await form.getByRole('button', { name: 'Joindre une fiche technique' }).click();

    const viewer = page.getByRole('dialog', { name: 'Fiche de coupe fictive', exact: true });
    const publish = viewer.getByRole('button', { name: 'Valider pour l’atelier' });
    await expect(viewer.getByRole('link', { name: 'Ouvrir dans un onglet' })).toHaveAttribute('href', /^blob:/);
    await expect(publish).toBeDisabled();
    await viewer.getByRole('checkbox', { name: /Je confirme la version/ }).check();
    await publish.click();
    await expect(page.getByText(/Position P-SYN-01 · Disponible à l’atelier/)).toBeVisible();
    expect(state.upload).toContain('name="position_id"');
    expect(state.upload).toContain('911');
    expect(state.documentReview).toEqual({ action: 'approve', confirmed_safe: true });
});


test('le bureau reprend une annexe détectée et ajoute une page recadrée du PDF source', async ({ page }) => {
    const orders = makeOrders();
    orders[0].source_id = 'a'.repeat(64);
    const state = await mockWorkshop(page, { orders, permissions: ['PROD_VIEW', 'SALES_EDIT'] });
    const order = page.getByRole('article', { name: 'Commande AT-SYN-901' });
    await order.getByRole('button', { name: 'Documents techniques', exact: true }).click();
    await page.getByRole('button', { name: 'Créer une fiche depuis le PDF source', exact: true }).click();
    const form = page.getByRole('form', { name: 'Créer une fiche depuis le PDF source' });
    await form.getByLabel('Titre technique').fill('Plan et contrôle fictifs');
    await form.getByLabel('Rattachement').selectOption({ label: 'Position P-SYN-01' });
    await form.getByRole('button', { name: /Reprendre l’annexe détectée.*page 2/ }).click();
    await form.getByRole('button', { name: 'Ajouter une page' }).click();
    const extra = form.getByRole('group', { name: 'Extrait 2' });
    await extra.getByLabel('Page', { exact: true }).fill('3');
    await extra.getByLabel('Bas (%)', { exact: true }).fill('20');
    await form.getByRole('button', { name: 'Préparer la fiche', exact: true }).click();
    const viewer = page.getByRole('dialog', { name: 'Plan et contrôle fictifs', exact: true });
    await expect(viewer.getByRole('link', { name: 'Ouvrir dans un onglet' })).toHaveAttribute('href', /^blob:/);
    expect(state.sourceSheet).toEqual({ title: 'Plan et contrôle fictifs', version: '1', position_id: 911, pages: [
        { page: 2, left: 0, top: 9, right: 0, bottom: 11 },
        { page: 3, left: 0, top: 0, right: 0, bottom: 20 },
    ] });
    await expect(viewer.getByRole('button', { name: 'Valider pour l’atelier' })).toBeDisabled();
    await viewer.getByRole('checkbox', { name: /Je confirme la version/ }).check();
    await viewer.getByRole('button', { name: 'Valider pour l’atelier' }).click();
    await expect(page.getByText(/Position P-SYN-01 · Disponible à l’atelier/)).toBeVisible();
});

test('affectation groupée avec aperçu des postes et relais actualisé côté chef', async ({ page }) => {
    const orders = makeOrders();
    orders[0].positions[0].operations.push({
        id: 922, station: 'FIT', station_name: 'Montage', status: 'PENDING', assigned_to: null,
        quantity: 8, completed_quantity: 0, available_quantity: 3,
    });
    const state = await mockWorkshop(page, { orders });
    const position = page.getByRole('article', { name: 'Position P-SYN-01', exact: true });
    const group = position.getByRole('form', { name: 'Affectation groupée de la position' });
    await group.getByLabel('Opérateur de la position').selectOption('synthetic-cut');
    const preview = group.getByRole('list', { name: 'Aperçu de l’affectation' });
    await expect(preview).toContainText('Débit · À affecter à cet opérateur');
    await expect(preview).toContainText('Montage · Habilitation manquante');
    await group.getByRole('button', { name: /Affecter les postes libres|Attribuer/ }).click();
    await expect(group.getByRole('status')).toHaveText('1 poste(s) affecté(s).');
    expect(state.writes).toEqual([{ path: '/v2/workshop/positions/911/assign',
        body: { assigned_to: 'synthetic-cut', expected_revision: 3 } }]);
    await position.locator('.mmg-detail-relays > summary').click();
    const relay = position.getByRole('region', { name: 'Relais entre postes' });
    await expect(relay).toContainText('Débit · synthetic-cut');
    await expect(relay).toContainText('Montage · Sans opérateur · Pièces prêtes sans opérateur');
    await expect(relay).toContainText('3 pièce(s) disponible(s) depuis Débit');
    await page.locator('.mmg-detail-supervision > summary').click();
    const overview = page.getByRole('region', { name: 'Relais par position' });
    await expect(overview).toContainText('Débit → Montage');
    await expect(overview).toContainText('3 pièce(s) disponible(s)');
});


test('parcours bureau : référence commerciale et client sans commandes de répartition', async ({ page }, testInfo) => {
    const state = await mockWorkshop(page, { roles: ['TECHNICO_COMMERCIAL'], permissions: ['SALES_EDIT', 'PROD_VIEW'],
        officeIdentities: {901:{reference:'DEVIS-SYN-901',client_name:'CLIENT BUREAU DEMO',atelier_reference:'AT-SYN-901'}} });
    await expect(page.getByRole('region',{name:'Parcours bureau',exact:true})).toContainText('Transmettre au chef d’atelier');
    await expect(page.getByRole('button',{name:'Importer un PDF',exact:true})).toBeVisible();
    await expect(page.getByRole('heading',{name:'DEVIS-SYN-901',exact:true})).toBeVisible();
    await page.getByLabel('Rechercher',{exact:true}).fill('CLIENT BUREAU DEMO');
    await expect(page.getByRole('heading',{name:'DEVIS-SYN-901',exact:true})).toBeVisible();
    await expect(page.getByLabel('Opérateur autorisé')).toHaveCount(0);
    await expect(page.getByRole('region',{name:'Pilotage atelier en direct',exact:true})).toHaveCount(0);
    expect(state.resourceReads).toBe(0); expect(state.listModes.every(Boolean)).toBe(true);
    await page.screenshot({path:testInfo.outputPath('bureau-desktop.png'),fullPage:true});
});

test('parcours bureau : administrateur choisit explicitement la répartition atelier', async ({ page }) => {
    const state = await mockWorkshop(page,{roles:['ADMIN']});
    await expect(page.getByLabel('Opérateur autorisé')).toHaveCount(0);
    await page.getByRole('button',{name:'Répartition atelier',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Mon atelier',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Vue détaillée',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Répartition des commandes',exact:true})).toBeVisible();
    await expandDetail(page);
    await expect(page.getByLabel('Opérateur autorisé')).toBeVisible();
    expect(state.listModes).toContain(false);
    await page.getByRole('button',{name:'Préparation bureau',exact:true}).click();
    await expect(page.getByLabel('Opérateur autorisé')).toHaveCount(0);
    await expect(page.getByRole('region',{name:'Parcours bureau',exact:true})).toBeVisible();
});

test('parcours bureau : transmission sans opérateur et confirmation du relais au chef', async ({ page }) => {
    const state=await mockWorkshop(page,{roles:['TECHNICO_COMMERCIAL'],permissions:['SALES_EDIT']});
    await expect(page.getByRole('group',{name:'Espace de travail',exact:true})).toHaveCount(0);
    await page.getByRole('button',{name:'Transmettre au chef d’atelier',exact:true}).click();
    await expect(page.getByText('Dossier transmis au chef d’atelier. Il est maintenant à répartir.',{exact:false})).toBeVisible();
    await expect(page.getByRole('region',{name:'Transmis au chef d’atelier',exact:true}).getByText('AT-SYN-902',{exact:true})).toBeVisible();
    expect(state.writes.map(write=>write.path)).toEqual(['/v2/workshop/orders/902/release']);
    expect(state.orders[0].positions[0].operations[0].assigned_to).toBeNull();
});

test('parcours bureau : une transmission refusée reste au bureau sans faux succès', async ({ page }) => {
    const state=await mockWorkshop(page,{roles:['TECHNICO_COMMERCIAL'],permissions:['SALES_EDIT'],releaseFailure:true});
    await page.getByRole('button',{name:'Transmettre au chef d’atelier',exact:true}).click();
    await expect(page.getByRole('alert')).toContainText('Transmission indisponible');
    await expect(page.getByText('Dossier transmis au chef d’atelier.',{exact:false})).toHaveCount(0);
    expect(state.orders[1].status).toBe('DRAFT');
});

test('parcours bureau : téléphone 320 et 390 px sans débordement ni affectation', async ({ page },testInfo) => {
    await page.setViewportSize({width:320,height:844});
    await mockWorkshop(page,{roles:['TECHNICO_COMMERCIAL'],permissions:['SALES_EDIT','PROD_VIEW']});
    for (const width of [320,390]) {
        await page.setViewportSize({width,height:844});
        await expect.poll(async () => (await page.locator('main').first().boundingBox()).x).toBe(0);
        await expect(page.getByRole('button',{name:'Importer un PDF',exact:true})).toBeVisible();
        await expect(page.getByLabel('Opérateur autorisé')).toHaveCount(0);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
        await page.screenshot({path:testInfo.outputPath(`bureau-${width}.png`),fullPage:true,animations:'disabled'});
    }
});


for (const unavailable of [false, true]) test(`import bureau : croquis coté ${unavailable ? 'indisponible sans repli sur la page' : 'isolé et source repliée'}`, async ({page},testInfo) => {
    await mockWorkshop(page,{roles:['TECHNICO_COMMERCIAL'],permissions:['SALES_EDIT']});
    const source='b'.repeat(64), requested=[]; let confirmed=null;
    await page.route('**/v2/workshop-imports/**',async route => {
        const path=new URL(route.request().url()).pathname;
        requested.push(path);
        if(path.endsWith('/preview')) return route.fulfill({contentType:'application/json',body:JSON.stringify({source_id:source,reference:'DEVIS-SYN-CROQUIS',client_name:'CLIENT SYNTHETIQUE',warnings:[],positions:[{quantity:8,width:1200,height:900,material:'ALU',color:'Gris',system_type:'SYN',reference:'R1',description:'Double vitrage et quincaillerie fictifs',instructions:'Ventilation fictive : vérifier la place disponible',source_page:1,visual_url:`/v2/workshop-imports/${source}/visual/0`}]})});
        if(path.endsWith('/confirm')) { confirmed=route.request().postDataJSON(); return route.fulfill({contentType:'application/json',body:JSON.stringify({...makeOrders()[1],reference:'DEVIS-SYN-CROQUIS'})}); }
        if(path.endsWith('/atelier-suggestion')) return route.fulfill(unavailable ? {status:404,contentType:'application/json',body:JSON.stringify({detail:'Recadrage manuel nécessaire'})} : {contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=','base64')});
        return route.fulfill({status:404,contentType:'application/json',body:'{}'});
    });
    await page.getByRole('button',{name:'Importer un PDF',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Importer un dossier atelier'});
    await dialog.getByLabel('PDF de commande (10 Mo maximum)').setInputFiles({name:'croquis-synthetique.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4')});
    await dialog.getByRole('button',{name:'Extraire et prévisualiser'}).click();
    if(unavailable) await expect(dialog.getByText('Croquis coté non isolé : consultez le PDF source et préparez un recadrage au contrôle bureau.')).toBeVisible();
    else await expect(dialog.getByRole('img',{name:'Croquis coté de la position'})).toBeVisible();
    await expect(dialog.getByLabel('Largeur (mm)',{exact:true})).toHaveValue('1200');
    await expect(dialog.getByLabel('Hauteur (mm)',{exact:true})).toHaveValue('900');
    await expect(dialog.getByRole('textbox',{name:'Informations techniques',exact:true})).toHaveValue('Double vitrage et quincaillerie fictifs');
    await expect(dialog.getByRole('textbox',{name:'Consignes de fabrication',exact:true})).toHaveValue('Ventilation fictive : vérifier la place disponible');
    await expect(dialog.locator('details')).not.toHaveAttribute('open');
    expect(requested.some(path=>/\/visual\/0$/.test(path))).toBe(false);
    expect(requested.some(path=>path.endsWith('/source') || path.endsWith('/confirm'))).toBe(false);
    if(!unavailable) await page.screenshot({path:testInfo.outputPath('import-croquis.png'),fullPage:true});
    await dialog.getByText('Consulter le PDF source',{exact:true}).click();
    await expect(dialog.getByRole('complementary',{name:'PDF source du contrôle'})).toBeVisible();
    if(!unavailable) {
        await expect(dialog.getByRole('combobox',{name:'Priorité',exact:true})).toHaveValue('25');
        await dialog.getByRole('combobox',{name:'Priorité',exact:true}).selectOption({label:'Urgente'});
        await dialog.getByRole('textbox',{name:'Consignes de fabrication',exact:true}).fill('Ventilation fictive contrôlée au bureau');
        await dialog.getByRole('button',{name:'Enregistrer le brouillon',exact:true}).click();
        await expect(page.getByRole('dialog',{name:'Contrôle bureau DEVIS-SYN-CROQUIS',exact:true})).toBeVisible();
        expect(confirmed.priority).toBe(100);
        expect(confirmed.positions[0].instructions).toBe('Ventilation fictive contrôlée au bureau');
        expect(confirmed.positions[0].description).toBe('Double vitrage et quincaillerie fictifs');
    }
});


for (const scenario of [
    { name: 'fin atelier détectée et corrigée', detected: '2026-12-18', validated: '2026-12-21' },
    { name: 'fin atelier détectée puis effacée', detected: '2026-12-18', validated: '' },
    { name: 'livraison seule', detected: null, validated: '' },
]) test(`import bureau : date de ${scenario.name} et priorité normale`, async ({ page }) => {
    await mockWorkshop(page, { roles: ['TECHNICO_COMMERCIAL'], permissions: ['SALES_EDIT'] });
    let confirmation;
    await page.route('**/v2/workshop-imports/**', route => {
        if (route.request().url().endsWith('/preview')) return route.fulfill({ json: {
            source_id: 'd'.repeat(64), reference: 'DEVIS-SYN-FIN-ATELIER', client_name: 'CLIENT FICTIF',
            workshop_due_date: scenario.detected, warnings: [],
            positions: [{ quantity: 2, width: 900, height: 1100, material: 'ALU', reference: 'A1',
                description: 'Ouvrage de recette', position_type: 'FABRICATION', source_page: 1 }],
        } });
        if (route.request().url().endsWith('/confirm')) {
            confirmation = route.request().postDataJSON();
            return route.fulfill({ status: 201, json: { ...makeOrders()[1], reference: 'DEVIS-SYN-FIN-ATELIER' } });
        }
        return route.abort();
    });
    await page.getByRole('button', { name: 'Importer un PDF', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer un dossier atelier' });
    await dialog.getByLabel('PDF de commande (10 Mo maximum)').setInputFiles({
        name: 'fin-atelier-synthetique.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4'),
    });
    await dialog.getByRole('button', { name: 'Extraire et prévisualiser' }).click();
    const due = dialog.getByLabel('Fin atelier', { exact: true });
    await expect(due).toHaveValue(scenario.detected || '');
    await expect(dialog.getByRole('combobox', { name: 'Priorité', exact: true })).toHaveValue('25');
    if (scenario.detected) {
        await expect(dialog.getByText('Date lue dans le PDF : 18/12/2026. À vérifier par le Bureau.')).toBeVisible();
        await due.fill(scenario.validated);
    } else {
        await expect(dialog.getByText('Date lue dans le PDF', { exact: false })).toHaveCount(0);
    }
    await dialog.getByRole('button', { name: 'Enregistrer le brouillon', exact: true }).click();
    await expect.poll(() => confirmation?.due_date).toBe(scenario.validated || null);
    expect(confirmation.priority).toBe(25);
});

test('révision technique après transmission remet au contrôle sans valider', async ({page}) => {
    const state=await mockWorkshop(page,{roles:['SALES']});
    const card=page.getByRole('article',{name:'Commande AT-SYN-901',exact:true});
    await card.getByRole('button',{name:'Révision technique',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Révision technique · AT-SYN-901',exact:true});
    const save=dialog.getByRole('button',{name:'Enregistrer la révision sans transmettre'});
    await expect(save).toBeDisabled();
    await dialog.getByLabel('Ouverture et point de vue — P-SYN-01').fill('Ouvrant à droite');
    await dialog.getByLabel('Motif et documents de référence').fill('Correction selon devis et fiche de fabrication synthétiques');
    await save.click();
    await expect(dialog).not.toBeVisible();
    expect(state.writes).toHaveLength(1);
    expect(state.writes[0].path).toContain('/technical-revision');
    expect(state.writes[0].body.expected_revision).toBe(3);
    expect(state.writes[0].body.positions).toEqual([{position_id:911,opening:'Ouvrant à droite'}]);
    expect(state.orders[0].status).toBe('DRAFT');
    await expect(card).toContainText('Ouvrant à droite');
    await expect(card).toContainText('Révision technique à contrôler');
    await page.getByRole('button',{name:'Voir les dossiers au contrôle'}).click();
    await expect(card).toBeVisible();
});

test('révision technique refuse un conflit sans écraser et sans transmettre', async ({page}) => {
    const state=await mockWorkshop(page,{roles:['SALES'],conflict:true});
    await page.getByRole('article',{name:'Commande AT-SYN-901',exact:true}).getByRole('button',{name:'Révision technique',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Révision technique · AT-SYN-901',exact:true});
    await dialog.getByLabel('Ouverture et point de vue — P-SYN-01').fill('Ouvrant à droite');
    await dialog.getByLabel('Motif et documents de référence').fill('Correction avec motif synthétique et référence');
    await dialog.getByRole('button',{name:'Enregistrer la révision sans transmettre'}).click();
    await expect(dialog.getByRole('alert')).toContainText('Révision obsolète');
    await expect(dialog.getByRole('button',{name:'Enregistrer la révision sans transmettre'})).toBeDisabled();
    expect(state.orders[0].status).toBe('TO_ASSIGN');
    expect(state.writes).toHaveLength(1);
});

const chiefPermissions=['PROD_VIEW','PROD_EDIT','planning:assign','planning:unblock'];
async function openCoordinationPosition(page){
 await page.getByRole('article',{name:'Dossier reçu AT-SYN-901',exact:true}).getByRole('button',{name:/Attribuer|Organiser|Consulter la répartition/}).click();
 const section=page.getByRole('region',{name:'Dossier à organiser',exact:true});
 const position=section.locator('details.mmg-coordination-position').filter({has:page.locator('summary').filter({hasText:'Position P-SYN-01'})});
 if(await position.getAttribute('open')===null)await position.locator(':scope > summary').click();return section;
}
test('Mon atelier conserve les affectations et donne accès au détail',async({page},testInfo)=>{
 const data=makeOrders();data[0].positions[0].operations[0].assigned_to='synthetic-cut';
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,orders:data});
 await page.getByText('Filtres complémentaires',{exact:true}).click();await expect(page.getByRole('link',{name:/Mes tâches personnelles/})).toBeVisible();await page.getByText('Filtres complémentaires',{exact:true}).click();
 await expect(page.getByLabel('Opérateur autorisé')).toHaveCount(0);
 await expect(page.getByRole('article',{name:'Dossier reçu AT-SYN-901'})).toContainText('Affectations en place');
 await page.screenshot({path:testInfo.outputPath('mon-atelier-commandes.png'),fullPage:true});
 const section=await openCoordinationPosition(page);
 await expect(section.getByRole('form',{name:'Affectation groupée de la position'})).toHaveCount(0);
 await section.locator('summary').filter({hasText:'Débit'}).click();
 await expect(section.getByLabel('Opérateur autorisé')).toHaveValue('synthetic-cut');
 await expect(section.getByRole('button',{name:'Enregistrer l’affectation'})).toBeDisabled();expect(state.writes).toEqual([]);
 await page.screenshot({path:testInfo.outputPath('mon-atelier-repartition.png'),fullPage:true});
});
test('Mon atelier affecte uniquement un poste libre après aperçu',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});const section=await openCoordinationPosition(page);
 const form=section.getByRole('form',{name:'Affectation groupée de la position'});
 await form.getByLabel('Opérateur de la position').selectOption('synthetic-cut');
 await expect(form.getByLabel('Aperçu de l’affectation')).toContainText('À affecter à cet opérateur');expect(state.writes).toEqual([]);
 await form.getByRole('button',{name:/Affecter les postes libres|Attribuer/}).click();await expect(form.getByRole('status')).toContainText('1 poste(s) affecté(s)');
 expect(state.writes.map(w=>w.path)).toEqual(['/v2/workshop/positions/911/assign']);expect(state.writes[0].body.expected_revision).toBe(3);
});
test('Mon atelier filtre les équipes et ouvre un blocage',async({page},testInfo)=>{
 const data=makeOrders();Object.assign(data[0].positions[0].operations[0],{assigned_to:'synthetic-cut',team:'PVC',status:'ISSUE',issue_notes:'Contrôle dimensionnel synthétique'});
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,orders:data});
 await page.getByRole('button',{name:'Équipes et suivi',exact:false}).click();await page.getByLabel('Équipe des tâches').selectOption('PVC');
 const roster=page.getByRole('region',{name:'Coordination des équipes'});
 await expect(roster.getByRole('article',{name:'Suivi de synthetic-cut'})).toBeVisible();await expect(roster).toContainText('Sans tâche active');
 await expect(roster).toContainText('Contrôle dimensionnel synthétique');await expect(roster.getByRole('article',{name:'Suivi de synthetic-fit'})).toHaveCount(0);
 await page.screenshot({path:testInfo.outputPath('mon-atelier-equipes.png'),fullPage:true});
 await roster.getByRole('button',{name:'Ouvrir pour traiter'}).click();await expect(page.getByRole('region',{name:'Dossier à organiser'})).toContainText('Répartition · AT-SYN-901');expect(state.writes).toEqual([]);
});
test('Mon atelier prépare une auto-attribution habilitée sans démarrer',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,operatorResources:[{username:'chef-synthetique',full_name:'Chef fictif',stations:['CUT']},{username:'synthetic-cut',stations:['CUT']}]});
 const section=await openCoordinationPosition(page);await section.locator('summary').filter({hasText:'Débit'}).click();
 await section.getByRole('button',{name:'Me l’attribuer'}).click();await expect(section.getByLabel('Opérateur autorisé')).toHaveValue('chef-synthetique');expect(state.writes).toEqual([]);
 await section.getByRole('button',{name:'Enregistrer l’affectation'}).click();await expect(section.getByRole('status').filter({hasText:'Affectation enregistrée'})).toBeVisible();expect(state.writes[0].body.assigned_to).toBe('chef-synthetique');
});
test('Mon atelier refuse un brouillon devenu obsolète au polling',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});const section=await openCoordinationPosition(page);await section.locator('summary').filter({hasText:'Débit'}).click();
 await section.getByLabel('Opérateur autorisé').selectOption('synthetic-cut');state.orders[0].positions[0].operations[0].assigned_to='synthetic-helper';
 await refreshWorkshop(page);await expect(section).toContainText('L’affectation a changé');await expect(section.getByLabel('Opérateur autorisé')).toHaveValue('synthetic-cut');await expect(section.getByRole('button',{name:'Enregistrer l’affectation'})).toBeDisabled();expect(state.writes).toEqual([]);
});
test('Mon atelier en consultation garde les affectations désactivées',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:['PROD_VIEW']});await expect(page.getByText('Consultation uniquement : vous ne disposez pas du droit de répartir les tâches.')).toBeVisible();
 const section=await openCoordinationPosition(page);await section.locator('summary').filter({hasText:'Débit'}).click();await expect(section.getByRole('button',{name:'Enregistrer l’affectation'})).toBeDisabled();expect(state.writes).toEqual([]);
});
for(const width of [1440,1280,1024,768,390,320])test('Mon atelier reste utilisable à '+width+'px',async({page},testInfo)=>{
 await page.setViewportSize({width,height:1000});await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});
 await expect(page.getByRole('button',{name:'Commandes reçues',exact:false})).toBeVisible();await expect(page.getByRole('article',{name:'Dossier reçu AT-SYN-901'})).toBeVisible();
 for(const active of await page.getByRole('navigation',{name:'Organisation de mon atelier'}).locator('[aria-pressed=true]').all()){
 const contrast=await active.evaluate(el=>{
  const c=getComputedStyle(el),lum=value=>{const rgb=value.match(/[0-9.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;});return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];};
  const a=lum(c.color),b=lum(c.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
 });expect(contrast).toBeGreaterThanOrEqual(4.5);}
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBeTruthy();
 if(width===390||width===1440)await page.screenshot({path:testInfo.outputPath('mon-atelier-'+width+'.png'),fullPage:true});
});

test('Mon atelier garde les choix si le changement de vue est annulé',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});const section=await openCoordinationPosition(page);await section.locator('summary').filter({hasText:'Débit'}).click();
 await section.getByLabel('Opérateur autorisé').selectOption('synthetic-cut');
 page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('button',{name:'Vue détaillée',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Mon atelier',exact:true})).toBeVisible();await expect(section.getByLabel('Opérateur autorisé')).toHaveValue('synthetic-cut');expect(state.writes).toEqual([]);
});
test('Mon atelier conserve une liste longue et les références longues',async({page})=>{
 const data=Array.from({length:24},(_,i)=>({...makeOrders()[0],id:1000+i,reference:'DOSSIER-SYNTHETIQUE-REFERENCE-LONGUE-'+String(i).padStart(3,'0')}));
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,orders:data});await expect(page.getByRole('article',{name:/Dossier reçu DOSSIER-SYNTHETIQUE/})).toHaveCount(24);
 await page.getByLabel('Rechercher un dossier ou une position').fill('023');await expect(page.getByRole('article',{name:/Dossier reçu DOSSIER-SYNTHETIQUE/})).toHaveCount(1);expect(state.writes).toEqual([]);
});


test('accueil chef : une commande regroupe ses positions et revient sans écriture',async({page},testInfo)=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});
 const home=page.getByRole('region',{name:'Commandes reçues du bureau',exact:true});
 await expect(home.getByRole('article')).toHaveCount(2);
 await expect(home.getByRole('article',{name:'Dossier reçu AT-SYN-901'})).toContainText('2 position(s)');
 await expect(page.getByRole('form',{name:'Affectation Débit'})).toHaveCount(0);
 await page.screenshot({path:testInfo.outputPath('accueil-commandes.png'),fullPage:true});
 await openCoordinationPosition(page);
 await expect(home).toHaveCount(0);
 await page.getByRole('button',{name:'Retour aux commandes',exact:true}).click();
 await expect(home).toBeVisible();expect(state.writes).toEqual([]);
});
test('suivi chef : les opérations restent regroupées par commande',async({page})=>{
 const data=makeOrders();data[0].positions[0].operations[0].assigned_to='synthetic-cut';
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,orders:data});
 await page.getByRole('button',{name:'Équipes et suivi',exact:false}).click();
 const operator=page.getByRole('article',{name:'Suivi de synthetic-cut'});
 const group=operator.locator('details').filter({hasText:'AT-SYN-901'});
 await expect(group).toHaveCount(1);await expect(group.locator('summary')).toContainText('1 opération(s)');
 await expect(group.getByRole('button',{name:/AT-SYN-901/})).not.toBeVisible();
 await group.locator('summary').click();await expect(group.getByRole('button',{name:/AT-SYN-901/})).toBeVisible();expect(state.writes).toEqual([]);
});


test('accueil pragmatique : filtre les postes libres et ouvre directement leur position',async({page})=>{
 const data=makeOrders();data[0].positions[0].operations[0].assigned_to='synthetic-cut';
 data[0].positions.push({id:914,reference:'P-LIBRE',quantity:1,width:600,height:900,operations:[{id:925,station:'CUT',station_name:'Débit',status:'PENDING',assigned_to:null,quantity:1}]});
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,orders:data});
 await page.getByRole('group',{name:'Travail à traiter'}).getByRole('button',{name:/À répartir/}).click();
 await expect(page.getByRole('article',{name:'Dossier reçu AT-SYN-902'})).toHaveCount(0);
 await page.getByRole('article',{name:'Dossier reçu AT-SYN-901'}).getByRole('button',{name:/Attribuer|Organiser cette commande/}).click();
 const section=page.getByRole('region',{name:'Dossier à organiser'});
 await expect(section.locator('details.mmg-coordination-position').filter({hasText:'Position P-LIBRE'})).toHaveAttribute('open','');
 await expect(section.getByLabel('Opérateur de la position')).toBeVisible();expect(state.writes).toEqual([]);
});
for(const width of [1280,390])test('accueil pragmatique : commandes accessibles rapidement à '+width+'px',async({page},testInfo)=>{
 await page.setViewportSize({width,height:width===1280?800:844});const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});
 await expect(page.getByRole('region',{name:'Objectifs de production',exact:true})).toHaveAttribute('data-operator-empty','true');
 const card=page.getByRole('article',{name:'Dossier reçu AT-SYN-901'});const box=await card.boundingBox();expect(box.y).toBeLessThan(width===1280?430:610);
 const action=await card.getByRole('button',{name:/Attribuer|Organiser cette commande/}).boundingBox(),help=await page.getByRole('button',{name:'Ouvrir Aya'}).boundingBox();
 expect(action.x+action.width<=help.x||help.x+help.width<=action.x||action.y+action.height<=help.y||help.y+help.height<=action.y).toBeTruthy();
 await testInfo.attach('mesures-espace',{body:JSON.stringify({viewport:width,firstCommandTop:box.y,cardHeight:box.height,assistantDoesNotCoverAction:true}),contentType:'application/json'});

 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();
 await page.screenshot({path:testInfo.outputPath('accueil-pragmatique-'+width+'.png'),fullPage:true});expect(state.writes).toEqual([]);
});


test('chef : recherche la référence du devis et ne reçoit aucun nom client affiché',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,coordinationIdentities:{901:{client_name:'Atelier Client Fictif',commercial_reference:'DEVIS-SYN-901'}}});
 const card=page.getByRole('article',{name:'Dossier reçu AT-SYN-901'});
 await expect(card.getByRole('heading',{name:'DEVIS-SYN-901'})).toBeVisible();await expect(page.getByText('Atelier Client Fictif',{exact:true})).toHaveCount(0);
 await expect(card).toContainText('DEVIS-SYN-901 · AT-SYN-901');
 await page.getByLabel('Rechercher un dossier ou une position').fill('client fictif');await expect(card).toHaveCount(0);
 await page.getByLabel('Rechercher un dossier ou une position').fill('DEVIS-SYN-901');await expect(card).toBeVisible();
 await card.getByRole('button',{name:'Attribuer le débit'}).click();await expect(page.getByRole('region',{name:'Dossier à organiser'})).toContainText('DEVIS-SYN-901 · AT-SYN-901');
 expect(state.writes).toEqual([]);
});
test('chef : annule la sélection groupée sans fausse alerte ni écriture',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});const section=await openCoordinationPosition(page);
 const form=section.getByRole('form',{name:'Affectation groupée de la position'});await form.getByLabel('Opérateur de la position').selectOption('synthetic-cut');
 await expect(section.getByText('Des choix ne sont pas encore enregistrés.')).toBeVisible();
 await expect(form.getByRole('button',{name:'Attribuer le débit'})).toBeEnabled();
 await form.getByRole('button',{name:'Annuler mes choix'}).click();
 await expect(form.getByLabel('Opérateur de la position')).toHaveValue('');
 await expect(section.getByText('Des choix ne sont pas encore enregistrés.')).toHaveCount(0);
 await expect(form.getByRole('button',{name:'Attribuer le débit'})).toBeDisabled();
 let prompted=false;page.on('dialog',async dialog=>{prompted=true;await dialog.dismiss();});
 await page.getByRole('button',{name:'Vue détaillée',exact:true}).click();await expect(page.getByRole('heading',{name:'Répartition des commandes',exact:true})).toBeVisible();expect(prompted).toBe(false);expect(state.writes).toEqual([]);
});
test('chef : revenir au choix initial efface réellement le brouillon',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});const section=await openCoordinationPosition(page);
 const form=section.getByRole('form',{name:'Affectation groupée de la position'});
 await form.getByLabel('Opérateur de la position').selectOption('synthetic-cut');await expect(section).toContainText('Des choix ne sont pas encore enregistrés.');
 await form.getByLabel('Opérateur de la position').selectOption('');await expect(section.getByText('Des choix ne sont pas encore enregistrés.')).toHaveCount(0);
 await section.locator('summary').filter({hasText:'Débit'}).click();const assignment=section.getByRole('form',{name:'Affectation Débit'});
 await assignment.getByLabel('Opérateur autorisé').selectOption('synthetic-cut');await expect(section).toContainText('Des choix ne sont pas encore enregistrés.');
 await assignment.getByLabel('Opérateur autorisé').selectOption('');await expect(section.getByText('Des choix ne sont pas encore enregistrés.')).toHaveCount(0);
 await expect(assignment.getByRole('button',{name:'Enregistrer l’affectation'})).toBeDisabled();expect(state.writes).toEqual([]);
});
test('chef : annuler une sélection ne masque pas un autre brouillon',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});const section=await openCoordinationPosition(page);
 const group=section.getByRole('form',{name:'Affectation groupée de la position'});await group.getByLabel('Opérateur de la position').selectOption('synthetic-cut');
 await section.locator('summary').filter({hasText:'Débit'}).click();const assignment=section.getByRole('form',{name:'Affectation Débit'});await assignment.getByLabel('Équipe',{exact:true}).fill('Équipe fictive');
 await group.getByRole('button',{name:'Annuler mes choix'}).click();await expect(section).toContainText('Des choix ne sont pas encore enregistrés.');
 await assignment.getByRole('button',{name:'Annuler mes choix'}).click();await expect(section.getByText('Des choix ne sont pas encore enregistrés.')).toHaveCount(0);await expect(assignment.getByLabel('Équipe',{exact:true})).toHaveValue('');expect(state.writes).toEqual([]);
});

for(const width of [1440,1280,768,390,320])test('détail chef : commande puis positions lisibles à '+width+'px',async({page},testInfo)=>{
 await page.setViewportSize({width,height:900});
 const state=await mockWorkshop(page,{compactDetail:true,permissions:['PROD_VIEW','planning:assign'],coordinationIdentities:{901:{client_name:'Entreprise démonstration',commercial_reference:'DEVIS-SYN-901'}}});
 await expect(page.getByRole('region',{name:'Pilotage atelier en direct',exact:true})).not.toBeVisible();
 await expect(page.getByLabel('Opérateur autorisé')).not.toBeVisible();
 await page.getByLabel('Rechercher',{exact:true}).fill('DEVIS-SYN-901');
 const order=page.locator('.mmg-detail-order').filter({hasText:'DEVIS-SYN-901'});
 await order.locator(':scope > summary').click();
 await expect(order.getByRole('heading',{name:'DEVIS-SYN-901',exact:true})).toBeVisible();
 await expect(order.locator('.mmg-detail-position > summary')).toHaveCount(2);
 const position=order.locator('.mmg-detail-position').first();await position.locator(':scope > summary').click();
 await expect(position.getByRole('button',{name:'Agrandir le schéma',exact:true})).toBeVisible();
 await expect(position.locator('.mmg-detail-operation > summary')).toContainText('5 restantes');
 await expect(position.getByLabel('Opérateur autorisé')).not.toBeVisible();
 await position.locator('.mmg-detail-operation > summary').click();
 await expect(position.getByLabel('Opérateur autorisé')).toBeVisible();
 await expect(position.getByLabel('Bilan qualité de l’opération')).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 expect(state.writes).toEqual([]);
 await page.screenshot({path:testInfo.outputPath('detail-'+width+'.png'),fullPage:true});
});
test('détail chef : protège les choix lors du changement de commande et annule sans écriture',async({page})=>{
 const state=await mockWorkshop(page,{compactDetail:true,permissions:['PROD_VIEW','planning:assign']});
 const first=page.locator('.mmg-detail-order').filter({hasText:'AT-SYN-901'});
 const second=page.locator('.mmg-detail-order').filter({hasText:'AT-SYN-902'});
 await first.locator(':scope > summary').focus();await page.keyboard.press('Enter');
 await first.locator('.mmg-detail-position > summary').first().click();
 const form=first.getByRole('form',{name:'Affectation groupée de la position'});
 await form.getByLabel('Opérateur de la position').selectOption('synthetic-cut');
 page.once('dialog',dialog=>dialog.dismiss());await second.locator(':scope > summary').click();
 await expect(first).toHaveAttribute('open','');await expect(form.getByLabel('Opérateur de la position')).toHaveValue('synthetic-cut');
 await form.getByRole('button',{name:'Annuler mes choix',exact:true}).click();
 await expect(first.getByText('Des choix ne sont pas encore enregistrés.',{exact:true})).toHaveCount(0);
 await second.locator(':scope > summary').click();await expect(first).not.toHaveAttribute('open','');await expect(second).toHaveAttribute('open','');
 expect(state.writes).toEqual([]);
});

test('détail chef : refuser le filtrage garde la saisie et accepter abandonne explicitement',async({page})=>{
 const state=await mockWorkshop(page,{compactDetail:true,permissions:['PROD_VIEW','planning:assign']});
 const first=page.locator('.mmg-detail-order').filter({hasText:'AT-SYN-901'});
 await first.locator(':scope > summary').click();await first.locator('.mmg-detail-position > summary').first().click();
 const form=first.getByRole('form',{name:'Affectation groupée de la position'});
 await form.getByLabel('Opérateur de la position').selectOption('synthetic-cut');
 page.once('dialog',dialog=>dialog.dismiss());await page.getByLabel('Rechercher',{exact:true}).fill('introuvable');
 await expect(page.getByLabel('Rechercher',{exact:true})).toHaveValue('');
 await expect(form.getByLabel('Opérateur de la position')).toHaveValue('synthetic-cut');
 page.once('dialog',dialog=>dialog.accept());await page.getByLabel('État',{exact:true}).selectOption('DRAFT');
 await expect(page.getByText('Des choix ne sont pas encore enregistrés.',{exact:true})).toHaveCount(0);
 await page.getByLabel('État',{exact:true}).selectOption('ALL');await expandDetail(page);
 await expect(first.getByRole('form',{name:'Affectation groupée de la position'}).getByLabel('Opérateur de la position')).toHaveValue('');
 expect(state.writes).toEqual([]);
});

test('détail chef : charge les visuels de la commande ouverte seulement',async({page})=>{
 const state=await mockWorkshop(page,{compactDetail:true,permissions:['PROD_VIEW','planning:assign']});
 const before=state.visualRequests.length;
 await expect(page.locator('.mmg-detail-order > article')).toHaveCount(0);
 const order=page.locator('.mmg-detail-order').filter({hasText:'AT-SYN-901'});
 await order.locator(':scope > summary').click();
 await expect.poll(()=>state.visualRequests.length).toBe(before+1);
 await order.locator('.mmg-detail-position > summary').first().click();
 await expect(order.getByRole('button',{name:'Agrandir le schéma',exact:true})).toBeVisible();
 expect(state.visualRequests.every(path=>path==='/v2/workshop/positions/911/visual')).toBe(true);
 expect(state.writes).toEqual([]);
});

test('ateliers : Kanban et liste gardent les commandes mixtes et masquent le client',async({page})=>{
 const orders=makeOrders();orders[0].positions[0].material='PVC';orders[0].positions[1].material='ALU';
 const state=await mockWorkshop(page,{coordination:true,orders,permissions:chiefPermissions});
 await expect(page.getByRole('button',{name:'Kanban',exact:true})).toHaveAttribute('aria-pressed','true');
 const filters=page.getByRole('group',{name:'Atelier de destination'});
 await filters.getByRole('button',{name:/Atelier PVC/}).click();
 const card=page.getByRole('article',{name:'Dossier reçu AT-SYN-901'});await expect(card).toContainText('1 / 2 positions du dossier');await expect(card).toContainText('PVC + ALU');
 await page.getByRole('button',{name:'Liste',exact:true}).click();await expect(card).toBeVisible();
 await filters.getByRole('button',{name:/Atelier ALU/}).click();await expect(card).toContainText('Partie ALU');
 await expect(page.getByText('Démonstration synthétique',{exact:true})).toHaveCount(0);expect(state.writes).toEqual([]);
});
test('commande entière : aperçu et annulation conservent les affectations',async({page})=>{
 const orders=makeOrders();orders[0].positions[0].operations.push({id:922,station:'FIT',station_name:'Assemblage',status:'PENDING',assigned_to:'synthetic-fit',quantity:8,completed_quantity:0});
 const state=await mockWorkshop(page,{coordination:true,orders,permissions:chiefPermissions});await openCoordinationPosition(page);
 await page.getByText('Confier cette commande à un opérateur',{exact:true}).click();const form=page.getByRole('form',{name:'Affectation de la commande entière'});
 await form.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');await form.getByRole('button',{name:'Vérifier la répartition'}).click();
 await expect(form.getByRole('region',{name:'Aperçu de la commande entière'})).toContainText('1 poste(s) à attribuer · 1 conservé(s) · 0 incompatible(s)');
 await expect(form.getByRole('button',{name:'Confirmer l’affectation des postes libres'})).toBeEnabled();
 await form.getByRole('button',{name:'Annuler les choix de commande'}).click();expect(state.writes).toEqual([]);expect(state.orders[0].positions[0].operations[1].assigned_to).toBe('synthetic-fit');
});
test('commande entière : confirmation synthétique attribue seulement les postes libres',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});await openCoordinationPosition(page);await page.getByText('Confier cette commande à un opérateur',{exact:true}).click();const form=page.getByRole('form',{name:'Affectation de la commande entière'});
 await form.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');await form.getByRole('button',{name:'Vérifier la répartition'}).click();await form.getByRole('button',{name:'Confirmer l’affectation des postes libres'}).click();
 await expect(form.getByRole('status')).toContainText('1 poste(s) libre(s) attribué(s)');expect(state.writes).toHaveLength(1);expect(state.writes[0].body.material).toBe('ALL');expect(state.orders[0].positions[0].operations[0].completed_quantity).toBe(3);
});
test('commande entière : incompatibilité empêche la confirmation',async({page})=>{
 const orders=makeOrders();orders[0].positions[0].operations.push({id:922,station:'FIT',station_name:'Assemblage',status:'PENDING',assigned_to:null,quantity:8,completed_quantity:0});
 const state=await mockWorkshop(page,{coordination:true,orders,permissions:chiefPermissions});await openCoordinationPosition(page);await page.getByText('Confier cette commande à un opérateur',{exact:true}).click();const form=page.getByRole('form',{name:'Affectation de la commande entière'});
 await form.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');await form.getByRole('button',{name:'Vérifier la répartition'}).click();await expect(form.getByRole('button',{name:'Confirmer l’affectation des postes libres'})).toBeDisabled();await expect(form).toContainText('Habilitation manquante');expect(state.writes).toEqual([]);
});
test('bureau : client reste visible et Kanban ouvre le dossier complet',async({page})=>{
 const state=await mockWorkshop(page,{roles:['TECHNICO_COMMERCIAL'],permissions:['SALES_EDIT']});await page.getByRole('button',{name:'Kanban',exact:true}).click();
 await expect(page.getByRole('article',{name:'Dossier bureau AT-SYN-901'})).toContainText('Démonstration synthétique');await page.getByRole('article',{name:'Dossier bureau AT-SYN-901'}).getByRole('button',{name:'Ouvrir le dossier complet'}).click();await expect(page.getByRole('article',{name:'Commande AT-SYN-901'})).toBeVisible();expect(state.writes).toEqual([]);
});

test('commande entière : un aperçu périmé doit être vérifié à nouveau',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});await openCoordinationPosition(page);await page.getByText('Confier cette commande à un opérateur',{exact:true}).click();const form=page.getByRole('form',{name:'Affectation de la commande entière'});
 await form.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');await form.getByRole('button',{name:'Vérifier la répartition'}).click();await expect(form.getByRole('button',{name:'Confirmer l’affectation des postes libres'})).toBeEnabled();
 state.orders[0].revision++;await refreshWorkshop(page);await expect(form.getByText('La commande a changé. Vérifiez à nouveau la répartition.')).toBeVisible();await expect(form.getByRole('button',{name:'Confirmer l’affectation des postes libres'})).toBeDisabled();
 await form.getByRole('button',{name:'Vérifier la répartition'}).click();await expect(form.getByRole('button',{name:'Confirmer l’affectation des postes libres'})).toBeEnabled();expect(state.writes).toEqual([]);
});
test('commande entière : réponse incertaine récupérable sans rejouer la mutation',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,assignmentResponseLost:true});await openCoordinationPosition(page);await page.getByText('Confier cette commande à un opérateur',{exact:true}).click();const form=page.getByRole('form',{name:'Affectation de la commande entière'});
 await form.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');await form.getByRole('button',{name:'Vérifier la répartition'}).click();await form.getByRole('button',{name:'Confirmer l’affectation des postes libres'}).click();
 await expect(form.getByRole('button',{name:'Confirmer l’affectation des postes libres'})).toBeDisabled();await form.getByRole('button',{name:'Recharger la page et vérifier les affectations'}).click();await expect(page.getByRole('heading',{name:'Mon atelier',exact:true})).toBeVisible();
 expect(state.writes).toHaveLength(1);expect(state.orders[0].positions[0].operations[0].assigned_to).toBe('synthetic-cut');
});
test('atelier : un changement de matière refusé conserve les choix de commande',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});await openCoordinationPosition(page);await page.getByText('Confier cette commande à un opérateur',{exact:true}).click();const form=page.getByRole('form',{name:'Affectation de la commande entière'});await form.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');
 page.once('dialog',dialog=>dialog.dismiss());await page.getByRole('group',{name:'Atelier de destination'}).getByRole('button',{name:/Atelier ALU/}).click();await expect(form.getByLabel('Opérateur de la commande')).toHaveValue('synthetic-cut');
 await form.getByRole('button',{name:'Annuler les choix de commande'}).click();await page.getByRole('group',{name:'Atelier de destination'}).getByRole('button',{name:/Atelier ALU/}).click();await expect(page.getByRole('heading',{name:'Mon atelier',exact:true})).toBeVisible();expect(state.writes).toEqual([]);
});

for(const width of [1280,390])test('densité : objectifs vides, historique, progression et erreur à '+width+'px',async({page},testInfo)=>{
 await page.setViewportSize({width,height:width===1280?800:844});
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});
 const goals=page.getByRole('region',{name:'Objectifs de production',exact:true});
 await expect(goals).toHaveAttribute('data-operator-empty','true');
 const height=(await goals.boundingBox()).height;expect(height).toBeLessThan(width===1280?110:170);
 for(const button of await goals.getByRole('button').all())expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
 if(width===390)await goals.locator('summary').click();
 await goals.getByRole('button',{name:'Historique',exact:true}).click();
 await expect(goals.getByText('Aucun objectif dans l’historique.',{exact:true})).toBeVisible();
 await goals.getByRole('button',{name:'En cours et à venir',exact:true}).click();
 state.goals=[{id:8,label:'Portes et ensembles fictifs',operator_name:'Opérateur synthétique',station:'Débit',starts_on:'2026-01-01',ends_on:'2099-12-31',completed_quantity:1,target_quantity:4,percent:25,remaining_quantity:3,state:'active',archived:false}];
 await refreshWorkshop(page);
 await expect(goals.getByRole('progressbar')).toHaveAttribute('value','1');
 await expect(goals).not.toHaveAttribute('data-operator-empty','true');
 await expect(goals.locator('p').filter({hasText:/^25 %$/})).toBeVisible();
 await expect(goals.getByText('Pièces bonnes déclarées au poste · Tous types d’ouvrages · Rebuts exclus',{exact:true})).toBeVisible();
 await page.screenshot({path:testInfo.outputPath('objectifs-actifs-'+width+'.png'),fullPage:true});
 state.failGoals=true;await refreshWorkshop(page);
 await expect(goals.getByRole('button',{name:'Réessayer les objectifs',exact:true})).toBeVisible({timeout:15000});
 await expect(goals).not.toHaveAttribute('data-operator-empty','true');
 await expect(goals.getByRole('progressbar')).toHaveAttribute('value','1');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();expect(state.writes).toEqual([]);
});

for(const width of [1280,390])test('responsive bureau dans Mon atelier : première action accessible à '+width+'px',async({page},testInfo)=>{
 const height=width===1280?800:844;await page.setViewportSize({width,height});
 const orders=makeOrders();orders[0].due_date=null;orders[0].positions=orders[0].positions.slice(0,1);
 const state=await mockWorkshop(page,{coordination:true,permissions:['*'],roles:['ADMIN'],orders});
 await page.getByRole('button',{name:'Répartition atelier',exact:true}).click();
 await expect(page.getByRole('region',{name:'Objectifs de production',exact:true})).toHaveAttribute('data-operator-empty','true');
 const card=page.getByRole('article',{name:'Dossier reçu AT-SYN-901'}),box=await card.boundingBox();
 expect(box.y).toBeLessThan(width===1280?500:610);
 const action=await card.getByRole('button',{name:/Attribuer le débit/}).boundingBox();expect(action.y+action.height).toBeLessThanOrEqual(height);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();
 for(const button of await page.locator('.mmg-workshop-header-actions').getByRole('button').all())expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
 await page.locator('details.mmg-coordination-extra-filters>summary').click();await expect(page.getByRole('combobox',{name:'Équipe des tâches',exact:true})).toBeVisible();
 await page.locator('details.mmg-coordination-extra-filters>summary').click();
 await page.screenshot({path:testInfo.outputPath('responsive-bureau-'+width+'.png'),fullPage:true});expect(state.writes).toEqual([]);
});

async function refreshWorkshop(page){
 const options=page.locator('.mmg-chief-mobile-options>summary');
 if(await options.isVisible())await options.click();
 await page.getByRole('button',{name:'Actualiser',exact:true}).click();
}
for(const width of [320,390])test('options mobiles : cartes prioritaires et actions secondaires regroupées à '+width+'px',async({page},testInfo)=>{
 await page.setViewportSize({width,height:844});const orders=makeOrders();orders[0].due_date=null;
 const copy=structuredClone(orders[0]);copy.id=903;copy.reference='AT-SYN-903';copy.positions=copy.positions.map(p=>({...p,id:p.id+100,operations:p.operations.map(t=>({...t,id:t.id+100}))}));orders.push(copy);
 const state=await mockWorkshop(page,{coordination:true,permissions:['*'],roles:['ADMIN'],orders});
 await page.getByRole('button',{name:'Répartition atelier',exact:true}).click();
 const goals=page.getByRole('region',{name:'Objectifs de production',exact:true});await expect(goals).toHaveClass(/mmg-goals-empty-mobile/);
 expect((await goals.boundingBox()).height).toBeLessThan(80);
 const first=page.getByRole('article',{name:'Dossier reçu AT-SYN-901'}),second=page.getByRole('article',{name:'Dossier reçu AT-SYN-903'});
 expect((await first.boundingBox()).y).toBeLessThan(width===320?500:450);expect((await second.boundingBox()).y).toBeLessThan(844);
 const summary=page.locator('.mmg-chief-mobile-options>summary');await expect(summary).toBeVisible();
 await expect(page.getByRole('button',{name:'Vue détaillée',exact:true})).toBeHidden();
 await summary.click();await expect(page.getByRole('button',{name:'Vue détaillée',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Importer un PDF',exact:true})).toBeVisible();
 await page.getByRole('group',{name:'Atelier de destination'}).getByRole('button',{name:/Atelier ALU/}).click();
 await expect(page.locator('.mmg-chief-mobile-options')).not.toHaveAttribute('open','');
 await summary.click();await page.getByRole('group',{name:'Atelier de destination'}).getByRole('button',{name:/Tous les ateliers/}).click();
 await summary.click();await page.getByRole('button',{name:'Actualiser',exact:true}).press('Escape');await expect(summary).toBeFocused();
 await expect(page.locator('.mmg-chief-mobile-options')).not.toHaveAttribute('open','');
 await summary.click();await page.getByRole('heading',{name:'Mon atelier',exact:true}).click();await expect(page.locator('.mmg-chief-mobile-options')).not.toHaveAttribute('open','');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();expect(state.writes).toEqual([]);
 await page.screenshot({path:testInfo.outputPath('options-mobile-'+width+'.png'),fullPage:false});
});
test('options : les commandes secondaires restent directes sur ordinateur',async({page})=>{
 await page.setViewportSize({width:1280,height:800});await mockWorkshop(page,{coordination:true,permissions:['*'],roles:['ADMIN']});await page.getByRole('button',{name:'Répartition atelier',exact:true}).click();
 await expect(page.locator('.mmg-chief-mobile-options')).toBeHidden();await expect(page.getByRole('button',{name:'Vue détaillée',exact:true})).toBeVisible();await expect(page.getByRole('button',{name:'Importer un PDF',exact:true})).toBeVisible();
});

for(const size of [{width:768,height:1024},{width:1024,height:768},{width:844,height:390},{width:1180,height:820}])test('options tablette et paysage : cartes et menu accessibles à '+size.width+'x'+size.height,async({page},testInfo)=>{
 await page.setViewportSize(size);
 const state=await mockWorkshop(page,{coordination:true,permissions:['*'],roles:['ADMIN']});
 await page.getByRole('button',{name:'Répartition atelier',exact:true}).click();
 const goals=page.getByRole('region',{name:'Objectifs de production',exact:true});await expect(goals).toHaveClass(/mmg-goals-empty-mobile/);
 const card=page.getByRole('article',{name:'Dossier reçu AT-SYN-901'});await expect(card).toBeVisible();
 expect((await card.boundingBox()).y).toBeLessThan(size.height===390?340:450);
 const summary=page.locator('.mmg-chief-mobile-options>summary');await expect(summary).toBeVisible();
 await expect(page.getByRole('button',{name:'Vue détaillée',exact:true})).toBeHidden();
 await summary.click();await expect(page.getByRole('button',{name:'Importer un PDF',exact:true})).toBeVisible();
 const menu=page.locator('.mmg-chief-mobile-options-content');const box=await menu.boundingBox();expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(size.width);expect(box.y+box.height).toBeLessThanOrEqual(size.height);
 await page.getByRole('button',{name:'Actualiser',exact:true}).press('Escape');await expect(summary).toBeFocused();
 await goals.locator('summary').click();await goals.getByRole('button',{name:'Historique',exact:true}).click();await expect(goals.getByText('Aucun objectif dans l’historique.',{exact:true})).toBeVisible();
 await goals.getByRole('button',{name:'En cours et à venir',exact:true}).click();await goals.locator('summary').click();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();expect(state.writes).toEqual([]);
 await page.screenshot({path:testInfo.outputPath('options-tablet-landscape-'+size.width+'.png'),fullPage:false});
});


for(const width of [1920,768])test(`blocage chef : motif, confirmation et état partagé à ${width}px`,async({page})=>{
 await page.setViewportSize({width,height:width===768?1024:1080});const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions});
 const section=await openCoordinationPosition(page);await section.locator('summary').filter({hasText:'Débit'}).click();
 await section.getByRole('button',{name:'Bloquer l’opération',exact:true}).click();const form=section.getByRole('form',{name:'Blocage chef Débit',exact:true});
 await expect(form.getByRole('button',{name:'Confirmer le blocage',exact:true})).toBeDisabled();
 await form.getByLabel('Motif du blocage',{exact:true}).fill('Contrôle qualité entièrement fictif');
 await form.getByRole('button',{name:'Confirmer le blocage',exact:true}).click();
 await expect(section.getByText('Contrôle qualité entièrement fictif',{exact:true})).toBeVisible();await expect(section.getByRole('button',{name:'Lever le blocage',exact:true})).toBeVisible();
 expect(state.writes).toHaveLength(1);expect(state.writes[0].path).toBe('/v2/workshop/tasks/921/block');expect(state.orders[0].positions[0].operations[0].completed_quantity).toBe(3);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
test('blocage chef : réponse incertaine garde le même identifiant et le motif',async({page})=>{
 const state=await mockWorkshop(page,{coordination:true,permissions:chiefPermissions,blockFailure:true});const section=await openCoordinationPosition(page);await section.locator('summary').filter({hasText:'Débit'}).click();
 await section.getByRole('button',{name:'Bloquer l’opération',exact:true}).click();const form=section.getByRole('form',{name:'Blocage chef Débit'});await form.getByLabel('Motif du blocage').fill('Test fictif de réponse perdue');await form.getByRole('button',{name:'Confirmer le blocage',exact:true}).click();
 await expect(form.getByRole('button',{name:'Réessayer le blocage',exact:true})).toBeVisible();await expect(form.getByLabel('Motif du blocage')).toBeDisabled();state.blockFailure=false;await form.getByRole('button',{name:'Réessayer le blocage',exact:true}).click();await expect(section.getByRole('button',{name:'Lever le blocage',exact:true})).toBeVisible();expect(state.writes[0].body).toEqual(state.writes[1].body);
});
test('blocage chef : lecture seule sans action de blocage',async({page})=>{
 await mockWorkshop(page,{coordination:true,permissions:['PROD_VIEW']});const section=await openCoordinationPosition(page);await section.locator('summary').filter({hasText:'Débit'}).click();await expect(section.getByRole('button',{name:'Bloquer l’opération',exact:true})).toHaveCount(0);
});

for(const scope of ['position','chantier']){
 test('affectation au même poste : '+scope+' et affectation existante conservée',async({page},info)=>{
  const orders=makeOrders();const original=orders[0].positions[0];
  orders[0].positions=[0,1,2,3].map(n=>({...structuredClone(original),id:911+n,reference:'P-SYN-0'+(n+1),operations:[{...structuredClone(original.operations[0]),id:921+n,assigned_to:n===0?'synthetic-helper':null}]}));
  const state=await mockWorkshop(page,{coordination:true,orders,permissions:chiefPermissions});await openCoordinationPosition(page);
  await page.getByText('Affecter des positions à un même poste',{exact:true}).click();
  const form=page.getByRole('form',{name:'Affectation par poste du chantier',exact:true});
  await form.getByLabel('Poste du lot',{exact:true}).selectOption('CUT');await form.getByLabel('Opérateur du poste',{exact:true}).selectOption('synthetic-cut');
  await expect(form.getByRole('checkbox',{name:/Position P-SYN-01/})).toBeDisabled();
  if(scope==='chantier')await form.getByRole('button',{name:'Sélectionner toutes les positions libres',exact:true}).click();
  else await form.getByRole('checkbox',{name:/Position P-SYN-02/}).check();
  await form.getByRole('button',{name:'Vérifier cette affectation',exact:true}).click();await expect(form.getByRole('region',{name:'Vérification de l’affectation au poste'})).toBeVisible();expect(state.writes).toEqual([]);
  await form.getByRole('button',{name:'Confirmer l’affectation à ce poste',exact:true}).click();await expect(form.getByRole('status')).toContainText(scope==='chantier'?'3 position(s)':'1 position(s)');
  expect(state.writes).toHaveLength(1);expect(state.writes[0].body.task_ids).toEqual(scope==='chantier'?[922,923,924]:[922]);
  expect(state.orders[0].positions.map(p=>p.operations[0].completed_quantity)).toEqual([3,3,3,3]);
  expect(state.orders[0].positions[0].operations[0].assigned_to).toBe('synthetic-helper');
  await page.screenshot({path:info.outputPath('station-assignment-'+scope+'-synthetic.png'),fullPage:true});
 });
}

test('pilote ACIER : filtre acier et répartition ciblée côté chef', async ({page}) => {
    const orders = makeOrders();
    orders[0].positions[0].material = 'ACIER';
    orders[0].positions[1].material = 'ALU';
    const state = await mockWorkshop(page, { coordination: true, orders, permissions: chiefPermissions });
    const filters = page.getByRole('group', { name: 'Atelier de destination' });
    await filters.getByRole('button', { name: /Atelier ACIER/ }).click();
    const card = page.getByRole('article', { name: 'Dossier reçu AT-SYN-901' });
    await expect(card).toContainText('1 / 2 positions du dossier');
    await expect(card).toContainText('ACIER');
    await openCoordinationPosition(page);
    await page.getByText('Confier cette commande à un opérateur', { exact: true }).click();
    const form = page.getByRole('form', { name: 'Affectation de la commande entière' });
    await form.getByLabel('Périmètre d’affectation').selectOption('ACIER');
    await form.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');
    await form.getByRole('button', { name: 'Vérifier la répartition' }).click();
    await expect(form.getByRole('region', { name: 'Aperçu de la commande entière' })).toContainText('ACIER');
    expect(state.previews.at(-1).material).toBe('ACIER');
    expect(state.writes).toEqual([]);
});

test('pilote ACIER : le Bureau peut confirmer le matériau dans le PDF', async ({page}) => {
    await mockWorkshop(page, { roles: ['TECHNICO_COMMERCIAL'], permissions: ['SALES_EDIT'] });
    const source = 'c'.repeat(64);
    let confirmed;
    await page.route('**/v2/workshop-imports/**', route => {
        if (route.request().url().endsWith('/preview')) return route.fulfill({ json: {
            source_id: source, reference: 'DEV-SYN-ACIER', client_name: 'CLIENT FICTIF', warnings: [],
            positions: [{ quantity: 2, width: 900, height: 1100, material: null,
                color: 'RAL 7016', system_type: 'SYN', reference: 'A1', description: 'Cadre de recette', source_page: 1 }],
        } });
        if (route.request().url().endsWith('/confirm')) {
            confirmed = route.request().postDataJSON();
            return route.fulfill({ status: 201, json: { ...makeOrders()[1], reference: 'DEV-SYN-ACIER' } });
        }
        return route.abort();
    });
    await page.getByRole('button', { name: 'Importer un PDF', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer un dossier atelier' });
    await dialog.getByLabel('PDF de commande (10 Mo maximum)').setInputFiles({
        name: 'pilote-acier.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4'),
    });
    await dialog.getByRole('button', { name: 'Extraire et prévisualiser' }).click();
    const material = dialog.getByRole('combobox', { name: 'Matériau / atelier', exact: true });
    await material.selectOption({ label: 'Acier' });
    await expect(material).toHaveValue('ACIER');
    await dialog.getByRole('button', { name: 'Enregistrer le brouillon', exact: true }).click();
    await expect.poll(() => confirmed?.positions[0]?.material).toBe('ACIER');
});

test('pilote VOLET ROULANT : filtre volet roulant et répartition ciblée côté chef', async ({page}) => {
    const orders = makeOrders();
    orders[0].positions[0].material = 'VOLET_ROULANT';
    orders[0].positions[1].material = 'ALU';
    const state = await mockWorkshop(page, { coordination: true, orders, permissions: chiefPermissions });
    const filters = page.getByRole('group', { name: 'Atelier de destination' });
    await filters.getByRole('button', { name: /Atelier VOLET ROULANT/ }).click();
    const card = page.getByRole('article', { name: 'Dossier reçu AT-SYN-901' });
    await expect(card).toContainText('1 / 2 positions du dossier');
    await expect(card).toContainText(/VOLET[ _]ROULANT/);
    await openCoordinationPosition(page);
    await page.getByText('Confier cette commande à un opérateur', { exact: true }).click();
    const form = page.getByRole('form', { name: 'Affectation de la commande entière' });
    await form.getByLabel('Périmètre d’affectation').selectOption('VOLET_ROULANT');
    await form.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');
    await form.getByRole('button', { name: 'Vérifier la répartition' }).click();
    await expect(form.getByRole('region', { name: 'Aperçu de la commande entière' })).toContainText(/VOLET[ _]ROULANT/);
    expect(state.previews.at(-1).material).toBe('VOLET_ROULANT');
    expect(state.writes).toEqual([]);
});

test('pilote VOLET ROULANT : le Bureau peut confirmer le matériau dans le PDF', async ({page}) => {
    await mockWorkshop(page, { roles: ['TECHNICO_COMMERCIAL'], permissions: ['SALES_EDIT'] });
    const source = 'c'.repeat(64);
    let confirmed;
    await page.route('**/v2/workshop-imports/**', route => {
        if (route.request().url().endsWith('/preview')) return route.fulfill({ json: {
            source_id: source, reference: 'DEV-SYN-VOLET', client_name: 'CLIENT FICTIF', warnings: [],
            positions: [{ quantity: 2, width: 900, height: 1100, material: null,
                color: 'RAL 7016', system_type: 'SYN', reference: 'A1', description: 'Cadre de recette', source_page: 1 }],
        } });
        if (route.request().url().endsWith('/confirm')) {
            confirmed = route.request().postDataJSON();
            return route.fulfill({ status: 201, json: { ...makeOrders()[1], reference: 'DEV-SYN-VOLET' } });
        }
        return route.abort();
    });
    await page.getByRole('button', { name: 'Importer un PDF', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Importer un dossier atelier' });
    await dialog.getByLabel('PDF de commande (10 Mo maximum)').setInputFiles({
        name: 'pilote-volet-roulant.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4'),
    });
    await dialog.getByRole('button', { name: 'Extraire et prévisualiser' }).click();
    const material = dialog.getByRole('combobox', { name: 'Matériau / atelier', exact: true });
    await material.selectOption({ label: 'Volet roulant' });
    await expect(material).toHaveValue('VOLET_ROULANT');
    await dialog.getByRole('button', { name: 'Enregistrer le brouillon', exact: true }).click();
    await expect.poll(() => confirmed?.positions[0]?.material).toBe('VOLET_ROULANT');
});

for (const viewport of [{width:2560,height:1440}, {width:1024,height:768}]) {
    test(`chef ALU dédié : dossier, affectation simple et lot à ${viewport.width}`, async ({page}, info) => {
        await page.setViewportSize(viewport);
        const orders = makeOrders();
        const original = orders[0].positions[0];
        const positions = [0, 1, 2].map(n => ({
            ...structuredClone(original),
            id:911+n, reference:'ALU-' + n,
            operations:[{...structuredClone(original.operations[0]),id:921+n}],
        }));
        positions[0].operations.push({...structuredClone(original.operations[0]), id:940, station:'NEXT', station_name:'Usinage'});
        orders[0].positions = [...positions, {...structuredClone(original), id:950, reference:'PVC-MIXTE', material:'PVC',
            operations:[{...structuredClone(original.operations[0]),id:951}]}];
        orders.push({...structuredClone(orders[0]), id:960, reference:'PVC-SEUL', positions:[orders[0].positions.at(-1)]});
        const state = await mockWorkshop(page, {coordination:true, orders, permissions:chiefPermissions, stations:['CUT'], heading:'Mon atelier · ALU',
            operatorResources:[{username:'synthetic-cut',full_name:'Opérateur débit fictif',stations:['CUT','NEXT']}]});
        await expect(page.getByRole('group',{name:'Travail à traiter'}).getByRole('button',{name:/À répartir/})).toHaveAttribute('aria-pressed','true');
        await expect(page.getByRole('article',{name:'Dossier reçu PVC-SEUL'})).toHaveCount(0);
        await expect(page.getByRole('group',{name:'Atelier de destination'})).toHaveCount(0);
        await page.screenshot({path:info.outputPath('chef-alu-dossiers.png')});
        await page.getByRole('article',{name:'Dossier reçu AT-SYN-901'}).getByRole('button',{name:'Affecter les tâches'}).click();
        const detail = page.getByRole('region',{name:'Dossier à organiser'});
        const modes = detail.getByRole('group',{name:'Mode d’affectation'});
        const oneMode = modes.getByRole('button',{name:'Affecter une tâche',exact:true});
        const groupedMode = modes.getByRole('button',{name:'Affecter plusieurs positions',exact:true});
        const orderMode = modes.getByRole('button',{name:'Affecter par commande',exact:true});
        await expect(oneMode).toHaveAttribute('aria-pressed','true');
        for (const button of [oneMode, groupedMode, orderMode]) {
            const bounds = await button.boundingBox();
            expect(bounds.height).toBeGreaterThanOrEqual(52);
            expect(bounds.y).toBe((await oneMode.boundingBox()).y);
        }
        await expect(detail.getByLabel('Position à répartir')).toHaveValue('911');
        await expect(detail.getByRole('option',{name:'PVC-MIXTE',exact:true})).toHaveCount(0);
        await expect(detail.getByRole('button',{name:'Choisir Débit',exact:true})).toHaveAttribute('aria-pressed','true');
        const single = detail.getByRole('form',{name:'Affectation Débit',exact:true});
        await single.getByLabel('Opérateur autorisé').selectOption('synthetic-cut');
        await expect(single.getByLabel('Équipe',{exact:true})).toBeHidden();
        const advancedOptions = single.getByRole('button',{name:'Options avancées',exact:true});
        await advancedOptions.click();
        await expect(advancedOptions).toHaveAttribute('aria-expanded','true');
        await expect(single.getByLabel('Équipe',{exact:true})).toBeVisible();
        await advancedOptions.click();
        await expect(single).toContainText('Débit → Opérateur débit fictif');
        expect(state.writes).toEqual([]);
        const saveButton = single.getByRole('button',{name:'Enregistrer l’affectation'});
        const saveBounds = await saveButton.boundingBox();
        expect(saveBounds.height).toBeGreaterThanOrEqual(44);
        expect(saveBounds.y + saveBounds.height).toBeLessThanOrEqual(viewport.height);
        await page.screenshot({path:info.outputPath('chef-alu-affectation.png')});
        await single.getByRole('button',{name:'Enregistrer l’affectation'}).click();
        await expect(single.getByRole('status')).toContainText('Affectation enregistrée');
        await expect(detail.getByRole('button',{name:'Choisir Débit',exact:true})).toHaveAttribute('aria-pressed','true');
        await orderMode.click();
        await expect(orderMode).toHaveAttribute('aria-pressed','true');
        await expect(single).toBeHidden();
        const orderForm = detail.getByRole('form',{name:'Affectation de la commande entière'});
        await expect(orderForm).toBeVisible();
        await expect(orderForm).toContainText('Affectation limitée à l’atelier ALU');
        await orderForm.getByLabel('Opérateur de la commande').selectOption('synthetic-cut');
        await oneMode.click();
        await expect(orderForm).toBeHidden();
        await orderMode.click();
        await expect(orderForm.getByLabel('Opérateur de la commande')).toHaveValue('synthetic-cut');
        await orderForm.getByRole('button',{name:'Annuler les choix de commande'}).click();
        expect(state.writes).toHaveLength(1);
        await groupedMode.click();
        await expect(groupedMode).toHaveAttribute('aria-pressed','true');
        await expect(orderForm).toBeHidden();
        const lot = detail.getByRole('form',{name:'Affectation par poste du chantier'});
        await lot.getByLabel('Poste du lot').selectOption('CUT');
        await lot.getByLabel('Opérateur du poste').selectOption('synthetic-cut');
        await expect(lot.getByRole('checkbox',{name:/ALU-0/})).toBeDisabled();
        await lot.getByRole('button',{name:'Sélectionner toutes les positions libres'}).click();
        await lot.getByRole('button',{name:'Vérifier cette affectation'}).click();
        await expect(lot.getByRole('region',{name:'Vérification de l’affectation au poste'})).toContainText('2 positions · Débit → Opérateur débit fictif');
        expect(state.writes).toHaveLength(1);
        await expect(lot.getByRole('checkbox',{name:/ALU-1/})).toBeHidden();
        const confirm = lot.getByRole('button',{name:'Confirmer l’affectation à ce poste',exact:true});
        const confirmBounds = await confirm.boundingBox();
        expect(confirmBounds.height).toBeGreaterThanOrEqual(44);
        expect(confirmBounds.y + confirmBounds.height).toBeLessThanOrEqual(viewport.height);
        await page.screenshot({path:info.outputPath('chef-alu-lot.png')});
        await lot.getByRole('button',{name:'Modifier mes choix',exact:true}).click();
        await expect(lot.getByRole('checkbox',{name:/ALU-1/})).toBeChecked();
        await lot.getByRole('button',{name:'Vérifier cette affectation',exact:true}).click();
        await confirm.click();
        await expect(lot.getByRole('status')).toContainText('2 position(s)');
        expect(state.writes[1].body.task_ids).toEqual([922,923]);
        expect(state.orders[0].positions.at(-1).operations[0].assigned_to).toBeNull();
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });
}

test('chef sans atelier unique : la vue simplifiée garde le choix de l’atelier', async ({page}) => {
    const state = await mockWorkshop(page, {coordination:true, guided:true, permissions:chiefPermissions});
    await expect(page.getByRole('group',{name:'Travail à traiter'}).getByRole('button',{name:/À répartir/})).toHaveAttribute('aria-pressed','true');
    await expect(page.getByRole('combobox',{name:'Atelier',exact:true})).toHaveValue('ALL');
    await page.getByRole('combobox',{name:'Atelier',exact:true}).selectOption('ALU');
    await expect(page.getByRole('heading',{name:'Mon atelier · ALU',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Vue classique',exact:true}).click();
    await expect(page.getByRole('button',{name:'Kanban',exact:true})).toHaveAttribute('aria-pressed','true');
    expect(state.writes).toEqual([]);
});

test('chef ALU : les tâches sont cliquables et le brouillon suit sa position', async ({page}) => {
    await page.setViewportSize({width:1024,height:768});
    const orders = makeOrders();
    const position = orders[0].positions[0];
    position.reference = 'BAT A';
    position.operations = [
        {...position.operations[0], assigned_to:'synthetic-cut', available_quantity:1},
        {...position.operations[0], id:925, station:'NEXT', station_name:'Usinage', available_quantity:0},
    ];
    orders[0].positions = [position, {...structuredClone(position), id:916, reference:'BAT B',
        operations:[{...structuredClone(position.operations[0]),id:926,assigned_to:null}]}];
    const state = await mockWorkshop(page, {coordination:true, permissions:chiefPermissions, orders, stations:['CUT'], heading:'Mon atelier · ALU'});
    await page.getByRole('article',{name:'Dossier reçu AT-SYN-901'}).getByRole('button',{name:'Affecter les tâches'}).click();
    const detail = page.getByRole('region',{name:'Dossier à organiser'});
    await expect(detail.getByRole('button',{name:'Choisir Débit',exact:true})).toHaveAttribute('aria-pressed','true');
    await expect(detail.getByRole('form',{name:'Affectation Débit',exact:true}).getByLabel('Opérateur autorisé')).toHaveValue('synthetic-cut');
    await detail.getByRole('button',{name:'Choisir Usinage',exact:true}).click();
    await expect(detail.getByRole('form',{name:'Affectation Usinage'})).toContainText('Aucun opérateur habilité');
    await detail.getByLabel('Position à répartir').selectOption({label:'BAT B'});
    const form = detail.getByRole('form',{name:'Affectation Débit',exact:true});
    await form.getByLabel('Opérateur autorisé').selectOption('synthetic-cut');
    await detail.getByLabel('Position à répartir').selectOption({label:'BAT A'});
    await detail.getByLabel('Position à répartir').selectOption({label:'BAT B'});
    await expect(form.getByLabel('Opérateur autorisé')).toHaveValue('synthetic-cut');
    expect(state.writes).toEqual([]);
});

test('chef ALU : partage de 10 pièces entre deux opérateurs habilités', async ({page},info) => {
    await page.setViewportSize({width:1024,height:768});
    const orders = makeOrders();
    const position = orders[0].positions[0];
    position.quantity = 10;
    Object.assign(position.operations[0], {quantity:10,completed_quantity:0,available_quantity:10});
    const state = await mockWorkshop(page, { coordination:true, orders, permissions:chiefPermissions,
        stations:['CUT'], heading:'Mon atelier · ALU' });
    await page.getByRole('article',{name:'Dossier reçu AT-SYN-901'}).getByRole('button',{name:'Affecter les tâches'}).click();
    await page.getByRole('button',{name:'Répartir les pièces entre opérateurs',exact:true}).click();
    const form = page.getByRole('form',{name:'Répartition des pièces entre opérateurs'});
    await form.getByRole('combobox',{name:'Opérateur 1',exact:true}).selectOption('synthetic-cut');
    await form.getByRole('combobox',{name:'Opérateur 2',exact:true}).selectOption('synthetic-helper');
    await form.getByLabel('Pièces pour l’opérateur 1',{exact:true}).fill('6');
    await form.getByLabel('Pièces pour l’opérateur 2',{exact:true}).fill('5');
    const save = form.getByRole('button',{name:'Enregistrer la répartition des pièces'});
    await expect(save).toBeDisabled();
    await form.getByLabel('Pièces pour l’opérateur 2',{exact:true}).fill('4');
    await expect(save).toBeEnabled();
    await save.click();
    await expect(form.getByText('Répartition enregistrée.',{exact:true})).toBeVisible();
    await expect(form.getByRole('region',{name:'Résultats par opérateur'})).toContainText('0 / 6 bonnes');
    await expect(form.getByRole('region',{name:'Résultats par opérateur'})).toContainText('0 / 4 bonnes');
    expect(state.writes[0].body.shares).toEqual([{operator:'synthetic-cut',quantity:6},{operator:'synthetic-helper',quantity:4}]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
    await page.screenshot({path:info.outputPath('chef-repartition-6-4.png')});
});


test('chef ALU : les pièces disponibles sont distinctes du reste à produire', async ({page}) => {
    await page.setViewportSize({width:1024,height:768});
    const orders = makeOrders();
    const position = orders[0].positions[0];
    position.quantity = 10;
    const cut = {...position.operations[0], station_name:'Débit ALU', quantity:10, completed_quantity:5};
    position.operations = [cut,
        {...cut, id:925, station:'NEXT', station_name:'Usinage ALU', completed_quantity:0, available_quantity:5},
        {...cut, id:926, station:'FIT', station_name:'Assemblage ALU', completed_quantity:0, available_quantity:0},
    ];
    const state = await mockWorkshop(page, {coordination:true, permissions:chiefPermissions, orders, stations:['CUT'], heading:'Mon atelier · ALU'});
    await page.getByRole('article',{name:'Dossier reçu AT-SYN-901'}).getByRole('button',{name:'Affecter les tâches'}).click();
    const detail = page.getByRole('region',{name:'Dossier à organiser'});
    await expect(detail.getByRole('button',{name:'Choisir Usinage ALU'})).toContainText('5 pièces disponibles');
    await expect(detail.getByRole('button',{name:'Choisir Assemblage ALU'})).toContainText('0 pièce disponible');
    await expect(detail.getByRole('button',{name:'Choisir Débit ALU'})).not.toContainText('disponible');
    await detail.getByRole('button',{name:'Choisir Usinage ALU'}).click();
    const form = detail.getByRole('form',{name:'Affectation Usinage ALU'});
    await expect(form.getByText('5 pièces disponibles',{exact:true})).toBeVisible();
    await expect(form.getByRole('button',{name:'Enregistrer l’affectation'})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(1024);
    expect(state.writes).toEqual([]);
});

test('bureau : le débit terminé est distinct du chantier en cours', async ({page}) => {
    const [order, draft] = makeOrders();
    order.status = 'IN_PROGRESS';
    const position = order.positions[0];
    const cut = {...position.operations[0], station:'ALU_DEBIT', station_name:'Débit ALU', status:'DONE', completed_quantity:8};
    const machining = {...cut, id:922, station:'ALU_USINAGE', station_name:'Usinage ALU', status:'IN_PROGRESS', completed_quantity:2};
    position.operations = [cut, machining];
    const partial = {...order, id:903, reference:'AT-SYN-PARTIEL', positions:[position, {
        ...position, id:914, reference:'P-SYN-03', operations:[{...cut, id:924, status:'PENDING', completed_quantity:0}],
    }]};
    const noCut = {...order, id:904, reference:'AT-SYN-SANS-DEBIT', positions:[{...position, operations:[machining]}]};
    const state = await mockWorkshop(page, {roles:['TECHNICO_COMMERCIAL'], permissions:['SALES_EDIT','PROD_VIEW'],
        orders:[order,partial,noCut,draft]});
    const card = page.getByRole('article',{name:'Commande AT-SYN-901',exact:true});
    await expect(card.getByText('En cours',{exact:true})).toBeVisible();
    await expect(card.getByText('Débit terminé',{exact:true})).toBeVisible();
    for (const reference of ['AT-SYN-PARTIEL','AT-SYN-SANS-DEBIT','AT-SYN-902']) {
        await expect(page.getByRole('article',{name:'Commande '+reference,exact:true}).getByText('Débit terminé')).toHaveCount(0);
    }
    await page.getByRole('button',{name:'Kanban',exact:true}).click();
    await expect(page.getByRole('article',{name:'Dossier bureau AT-SYN-901',exact:true}).getByText('Débit terminé',{exact:true})).toBeVisible();
    await expect(page.getByRole('article',{name:'Dossier bureau AT-SYN-PARTIEL',exact:true}).getByText('Débit terminé')).toHaveCount(0);
    expect(state.writes).toEqual([]);
});


test('MOMO responsable PVC et Pliage peut affecter une tâche dans son espace PVC', async ({ page }, info) => {
    const orders = makeOrders().slice(0, 1);
    orders[0].positions = [{ ...orders[0].positions[0], material: 'PVC' }];
    const state = await mockWorkshop(page, {
        orders, coordination: true, guided: true, permissions: [], roles: ['WORKSHOP_PVC_PLIAGE_LEAD'],
        stations: ['AUTRES_PLIAGE'], heading: 'Mon atelier · PVC', pvcResponsibles: ['MOMO'],
        operatorResources: [{ username: 'operateur-pvc', full_name: 'Opérateur PVC fictif', stations: ['CUT'] }],
    });
    await expect(page).toHaveURL(/\/atelier\/pvc$/);
    await expect(page.getByText('Responsable PVC : MOMO')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Atelier de destination' })).toHaveCount(0);
    await page.goto('/stock');
    await expect(page).toHaveURL(/\/atelier\/pvc$/);
    await page.getByRole('article', { name: 'Dossier reçu AT-SYN-901' }).getByRole('button', { name: 'Affecter les tâches' }).click();
    const form = page.getByRole('form', { name: 'Affectation Débit', exact: true });
    await form.getByLabel('Opérateur autorisé').selectOption('operateur-pvc');
    await form.getByRole('button', { name: 'Enregistrer l’affectation' }).click();
    await expect(form.getByRole('status')).toContainText('Affectation enregistrée');
    expect(state.writes[0].body.assigned_to).toBe('operateur-pvc');
    await page.screenshot({path: info.outputPath('momo-affectation-pvc.png'), fullPage: true});
    await page.getByRole('button', { name: 'Atelier Pliage', exact: true }).click();
    await expect(page).toHaveURL(/\/atelier\/pliage$/);
    await expect(page.getByText('Créer une tâche de pliage')).toBeVisible();
});
