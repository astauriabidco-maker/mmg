import { expect, test } from '@playwright/test';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
const visual = '/v2/workshop/positions/20/visual';

test('approved operator sheet shows the three drawings and enriched specs without scrolling at 2560 × 1440', async ({page}) => {
    await page.setViewportSize({width: 2560, height: 1440});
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
            operator_sheet: {
                views: Object.fromEntries(['front','vertical','horizontal'].map(key => [key, visual + '?part=' + key])),
                specs: {
                    variant: 'Variante fictive', opening: '1 vantail ouvrant vers l’extérieur · DIN gauche',
                    finish: 'Finition de recette', handle: 'Hauteur de poignée 1050 mm',
                    other_dimensions: 'Passage libre 829 mm', glazing: '1 × double vitrage',
                    glazing_detail: '771 × 1361 mm · ép. 28 mm · Ug 1,1 W/(m²·K)',
                    panel: '1 × panneau de 28 mm', panel_detail: '771 × 492 mm · Ug 0,8 W/(m²·K)',
                    performance: 'Uw 1,8 W/(m²·K)',
                    hardware: ['1 × Poignée de tirage', '1 × Bandeau ventouse', '2 × Paumelles gauche', '1 × Pièce de réglage'],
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
    for (const name of ['Croquis coté','Coupe A–A','Coupe B–B']) {
        await expect(sheet.getByRole('img',{name,exact:true})).toBeVisible();
    }
    await expect(sheet.getByText('Finition de recette')).toBeVisible();
    await expect(sheet.getByText('Paumelles gauche')).toBeVisible();
    expect(requested.sort()).toEqual(['front','horizontal','vertical']);
    expect(await sheet.evaluate(el => {
        const fit = node => {
            const r = node.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
        };
        return el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth &&
            [...el.querySelectorAll('.workspace img,.workspace button,.workspace dt,.workspace dd')].every(fit);
    })).toBe(true);
    await sheet.getByRole('button',{name:'Agrandir A–A',exact:true}).click();
    const zoom = page.getByRole('dialog',{name:'Coupe A–A',exact:true});
    await expect(zoom).toBeVisible();
    await zoom.getByRole('button',{name:'Revenir à la fiche'}).click();
    await sheet.getByRole('button',{name:'Retour à la tâche'}).click();
    await expect(sheet).toBeHidden();
});
