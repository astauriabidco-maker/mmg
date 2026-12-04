import React,{useId} from 'react';
import {workshopColumns,workshopColumn} from '../utils/workshopCoordination';

export default function WorkshopBoard({orders,renderOrder,bureau=false}) {
 const id=useId();
 const columns=bureau?workshopColumns:[...workshopColumns.filter(column=>column.key!=='bureau'),workshopColumns.find(column=>column.key==='bureau')];
 return <div className="mmg-workshop-kanban" aria-label="Commandes en Kanban">{columns.filter(column=>!['bureau','cancelled'].includes(column.key)||orders.some(order=>workshopColumn(order)===column.key)).map(column=>{
  const items=orders.filter(order=>workshopColumn(order)===column.key);
  return <section key={column.key} className={"mmg-workshop-column"+(items.length?'':' is-empty')} aria-labelledby={id+'-'+column.key}><h3 id={id+'-'+column.key}>{column.label} <span>{items.length}</span></h3>{items.length?<ol>{items.map(order=><li key={order.id}>{renderOrder(order)}</li>)}</ol>:<p className="mmg-coordination-secondary">Aucune commande</p>}</section>;
 })}</div>;
}
