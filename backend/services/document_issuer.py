from sqlalchemy.orm import Session

from .. import models

IDENTITY_FIELDS = ("company_name", "billing_address", "siret", "vat_number", "contact_email", "phone")
DEFAULT_ISSUER_NAME = "MMG Make Metal"


def current_issuer(db: Session, *, text_field: str | None = None) -> dict[str, str]:
    """Copy public-facing values from one saved version of the company profile."""
    company = db.get(models.CompanySettings, 1)
    if company is None:
        return {"company_name": DEFAULT_ISSUER_NAME}

    fields = (*IDENTITY_FIELDS, text_field) if text_field else IDENTITY_FIELDS
    issuer = {name: value for name in fields if (value := getattr(company, name))}
    issuer.setdefault("company_name", DEFAULT_ISSUER_NAME)
    return issuer
