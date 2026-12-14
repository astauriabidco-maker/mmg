import React from 'react';
import { pieceCount } from '../utils/workshopRelay';
import { isBlocked, isClosed } from '../utils/workshopSignals';

export default function WorkshopAvailablePieces({ operation }) {
    const quantity = operation.available_quantity;
    if (!Number.isInteger(quantity) || quantity < 0 || isClosed(operation.status) || isBlocked(operation.status)) {
        return null;
    }

    return <strong className="inline-block w-fit max-w-full rounded-md bg-[var(--accent-wash)] px-2 py-1 text-sm font-bold text-[var(--accent-ink)]">
        {pieceCount(quantity)} {quantity > 1 ? 'disponibles' : 'disponible'}
    </strong>;
}
