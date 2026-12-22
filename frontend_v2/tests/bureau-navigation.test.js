import test from 'node:test';
import assert from 'node:assert/strict';
import { canAccessManagerView, getDefaultManagerView, getDefaultPathForUser } from '../src/utils/roleNavigation.js';

test('office-only editor reaches the already authorized workshop dossier route', () => {
    const user={role:'BUREAU_SYN',permissions:['SALES_EDIT']};
    assert.equal(canAccessManagerView(user,'workshop-dispatch'),true);
    assert.equal(getDefaultManagerView(user),'workshop-dispatch');
    assert.equal(getDefaultPathForUser(user),'/manager?view=workshop-dispatch');
});

test('technico-commercial keeps CRM when its existing view permission is present', () => {
    const user={role:'TECHNICO_COMMERCIAL',permissions:['SALES_VIEW','SALES_EDIT']};
    assert.equal(getDefaultManagerView(user),'crm');
    assert.equal(getDefaultPathForUser(user),'/manager?view=crm');
});

test('workshop lead keeps coordination and operator reaches personal tasks', () => {
    assert.equal(getDefaultPathForUser({role:'WORKSHOP_LEAD',permissions:['PROD_VIEW']}),'/manager?view=workshop-dispatch');
    assert.equal(getDefaultPathForUser({role:'OPERATOR',permissions:['PROD_VIEW'],stations:['ALU_DEBIT']}),'/workshop/tasks');
    assert.equal(getDefaultManagerView({role:'OPERATOR',permissions:['PROD_VIEW']}),null);
});

test('a profile without office permission gains no manager access', () => {
    const user={role:'UNKNOWN_SYN',permissions:[]};
    assert.equal(canAccessManagerView(user,'workshop-dispatch'),false);
    assert.equal(getDefaultManagerView(user),null);
});

for (const role of ['OPERATOR', 'DEBIT_OPERATOR', 'QUALITY_CONTROLLER']) {
    test(`${role} reaches personal tasks regardless of station shape`, () => {
        for (const stations of [[], ['ALU_DEBIT'], [{ code: 'PVC_DEBIT' }]]) {
            assert.equal(getDefaultPathForUser({role, permissions:['PROD_VIEW'], stations}), '/workshop/tasks');
        }
    });
}
test('secondary operator role reaches tasks without granting permissions', () => {
    assert.equal(getDefaultPathForUser({role:'OTHER_SYN',roles:['OPERATOR'],permissions:['PROD_VIEW']}),'/workshop/tasks');
    assert.equal(getDefaultPathForUser({role:'OPERATOR',permissions:[],stations:['ALU_DEBIT']}),'/dashboard/ALU_DEBIT');
});
test('higher priority roles retain their destinations', () => {
    assert.equal(getDefaultPathForUser({role:'OPERATOR',roles:['ADMIN'],permissions:['PROD_VIEW']}),'/manager');
    assert.equal(getDefaultPathForUser({role:'OPERATOR',roles:['WORKSHOP_LEAD'],permissions:['PROD_VIEW']}),'/manager?view=workshop-dispatch');
    assert.equal(getDefaultPathForUser({role:'MAGASINIER',roles:['OPERATOR'],permissions:['PROD_VIEW','STOCK_VIEW']}),'/stock/dashboard');
});

for (const role of ['ADMIN', 'SUPER_ADMIN', 'MANAGER']) {
    test(role + ' defaults to Mon Bureau only with the required permission', () => {
        for (const permission of ['SALES_EDIT', '*']) {
            const user = {role, permissions: [permission]};
            assert.equal(getDefaultPathForUser(user), '/bureau');
            assert.equal(getDefaultManagerView(user), 'atelier-production');
        }
        assert.equal(getDefaultPathForUser({role, permissions: ['SALES_VIEW']}), '/manager');
        assert.equal(getDefaultPathForUser({role}), '/manager');
    });
}

test('scoped workshop routes still take precedence over office permissions', () => {
    for (const [role, home] of [
        ['WORKSHOP_ALU_LEAD', '/atelier/alu'],
        ['WORKSHOP_ACIER_LEAD', '/atelier/acier'],
        ['WORKSHOP_PVC_PLIAGE_LEAD', '/atelier/pvc'],
        ['WORKSHOP_PLIAGE_LEAD', '/atelier/pliage'],
    ]) {
        assert.equal(getDefaultPathForUser({role, roles:['MANAGER'], permissions:['*']}), home);
    }
});

test('sales, finance and stock keep their own landing pages', () => {
    assert.equal(getDefaultPathForUser({role:'SALES',permissions:['SALES_EDIT']}), '/crm');
    assert.equal(getDefaultPathForUser({role:'FINANCE',permissions:['ACC_VIEW']}), '/manager?view=accounting');
    assert.equal(getDefaultPathForUser({role:'CHEF_STOCK',permissions:['STOCK_VIEW']}), '/stock/dashboard');
});
