import React, { forwardRef } from 'react';

const FileUpload = forwardRef(function FileUpload({
    id,
    label = 'Choisir un fichier',
    accept,
    multiple = false,
    files,
    onSelect,
    disabled,
    error,
    description,
    className = '',
    ...props
}, ref) {
    const helpId = description ? `${id}-help` : undefined;
    const errorId = error ? `${id}-error` : undefined;
    const selected = files ? Array.from(files) : [];

    return (
        <div className={`mmg-file-upload ${className}`}>
            <label className="mmg-field__label" htmlFor={id}>{label}</label>
            <input
                {...props}
                ref={ref}
                id={id}
                type="file"
                accept={accept}
                multiple={multiple}
                disabled={disabled}
                onChange={onSelect}
                aria-invalid={!!error || undefined}
                aria-describedby={[helpId, errorId].filter(Boolean).join(' ') || undefined}
            />
            {description && <p id={helpId} className="mmg-field__help">{description}</p>}
            <p className="mmg-file-upload__name" role="status">
                {selected.length ? selected.map(file => file.name).join(', ') : 'Aucun fichier sélectionné'}
            </p>
            {error && <p id={errorId} className="mmg-field__error">{error}</p>}
        </div>
    );
});

export default FileUpload;
