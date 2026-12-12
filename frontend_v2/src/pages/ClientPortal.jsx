import React, { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { CheckCircle2, FileText, Fingerprint, Lock, Check } from 'lucide-react';
import WindowVisualizer from '../components/WindowVisualizer';
import Alert from '../components/ui/Alert';
import Button from '../components/ui/Button';
import mmgLogo from '../assets/mmg-make-metal.webp';
import api, { API_BASE_URL } from '../services/api';

function PortalLayout({ children }) {
    return (
        <main className="min-h-screen bg-[var(--canvas)] px-4 py-6 text-[var(--ink)] sm:py-9" aria-labelledby="client-portal-title">
            <div className="mx-auto max-w-3xl">
                <header className="mb-6 text-center">
                    <img
                        src={mmgLogo}
                        alt="MMG Make Metal"
                        width="528"
                        height="180"
                        className="mx-auto block h-auto w-64 max-w-full mix-blend-multiply brightness-[1.02]"
                    />
                    <h1 id="client-portal-title" className="flex items-center justify-center gap-2 text-base font-semibold">
                        <Lock aria-hidden="true" className="h-4 w-4 text-[var(--accent-ink)]" />
                        Portail de signature
                    </h1>
                </header>
                {children}
            </div>
        </main>
    );
}

export default function ClientPortal() {
    const { token } = useParams();
    const [quote, setQuote] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [isSigning, setIsSigning] = useState(false);
    const [signSuccess, setSignSuccess] = useState(false);
    const [signError, setSignError] = useState(null);
    const [consent, setConsent] = useState(false);

    useEffect(() => {
        const fetchQuote = async () => {
            try {
                const res = await api.get(`/v2/sales/portal/${token}`);
                setQuote(res.data);
                if (res.data.status === 'VALIDATED') {
                    setSignSuccess(true);
                }
            } catch (err) {
                setError("Ce lien est invalide, expiré ou n'existe pas.");
            } finally {
                setLoading(false);
            }
        };
        fetchQuote();
    }, [token]);

    const handleSign = async () => {
        if (!consent) return;
        setIsSigning(true);
        setSignError(null);
        try {
            await api.post(`/v2/sales/portal/${token}/sign`);
            const refreshed = await api.get(`/v2/sales/portal/${token}`);
            setQuote(refreshed.data);
            setSignSuccess(true);
        } catch (err) {
            const detail = err.response?.data?.detail;
            const message = Array.isArray(detail)
                ? detail.map(item => item.msg || item.message || String(item)).join("\n")
                : detail || err.message || "Une erreur est survenue lors de la signature.";
            setSignError(message);
        } finally {
            setIsSigning(false);
        }
    };

    if (loading || error) return (
        <PortalLayout>
            <div className="mx-auto max-w-md rounded-xl border border-[var(--line)] bg-[var(--surface)] p-6">
                {loading ? (
                    <p role="status" className="text-center font-semibold text-[var(--muted)]">Chargement sécurisé…</p>
                ) : (
                    <Alert tone="error" title="Accès refusé" description={error} />
                )}
            </div>
        </PortalLayout>
    );

    const issuer = quote.issuer;
    const showTerms = !issuer || Boolean(issuer.sales_terms);
    const currency = quote.currency || 'EUR';
    const taxRate = Number(quote.tax_rate ?? 20);
    const totalHT = quote.lines.reduce((sum, l) => sum + (l.quantity * l.unit_price * (1 - (l.discount_pct || 0) / 100)), 0);
    const tva = totalHT * (taxRate / 100);
    const totalTTC = totalHT + tva;
    const formatMoney = (value) => value.toLocaleString('fr-FR', {style: 'currency', currency});
    const statusLabels = {
        DRAFT: 'Brouillon',
        SENT: 'Envoyé',
        VALIDATED: 'Signé',
        ACCEPTED: 'Accepté',
        CANCELLED: 'Annulé',
        IN_DESIGN: "Bureau d'études",
        READY_FOR_PROD: 'Prêt pour production',
        IN_PRODUCTION: 'En production'
    };
    const validUntil = quote.created_at
        ? new Date(new Date(quote.created_at).getTime() + Number(quote.validity_days || 30) * 24 * 60 * 60 * 1000)
        : null;

    return (
        <PortalLayout>
            <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface)] shadow-[var(--lift)]">
                {/* QUOTE HEADER */}
                <div className="grid gap-4 bg-[var(--nav)] p-5 text-[var(--nav-fg)] sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-6 sm:p-7">
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                        <h2 className="mb-1 text-2xl font-bold">Devis {quote.reference}</h2>
                        <p className="font-medium text-[var(--nav-muted)]">{quote.client_name}</p>
                        <p className="mt-3 text-sm text-[var(--nav-muted)]">
                            Statut : {statusLabels[quote.status] || quote.status} · Validité : {quote.validity_days || 30} jours
                            {validUntil ? ` · Jusqu'au ${validUntil.toLocaleDateString('fr-FR')}` : ''}
                        </p>
                    </div>
                    <div className="border-t border-white/25 pt-4 sm:max-w-64 sm:border-0 sm:pt-0 sm:text-right">
                        <p className="text-sm font-semibold text-[var(--nav-muted)]">Montant TTC</p>
                        <p className="mt-1 break-words text-3xl font-bold tabular-nums sm:text-4xl">{formatMoney(totalTTC)}</p>
                        <p className="mt-2 text-sm text-[var(--nav-muted)]">HT {formatMoney(totalHT)} · TVA {taxRate}%</p>
                    </div>
                </div>

                {/* PDF DOWNLOAD */}
                <div className="flex flex-col gap-3 border-b border-[var(--line)] bg-[var(--accent-wash)] p-5 sm:flex-row sm:items-center sm:justify-between sm:p-7">
                    <div>
                        <h3 className="flex items-center gap-2 font-semibold text-[var(--ink)]">
                            <FileText aria-hidden="true" className="h-5 w-5 text-[var(--accent-ink)]" />
                            Document officiel
                        </h3>
                        <p className="mt-1 text-sm text-[var(--muted)]">Veuillez consulter le devis détaillé avant de signer.</p>
                        {issuer && (
                            <p className="mt-2 text-sm text-[var(--muted)] [overflow-wrap:anywhere]">
                                Émis par <strong className="text-[var(--ink)]">{issuer.company_name}</strong>
                                {issuer.billing_address && <> · {issuer.billing_address}</>}
                                {issuer.contact_email && <> · {issuer.contact_email}</>}
                            </p>
                        )}
                    </div>
                    <a
                        href={`${API_BASE_URL}/v2/pdf/portal/quote/${quote.id}?token=${encodeURIComponent(token)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mmg-button mmg-button--secondary min-h-11 w-full shrink-0 text-center sm:w-auto"
                    >
                        Voir le PDF
                    </a>
                </div>

                {/* QUOTE LINES PREVIEW */}
                <div className="border-b border-[var(--line)] p-5 sm:p-7">
                    <h3 className="mb-4 text-lg font-semibold text-[var(--ink)]">Détail de votre projet</h3>
                    <div className="space-y-4">
                        {quote.lines.map((line, idx) => {
                            const visualConfig = line.visual_config ? JSON.parse(line.visual_config) : null;
                            return (
                                <div key={idx} className="flex flex-col gap-3 rounded-xl border border-[var(--line)] bg-[var(--canvas)] p-4 sm:flex-row sm:items-center sm:gap-5">
                                    {visualConfig && (
                                        <div className="max-w-full shrink-0 self-start overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface)] p-2 [&>div]:p-1">
                                            <WindowVisualizer
                                                type={visualConfig.type}
                                                width={visualConfig.width}
                                                height={visualConfig.height}
                                                color={visualConfig.color}
                                                hasRollerShutter={visualConfig.hasRollerShutter}
                                                openingDirection={visualConfig.openingDirection}
                                                glassType={visualConfig.glassType}
                                                hasMuntins={visualConfig.hasMuntins}
                                                bottomPanelHeight={visualConfig.bottomPanelHeight}
                                                scale={0.08}
                                            />
                                        </div>
                                    )}
                                    <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                                        <h4 className="text-lg font-semibold text-[var(--ink)]">{line.description}</h4>
                                        <p className="mt-1 text-sm text-[var(--muted)]">
                                            <span className="font-semibold text-[var(--ink)]">{line.line_type === 'STOCK_ITEM' ? 'Article stock' : 'Prestation'}</span>
                                            {' · '}Quantité : <span className="font-semibold text-[var(--ink)]">{line.quantity}</span>
                                            {line.discount_pct ? <> · Remise : <span className="font-semibold text-[var(--ink)]">{line.discount_pct}%</span></> : null}
                                        </p>
                                    </div>
                                    <div className="shrink-0 sm:text-right">
                                        <p className="text-sm tabular-nums text-[var(--muted)]">{formatMoney(line.unit_price)} / u</p>
                                        <p className="text-xl font-bold tabular-nums text-[var(--ink)]">{formatMoney(line.quantity * line.unit_price * (1 - (line.discount_pct || 0)/100))}</p>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {showTerms && (
                    <div className="border-b border-[var(--line)] bg-[var(--canvas)] p-5 sm:p-7">
                        <h3 className="mb-3 flex items-center gap-2 text-sm font-bold text-[var(--ink)]">
                            <FileText aria-hidden="true" className="h-4 w-4 text-[var(--accent-ink)]" />
                            Conditions Générales de Vente (CGV)
                        </h3>
                        <div tabIndex={0} role="region" aria-label="Texte des conditions générales de vente" className="h-40 space-y-4 overflow-y-auto rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4 text-sm leading-relaxed text-[var(--muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus)]">
                            {issuer ? (
                                <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{issuer.sales_terms}</p>
                            ) : (
                                <>
                                    <p className="font-bold text-slate-800">Article 1 - Objet</p>
                                    <p>Les présentes conditions générales de vente régissent les droits et obligations des parties dans le cadre de la vente des menuiseries métalliques fabriquées par MMG. Toute commande implique l'adhésion sans réserve de l'acheteur aux présentes CGV.</p>

                                    <p className="font-bold text-slate-800">Article 2 - Commandes et Validité des devis</p>
                                    <p>Le devis est valable pour une durée de {quote.validity_days || 30} jours à compter de sa date d'émission. La commande ne devient définitive qu'après signature électronique du devis et versement d'un acompte de 50%, sauf dérogation expresse.</p>

                                    <p className="font-bold text-slate-800">Article 3 - Délais et Livraison</p>
                                    <p>Les délais de fabrication (indiqués à titre indicatif) courent à partir de la réception de l'acompte et de la prise de côtes définitive sur chantier. MMG ne saurait être tenue responsable des retards liés à des cas de force majeure ou des ruptures d'approvisionnement fournisseurs.</p>

                                    <p className="font-bold text-slate-800">Article 4 - Garanties</p>
                                    <p>Nos profilés aluminium et vitrages sont garantis selon les normes fabricants. La garantie ne couvre pas les dommages résultant d'un mauvais entretien, de chocs ou de l'intervention d'un tiers non agréé par MMG.</p>
                                </>
                            )}
                        </div>
                    </div>
                )}

                {/* SIGNATURE AREA */}
                <div className="p-5 sm:p-7">
                    {signSuccess ? (
                        <div role="status" className="rounded-xl border border-[var(--mmg-ok-line)] bg-[var(--mmg-ok-bg)] p-5 text-center text-[var(--mmg-ok-ink)] sm:p-7">
                            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[var(--mmg-ok-ink)] text-white">
                                <Check aria-hidden="true" className="h-6 w-6" />
                            </div>
                            <h3 className="mb-2 text-xl font-bold">Devis Signé avec Succès !</h3>
                            <p className="font-medium">
                                Merci pour votre confiance. Ce devis a été validé électroniquement.
                                <br/><span className="text-xs opacity-75 mt-2 inline-block">Validé le {new Date(quote.signed_at).toLocaleString('fr-FR')}</span>
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            <div className="rounded-xl border border-[var(--line)] bg-[var(--canvas)] p-4 sm:p-5">
                                <h4 className="mb-3 flex items-center gap-2 font-semibold text-[var(--ink)]">
                                    <Fingerprint aria-hidden="true" className="h-5 w-5 text-[var(--accent-ink)]" />
                                    Validation électronique
                                </h4>

                                <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 transition-colors hover:border-[var(--accent)] sm:p-4">
                                    <input
                                        type="checkbox"
                                        className="mt-0.5 size-5 !min-h-0 shrink-0 accent-[var(--accent)]"
                                        checked={consent}
                                        onChange={(e) => setConsent(e.target.checked)}
                                    />
                                    <span className="text-sm text-[var(--ink)]">
                                        Je soussigné(e) <b>{quote.client_name}</b>, déclare avoir pris connaissance du devis {quote.reference}{showTerms && ' et de ses conditions générales de vente'}. Je donne mon accord pour l'exécution des travaux et la commande des matériaux. Mon adresse IP et l'horodatage feront office de signature légale.
                                    </span>
                                </label>
                            </div>

                            <Button onClick={handleSign} busy={isSigning} disabled={!consent} className="w-full gap-2 py-4">
                                {isSigning ? "Signature en cours..." : "Approuver et Signer"}
                                {!isSigning && <CheckCircle2 aria-hidden="true" className="h-5 w-5" />}
                            </Button>
                            {signError && (
                                <Alert tone="error" title="Signature impossible" description={signError} className="whitespace-pre-line" />
                            )}
                        </div>
                    )}
                </div>
            </div>

            <p className="mt-5 text-center text-xs text-[var(--muted)]">
                Transaction sécurisée et auditée · {issuer?.company_name || 'MMG Make Metal'}
            </p>
        </PortalLayout>
    );
}
