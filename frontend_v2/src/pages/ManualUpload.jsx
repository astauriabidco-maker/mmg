import React, { useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../services/api';
import { ArrowLeft } from 'lucide-react';
import mmgLogo from '../assets/mmg-make-metal.webp';

import Button from '../components/ui/Button';
import Alert from '../components/ui/Alert';
import FileUpload from '../components/ui/FileUpload';

export default function ManualUpload() {
    const navigate = useNavigate();
    const fileInput = useRef(null);
    const [file, setFile] = useState(null);
    const [status, setStatus] = useState('idle'); // idle, uploading, success, error
    const [message, setMessage] = useState('');

    const handleFileChange = (e) => {
        if (!e.target.files[0]) return;
        setFile(e.target.files[0]);
        setMessage("Fichier sélectionné : " + e.target.files[0].name);
        setStatus('idle');
    };

    const handleUpload = async () => {
        if (!file) return;

        setStatus('uploading');
        const formData = new FormData();
        formData.append('file', file);

        try {
            await api.post('/v2/ingest/upload', formData, {
                headers: {
                    'Content-Type': 'multipart/form-data',
                },
            });
            setStatus('success');
            setMessage('Fichier reçu par le serveur. Le résultat du traitement reste à vérifier.');
            setFile(null);
            if (fileInput.current) fileInput.current.value = '';
        } catch (e) {
            console.error(e);
            setStatus('error');
            setMessage('Échec de l\'envoi du fichier. Veuillez réessayer.');
        }
    };

    return (
        <main className="min-h-screen bg-[var(--canvas)] p-3 sm:p-8">
            <div className="max-w-2xl mx-auto">
                <Button variant="secondary" onClick={() => navigate('/manager')} className="mb-6">
                    <ArrowLeft aria-hidden="true" className="w-5 h-5" />
                    Retour au Dashboard
                </Button>
                <section className="rounded-xl border border-[var(--line)] border-t-[3px] border-t-[var(--accent)] bg-[var(--surface)] p-4 sm:p-8" aria-labelledby="upload-title">
                    <header className="mb-6">
                        <img
                            src={mmgLogo}
                            alt="MMG Make Metal"
                            width="528"
                            height="180"
                            className="-ml-2 mb-2 block h-auto w-40 max-w-full mix-blend-multiply brightness-[1.02] sm:w-48"
                        />
                        <h1 id="upload-title" className="text-2xl font-bold">Dépôt de commande</h1>
                        <p className="mt-2 text-[var(--muted)]">Déposez un fichier PDF ou TXT pour réception et traitement.</p>
                    </header>
                    <div className="space-y-5">
                        <FileUpload
                            id="file-upload"
                            ref={fileInput}
                            label="Choisir un fichier PDF ou TXT"
                            accept=".pdf,.txt"
                            files={file ? [file] : []}
                            onSelect={handleFileChange}
                            disabled={status === 'uploading'}
                            description={file ? "Prêt pour l'envoi" : "PDF ou TXT uniquement"}
                        />
                        {status === 'uploading' && <Alert description="Envoi en cours…" />}
                        {status === 'success' && <Alert tone="success" description={message} />}
                        {status === 'error' && <Alert tone="error" description={message} />}
                        <Button onClick={handleUpload} disabled={!file} busy={status === 'uploading'} className="w-full">
                            {status === 'uploading' ? 'ENVOI EN COURS...' : 'DÉPOSER LA COMMANDE'}
                        </Button>
                    </div>
                </section>
                <Alert
                    tone="info"
                    title="Note pour les commerciaux"
                    description="Le reçu confirme la réception du fichier. Vérifiez le résultat du traitement avant de considérer la commande disponible dans le planning de production."
                    announcement={false}
                    className="mt-6"
                />
            </div>
        </main>
    );
}
