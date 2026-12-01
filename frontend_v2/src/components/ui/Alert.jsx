import React from 'react';

export default function Alert({
    tone = 'info',
    title,
    description,
    actions,
    announcement = true,
    className = '',
    children,
    ...props
}) {
    const assertive = tone === 'error' || announcement === 'assertive';

    return (
        <div
            {...props}
            className={`mmg-alert mmg-alert--${tone} ${className}`}
            role={announcement ? (assertive ? 'alert' : 'status') : undefined}
        >
            {title && <p className="mmg-alert__title">{title}</p>}
            {description && <p>{description}</p>}
            {children}
            {actions && <div className="mmg-alert__actions">{actions}</div>}
        </div>
    );
}
