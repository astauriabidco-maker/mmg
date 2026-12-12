from contextlib import closing
from io import BytesIO

from pypdf import PdfReader

from backend import database, models
from backend.services.document_issuer import current_issuer
from test_sales_signature_flow import _admin_headers, client  # noqa: F401


def _save_profile(client, headers, revision, **changes):
    response = client.put(
        "/v2/config/company-settings",
        headers=headers,
        json={"revision": revision, **changes},
    )
    assert response.status_code == 200, response.text


def _create_quote(client, headers):
    response = client.post("/v2/sales/", headers=headers, json={
        "client_name": "Client fictif",
        "client_email": "client@example.test",
        "lines": [{"description": "Prestation de recette", "quantity": 1, "unit_price": 99}],
    })
    assert response.status_code == 200, response.text
    return response.json()["id"]


def _send_quote(client, headers, sale_id):
    response = client.put(f"/v2/sales/{sale_id}/status", params={"status": "SENT"}, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()["portal_link"].rsplit("/", 1)[-1]


def _pdf(client, path, **kwargs):
    response = client.get(path, **kwargs)
    assert response.status_code == 200, response.text
    reader = PdfReader(BytesIO(response.content))
    return "\n".join(page.extract_text() or "" for page in reader.pages)


def test_sent_quote_freezes_issuer_and_terms_in_portal_and_pdf(client):
    headers = _admin_headers(client)
    terms = "Article de recette <texte> & contrôle\nDeuxième ligne des conditions."
    _save_profile(
        client, headers, 0,
        company_name="Atelier Fictif & Associés", billing_address="Rue Exemple\n75000 Ville",
        contact_email="emetteur@example.test", siret="00000000000000",
        vat_number="FR000EXEMPLE", sales_terms=terms, invoice_footer="Mention facture fictive",
    )
    sale_id = _create_quote(client, headers)
    draft = _pdf(client, f"/v2/pdf/quote/{sale_id}", headers=headers)
    assert "Atelier Fictif & Associés" in draft
    token = _send_quote(client, headers, sale_id)
    _save_profile(client, headers, 1, company_name="Nouvel émetteur", sales_terms="Nouvelles conditions")

    result = client.get(f"/v2/sales/portal/{token}")
    assert result.status_code == 200
    assert result.json()["issuer"] == {
        "company_name": "Atelier Fictif & Associés", "billing_address": "Rue Exemple\n75000 Ville",
        "contact_email": "emetteur@example.test", "siret": "00000000000000",
        "vat_number": "FR000EXEMPLE", "sales_terms": terms,
    }
    text = _pdf(client, f"/v2/pdf/portal/quote/{sale_id}", params={"token": token})
    assert "Atelier Fictif & Associés" in text
    assert "Article de recette <texte> & contrôle" in text
    assert "Deuxième ligne des conditions." in text
    assert "Mention facture fictive" not in text
    assert "Nouvel émetteur" not in text
    assert "Nouvelles conditions" not in text
    assert "123 Zone Industrielle" not in text
    assert _send_quote(client, headers, sale_id) == token
    assert client.get(f"/v2/sales/portal/{token}").json()["issuer"]["sales_terms"] == terms

    new_token = _send_quote(client, headers, _create_quote(client, headers))
    assert client.get(f"/v2/sales/portal/{new_token}").json()["issuer"]["company_name"] == "Nouvel émetteur"


def test_invoice_issued_and_credit_note_keep_their_issuer_and_mentions(client):
    headers = _admin_headers(client)
    _save_profile(client, headers, 0, company_name="Émetteur A", invoice_footer="Notice de facturation A")
    result = client.post("/v2/accounting/invoices", headers=headers, json={
        "client_name": "Client fictif",
        "due_date": "2027-01-15T00:00:00",
        "lines": [{"description": "Recette facture", "quantity": 1, "unit_price": 75, "tax_rate": 20}],
    })
    assert result.status_code == 200, result.text
    invoice_id = result.json()["id"]
    _save_profile(client, headers, 1, company_name="Émetteur B", invoice_footer="Notice de facturation B")

    a = _pdf(client, f"/v2/pdf/invoice/{invoice_id}", headers=headers)
    assert "Émetteur A" in a
    assert "Notice de facturation A" in a
    assert "Émetteur B" not in a

    credit = client.post(f"/v2/accounting/invoices/{invoice_id}/credit_note", headers=headers)
    assert credit.status_code == 200, credit.text
    with closing(client.app.dependency_overrides[database.get_db]()) as sessions:
        db = next(sessions)
        note = db.query(models.Invoice).filter_by(source_invoice_id=invoice_id).one()
        credit_id = note.id
    b = _pdf(client, f"/v2/pdf/invoice/{credit_id}", headers=headers)
    assert "AVOIR CLIENT" in b
    assert "Émetteur A" in b
    assert "Notice de facturation A" in b
    assert "Émetteur B" not in b


def test_historical_documents_keep_their_original_representation(client):
    headers = _admin_headers(client)
    _save_profile(client, headers, 0, company_name="Entreprise actuelle", sales_terms="Conditions nouvelles")

    with closing(client.app.dependency_overrides[database.get_db]()) as sessions:
        db = next(sessions)
        old = models.SaleOrder(reference="DEV-LEGACY", client_name="Ancien client", status="SENT", signature_token="legacy-test")
        old_invoice = models.Invoice(reference="F-LEGACY", client_name="Ancien client", status="UNPAID")
        old_note = models.DeliveryNote(reference="BL-LEGACY", client_name="Ancien client", status="READY")
        db.add_all([old, old_invoice, old_note])
        db.flush()
        ids = old.id, old_invoice.id, old_note.id
        db.commit()

    assert client.get("/v2/sales/portal/legacy-test").json()["issuer"] is None
    quote = _pdf(client, f"/v2/pdf/portal/quote/{ids[0]}", params={"token": "legacy-test"})
    invoice = _pdf(client, f"/v2/pdf/invoice/{ids[1]}", headers=headers)
    note = _pdf(client, f"/v2/pdf/delivery-note/{ids[2]}", headers=headers)
    assert "123 Zone Industrielle" in quote
    assert "123 Zone Industrielle" in invoice
    assert "MMG MENUISERIES" in note
    assert all("Entreprise actuelle" not in text for text in (quote, invoice, note))


def test_long_terms_fit_in_the_quote_and_delivery_issuer_is_frozen(client):
    headers = _admin_headers(client)
    terms = "Clause fictive détaillée.\n" * 650 + "FIN-CGV-RECETTE"
    _save_profile(client, headers, 0, company_name="Livraison Fictive", sales_terms=terms)
    sale_id = _create_quote(client, headers)
    assert "FIN-CGV-RECETTE" in _pdf(client, f"/v2/pdf/quote/{sale_id}", headers=headers)

    with closing(client.app.dependency_overrides[database.get_db]()) as sessions:
        db = next(sessions)
        note = models.DeliveryNote(reference="BL-FICTIF", client_name="Client fictif", issuer_snapshot=current_issuer(db))
        db.add(note)
        db.flush()
        note_id = note.id
        db.commit()
    _save_profile(client, headers, 1, company_name="Nouvel émetteur")
    text = _pdf(client, f"/v2/pdf/delivery-note/{note_id}", headers=headers)
    assert "Livraison Fictive" in text
    assert "Nouvel émetteur" not in text


def test_new_quote_without_terms_has_only_the_brand_identity(client):
    headers = _admin_headers(client)
    sale_id = _create_quote(client, headers)
    token = _send_quote(client, headers, sale_id)
    assert client.get(f"/v2/sales/portal/{token}").json()["issuer"] == {"company_name": "MMG Make Metal"}
    text = _pdf(client, f"/v2/pdf/portal/quote/{sale_id}", params={"token": token})
    assert "MMG Make Metal" in text
    assert "123 Zone Industrielle" not in text
    assert "Signature précédée de la mention" in text
