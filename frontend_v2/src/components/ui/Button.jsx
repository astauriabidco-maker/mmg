import React, { forwardRef } from 'react';

const Button = forwardRef(function Button({
    type = 'button',
    variant = 'primary',
    busy = false,
    disabled = false,
    className = '',
    children,
    ...props
}, ref) {
    return (
        <button
            {...props}
            ref={ref}
            type={type}
            disabled={disabled || busy}
            aria-busy={busy || undefined}
            className={`mmg-button mmg-button--${variant} ${className}`}
        >
            {children}
        </button>
    );
});

export default Button;
