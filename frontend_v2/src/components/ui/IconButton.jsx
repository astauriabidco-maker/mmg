import React, { forwardRef } from 'react';
import Button from './Button';

const IconButton = forwardRef(function IconButton({ label, icon, className = '', ...props }, ref) {
    return (
        <Button
            {...props}
            ref={ref}
            aria-label={label}
            className={`mmg-icon-button ${className}`}
        >
            <span aria-hidden="true">{icon}</span>
        </Button>
    );
});

export default IconButton;
