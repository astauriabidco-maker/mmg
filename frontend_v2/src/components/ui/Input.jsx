import React, { forwardRef } from 'react';

const Input = forwardRef(function Input({ invalid, describedBy, className = '', ...props }, ref) {
    return (
        <input
            {...props}
            ref={ref}
            aria-invalid={invalid || props['aria-invalid'] || undefined}
            aria-describedby={[describedBy, props['aria-describedby']].filter(Boolean).join(' ') || undefined}
            className={`mmg-input ${className}`}
        />
    );
});

export default Input;
