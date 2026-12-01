import React, { cloneElement } from 'react';

export default function FormField({ controlId, label, description, error, children, className = '' }) {
    const helpId = description ? `${controlId}-help` : undefined;
    const errorId = error ? `${controlId}-error` : undefined;
    const describedBy = [children.props['aria-describedby'], helpId, errorId].filter(Boolean).join(' ') || undefined;

    return (
        <div className={`mmg-field ${className}`}>
            <label className="mmg-field__label" htmlFor={controlId}>{label}</label>
            {cloneElement(children, {
                id: controlId,
                'aria-describedby': describedBy,
                'aria-invalid': error ? true : children.props['aria-invalid'],
            })}
            {description && <p className="mmg-field__help" id={helpId}>{description}</p>}
            {error && <p className="mmg-field__error" id={errorId}>{error}</p>}
        </div>
    );
}
