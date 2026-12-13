import { expect, test } from '@playwright/test';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
const visual = '/v2/workshop/positions/20/visual';

for (const [width, height] of [[2560, 1440], [2560, 1358], [1920, 1080], [1366, 768], [1024, 768]]) {
    test(`PVC croquis, characteristics and cut lines fit at ${width} × ${height}`, async ({page}) => {
        await page.setViewportSize({width, height});
        await page.addInitScript(() => {
            for (const [key, value] of Object.entries({
                token: 'synthetic-recipe', username: 'test-pvc', role: 'OPERATOR', roles: JSON.stringify(['OPERATOR']),
                stations: JSON.stringify([{code: 'PVC_DEBIT', display_name: 'Débit PVC'}]),
                permissions: JSON.stringify(['PROD_VIEW', 'planning:start']),
            })) localStorage.setItem(key, value);
        });
        const requested = [];
        const line = {reference:'PF',designation:'Profil fictif de rénovation',color:'BL',quantity:2,length:'925,0',angles:'45° / 45°',marker:'T'};
        await page.routeWebSocket(/\/ws\//, () => {});
        await page.route('**/api/**', route => {
            const url = new URL(route.request().url());
            if (url.pathname === '/api' + visual) {
                if (url.searchParams.has('part')) requested.push(url.searchParams.get('part'));
                return route.fulfill({ contentType: 'image/png', body: png });
            }
            const json = url.pathname.endsWith('/workshop/tasks') ? [{
                id:21, order_id:3, order_reference:'FICTIF-PVC', internal_order_reference:'AT-F',
                position_id:20, position_reference:'P1', station:'PVC_DEBIT', station_name:'Débit PVC',
                assigned_to:'test-pvc', status:'READY', material:'PVC', position_type:'FABRICATION',
                width:840, height:1380, quantity:1, available_quantity:1, completed_quantity:0, visual_url:visual,
                scrap_quantity:0, active_seconds:0, machine_seconds:0, system_type:'SYSTÈME DE MENUISERIE AVANCÉ', color:'Blanc fictif',
                operator_sheet: {
                    views:{front:visual + '?part=front'},
                    specs:{
                        opening:'Oscillo-battante à 2 vantaux', finish:'Blanc fictif',
                        handle:'Hauteur 220 mm', other_dimensions:'Carré court · réf. de recette',
                        glazing:'2 × double vitrage · ép. 28 mm', glazing_detail:'311 × 1242 mm par vitrage',
                        performance:'Ug 1,1 W/(m²·K) · Sg 0,63',
                    },
                    pvc:{
                        opening_detail:'Ouvrant à droite', frame:'Dormant fictif · 4 côtés', frame_detail:'Aile de rénovation 40 mm',
                        window_performance:'Fenêtre complète · Uw 1,4 W/(m²·K)',
                        hardware_group:'OB 2 vantaux · ferrage fictif', hardware_detail:'Crémone OB 741008 · crémone de semi-fixe 792015',
                        corner:'Têtière avec galet', corner_detail:'1 prévu au devis',
                        ventilation:'1 grille 15 m³/h', ventilation_detail:'Réf. fictive',
                        note:'Petits-bois dans le vitrage', note_position:'À 400 mm du haut', note_detail:'Largeur 26 mm · consigne du devis',
                        profile_source:'Fiche de fabrication fictive · page 5', design:'Conception fictive',
                        measurements:Array.from({length:3},(_,i)=>({...line,reference:'COTE-' + i})),
                        cuts:Array.from({length:11},(_,i)=>({...line,reference:'DEBIT-' + i})),
                        fittings:Array.from({length:38},(_,i)=>({reference:'PIECE-' + i,designation:'Pièce fictive',color:'BL',quantity:2,unit:'pièce'})),
                    },
                },
            }] : [];
            return route.fulfill({json});
        });
        await page.goto('/workshop/tasks');
        const trigger = page.getByRole('button',{name:'Voir le croquis et les caractéristiques'});
        await expect(trigger).toBeVisible();
        expect(requested).toEqual([]);
        await trigger.click();
        const sheet = page.getByRole('dialog',{name:'Position P1',exact:true});
        await expect(sheet.getByRole('img',{name:'Croquis coté',exact:true})).toBeVisible();
        await expect(sheet.getByText('À 400 mm du haut')).toBeVisible();
        await expect(sheet.getByText('311 × 1242 mm par vitrage')).toBeVisible();
        await expect(sheet.getByRole('table', {name:'Cotes de feuillure et débit PVC'})).toBeHidden();
        await expect(sheet.getByRole('button',{name:'Voir le débit',exact:true})).toBeVisible();
        expect(requested).toEqual(['front']);
        const check = await sheet.evaluate(el => {
            const checkOverflow = node => [node.scrollWidth - node.clientWidth,node.scrollHeight - node.clientHeight];
            const outside = [...el.querySelectorAll('.top button,.workspace img,.workspace h3,.workspace dt,.workspace dd,.workspace small,.workspace button')]
                .filter(node => node.closest('dialog') === el)
                .filter(node => {
                    const item = node.getBoundingClientRect();
                    const frame = (node.closest('.specs, .technical') || el).getBoundingClientRect();
                    return item.width <= 0 || item.height <= 0 ||
                        item.left < frame.left || item.top < frame.top ||
                        item.right > Math.min(frame.right, innerWidth) || item.bottom > Math.min(frame.bottom, innerHeight);
                }).map(node => node.textContent || node.alt);
            return {sheet:checkOverflow(el), specs:checkOverflow(el.querySelector('.specs')), technical:checkOverflow(el.querySelector('.technical')),outside};
        });
        expect(check).toEqual({sheet:[0,0],specs:[0,0],technical:[0,0],outside:[]});
        const croquis = sheet.getByRole('img',{name:'Croquis coté',exact:true});
        const planRect = await croquis.boundingBox();
        const specsRect = await sheet.getByRole('region', {name:'Caractéristiques'}).boundingBox();
        expect(planRect.x + planRect.width).toBeLessThan(specsRect.x);
        expect(planRect.height).toBeGreaterThan(height * 0.65);
        await sheet.getByRole('button',{name:'Voir le débit',exact:true}).click();
        const cutDialog = page.getByRole('dialog',{name:'Débit et cotes de feuillure',exact:true});
        await expect(cutDialog.locator('tbody tr:not(.table-section)')).toHaveCount(14);
        expect(await cutDialog.evaluate(el => {
            const content = el.querySelector('.cut');
            const lastRow = content.querySelector('tbody:last-child tr:last-child').getBoundingClientRect();
            const returnButton = el.querySelector('button').getBoundingClientRect();
            return el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth &&
                content.scrollHeight === content.clientHeight && content.scrollWidth === content.clientWidth &&
                lastRow.bottom <= content.getBoundingClientRect().bottom && lastRow.bottom < innerHeight &&
                returnButton.height >= 44 && returnButton.top >= 0 && returnButton.bottom < innerHeight;
        })).toBe(true);
        await cutDialog.getByRole('button',{name:'Revenir à la fiche'}).click();
        await expect(croquis).toBeVisible();
        await sheet.getByRole('button',{name:'Ouvrir la nomenclature complète'}).click();
        const parts = page.getByRole('dialog',{name:'Nomenclature · position P1'});
        await expect(parts.locator('tbody tr')).toHaveCount(38);
        if (height >= 1358) {
            expect(await parts.evaluate(el => el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth)).toBe(true);
        }
        await parts.getByRole('button',{name:'Revenir à la fiche'}).click();
        await sheet.getByRole('button',{name:'Agrandir le croquis'}).click();
        await expect(page.getByRole('dialog',{name:'Croquis coté',exact:true})).toBeVisible();
    });
}
