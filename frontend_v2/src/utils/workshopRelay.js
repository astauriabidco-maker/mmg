import { isBlocked, isClosed, isRunning, operationCanStart } from './workshopSignals.js';

export const stationLabel = task => task.station_name || task.station;
export const relayOwner = task => task.split_assignment ? 'Quantités réparties' : task.assigned_to || task.team;
export const canAssignTogether = task => ['PENDING', 'PAUSED'].includes(task.status) &&
    !relayOwner(task) && !task.participant_usernames?.length;

export const lotPositions = (tasks, task) => tasks.filter(position =>
    (position.order_id ?? position.order_reference) === (task.order_id ?? task.order_reference) &&
    position.station === task.station);
export const canStartInLot = task => ['PENDING', 'PAUSED'].includes(task.status) &&
    Number(task.available_quantity) > 0 && !task.machine_running && !task.split_assignment &&
    !task.participant_usernames?.length && !task.active_lot;

export function relayStatus(task) {
    if (task.status === 'CANCELLED') return 'Annulée';
    if (isClosed(task.status)) return 'Terminée';
    if (isBlocked(task.status)) return 'Blocage à traiter';
    if (task.machine_running) return 'Cycle machine';
    if (isRunning(task.status)) return 'En cours';
    if (task.available_quantity === 0) return 'Attente de pièces';
    if (operationCanStart(task)) return relayOwner(task) ? 'Prête à démarrer' : 'Pièces prêtes sans opérateur';
    return 'En attente';
}
