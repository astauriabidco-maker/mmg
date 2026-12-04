import test from 'node:test';
import assert from 'node:assert/strict';
import {coordinationRows,positionSummary,teamRows,assignmentFingerprint,coordinationPriority,tasksByOrder,orderGuidance,sortCoordinationOrders,assignmentAction,positionsForWorkshop,ordersForWorkshop,materialsForOrder,workshopColumn} from '../src/utils/workshopCoordination.js';
const orders=()=>[{id:1,reference:'AT-SYN',status:'TO_ASSIGN',positions:[{id:2,reference:'S1',quantity:2,operations:[{id:11,status:'PENDING',assigned_to:'alice',team:'PVC',quantity:2,completed_quantity:0,station:'CUT'},{id:12,status:'PENDING',assigned_to:null,quantity:2,completed_quantity:0,station:'WELD'}]},{id:3,reference:'S2',quantity:1,operations:[{id:13,status:'ISSUE',assigned_to:'bob',team:'ALU',quantity:1,station:'FIT'}]}]}];
test('la synthèse conserve affectations et compte séparément ouvrages et opérations',()=>{const data=orders(),before=structuredClone(data);assert.deepEqual(positionSummary(data[0]),{positions:2,quantity:3,operations:3,open:3,unassigned:1,assigned:2,running:0,blocked:1});assert.deepEqual(data,before);});
test('les brouillons et historiques ne sont pas du travail en cours',()=>{const data=orders();assert.equal(coordinationRows([...data,{...data[0],status:'DRAFT'},{...data[0],status:'DONE'}]).length,3);});
test('le filtre équipe respecte les tâches sans inventer de présence',()=>{const people=[{username:'alice',stations:['CUT']},{username:'bob',stations:['FIT']},{username:'chef',stations:[]}];assert.equal(teamRows(orders(),people,'PVC').length,1);const all=teamRows(orders(),people);assert.equal(all[0].active.length,0);assert.equal(all[2].assigned.length,0);assert.equal(all[1].blocked.length,1);});
test('les participants actifs restent reliés au responsable',()=>{const data=orders();Object.assign(data[0].positions[0].operations[0],{status:'IN_PROGRESS',participant_usernames:['bob'],active_operators:[{username:'alice'},{username:'bob'}]});const all=teamRows(data,[{username:'alice',stations:[]},{username:'bob',stations:[]}]);assert.equal(all[0].active.length,1);assert.equal(all[1].active.length,1);});
test('une affectation concurrente invalide le brouillon, une quantité seule ne le fait pas',()=>{const task=orders()[0].positions[0].operations[0];assert.notEqual(assignmentFingerprint(task),assignmentFingerprint({...task,assigned_to:'bob'}));assert.equal(assignmentFingerprint(task),assignmentFingerprint({...task,completed_quantity:1}));});
test('les priorités conservent leurs valeurs métier',()=>{assert.equal(coordinationPriority(25),'Normale');assert.equal(coordinationPriority(7),'Niveau 7');});

test('les tâches sont regroupées par commande sans perdre de poste',()=>{const rows=coordinationRows(orders());const extra={...rows[0],order:{id:99,reference:'AT-SYN-99'}};const groups=tasksByOrder([...rows,extra]);assert.equal(groups.length,2);assert.equal(groups[0].rows.length,3);assert.equal(groups[1].rows.length,1);assert.equal(groups.flatMap(g=>g.rows).length,4);});

test('le guidage ouvre un blocage avant un poste libre',()=>{const order=orders()[0];const guide=orderGuidance(order);assert.equal(guide.kind,'blocked');assert.equal(guide.targetPositionId,3);});
test('le guidage cible une position libre sans toucher aux affectations',()=>{const order=orders()[0];order.positions[1].operations[0].status='DONE';const before=structuredClone(order);assert.equal(orderGuidance(order).targetPositionId,2);assert.deepEqual(order,before);});
test('le tri place blocages puis répartition avant les dossiers organisés',()=>{const blocked=orders()[0];const assigned={...blocked,id:8,positions:[{id:8,quantity:1,operations:[{status:'PENDING',assigned_to:'alice'}]}]};const free={...assigned,id:9,positions:[{id:9,quantity:1,operations:[{status:'PENDING',assigned_to:null}]}]};const input=[assigned,free,blocked];assert.deepEqual(sortCoordinationOrders(input).map(o=>o.id),[1,9,8]);assert.equal(input[0].id,8);});
test('un dossier sans poste ou en brouillon ne promet pas une répartition',()=>{assert.equal(orderGuidance({status:'DRAFT',positions:[]}).kind,'bureau');assert.equal(orderGuidance({status:'TO_ASSIGN',positions:[]}).kind,'check');});

test('le libellé nomme le poste unique sans inventer une station',()=>{assert.equal(assignmentAction([{station_name:'Assemblage PVC'}]),'Attribuer l’assemblage');assert.equal(assignmentAction([{station_name:'Soudure PVC'}]),'Attribuer la soudure');assert.equal(assignmentAction([{station_name:'Poste spécial'}]),'Attribuer le poste : Poste spécial');assert.equal(assignmentAction([{},{}]),'Affecter les postes libres');});

test('la séparation matière conserve la commande canonique et les positions hors périmètre',()=>{
 const order={id:1,status:'TO_ASSIGN',positions:[{id:1,material:'PVC',quantity:1,operations:[]},{id:2,material:'ALU',quantity:2,operations:[]}]};const before=structuredClone(order);
 assert.equal(positionsForWorkshop(order,'PVC').length,1);assert.equal(ordersForWorkshop([order],'ALU').length,1);assert.deepEqual(materialsForOrder(order),['PVC','ALU']);assert.deepEqual(order,before);
});
test('le Kanban dérive les états sans modifier les opérations',()=>{
 const base={status:'TO_ASSIGN',positions:[{operations:[{status:'PENDING',assigned_to:null}]}]};assert.equal(workshopColumn(base),'assign');
 assert.equal(workshopColumn({...base,positions:[{operations:[{status:'ISSUE'},{status:'IN_PROGRESS'}]}]}),'blocked');
 assert.equal(workshopColumn({...base,positions:[{operations:[{status:'IN_PROGRESS',assigned_to:'a'}]}]}),'running');
 assert.equal(workshopColumn({...base,positions:[{operations:[{status:'PENDING',assigned_to:'a'}]}]}),'assigned');
 assert.equal(workshopColumn({...base,status:'DONE'}),'done');
});
