import { expect, test } from '@playwright/test';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
const visual = '/v2/workshop/positions/20/visual';

for (const [width, height] of [[2560, 1440], [2560, 1358], [1366, 768], [1024, 768]]) {
    test(`ALU croquis, characteristics and separate cuts fit at ${width} × ${height}`, async ({page}) => {
        await page.setViewportSize({width, height});
        await page.addInitScript(() => {
            for (const [key, value] of Object.entries({
                token: 'synthetic-recipe', username: 'test-alu', role: 'OPERATOR', roles: JSON.stringify(['OPERATOR']),
                stations: JSON.stringify([{code: 'ALU_DEBIT', display_name: 'Débit ALU'}]),
                permissions: JSON.stringify(['PROD_VIEW', 'planning:start']),
            })) localStorage.setItem(key, value);
        });
        const requested = [];
        await page.routeWebSocket(/\/ws\//, () => {});
        await page.route('**/api/**', route => {
            const url = new URL(route.request().url());
            if (url.pathname === '/api' + visual) {
                if (url.searchParams.has('part')) requested.push(url.searchParams.get('part'));
                return route.fulfill({ contentType: 'image/png', body: png });
            }
            const json = url.pathname.endsWith('/workshop/tasks') ? [{
                id: 21, order_id: 3, order_reference: 'FICTIF-01', internal_order_reference: 'AT-3',
                position_id: 20, position_reference: 'P1', station: 'ALU_DEBIT', station_name: 'Débit ALU',
                assigned_to: 'test-alu', status: 'READY', material: 'ALU', position_type: 'FABRICATION',
                width: 1010, height: 2100, quantity: 1, available_quantity: 1, completed_quantity: 0,
                scrap_quantity: 0, active_seconds: 0, machine_seconds: 0, visual_url: visual,
                system_type: 'Gamme fictive', color: 'RAL standard',
                bureau_spec: {opening: 'Ouverture extérieure · plan en vue extérieure'},
                operator_sheet: {
                    views: Object.fromEntries(['front','vertical','horizontal'].map(key => [key, visual + '?part=' + key])),
                    specs: {
                        variant: 'Variante fictive', opening: '1 vantail ouvrant vers l’extérieur · DIN gauche',
                        finish: 'Finition de recette', handle: 'Hauteur de poignée 1050 mm',
                        other_dimensions: 'Passage libre 829 mm', glazing: '1 × double vitrage',
                        glazing_detail: '771 × 1361 mm · ép. 28 mm · Ug 1,1 W/(m²·K)',
                        panel: '1 × panneau de 28 mm', panel_detail: '771 × 492 mm · Ug 0,8 W/(m²·K)',
                        performance: 'Uw 1,8 W/(m²·K)',
                        hardware: ['1 × Poignée de tirage 45° · inox mat · 400 mm', '1 × Bandeau ventouse · noir', '2 × Paumelles à 2 lames à clamer · gauche · noires', '1 × Pièce de réglage'],
                    },
                },
            }] : [];
            return route.fulfill({json});
        });
        await page.goto('/workshop/tasks');
        const trigger = page.getByRole('button', {name:'Voir le croquis et les caractéristiques'});
        await expect(trigger).toBeVisible();
        expect(requested).toEqual([]);
        await trigger.click();
        const sheet = page.getByRole('dialog',{name:'Position P1',exact:true});
        const plan = sheet.getByRole('img', {name:'Croquis coté', exact:true});
        const details = sheet.getByRole('region', {name:'Caractéristiques'});
        const cutsButton = details.getByRole('button', {name:'Voir les coupes', exact:true});
        await expect(plan).toBeVisible();
        await expect(details.getByText('Finition de recette')).toBeVisible();
        await expect(details.getByText('Paumelles à 2 lames', {exact:false})).toBeVisible();
        await expect(sheet.getByText('Plan en vue extérieure')).toBeVisible();
        expect(requested).toEqual(['front']);
        await expect(sheet.getByRole('img', {name:/Coupe [AB]/})).toHaveCount(0);
        expect(await sheet.evaluate(el => {
            const nodes = [...el.querySelectorAll('.top button, .workspace img, .workspace button, .workspace dt, .workspace dd')];
            return el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth &&
                nodes.every(node => {
                    const r = node.getBoundingClientRect();
                    const frame = (node.closest('.specs, .technical') || el).getBoundingClientRect();
                    return r.width > 0 && r.height > 0 && r.left >= frame.left && r.top >= frame.top &&
                        r.right <= Math.min(frame.right, innerWidth) && r.bottom <= Math.min(frame.bottom, innerHeight);
                });
        })).toBe(true);
        const planRect = await plan.boundingBox();
        expect(planRect.x + planRect.width).toBeLessThan((await details.boundingBox()).x);
        expect(planRect.height).toBeGreaterThan(height * 0.65);
        await sheet.getByRole('button', {name:'Agrandir le croquis', exact:true}).click();
        const planZoom = page.getByRole('dialog', {name:'Croquis coté', exact:true});
        await expect(planZoom.getByRole('img', {name:'Croquis coté', exact:true})).toBeVisible();
        await planZoom.getByRole('button', {name:'Revenir à la fiche', exact:true}).click();
        await cutsButton.click();
        const cuts = page.getByRole('dialog', {name:'Coupes de la position', exact:true});
        for (const name of ['Coupe A–A', 'Coupe B–B']) {
            await expect(cuts.getByRole('img', {name, exact:true})).toBeVisible();
        }
        expect(requested.sort()).toEqual(['front', 'horizontal', 'vertical']);
        expect(await cuts.evaluate(el => {
            const frame = el.getBoundingClientRect();
            return el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight &&
                [...el.querySelectorAll('button, img')].every(node => {
                    const r = node.getBoundingClientRect();
                    return r.width > 0 && r.height > 0 && r.left >= frame.left && r.top >= frame.top &&
                        r.right <= Math.min(frame.right, innerWidth) && r.bottom <= Math.min(frame.bottom, innerHeight);
                });
        })).toBe(true);
        for (const cut of ['A–A', 'B–B']) {
            await cuts.getByRole('button', {name:'Agrandir ' + cut, exact:true}).click();
            const zoom = page.getByRole('dialog', {name:'Coupe ' + cut, exact:true});
            await expect(zoom.getByRole('img', {name:'Coupe ' + cut, exact:true})).toBeVisible();
            await zoom.getByRole('button', {name:'Revenir aux coupes', exact:true}).click();
            await expect(cuts).toBeVisible();
        }
        await cuts.getByRole('button', {name:'Revenir à la fiche', exact:true}).click();
        await expect(cuts).toBeHidden();
        await expect(plan).toBeVisible();
        await sheet.getByRole('button', {name:'Retour à la tâche', exact:true}).click();
        await expect(sheet).toBeHidden();
    });
}
