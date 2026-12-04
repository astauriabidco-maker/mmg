import { expect, test } from '@playwright/test';

// Synthetic login only: no real account, PIN, order or backend is used.
async function mockLogin(page, denied = false) {
    const writes = [];
    await page.routeWebSocket(/\/ws\//, socket => socket.close());
    await page.route('**/*', async route => {
        const request = route.request();
        if (!['fetch', 'xhr'].includes(request.resourceType())) return route.continue();
        const path = new URL(request.url()).pathname.replace(/^\/api/, '');
        const reply = (body, status = 200) => route.fulfill({status, contentType:'application/json',body:JSON.stringify(body)});
        if (path === '/token' && request.method() === 'POST') {
            expect(request.postData()).toContain('operator-synthetic');
            return denied ? reply({detail:'Invalid credentials'},401) : reply({access_token:'synthetic-login-token',role:'OPERATOR',roles:['OPERATOR'],stations:['ALU_DEBIT'],permissions:['PROD_VIEW']});
        }
        if (request.method() !== 'GET') writes.push(path);
        if (path === '/v2/workshop/tasks') {
            expect(new URL(request.url()).searchParams.get('mine')).toBe('true');
            return reply([]);
        }
        return reply([]);
    });
    return writes;
}
async function login(page) {
    await page.goto('/login');
    await page.getByLabel('Identifiant', {exact:true}).fill('operator-synthetic');
    for (const digit of ['1','2','3','4']) await page.getByRole('button',{name:digit,exact:true}).click();
    await page.getByRole('button',{name:'CONNEXION',exact:true}).click();
}
test('PIN login opens personal tasks, persists on reload and default entry', async ({page}) => {
    const writes = await mockLogin(page);
    await login(page);
    await expect(page).toHaveURL(/\/workshop\/tasks$/);
    await expect(page.getByRole('heading',{name:'Mes tâches opérateur',exact:true})).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading',{name:'Mes tâches opérateur',exact:true})).toBeVisible();
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/workshop\/tasks$/);
    expect(writes).toEqual([]);
});
test('rejected PIN stays on login', async ({page}) => {
    await mockLogin(page,true);
    await login(page);
    await expect(page.getByText('Identifiants incorrects',{exact:true})).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
});
