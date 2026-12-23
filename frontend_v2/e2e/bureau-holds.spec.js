import {test,expect} from '@playwright/test';

test('Bureau — retenues du brouillon puis blocages actifs uniquement',async({page})=>{
  await page.addInitScript(()=>Object.entries({role:'ADMIN',roles:'["ADMIN"]',username:'demo',token:'fictif',permissions:'["*"]'}).forEach(([k,v])=>localStorage.setItem(k,v)));
  const positions=Array.from({length:6},(_,i)=>({id:i+1,reference:String(i+1).padStart(3,'0'),quantity:i<2?2:1,material:'ALU',operations:[]}));
  const rows=['006','005','002','002','009'].map(reference=>({reference,defer_technical_validation:true}));
  const order={id:1,reference:'ALU-DEMO',revision:3,status:'DRAFT',priority:25,positions,bureau_review:{review:{positions:rows}}};
  await page.route('**/v2/**',route=>{
    const path=new URL(route.request().url()).pathname;
    return route.fulfill({json:path.endsWith('/workshop/orders/1')?order:path.endsWith('/workshop/orders')?[order]:[]});
  });
  await page.goto('/bureau?file=all&dossier=1&tab=3');
  const held=page.getByText(/^\d+ · Blocage technique$/);
  await expect(held).toHaveText(['002','005','006'].map(n=>n+' · Blocage technique'));
  await expect(page.getByText(/3 position\(s\) sous blocage technique/)).toBeVisible();
  order.status='IN_PROGRESS';
  positions[4].technical_hold={reasons:['Contrôle ferrure']};
  await page.reload();
  await expect(held).toHaveText(['005 · Blocage technique']);
  await expect(page.getByText('Contrôle ferrure')).toBeVisible();
  delete positions[4].technical_hold;
  await page.reload();
  await expect(page.getByText(/0 position\(s\) sous blocage technique/)).toBeVisible();
});
