from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from ..core.security import PIN_LEAD_ROLES, SCOPED_WORKSHOP_ROLES, get_internal_activity_user
from ..database import get_db
from ..services import workshop_execution as execution, workshop_internal_activities as activity

router = APIRouter(prefix="/v2/workshop/internal-activities", tags=["Workshop internal activities"])
ShortCode = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
InternalWorkshop = Literal["PLIAGE", "AUTRES"]


class Request(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: UUID


class CreateActivity(Request):
    category: ShortCode
    activity_type: ShortCode
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160)]
    instructions: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""
    estimated_minutes: int | None = Field(default=None, gt=0, le=1440, strict=True)


class VersionedAction(Request):
    revision: int = Field(ge=1, strict=True)


class Assignment(VersionedAction):
    operator_id: int = Field(gt=0, strict=True)


class ActivityAction(VersionedAction):
    reason: Reason | None = None


def current_actor(db: Session = Depends(get_db), identity: dict = Depends(get_internal_activity_user)):
    return execution.actor(db, identity)


def require_lead_session(identity=Depends(get_internal_activity_user)):
    if identity.get("role") in PIN_LEAD_ROLES:
        raise HTTPException(403, "Affectation réservée au Bureau.")
    if (identity.get("kiosk") and identity.get("role") in SCOPED_WORKSHOP_ROLES
            and identity.get("workshop_assignment") is not True):
        raise HTTPException(403, "Cette session ne donne pas accès aux affectations.")


def mutate(db, user, action, request, activity_id=None):
    try:
        return activity.perform(db, user, action, request.model_dump(mode="json"), activity_id)
    except (IntegrityError, OperationalError) as error:
        db.rollback()
        raise HTTPException(409, "Modification concurrente. Rechargez l’activité avant de réessayer.") from error


@router.get("/catalog", dependencies=[Depends(require_lead_session)])
def catalog(workshop: InternalWorkshop | None = None, db: Session = Depends(get_db), user=Depends(current_actor)):
    return activity.catalog(db, user, workshop)


@router.get("")
def get_activities(mine: bool = True, workshop: InternalWorkshop | None = None,
                   db: Session = Depends(get_db), user=Depends(current_actor), identity=Depends(get_internal_activity_user)):
    if not mine:
        require_lead_session(identity)
    return activity.listings(db, user, mine, workshop)


@router.post("", status_code=201, dependencies=[Depends(require_lead_session)])
def create(payload: CreateActivity, db: Session = Depends(get_db), user=Depends(current_actor)):
    return mutate(db, user, "create", payload)


class FoldingTask(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: int = Field(gt=0, strict=True)
    revision: int = Field(gt=0, strict=True)


class FoldingSelection(Request):
    operator_id: int = Field(gt=0, strict=True)
    tasks: list[FoldingTask] = Field(min_length=1, max_length=500)


@router.patch("/folding-selection", dependencies=[Depends(require_lead_session)])
def assign_folding(payload: FoldingSelection, db: Session = Depends(get_db), user=Depends(current_actor)):
    try:
        return activity.assign_folding(db, user, payload.model_dump(mode="json"))
    except (IntegrityError, OperationalError) as error:
        db.rollback()
        raise HTTPException(409, "Modification concurrente. Vérifiez les tâches de Pliage.") from error


@router.patch("/{activity_id}/assignment", dependencies=[Depends(require_lead_session)])
def assign(activity_id: int, payload: Assignment, db: Session = Depends(get_db), user=Depends(current_actor)):
    return mutate(db, user, "assign", payload, activity_id)


@router.post("/{activity_id}/unassign", dependencies=[Depends(require_lead_session)])
def unassign(activity_id: int, payload: VersionedAction, db: Session = Depends(get_db), user=Depends(current_actor)):
    return mutate(db, user, "unassign", payload, activity_id)


@router.post("/{activity_id}/{action}")
def act(activity_id: int, action: Literal["start", "pause", "block", "unblock", "complete"],
        payload: ActivityAction, db: Session = Depends(get_db), user=Depends(current_actor),
        identity=Depends(get_internal_activity_user)):
    if action == "unblock":
        require_lead_session(identity)
    if action in ("pause", "block", "unblock") and not payload.reason:
        raise HTTPException(422, "Renseignez le motif de cette action.")
    return mutate(db, user, action, payload, activity_id)
