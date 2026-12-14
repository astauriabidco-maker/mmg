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

export const pieceCount = quantity => quantity + (quantity > 1 ? ' pièces' : ' pièce');

export function recordedPieces({ quantity, scrap_quantity: scrap = 0 }) {
    return [
        quantity > 0 && (pieceCount(quantity) + (quantity > 1 ? ' bonnes' : ' bonne')),
        scrap > 0 && (scrap + (scrap > 1 ? ' rebuts' : ' rebut')),
    ].filter(Boolean).join(' · ') || 'Aucune pièce déclarée';
}

export function productionReceipt(task, declaration, operator) {
    const share = task?.quantity_shares?.find(row => row.operator === operator);
    const remaining = share?.remaining_quantity ?? task?.remaining_quantity ??
        (task?.quantity != null && task?.completed_quantity != null ? Math.max(0, task.quantity - task.completed_quantity) : null);
    const next = task?.next_operation;
    const available = next?.available_quantity;
    const finished = share ? 'Votre part est terminée' : 'Position terminée';
    return [
        recordedPieces(task?.production_report ?? declaration),
        remaining === 0 && finished,
        remaining > 0 && (pieceCount(remaining) + ' à faire' + (share ? ' sur votre part' : '')),
        isBlocked(task?.status) && 'Contrôle du chef requis',
        Number.isInteger(available) && stationLabel(next) && (stationLabel(next) + ' : ' + pieceCount(available) + (available > 1 ? ' disponibles' : ' disponible')),
    ].filter(Boolean).join(' · ');
}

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
