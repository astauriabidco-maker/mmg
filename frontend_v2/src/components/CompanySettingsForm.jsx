import React from 'react';
import mmgLogo from '../assets/mmg-make-metal.webp';
import Alert from './ui/Alert';
import FormField from './ui/FormField';
import Input from './ui/Input';

const identityFields = [
    { name: 'company_name', label: "Nom de l’entreprise", maxLength: 200, wide: true },
    { name: 'siret', label: 'SIRET', maxLength: 40 },
    { name: 'vat_number', label: 'TVA intracommunautaire', maxLength: 50 },
    { name: 'contact_email', label: 'E-mail de contact', type: 'email', maxLength: 254 },
    { name: 'phone', label: 'Téléphone', type: 'tel', maxLength: 50 },
    { name: 'billing_address', label: 'Adresse du siège social / facturation', maxLength: 500, wide: true },
];
const fieldClass = 'w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 text-sm text-[var(--ink)]';

function CompanyField({ field, settings, onChange }) {
    const id = 'company-' + field.name;
    return (
        <FormField controlId={id} label={field.label} className={field.wide ? 'sm:col-span-2' : undefined}>
            <Input
                name={field.name}
                type={field.type || 'text'}
                value={settings[field.name] ?? ''}
                maxLength={field.maxLength}
                onChange={onChange}
            />
        </FormField>
    );
}

export default function CompanySettingsForm({ settings, readOnly, disabled, onChange, onSubmit, feedback }) {
    return (
        <form id="company-settings-form" className="space-y-5 animate-fade-in" onSubmit={onSubmit}>
            {feedback}
            {readOnly && <Alert description="Seuls les administrateurs peuvent modifier cette fiche." announcement={false} />}
            <fieldset disabled={disabled || readOnly} className="min-w-0 space-y-8">
                <section aria-labelledby="visual-identity-title">
                    <h3 id="visual-identity-title" className="mb-4 text-base font-bold text-[var(--ink)]">
                        Identité visuelle & informations
                    </h3>
                    <div className="grid items-start gap-5 xl:grid-cols-[14rem_minmax(0,1fr)]">
                        <figure className="rounded-xl border border-[var(--line)] bg-[var(--canvas)] px-4 py-3 text-center">
                            <img
                                src={mmgLogo}
                                alt="MMG Make Metal"
                                width="528"
                                height="180"
                                className="mx-auto block h-auto w-44 max-w-full mix-blend-multiply brightness-[1.02]"
                            />
                            <figcaption className="mt-1 text-xs font-semibold text-[var(--muted)]">Logo de la plateforme</figcaption>
                        </figure>
                        <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6">
                            {identityFields.map(field => <CompanyField key={field.name} field={field} settings={settings} onChange={onChange} />)}
                        </div>
                    </div>
                </section>
                <section aria-labelledby="company-finance-title" className="border-t border-[var(--line)] pt-6">
                    <h3 id="company-finance-title" className="mb-4 text-base font-bold text-[var(--ink)]">Préférences financières</h3>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6">
                        <FormField controlId="company-currency" label="Devise par défaut">
                            <select name="default_currency" className={fieldClass} value={settings.default_currency ?? ''} onChange={onChange}>
                                <option value="">Non renseignée</option>
                                <option value="EUR">Euro (€)</option>
                                <option value="USD">Dollar américain (USD)</option>
                                <option value="XAF">Franc CFA (XAF)</option>
                            </select>
                        </FormField>
                        <FormField controlId="company-tax-rate" label="Taux de TVA par défaut (%)">
                            <Input name="default_tax_rate" type="number" min="0" max="100" step="0.01"
                                value={settings.default_tax_rate ?? ''} onChange={onChange} />
                        </FormField>
                    </div>
                </section>
                <section aria-labelledby="company-documents-title" className="border-t border-[var(--line)] pt-6">
                    <h3 id="company-documents-title" className="mb-4 text-base font-bold text-[var(--ink)]">
                        Documents légaux & facturation
                    </h3>
                    <div className="grid gap-6">
                        <FormField controlId="company-invoice-footer" label="Mentions de facturation">
                            <textarea name="invoice_footer" rows={3} maxLength={5000} className={fieldClass}
                                value={settings.invoice_footer ?? ''} onChange={onChange} />
                        </FormField>
                        <FormField controlId="company-sales-terms" label="Conditions générales de vente (CGV)">
                            <textarea name="sales_terms" rows={6} maxLength={30000} className={fieldClass}
                                value={settings.sales_terms ?? ''} onChange={onChange} />
                        </FormField>
                    </div>
                </section>
            </fieldset>
        </form>
    );
}
