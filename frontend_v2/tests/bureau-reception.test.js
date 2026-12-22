import test from 'node:test';
import assert from 'node:assert/strict';
import {receptionRows} from '../src/utils/receptionRows.js';

const row={id:1,reference:'ALU',client_name:'Maison',status:'DRAFT',positions:[{reference:'A12',quantity:2,material:'ALU'}]};
test('Only drafts and active technical holds are listed once',()=>{
 const held={...row,status:'IN_PROGRESS',positions:[{...row.positions[0],technical_hold:{reasons:['Ferrure']},operations:[{technical_hold:true}]}]};
 const rows=receptionRows([held,{...held,status:'CANCELLED'},{...held,status:'DONE'},{...row,status:'IN_PROGRESS'}]);
 assert.equal(rows.length,1);
 assert.equal(rows[0].detail,'Ferrure');
 assert.deepEqual(rows[0].affected,['A12']);
 assert.ok(rows[0].search.includes('a12'));
});
test('No inferred authorization from incomplete snapshots',()=>{
 const rows=receptionRows([row,{...row,bureau_blocker_count:0},{...row,bureau_blocker_count:3}]);
 assert.deepEqual(rows.map(x=>x.stage),['resume','check','fix']);
});

