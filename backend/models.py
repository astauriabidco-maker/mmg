from sqlalchemy import Date, Column, Integer, BigInteger, String, Enum as SAEnum, DateTime, ForeignKey, Float, Boolean, Text, UniqueConstraint, Numeric, JSON, Index, CheckConstraint, LargeBinary
from sqlalchemy.orm import deferred, relationship
from .database import Base
from .core.time import utcnow
import enum


class MaterialType(str, enum.Enum):
    PVC = "PVC"
    ALU = "ALU"
    UNKNOWN = "UNKNOWN"
    ACIER = "ACIER"
    VOLET_ROULANT = "VOLET_ROULANT"

class StationRange(str, enum.Enum):
    PVC = "PVC"
    ALU = "ALU"
    ACIER = "ACIER"
    VOLET_ROULANT = "VOLET_ROULANT"
    AUTRES = "AUTRES"
    UNKNOWN = "UNKNOWN"


class StationName(str, enum.Enum):
    # PVC Stations
    PVC_DEBIT = "PVC_DEBIT"
    PVC_SOUDURE = "PVC_SOUDURE"
    PVC_ASSEMBLAGE = "PVC_ASSEMBLAGE"
    PVC_VITRAGE = "PVC_VITRAGE"
    PVC_CONTROLE = "PVC_CONTROLE"
    
    # ALU Stations
    ALU_DEBIT = "ALU_DEBIT"
    ALU_USINAGE = "ALU_USINAGE"
    ALU_ASSEMBLAGE = "ALU_ASSEMBLAGE"
    ALU_VITRAGE = "ALU_VITRAGE"
    ALU_CONTROLE = "ALU_CONTROLE"

class UserRole(str, enum.Enum):
    ADMIN = "ADMIN"
    OPERATOR = "OPERATOR"

class PlanningStatus(str, enum.Enum):
    PENDING = "PENDING"
    IN_PROGRESS = "IN_PROGRESS"
    PAUSED = "PAUSED"
    DONE = "DONE"
    DEFECT = "DEFECT"
    ISSUE = "ISSUE"

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String, unique=True, index=True)
    first_name = Column(String, nullable=True)
    last_name = Column(String, nullable=True)
    email = Column(String, nullable=True)
    phone = Column(String, nullable=True)
    job_title = Column(String, nullable=True)
    team = Column(String, nullable=True)
    access_mode = Column(String, default="PIN") # PIN, EMAIL, HYBRID
    invitation_status = Column(String, default="ACTIVE") # ACTIVE, PENDING, SENT, FAILED
    invite_token = Column(String, nullable=True, unique=True, index=True)
    invited_at = Column(DateTime, nullable=True)
    pin_must_change = Column(Boolean, default=False)
    password_reset_digest = Column(String(64), nullable=True)
    password_reset_expires_at = Column(DateTime, nullable=True)
    password_reset_at = Column(DateTime, nullable=True)
    last_login_at = Column(DateTime, nullable=True)
    pin_hash = Column(String) # Password or PIN, according to the existing access mode.
    workshop_operator_pin_hash = Column(String, nullable=True)
    role = Column(String, default="OPERATOR") # Link to roles.name
    is_active = Column(Boolean, default=True)
    weekly_hours = Column(Float, nullable=False, default=35.0)
    work_schedule = Column(JSON, nullable=True)
    
    # Many-to-many relationship with Stations
    stations = relationship("Station", secondary="user_stations")
    secondary_roles = relationship("Role", secondary="user_secondary_roles")
    absences = relationship(
        "UserAbsence",
        back_populates="user",
        cascade="all, delete-orphan",
        foreign_keys="UserAbsence.user_id",
    )
    planning_skills = relationship(
        "UserPlanningSkill",
        back_populates="user",
        cascade="all, delete-orphan",
    )
    planning_resource_memberships = relationship(
        "PlanningResourceMember",
        back_populates="user",
        cascade="all, delete-orphan",
    )
    planning_notifications = relationship(
        "PlanningNotification",
        back_populates="user",
        cascade="all, delete-orphan",
    )

    @property
    def workshop_operator_enabled(self):
        return bool(self.workshop_operator_pin_hash)

    @property
    def additional_roles(self):
        return [role.name for role in self.secondary_roles or []]

    @property
    def role_names(self):
        names = [self.role] if self.role else []
        names.extend(role.name for role in self.secondary_roles or [] if role.name not in names)
        return names


class UserAbsence(Base):
    __tablename__ = "user_absences"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    start_at = Column(DateTime, nullable=False, index=True)
    end_at = Column(DateTime, nullable=False, index=True)
    absence_type = Column(String, nullable=False, default="LEAVE")
    status = Column(String, nullable=False, default="PENDING", index=True)
    reason = Column(Text, nullable=True)
    created_by = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    requested_at = Column(DateTime, default=utcnow, nullable=False)
    reviewed_by_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    reviewed_at = Column(DateTime, nullable=True)
    review_note = Column(Text, nullable=True)

    user = relationship("User", back_populates="absences", foreign_keys=[user_id])
    reviewed_by = relationship("User", foreign_keys=[reviewed_by_user_id])

class UserStation(Base):
    __tablename__ = "user_stations"
    user_id = Column(Integer, ForeignKey("users.id"), primary_key=True)
    station_id = Column(Integer, ForeignKey("stations.id"), primary_key=True)

class UserSecondaryRole(Base):
    __tablename__ = "user_secondary_roles"
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    role_id = Column(Integer, ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True)


class PlanningSkill(Base):
    __tablename__ = "planning_skills"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String, nullable=False, unique=True, index=True)
    name = Column(String, nullable=False)
    category = Column(String, nullable=False, default="TRADE", index=True)
    description = Column(Text, nullable=True)
    requires_expiry = Column(Boolean, nullable=False, default=False)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)

    users = relationship(
        "UserPlanningSkill",
        back_populates="skill",
        cascade="all, delete-orphan",
    )
    task_requirements = relationship(
        "CalendarTaskSkillRequirement",
        back_populates="skill",
        cascade="all, delete-orphan",
    )


class UserPlanningSkill(Base):
    __tablename__ = "user_planning_skills"
    __table_args__ = (
        UniqueConstraint("user_id", "skill_id", name="uq_user_planning_skills_user_skill"),
        Index("ix_user_planning_skills_valid_until", "valid_until"),
    )

    id = Column(Integer, primary_key=True)
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    skill_id = Column(
        Integer,
        ForeignKey("planning_skills.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    level = Column(Integer, nullable=False, default=1)
    is_certified = Column(Boolean, nullable=False, default=False)
    certificate_reference = Column(String, nullable=True)
    acquired_at = Column(DateTime, nullable=True)
    valid_until = Column(DateTime, nullable=True)
    notes = Column(Text, nullable=True)

    user = relationship("User", back_populates="planning_skills")
    skill = relationship("PlanningSkill", back_populates="users")


class PlanningResource(Base):
    __tablename__ = "planning_resources"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String, nullable=False, unique=True, index=True)
    name = Column(String, nullable=False, index=True)
    resource_type = Column(String, nullable=False, index=True)
    status = Column(String, nullable=False, default="ACTIVE", index=True)
    station_id = Column(
        Integer,
        ForeignKey("stations.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    capacity = Column(Float, nullable=False, default=1.0)
    timezone = Column(String, nullable=False, default="Europe/Paris")
    details = Column("metadata", JSON, nullable=True)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    station = relationship("Station")
    members = relationship(
        "PlanningResourceMember",
        back_populates="resource",
        cascade="all, delete-orphan",
    )
    unavailabilities = relationship(
        "PlanningResourceUnavailability",
        back_populates="resource",
        cascade="all, delete-orphan",
    )
    task_assignments = relationship(
        "CalendarTaskResourceAssignment",
        back_populates="resource",
        cascade="all, delete-orphan",
    )


class PlanningResourceMember(Base):
    __tablename__ = "planning_resource_members"
    __table_args__ = (
        UniqueConstraint(
            "resource_id",
            "user_id",
            name="uq_planning_resource_members_resource_user",
        ),
    )

    id = Column(Integer, primary_key=True)
    resource_id = Column(
        Integer,
        ForeignKey("planning_resources.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    member_role = Column(String, nullable=True)
    is_lead = Column(Boolean, nullable=False, default=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)

    resource = relationship("PlanningResource", back_populates="members")
    user = relationship("User", back_populates="planning_resource_memberships")


class PlanningResourceUnavailability(Base):
    __tablename__ = "planning_resource_unavailabilities"
    __table_args__ = (
        Index(
            "ix_planning_resource_unavailability_window",
            "resource_id",
            "start_at",
            "end_at",
        ),
    )

    id = Column(Integer, primary_key=True)
    resource_id = Column(
        Integer,
        ForeignKey("planning_resources.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    start_at = Column(DateTime, nullable=False, index=True)
    end_at = Column(DateTime, nullable=False, index=True)
    reason = Column(Text, nullable=False)
    unavailability_type = Column(String, nullable=False, default="UNAVAILABLE", index=True)
    created_by = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)

    resource = relationship("PlanningResource", back_populates="unavailabilities")


class PlanningClosure(Base):
    __tablename__ = "planning_closures"
    __table_args__ = (
        Index("ix_planning_closures_window", "start_at", "end_at"),
    )

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    closure_type = Column(String, nullable=False, default="PUBLIC_HOLIDAY", index=True)
    start_at = Column(DateTime, nullable=False, index=True)
    end_at = Column(DateTime, nullable=False, index=True)
    all_day = Column(Boolean, nullable=False, default=True)
    country_code = Column(String(2), nullable=False, default="FR")
    scope_type = Column(String, nullable=False, default="GLOBAL", index=True)
    team = Column(String, nullable=True, index=True)
    resource_id = Column(
        Integer,
        ForeignKey("planning_resources.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    affects_capacity = Column(Boolean, nullable=False, default=True)
    notes = Column(Text, nullable=True)
    created_by = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)

    resource = relationship("PlanningResource")

class Planning(Base):
    __tablename__ = "planning"

    id = Column(Integer, primary_key=True, index=True)
    order_id = Column(Integer, ForeignKey("orders.id"))
    station = Column(String) # Changed from Enum to String
    priority = Column(Integer, default=0) # Higher = More urgent
    status = Column(SAEnum(PlanningStatus), default=PlanningStatus.PENDING)
    issue_notes = Column(String, nullable=True)
    assigned_to = Column(String, nullable=True) # Name of the operator
    scheduled_start = Column(DateTime, nullable=True, index=True)
    scheduled_end = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=utcnow)

    # Workshop-only counters; legacy planning rows keep their existing behavior.
    completed_quantity = Column(Integer, nullable=False, default=0, server_default="0")
    team = Column(String, nullable=True)
    estimated_minutes = Column(Float, nullable=True)
    autonomous_allowed = Column(Boolean, nullable=False, default=False, server_default="false")
    workshop_members = relationship("WorkshopTaskMember", cascade="all, delete-orphan")
    workshop_sequence = Column(Integer, nullable=True)
    workshop_quantity = Column(Integer, nullable=True)
    __table_args__ = (
        CheckConstraint("completed_quantity >= 0", name="ck_planning_completed_nonnegative"),
        CheckConstraint("workshop_quantity IS NULL OR (workshop_quantity > 0 AND completed_quantity <= workshop_quantity)", name="ck_planning_workshop_quantity"),
        UniqueConstraint("order_id", "workshop_sequence", name="uq_planning_workshop_sequence"),
    )

    order = relationship("Order")

    @property
    def order_reference(self):
        return self.order.reference if self.order else f"ORD-{self.order_id}"


class CalendarTask(Base):
    __tablename__ = "calendar_tasks"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    category = Column(String, default="TASK", nullable=False, index=True)
    status = Column(String, default="TODO", nullable=False, index=True)
    priority = Column(String, default="NORMAL", nullable=False, index=True)
    start_at = Column(DateTime, nullable=False, index=True)
    end_at = Column(DateTime, nullable=True)
    assigned_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    client_id = Column(
        Integer,
        ForeignKey("clients.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    opportunity_id = Column(
        Integer,
        ForeignKey("crm_opportunities.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    sale_order_id = Column(
        Integer,
        ForeignKey("sale_orders.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    location_label = Column(String, nullable=True)
    location_address = Column(Text, nullable=True)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    workload_minutes = Column(Integer, nullable=True)
    required_headcount = Column(Integer, nullable=False, default=1)
    travel_minutes_before = Column(Integer, nullable=False, default=0)
    travel_minutes_after = Column(Integer, nullable=False, default=0)
    buffer_minutes_before = Column(Integer, nullable=False, default=0)
    buffer_minutes_after = Column(Integer, nullable=False, default=0)
    created_by = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    assigned_user = relationship("User")
    client = relationship("Client")
    opportunity = relationship("CRMOpportunity")
    sale_order = relationship("SaleOrder")
    skill_requirements = relationship(
        "CalendarTaskSkillRequirement",
        back_populates="task",
        cascade="all, delete-orphan",
    )
    resource_assignments = relationship(
        "CalendarTaskResourceAssignment",
        back_populates="task",
        cascade="all, delete-orphan",
    )
    change_logs = relationship(
        "PlanningChangeLog",
        back_populates="task",
        cascade="all, delete-orphan",
    )
    notifications = relationship(
        "PlanningNotification",
        back_populates="task",
        cascade="all, delete-orphan",
    )


class CalendarTaskSkillRequirement(Base):
    __tablename__ = "calendar_task_skill_requirements"
    __table_args__ = (
        UniqueConstraint(
            "task_id",
            "skill_id",
            name="uq_calendar_task_skill_requirements_task_skill",
        ),
    )

    id = Column(Integer, primary_key=True)
    task_id = Column(
        Integer,
        ForeignKey("calendar_tasks.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    skill_id = Column(
        Integer,
        ForeignKey("planning_skills.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    minimum_level = Column(Integer, nullable=False, default=1)
    is_mandatory = Column(Boolean, nullable=False, default=True)
    notes = Column(Text, nullable=True)

    task = relationship("CalendarTask", back_populates="skill_requirements")
    skill = relationship("PlanningSkill", back_populates="task_requirements")


class CalendarTaskResourceAssignment(Base):
    __tablename__ = "calendar_task_resource_assignments"
    __table_args__ = (
        UniqueConstraint(
            "task_id",
            "resource_id",
            name="uq_calendar_task_resource_assignments_task_resource",
        ),
        Index(
            "ix_calendar_task_resource_assignments_resource_status",
            "resource_id",
            "status",
        ),
    )

    id = Column(Integer, primary_key=True)
    task_id = Column(
        Integer,
        ForeignKey("calendar_tasks.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    resource_id = Column(
        Integer,
        ForeignKey("planning_resources.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    quantity = Column(Float, nullable=False, default=1.0)
    status = Column(String, nullable=False, default="REQUIRED", index=True)
    assigned_by_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    assigned_at = Column(DateTime, default=utcnow, nullable=False)
    released_at = Column(DateTime, nullable=True)
    notes = Column(Text, nullable=True)

    task = relationship("CalendarTask", back_populates="resource_assignments")
    resource = relationship("PlanningResource", back_populates="task_assignments")
    assigned_by = relationship("User")


class PlanningChangeLog(Base):
    __tablename__ = "planning_change_logs"
    __table_args__ = (
        Index("ix_planning_change_logs_task_created", "task_id", "created_at"),
    )

    id = Column(Integer, primary_key=True, index=True)
    task_id = Column(
        Integer,
        ForeignKey("calendar_tasks.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    action = Column(String, nullable=False, index=True)
    changes = Column(JSON, nullable=True)
    reason = Column(Text, nullable=True)
    source_screen = Column(String, nullable=True)
    actor_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    actor_name = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False, index=True)

    task = relationship("CalendarTask", back_populates="change_logs")
    actor = relationship("User")


class PlanningNotification(Base):
    __tablename__ = "planning_notifications"
    __table_args__ = (
        Index(
            "ix_planning_notifications_inbox",
            "user_id",
            "status",
            "created_at",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    task_id = Column(
        Integer,
        ForeignKey("calendar_tasks.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    source_type = Column(
        String,
        nullable=False,
        default="CALENDAR_TASK",
        index=True,
    )
    source_id = Column(Integer, nullable=True, index=True)
    incident_id = Column(
        Integer,
        ForeignKey("planning_incidents.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    notification_type = Column(String, nullable=False, default="ASSIGNMENT", index=True)
    title = Column(String, nullable=False)
    message = Column(Text, nullable=True)
    status = Column(String, nullable=False, default="UNREAD", index=True)
    deduplication_key = Column(String, nullable=True, unique=True, index=True)
    read_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False, index=True)

    user = relationship("User", back_populates="planning_notifications")
    task = relationship("CalendarTask", back_populates="notifications")
    incident = relationship("PlanningIncident")


class PlanningExecutionReason(Base):
    __tablename__ = "planning_execution_reasons"
    __table_args__ = (
        UniqueConstraint(
            "action",
            "code",
            name="uq_planning_execution_reasons_action_code",
        ),
        Index(
            "ix_planning_execution_reasons_action_active_order",
            "action",
            "is_active",
            "sort_order",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    action = Column(String, nullable=False, index=True)
    code = Column(String, nullable=False, index=True)
    label = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    requires_comment = Column(Boolean, nullable=False, default=False)
    sort_order = Column(Integer, nullable=False, default=100)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    created_by = Column(String, nullable=False, default="Système")
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)


class PlanningAlertRule(Base):
    __tablename__ = "planning_alert_rules"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String, nullable=False, unique=True, index=True)
    label = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    threshold_minutes = Column(Integer, nullable=False, default=0)
    recipient_mode = Column(String, nullable=False, default="BOTH")
    severity = Column(String, nullable=False, default="MEDIUM")
    escalation_minutes = Column(Integer, nullable=False, default=30)
    notify_pwa = Column(Boolean, nullable=False, default=True)
    notify_email = Column(Boolean, nullable=False, default=True)
    is_active = Column(Boolean, nullable=False, default=True, index=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)


class PlanningIncident(Base):
    __tablename__ = "planning_incidents"
    __table_args__ = (
        Index(
            "ix_planning_incidents_status_severity_triggered",
            "status",
            "severity",
            "triggered_at",
        ),
        Index(
            "ix_planning_incidents_source",
            "source_type",
            "source_id",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, nullable=False, unique=True, index=True)
    incident_key = Column(String, nullable=False, unique=True, index=True)
    alert_code = Column(String, nullable=False, index=True)
    severity = Column(String, nullable=False, default="MEDIUM", index=True)
    status = Column(String, nullable=False, default="OPEN", index=True)
    source_type = Column(String, nullable=False, index=True)
    source_id = Column(Integer, nullable=False, index=True)
    source_url = Column(String, nullable=True)
    execution_state_id = Column(
        Integer,
        ForeignKey("schedule_execution_states.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    task_id = Column(
        Integer,
        ForeignKey("calendar_tasks.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    title = Column(String, nullable=False)
    message = Column(Text, nullable=True)
    responsible_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    assigned_manager_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    triggered_at = Column(DateTime, default=utcnow, nullable=False, index=True)
    acknowledged_at = Column(DateTime, nullable=True)
    acknowledged_by_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    resolved_at = Column(DateTime, nullable=True)
    resolved_by_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
    )
    resolution_note = Column(Text, nullable=True)
    escalation_level = Column(Integer, nullable=False, default=0)
    escalated_at = Column(DateTime, nullable=True)
    next_escalation_at = Column(DateTime, nullable=True, index=True)
    last_activity_at = Column(DateTime, default=utcnow, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    execution_state = relationship("ScheduleExecutionState", back_populates="incidents")
    task = relationship("CalendarTask")
    responsible_user = relationship("User", foreign_keys=[responsible_user_id])
    assigned_manager = relationship("User", foreign_keys=[assigned_manager_user_id])
    acknowledged_by = relationship("User", foreign_keys=[acknowledged_by_user_id])
    resolved_by = relationship("User", foreign_keys=[resolved_by_user_id])
    history = relationship(
        "PlanningIncidentHistory",
        back_populates="incident",
        cascade="all, delete-orphan",
        order_by="PlanningIncidentHistory.created_at",
    )


class PlanningIncidentHistory(Base):
    __tablename__ = "planning_incident_history"
    __table_args__ = (
        Index(
            "ix_planning_incident_history_incident_created",
            "incident_id",
            "created_at",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    incident_id = Column(
        Integer,
        ForeignKey("planning_incidents.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    action = Column(String, nullable=False, index=True)
    previous_status = Column(String, nullable=True)
    current_status = Column(String, nullable=False)
    actor_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    actor_name = Column(String, nullable=False, default="Système")
    comment = Column(Text, nullable=True)
    changes = Column(JSON, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False, index=True)

    incident = relationship("PlanningIncident", back_populates="history")
    actor = relationship("User")


class ScheduleExecutionState(Base):
    __tablename__ = "schedule_execution_states"
    __table_args__ = (
        UniqueConstraint(
            "source_type",
            "source_id",
            name="uq_schedule_execution_states_source",
        ),
        Index(
            "ix_schedule_execution_states_status_assignee",
            "status",
            "assigned_user_id",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    source_type = Column(String, nullable=False, index=True)
    source_id = Column(Integer, nullable=False, index=True)
    status = Column(String, nullable=False, default="TODO", index=True)
    assigned_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    started_at = Column(DateTime, nullable=True)
    active_since = Column(DateTime, nullable=True)
    completed_at = Column(DateTime, nullable=True)
    elapsed_minutes = Column(Integer, nullable=False, default=0)
    last_reason_code = Column(String, nullable=True)
    last_reason_label = Column(String, nullable=True)
    last_reason = Column(Text, nullable=True)
    last_note = Column(Text, nullable=True)
    updated_by_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    updated_by_name = Column(String, nullable=False, default="Système")
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    assigned_user = relationship("User", foreign_keys=[assigned_user_id])
    updated_by = relationship("User", foreign_keys=[updated_by_user_id])
    logs = relationship(
        "ScheduleExecutionLog",
        back_populates="state",
        cascade="all, delete-orphan",
    )
    incidents = relationship(
        "PlanningIncident",
        back_populates="execution_state",
        cascade="all, delete-orphan",
    )


class ScheduleExecutionLog(Base):
    __tablename__ = "schedule_execution_logs"
    __table_args__ = (
        Index(
            "ix_schedule_execution_logs_state_created",
            "state_id",
            "created_at",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    state_id = Column(
        Integer,
        ForeignKey("schedule_execution_states.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    action = Column(String, nullable=False, index=True)
    previous_status = Column(String, nullable=False)
    current_status = Column(String, nullable=False)
    reason_code = Column(String, nullable=True)
    reason_label = Column(String, nullable=True)
    reason = Column(Text, nullable=True)
    note = Column(Text, nullable=True)
    elapsed_minutes = Column(Integer, nullable=False, default=0)
    responsible_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    actor_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    actor_name = Column(String, nullable=False)
    source_screen = Column(String, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False, index=True)

    state = relationship("ScheduleExecutionState", back_populates="logs")
    responsible = relationship("User", foreign_keys=[responsible_user_id])
    actor = relationship("User", foreign_keys=[actor_user_id])


class WorkshopBatch(Base):
    __tablename__ = "workshop_batches"
    id = Column(Integer, primary_key=True)
    reference = Column(String, nullable=False, unique=True)
    client_name = Column(String, nullable=True)
    source_id = Column(String, nullable=False, unique=True)
    payload_hash = Column(String(64), nullable=False)
    bureau_control_required = Column(Boolean, nullable=False, default=False, server_default="0")
    bureau_review = Column(JSON, nullable=True)
    status = Column(String, nullable=False, default="DRAFT")
    priority = Column(Integer, nullable=False, default=0)
    due_date = Column(DateTime, nullable=True)
    notes = Column(Text, nullable=True)
    revision = Column(Integer, nullable=False, default=1)
    created_by = Column(String, nullable=False)
    created_at = Column(DateTime, nullable=False, default=utcnow)
    updated_at = Column(DateTime, nullable=False, default=utcnow)
    updated_by = Column(String, nullable=True)
    positions = relationship("Order", back_populates="workshop_batch")


class WorkshopProductionGoal(Base):
    __tablename__ = "workshop_production_goals"
    __table_args__ = (
        CheckConstraint("target_quantity > 0", name="ck_workshop_goal_target"),
        CheckConstraint("ends_on >= starts_on", name="ck_workshop_goal_period"),
    )
    id = Column(Integer, primary_key=True)
    request_id = Column(String(128), nullable=False, unique=True)
    label = Column(String(120), nullable=False)
    operator_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    station = Column(String(120), nullable=False)
    position_ids = Column(JSON, nullable=False)
    target_quantity = Column(Integer, nullable=False)
    starts_on = Column(Date, nullable=False)
    ends_on = Column(Date, nullable=False)
    archived = Column(Boolean, nullable=False, default=False, server_default="false")
    created_by = Column(String(200), nullable=False)
    created_at = Column(DateTime, nullable=False, default=utcnow)


class WorkshopInternalActivity(Base):
    __tablename__ = "workshop_internal_activities"

    id = Column(Integer, primary_key=True)
    category = Column(String(40), nullable=False)
    activity_type = Column(String(50), nullable=False)
    title = Column(String(160), nullable=False)
    instructions = Column(Text, nullable=False)
    estimated_minutes = Column(Integer)
    assignee_id = Column(Integer, ForeignKey("users.id", ondelete="SET NULL"), index=True)
    running_user_id = Column(Integer, ForeignKey("users.id"), unique=True)
    status = Column(String(16), nullable=False)
    active_since = Column(DateTime)
    elapsed_ms = Column(BigInteger, nullable=False)
    reason = Column(Text)
    completed_at = Column(DateTime)
    created_at = Column(DateTime, nullable=False)
    revision = Column(Integer, nullable=False)

    __table_args__ = (
        CheckConstraint(
            "(status = 'IN_PROGRESS' AND active_since IS NOT NULL AND running_user_id IS NOT NULL) "
            "OR (status IN ('PENDING','PAUSED','BLOCKED','COMPLETED') AND active_since IS NULL AND running_user_id IS NULL)",
            name="ck_workshop_activity_state",
        ),
        CheckConstraint("elapsed_ms >= 0", name="ck_workshop_activity_elapsed"),
    )


class WorkshopInternalActivityEvent(Base):
    __tablename__ = "workshop_internal_activity_events"

    id = Column(Integer, primary_key=True)
    activity_id = Column(Integer, ForeignKey("workshop_internal_activities.id"), nullable=False, index=True)
    request_id = Column(String(36), nullable=False, unique=True)
    fingerprint = Column(String(64), nullable=False)
    actor = Column(String(200), nullable=False)
    action = Column(String(16), nullable=False)
    created_at = Column(DateTime, nullable=False)
    response = Column(JSON, nullable=False)


class WorkshopTechnicalDocument(Base):
    __tablename__ = "workshop_technical_documents"
    __table_args__ = (
        UniqueConstraint("batch_id", "upload_key", name="uq_workshop_technical_document_upload"),
        Index("ix_workshop_technical_documents_scope", "batch_id", "position_id"),
    )
    id = Column(Integer, primary_key=True)
    batch_id = Column(Integer, ForeignKey("workshop_batches.id", ondelete="CASCADE"), nullable=False)
    position_id = Column(Integer, ForeignKey("orders.id", ondelete="CASCADE"), nullable=True)
    title = Column(String(120), nullable=False)
    version = Column(String(40), nullable=False)
    upload_key = Column(String(64), nullable=False)
    publication_slot = Column(String(64), nullable=True, unique=True)
    content = deferred(Column(LargeBinary, nullable=False))
    uploaded_at = Column(DateTime, nullable=False, default=utcnow)
    uploaded_by = Column(String, nullable=False)
    approved_at = Column(DateTime, nullable=True)
    approved_by = Column(String, nullable=True)
    withdrawn_at = Column(DateTime, nullable=True)
    withdrawn_by = Column(String, nullable=True)


class Order(Base):
    __tablename__ = "orders"

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True) # Ex: CMD-XXXX
    sale_order_id = Column(Integer, ForeignKey("sale_orders.id"), nullable=True, index=True)
    sale_order_line_id = Column(Integer, ForeignKey("sale_order_lines.id"), nullable=True, index=True)
    width = Column(Float)
    height = Column(Float)
    material = Column(SAEnum(MaterialType))
    
    # New Fields
    client_name = Column(String, nullable=True)
    color = Column(String, nullable=True)
    quantity = Column(Integer, default=1)
    system_type = Column(String, nullable=True)
    batch_id = Column(Integer, ForeignKey("workshop_batches.id"), nullable=True, index=True)
    position_reference = Column(String, nullable=True)
    position_type = Column(String, nullable=True)
    description = Column(Text, nullable=True)
    visual_url = Column(String, nullable=True)
    source_page = Column(Integer, nullable=True)
    notes = Column(Text, nullable=True)
    workshop_batch = relationship("WorkshopBatch", back_populates="positions")
    
    logs = relationship("ProductionLog", back_populates="order")
    sale_order = relationship("SaleOrder")
    sale_order_line = relationship("SaleOrderLine")

class ProductionLog(Base):
    __tablename__ = "production_logs"

    id = Column(Integer, primary_key=True, index=True)
    order_id = Column(Integer, ForeignKey("orders.id"))
    station = Column(String) # Changed from Enum to String
    material = Column(String) # PVC or ALU
    operator_name = Column(String, nullable=True) # Who did the task
    start_time = Column(DateTime, default=utcnow)
    end_time = Column(DateTime, nullable=True)
    duration_seconds = Column(Integer, nullable=True)

    order = relationship("Order", back_populates="logs")

class Station(Base):
    archived_at = Column(DateTime, nullable=True)
    archived_by = Column(String(200), nullable=True)
    __tablename__ = "stations"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String, unique=True, index=True) # ex: PVC_DEBIT
    display_name = Column(String) # ex: Débit PVC
    material = Column(SAEnum(StationRange))
    order_index = Column(Integer, default=0) # Sequence order


class WorkshopTaskMember(Base):
    __tablename__ = "workshop_task_members"
    task_id = Column(Integer, ForeignKey("planning.id"), primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id"), primary_key=True)
    allocated_quantity = Column(Integer, nullable=True)
    completed_quantity = Column(Integer, nullable=False, default=0, server_default="0")
    scrap_quantity = Column(Integer, nullable=False, default=0, server_default="0")
    __table_args__ = (
        CheckConstraint(
            "completed_quantity >= 0 AND scrap_quantity >= 0 AND "
            "((allocated_quantity IS NULL AND completed_quantity = 0 AND scrap_quantity = 0) OR "
            "(allocated_quantity IS NOT NULL AND allocated_quantity >= completed_quantity))",
            name="ck_workshop_member_quantity_share",
        ),
    )


class WorkshopSession(Base):
    __tablename__ = "workshop_sessions"
    __table_args__ = (
        CheckConstraint("total_seconds >= 0", name="ck_workshop_session_seconds"),
        CheckConstraint(
            "(ended_at IS NULL AND (active_task_id IS NULL OR active_task_id = task_id) "
            "AND active_user_id IS NOT NULL AND active_user_id = user_id) OR "
            "(ended_at IS NOT NULL AND active_task_id IS NULL AND active_user_id IS NULL)",
            name="ck_workshop_session_active",
        ),
    )
    id = Column(Integer, primary_key=True)
    task_id = Column(Integer, ForeignKey("planning.id"), nullable=False, index=True)
    # Only the responsible operator holds this slot; helpers leave it null.
    # The unique user slot covers both roles, including across different tasks.
    active_task_id = Column(Integer, ForeignKey("planning.id"), nullable=True, unique=True)
    active_user_id = Column(Integer, ForeignKey("users.id"), nullable=True, unique=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    production_log_id = Column(Integer, ForeignKey("production_logs.id"), nullable=False, unique=True)
    started_at = Column(DateTime, nullable=False, default=utcnow)
    ended_at = Column(DateTime, nullable=True)
    total_seconds = Column(Integer, nullable=False, default=0)
    reason = Column(Text, nullable=True)


class WorkshopMachineCycle(Base):
    __tablename__ = "workshop_machine_cycles"
    __table_args__ = (
        CheckConstraint("total_seconds >= 0", name="ck_machine_cycle_seconds"),
        CheckConstraint(
            "(ended_at IS NULL AND active_task_id = task_id AND active_task_id IS NOT NULL "
            "AND active_machine_key = machine_key AND active_machine_key IS NOT NULL) OR "
            "(ended_at IS NOT NULL AND active_task_id IS NULL AND active_machine_key IS NULL)",
            name="ck_machine_cycle_active"),
    )
    id = Column(Integer, primary_key=True)
    task_id = Column(Integer, ForeignKey("planning.id"), nullable=False, index=True)
    active_task_id = Column(Integer, ForeignKey("planning.id"), nullable=True, unique=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    machine_key = Column(String(120), nullable=False)
    active_machine_key = Column(String(120), nullable=True, unique=True)
    started_at = Column(DateTime, nullable=False, default=utcnow)
    ended_at = Column(DateTime, nullable=True)
    total_seconds = Column(Integer, nullable=False, default=0)


class WorkshopEvent(Base):
    __tablename__ = "workshop_events"
    id = Column(Integer, primary_key=True)
    request_id = Column(String(128), nullable=False, unique=True)
    task_id = Column(Integer, ForeignKey("planning.id"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=False)
    action = Column(String, nullable=False)
    payload_hash = Column(String(64), nullable=False)
    response = Column(JSON, nullable=False)
    created_at = Column(DateTime, nullable=False, default=utcnow)

# --- STOCK (V3 PIM) ---

class Product(Base):
    __tablename__ = "products"

    id = Column(Integer, primary_key=True, index=True)
    reference_base = Column(String, unique=True, index=True) # Ex: VEK-70
    name = Column(String) # Ex: Dormant 70mm
    category = Column(String, nullable=True, index=True) # PROFIL, ACCESSOIRE, QUINCAILLERIE...
    material_type = Column(String) # ALU, PVC, ACIER, VERRE...
    unit = Column(String) # ml, m2, pce
    supplier = Column(String, nullable=True)
    product_type = Column(String, default="stockable") # stockable, consumable, service
    available_in_pos = Column(Boolean, default=False)
    image_url = Column(String, nullable=True)
    technical_doc_url = Column(String, nullable=True) # Fiche technique PDF
    compatible_series = Column(String, nullable=True) # Ex: "COR 60, COR 70"
    catalog_status = Column(String, default="DRAFT", index=True) # DRAFT, TO_QUALIFY, ACTIVE, BLOCKED, ARCHIVED
    
    variants = relationship("ProductVariant", back_populates="product", cascade="all, delete-orphan")

class ProductVariant(Base):
    __tablename__ = "product_variants"

    id = Column(Integer, primary_key=True, index=True)
    product_id = Column(Integer, ForeignKey("products.id"))
    reference = Column(String, unique=True, index=True) # Ex: VEK-70-BLANC
    barcode = Column(String, unique=True, index=True, nullable=True) # Code-barres / EAN13
    color = Column(String, nullable=True)
    finish = Column(String, nullable=True)
    length_per_unit = Column(Float, nullable=True) # Ex: 6m pour barre ALU
    conditioning = Column(String, nullable=True) # unité, boîte, palette, rouleau...
    units_per_package = Column(Float, nullable=True)
    supplier_reference = Column(String, nullable=True)
    cost_price = Column(Numeric(14, 2), nullable=True)
    quantity_in_stock = Column(Float, default=0.0)
    min_threshold = Column(Float, default=10.0)
    image_url = Column(String, nullable=True)
    location = Column(String, nullable=True) # Ex: Rayon B3

    product = relationship("Product", back_populates="variants")
    quants = relationship("StockQuant", back_populates="variant", cascade="all, delete-orphan")
    moves = relationship("StockMove", back_populates="variant", cascade="all, delete-orphan")

    reserved_quantity = 0.0
    available_quantity = 0.0


class ProductAuditLog(Base):
    __tablename__ = "product_audit_logs"

    id = Column(Integer, primary_key=True, index=True)
    product_id = Column(Integer, ForeignKey("products.id", ondelete="CASCADE"), nullable=False, index=True)
    variant_id = Column(Integer, ForeignKey("product_variants.id", ondelete="SET NULL"), nullable=True, index=True)
    action = Column(String, nullable=False, index=True)
    changes = Column(JSON, nullable=True)
    reason = Column(Text, nullable=True)
    author = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False, index=True)

# --- ODOO INVENTORY ENGINE ---
class StockLocation(Base):
    __tablename__ = "stock_locations"
    id = Column(Integer, primary_key=True, index=True)
    parent_id = Column(Integer, ForeignKey("stock_locations.id"), nullable=True)
    name = Column(String, index=True) # WH/Stock, Virtual/Inventory, Partner/Vendor
    usage = Column(String, default="internal") # internal, supplier, customer, inventory, production
    is_active = Column(Boolean, default=True)

    children = relationship("StockLocation", back_populates="parent", cascade="all, delete-orphan")
    parent = relationship("StockLocation", back_populates="children", remote_side=[id])

class StockQuant(Base):
    __tablename__ = "stock_quants"
    __table_args__ = (
        # Un seul quant par couple (variante, emplacement) : l'unicité arbitre
        # les créations concurrentes dans get_or_create_quant.
        UniqueConstraint("variant_id", "location_id", name="uq_stock_quants_variant_location"),
    )
    id = Column(Integer, primary_key=True, index=True)
    variant_id = Column(Integer, ForeignKey("product_variants.id"))
    location_id = Column(Integer, ForeignKey("stock_locations.id"))
    quantity = Column(Float, default=0.0)

    variant = relationship("ProductVariant")
    location = relationship("StockLocation")

class StockMove(Base):
    __tablename__ = "stock_moves"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, index=True) # e.g. WH/IN/0001
    date = Column(DateTime, default=utcnow)
    variant_id = Column(Integer, ForeignKey("product_variants.id"))
    location_id = Column(Integer, ForeignKey("stock_locations.id"), nullable=True) # Source
    location_dest_id = Column(Integer, ForeignKey("stock_locations.id"), nullable=True) # Dest
    quantity = Column(Float)
    state = Column(String, default="done")
    notes = Column(String, nullable=True)
    author = Column(String, default="Système")
    source_screen = Column(String, nullable=True)
    document_type = Column(String, nullable=True)
    document_reference = Column(String, nullable=True)
    business_reason = Column(String, nullable=True)

    variant = relationship("ProductVariant")
    source_location = relationship("StockLocation", foreign_keys=[location_id])
    dest_location = relationship("StockLocation", foreign_keys=[location_dest_id])

class StockReservation(Base):
    __tablename__ = "stock_reservations"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True)
    sale_order_id = Column(Integer, ForeignKey("sale_orders.id"), nullable=True, index=True)
    production_order_id = Column(Integer, ForeignKey("orders.id"), nullable=True, index=True)
    technical_dossier_version_id = Column(
        Integer,
        ForeignKey("technical_dossier_versions.id", ondelete="RESTRICT"),
        nullable=True,
        unique=True,
        index=True,
    )
    order_reference = Column(String, index=True, nullable=True)
    project_reference = Column(String, index=True, nullable=True)
    source_label = Column(String, nullable=True)
    # Emplacement interne auquel la réservation est ancrée : le disponible est
    # calculé sur CET emplacement et la consommation puise depuis lui.
    location_id = Column(Integer, ForeignKey("stock_locations.id"), nullable=True, index=True)
    status = Column(String, default="reserved", index=True) # reserved, consumed, cancelled
    notes = Column(Text, nullable=True)
    created_by = Column(String, default="Système")
    created_at = Column(DateTime, default=utcnow)
    consumed_at = Column(DateTime, nullable=True)

    lines = relationship("StockReservationLine", back_populates="reservation", cascade="all, delete-orphan")
    sale_order = relationship("SaleOrder")
    production_order = relationship("Order")
    technical_dossier_version = relationship("TechnicalDossierVersion")
    location = relationship("StockLocation")

    @property
    def sale_status(self):
        return self.sale_order.status if self.sale_order else None

    @property
    def sale_reference(self):
        return self.sale_order.reference if self.sale_order else None

class StockReservationLine(Base):
    __tablename__ = "stock_reservation_lines"
    id = Column(Integer, primary_key=True, index=True)
    reservation_id = Column(Integer, ForeignKey("stock_reservations.id"))
    variant_id = Column(Integer, ForeignKey("product_variants.id"), nullable=True)
    supplier = Column(String, nullable=True)
    supplier_reference = Column(String, nullable=True)
    designation = Column(String, nullable=True)
    unit = Column(String, nullable=True)
    requested_quantity = Column(Float, default=0.0)
    reserved_quantity = Column(Float, default=0.0)
    consumed_quantity = Column(Float, default=0.0)
    available_at_reservation = Column(Float, default=0.0)
    status = Column(String, default="reserved", index=True) # reserved, not_found, shortage, consumed, cancelled
    source = Column(String, nullable=True)

    reservation = relationship("StockReservation", back_populates="lines")
    variant = relationship("ProductVariant")


class WorkshopPreparation(Base):
    __tablename__ = "workshop_preparations"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True, nullable=False)
    reservation_id = Column(Integer, ForeignKey("stock_reservations.id"), unique=True, index=True, nullable=False)
    sale_order_id = Column(Integer, ForeignKey("sale_orders.id"), nullable=True, index=True)
    production_order_id = Column(Integer, ForeignKey("orders.id"), nullable=True, index=True)
    source_location_id = Column(Integer, ForeignKey("stock_locations.id"), nullable=False, index=True)
    destination_location_id = Column(Integer, ForeignKey("stock_locations.id"), nullable=False, index=True)
    status = Column(String, default="draft", index=True)  # draft, ready, handed_over, consumed, returned, cancelled
    notes = Column(Text, nullable=True)
    created_by = Column(String, default="Système")
    created_at = Column(DateTime, default=utcnow)
    handed_over_by = Column(String, nullable=True)
    handed_over_at = Column(DateTime, nullable=True)
    returned_by = Column(String, nullable=True)
    returned_at = Column(DateTime, nullable=True)

    reservation = relationship("StockReservation")
    sale_order = relationship("SaleOrder")
    production_order = relationship("Order")
    source_location = relationship("StockLocation", foreign_keys=[source_location_id])
    destination_location = relationship("StockLocation", foreign_keys=[destination_location_id])
    lines = relationship("WorkshopPreparationLine", back_populates="preparation", cascade="all, delete-orphan")


class WorkshopPreparationLine(Base):
    __tablename__ = "workshop_preparation_lines"
    id = Column(Integer, primary_key=True, index=True)
    preparation_id = Column(Integer, ForeignKey("workshop_preparations.id"), index=True, nullable=False)
    reservation_line_id = Column(Integer, ForeignKey("stock_reservation_lines.id"), nullable=False, index=True)
    variant_id = Column(Integer, ForeignKey("product_variants.id"), nullable=False, index=True)
    planned_quantity = Column(Float, default=0.0)
    prepared_quantity = Column(Float, default=0.0)
    transferred_quantity = Column(Float, default=0.0)
    returned_quantity = Column(Float, default=0.0)
    status = Column(String, default="pending", index=True)  # pending, prepared, handed_over, consumed, returned

    preparation = relationship("WorkshopPreparation", back_populates="lines")
    reservation_line = relationship("StockReservationLine")
    variant = relationship("ProductVariant")


class InventorySession(Base):
    __tablename__ = "inventory_sessions"

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True)
    name = Column(String, nullable=False)
    status = Column(String, default="draft", index=True) # scheduled, draft, counting, pending_approval, validated, cancelled
    location_id = Column(Integer, ForeignKey("stock_locations.id"), nullable=True, index=True)
    notes = Column(Text, nullable=True)
    zone_locked = Column(Boolean, default=True)
    blind_counting = Column(Boolean, default=False) # comptage aveugle : espéré masqué jusqu'à validation
    include_all_variants = Column(Boolean, default=False)
    inventory_type = Column(String, default="full", index=True) # full, cycle
    scheduled_for = Column(DateTime, nullable=True, index=True)
    cycle_frequency_days = Column(Integer, nullable=True)
    assigned_usernames = Column(JSON, nullable=False, default=list)
    approval_threshold_value = Column(Numeric(14, 2), nullable=True)
    finance_approved_by = Column(String, nullable=True)
    finance_approved_at = Column(DateTime, nullable=True)
    archived_by = Column(String, nullable=True)
    archived_at = Column(DateTime, nullable=True, index=True)
    locked_at = Column(DateTime, default=utcnow)
    unlocked_at = Column(DateTime, nullable=True)
    created_by = Column(String, default="Système")
    created_at = Column(DateTime, default=utcnow)
    validated_by = Column(String, nullable=True)
    validated_at = Column(DateTime, nullable=True)

    location = relationship("StockLocation")
    lines = relationship("InventoryCountLine", back_populates="session", cascade="all, delete-orphan")

class InventoryCountLine(Base):
    __tablename__ = "inventory_count_lines"
    __table_args__ = (
        UniqueConstraint(
            "session_id",
            "variant_id",
            "location_id",
            name="uq_inventory_count_line_session_variant_location",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("inventory_sessions.id"), index=True)
    variant_id = Column(Integer, ForeignKey("product_variants.id"), index=True)
    location_id = Column(Integer, ForeignKey("stock_locations.id"), index=True)
    expected_quantity = Column(Float, default=0.0)
    counted_quantity = Column(Float, default=0.0)
    variance_quantity = Column(Float, default=0.0)
    status = Column(String, default="ok", index=True) # pending, ok, variance, recount, validated
    reason = Column(String, nullable=True)
    notes = Column(Text, nullable=True)
    recount_requested_by = Column(String, nullable=True)
    recount_requested_at = Column(DateTime, nullable=True)
    recount_notes = Column(Text, nullable=True)
    counted_by = Column(String, default="Système")
    counted_at = Column(DateTime, default=utcnow)
    version = Column(Integer, nullable=False, default=1)
    last_client_operation_id = Column(String, nullable=True, unique=True, index=True)
    unit_cost_snapshot = Column(Numeric(14, 2), nullable=True)
    variance_value = Column(Numeric(14, 2), nullable=True)
    adjustment_move_id = Column(Integer, ForeignKey("stock_moves.id"), nullable=True)

    session = relationship("InventorySession", back_populates="lines")
    variant = relationship("ProductVariant")
    location = relationship("StockLocation")
    adjustment_move = relationship("StockMove")
    attachments = relationship(
        "InventoryCountAttachment",
        back_populates="line",
        cascade="all, delete-orphan",
    )


class InventoryCountAttachment(Base):
    __tablename__ = "inventory_count_attachments"

    id = Column(Integer, primary_key=True, index=True)
    line_id = Column(
        Integer,
        ForeignKey("inventory_count_lines.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    filename = Column(String, nullable=False)
    stored_filename = Column(String, nullable=False)
    content_type = Column(String, nullable=True)
    size_bytes = Column(Integer, nullable=False, default=0)
    uploaded_by = Column(String, nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)

    line = relationship("InventoryCountLine", back_populates="attachments")

class MMGStatus(str, enum.Enum):
    SENT = "SENT"
    IN_STUDY = "IN_STUDY"
    VALIDATED = "VALIDATED"
    IN_PRODUCTION = "IN_PRODUCTION"

class MeasureMissionStatus(str, enum.Enum):
    DRAFT = "DRAFT"
    TO_SCHEDULE = "TO_SCHEDULE"
    SCHEDULED = "SCHEDULED"
    IN_CAPTURE = "IN_CAPTURE"
    ON_SITE = "ON_SITE"
    TO_REVIEW = "TO_REVIEW"
    CORRECTION_REQUIRED = "CORRECTION_REQUIRED"
    VALIDATED = "VALIDATED"
    QUOTED = "QUOTED"
    CANCELLED = "CANCELLED"

class MMG(Base):
    __tablename__ = "mmg_dossiers"

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True) # MMG-2026-XXXXX
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=True, index=True)
    site_address_id = Column(Integer, ForeignKey("client_site_addresses.id"), nullable=True, index=True)
    measure_mission_id = Column(Integer, ForeignKey("measure_missions.id"), nullable=True, index=True)
    client_name = Column(String)
    client_contact = Column(String)
    client_address = Column(String) # Billing address
    site_address = Column(String, nullable=True) # Adresse du chantier
    client_email = Column(String)
    client_type = Column(String, default="PARTICULIER") # PRO / PARTICULIER
    
    width = Column(Float)
    height = Column(Float)
    passage_height = Column(Float)
    
    sill_height = Column(Float, nullable=True) # Hsoubassement
    transom_height = Column(Float, nullable=True) # Himposte
    shutter_type = Column(String, nullable=True) # gauche/droite/centre
    
    opening_type = Column(String) # tirant/poussant
    opening_side = Column(String) # gauche/droite
    sash_count = Column(Integer) # 1/2/3
    view_type = Column(String, default="interior") # interior/exterior
    
    # Professional & Quoting Fields
    material = Column(String, nullable=True) # ALU, PVC, etc.
    product_series = Column(String, nullable=True) # Standard, Premium, etc.
    color_ral = Column(String, nullable=True) # Ex: RAL 7016
    is_bicolor = Column(Boolean, default=False)
    texture = Column(String, nullable=True) # Sablé, Grainé
    glazing_type = Column(String, nullable=True) # Ex: 4/16/4
    installation_type = Column(String, nullable=True) # Neuf, Reno
    doublage_thickness = Column(String, nullable=True) # For Neuf: 70, 100, etc.
    keep_existing_frame = Column(Boolean, default=False) # For Reno
    
    hardware_type = Column(String, nullable=True) # Standard, Security
    is_pmr_compliant = Column(Boolean, default=False)

    # Configuration fine du formulaire (JSON) : forme, ventilation,
    # soubassement_type, doublage... + sous-clé "annexes" (volets,
    # moustiquaire, frais de pose, livraison). Source des plus-values du devis.
    configuration = Column(JSON, nullable=True)
    
    # Logistics
    floor_number = Column(Integer, default=0)
    access_difficulty = Column(String, nullable=True) # None, Crane, etc.
    environment = Column(String, default="Standard") # Standard, Coastal, Urban High-Rise
    
    photos = Column(String) # Comma separated filenames or JSON list
    signature = Column(String) # Path to signature image
    
    # Sales info
    quote_sent_at = Column(DateTime, nullable=True)
    sale_order_id = Column(Integer, ForeignKey("sale_orders.id"), nullable=True)
    
    status = Column(SAEnum(MMGStatus), default=MMGStatus.SENT)
    
    sale_order = relationship("SaleOrder", back_populates="mmg_dossiers")
    client = relationship("Client", foreign_keys=[client_id])
    site_location = relationship("ClientSiteAddress", foreign_keys=[site_address_id])
    measure_mission = relationship(
        "MeasureMission",
        back_populates="dossiers",
        foreign_keys=[measure_mission_id],
    )
    created_at = Column(DateTime, default=utcnow)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow)
    
    # Link to Order (once validated and imported)
    order_id = Column(Integer, ForeignKey("orders.id"), nullable=True)
    order = relationship("Order")

# --- REGLAGES & REFERENTIELS (CONFIG) ---
class CompanySettings(Base):
    __tablename__ = "company_settings"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_company_settings_singleton"),
        CheckConstraint("revision >= 1", name="ck_company_settings_revision"),
    )

    id = Column(Integer, primary_key=True)
    revision = Column(Integer, nullable=False)
    company_name = Column(String(200), nullable=True)
    siret = Column(String(40), nullable=True)
    vat_number = Column(String(50), nullable=True)
    contact_email = Column(String(254), nullable=True)
    phone = Column(String(50), nullable=True)
    billing_address = Column(String(500), nullable=True)
    default_currency = Column(String(3), nullable=True)
    default_tax_rate = Column(Numeric(5, 2), nullable=True)
    invoice_footer = Column(Text, nullable=True)
    sales_terms = Column(Text, nullable=True)
    updated_at = Column(DateTime, nullable=False)
    updated_by = Column(String, nullable=False)


class AppConfig(Base):
    __tablename__ = "app_configs"
    id = Column(Integer, primary_key=True, index=True)
    category = Column(String, index=True)
    value = Column(String)

# --- CHATTER & AUDIT LOG ---
class ChatterMessage(Base):
    __tablename__ = "chatter_messages"
    id = Column(Integer, primary_key=True, index=True)
    model_name = Column(String, index=True) # e.g. "product", "variant", "location", "order"
    record_id = Column(Integer, index=True)
    body = Column(Text)
    author = Column(String)
    is_system_log = Column(Boolean, default=True)
    created_at = Column(DateTime, default=utcnow)

# --- RBAC DIRECTORY ---
class Role(Base):
    __tablename__ = "roles"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, index=True)
    description = Column(String)
    permissions = relationship("Permission", secondary="role_permissions", backref="roles")

class Permission(Base):
    __tablename__ = "permissions"
    id = Column(Integer, primary_key=True, index=True)
    code = Column(String, unique=True, index=True)
    module = Column(String)
    description = Column(String)

class RolePermission(Base):
    __tablename__ = "role_permissions"
    role_id = Column(Integer, ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True)
    permission_id = Column(Integer, ForeignKey("permissions.id", ondelete="CASCADE"), primary_key=True)

# --- SALES & CRM (B2B) ---
class SaleOrder(Base):
    __tablename__ = "sale_orders"
    issuer_snapshot = Column(JSON(none_as_null=True), nullable=True)
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True) # DEVIS-2026-0001
    client_name = Column(String)
    client_contact = Column(String, nullable=True)
    client_email = Column(String, nullable=True)
    client_address = Column(String, nullable=True)
    status = Column(String, default="DRAFT") # DRAFT, SENT, VALIDATED, CANCELLED, DELIVERED
    workflow_type = Column(String, default="FREE_SALE", index=True) # FREE_SALE, FABRICATION_ESTIMATE, FABRICATION_FROM_MEASURE
    validity_days = Column(Integer, default=30)
    tax_rate = Column(Float, default=18.0) # percentage
    currency = Column(String, default="EUR")
    notes = Column(Text, nullable=True)
    author = Column(String, default="Système")
    created_at = Column(DateTime, default=utcnow)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow)
    
    # E-Signature Portal
    signature_token = Column(String, unique=True, index=True, nullable=True)
    signed_at = Column(DateTime, nullable=True)
    signed_by_ip = Column(String, nullable=True)
    
    lines = relationship("SaleOrderLine", back_populates="order", cascade="all, delete-orphan")
    mmg_dossiers = relationship("MMG", back_populates="sale_order")

class SaleOrderLine(Base):
    __tablename__ = "sale_order_lines"
    id = Column(Integer, primary_key=True, index=True)
    order_id = Column(Integer, ForeignKey("sale_orders.id"))
    line_type = Column(String, default="SERVICE", index=True) # STOCK_ITEM, SERVICE
    variant_id = Column(Integer, ForeignKey("product_variants.id"), nullable=True) # None if custom line
    description = Column(String) # Derived from variant or custom input
    quantity = Column(Float, default=1.0)
    unit_price = Column(Numeric(14, 2), default=0.0) # HT
    discount_pct = Column(Float, default=0.0) # % discount
    visual_config = Column(Text, nullable=True) # JSON string for drawing
    
    order = relationship("SaleOrder", back_populates="lines")
    variant = relationship("ProductVariant")

# --- POINT OF SALE (B2C) ---
class POSSession(Base):
    __tablename__ = "pos_sessions"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True) # POS-S-0001
    opened_by_user = Column(String)
    opened_at = Column(DateTime, default=utcnow)
    closed_at = Column(DateTime, nullable=True)
    starting_cash = Column(Numeric(14, 2), default=0.0)
    closing_cash = Column(Numeric(14, 2), nullable=True)
    status = Column(String, default="OPEN") # OPEN, CLOSED
    
    orders = relationship("POSOrder", back_populates="session", cascade="all, delete-orphan")
    cash_movements = relationship("POSCashMovement", back_populates="session", cascade="all, delete-orphan")

class POSCashMovement(Base):
    __tablename__ = "pos_cash_movements"
    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("pos_sessions.id"))
    movement_type = Column(String) # IN, OUT
    amount = Column(Numeric(14, 2), default=0.0)
    reason = Column(String)
    author = Column(String)
    created_at = Column(DateTime, default=utcnow)
    
    session = relationship("POSSession", back_populates="cash_movements")

class POSOrder(Base):
    __tablename__ = "pos_orders"
    id = Column(Integer, primary_key=True, index=True)
    session_id = Column(Integer, ForeignKey("pos_sessions.id"))
    reference = Column(String, unique=True, index=True) # TK-2026-00001
    date = Column(DateTime, default=utcnow)
    payment_method = Column(String, default="CASH") # CASH, CB, MOBO
    tax_rate = Column(Float, default=18.0)
    currency = Column(String, default="EUR")
    amount_total = Column(Numeric(14, 2), default=0.0)
    amount_paid = Column(Numeric(14, 2), default=0.0)
    amount_return = Column(Numeric(14, 2), default=0.0)
    seller_name = Column(String, default="Admin")
    
    
    session = relationship("POSSession", back_populates="orders")
    lines = relationship("POSOrderLine", back_populates="order", cascade="all, delete-orphan")

class POSOrderLine(Base):
    __tablename__ = "pos_order_lines"
    id = Column(Integer, primary_key=True, index=True)
    order_id = Column(Integer, ForeignKey("pos_orders.id"))
    variant_id = Column(Integer, ForeignKey("product_variants.id"))
    product_name = Column(String) # Saved at time of checkout
    quantity = Column(Float, default=1.0)
    unit_price = Column(Numeric(14, 2), default=0.0) # HT
    
    order = relationship("POSOrder", back_populates="lines")
    variant = relationship("ProductVariant")

# --- CLIENTS (CRM) ---
class Client(Base):
    __tablename__ = "clients"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, index=True)
    contact_name = Column(String, nullable=True)
    email = Column(String, nullable=True)
    phone = Column(String, nullable=True)
    address = Column(String, nullable=True)
    country = Column(String, default="FR")
    tax_id = Column(String, nullable=True) # NIU
    customer_type = Column(String, default="B2B") # B2B, B2C
    segment = Column(String, nullable=True, index=True)
    tags = Column(JSON, default=list, nullable=False)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=utcnow)
    contacts = relationship(
        "ClientContact",
        back_populates="client",
        cascade="all, delete-orphan",
        order_by="ClientContact.is_primary.desc(), ClientContact.name.asc()",
    )
    site_addresses = relationship(
        "ClientSiteAddress",
        back_populates="client",
        cascade="all, delete-orphan",
    )
    measure_missions = relationship("MeasureMission", back_populates="client")
    opportunities = relationship(
        "CRMOpportunity",
        back_populates="client",
        cascade="all, delete-orphan",
    )
    crm_activities = relationship(
        "CRMActivity",
        back_populates="client",
        cascade="all, delete-orphan",
    )


class ClientContact(Base):
    __tablename__ = "client_contacts"

    id = Column(Integer, primary_key=True, index=True)
    client_id = Column(
        Integer,
        ForeignKey("clients.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name = Column(String, nullable=False)
    role = Column(String, nullable=True)
    priority = Column(Integer, default=3, nullable=False, index=True)
    influence_role = Column(String, nullable=True, index=True)
    preferred_channel = Column(String, nullable=True)
    email_consent = Column(Boolean, default=False, nullable=False)
    email_consent_at = Column(DateTime, nullable=True)
    email = Column(String, nullable=True, index=True)
    phone = Column(String, nullable=True, index=True)
    is_primary = Column(Boolean, default=False, nullable=False, index=True)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    client = relationship("Client", back_populates="contacts")


class ClientSiteAddress(Base):
    __tablename__ = "client_site_addresses"

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, nullable=False, index=True)
    client_id = Column(Integer, ForeignKey("clients.id", ondelete="CASCADE"), nullable=False, index=True)
    label = Column(String, default="Chantier")
    address_line1 = Column(String, nullable=False)
    address_line2 = Column(String, nullable=True)
    postal_code = Column(String, nullable=True)
    city = Column(String, nullable=True)
    country = Column(String, default="FR")
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    contact_name = Column(String, nullable=True)
    contact_phone = Column(String, nullable=True)
    access_instructions = Column(Text, nullable=True)
    is_default = Column(Boolean, default=False)
    created_at = Column(DateTime, default=utcnow)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow)

    client = relationship("Client", back_populates="site_addresses")
    measure_missions = relationship("MeasureMission", back_populates="site")
    opportunities = relationship("CRMOpportunity", back_populates="site")

    @property
    def formatted_address(self):
        locality = " ".join(part for part in [self.postal_code, self.city] if part)
        return ", ".join(
            part
            for part in [self.address_line1, self.address_line2, locality, self.country]
            if part
        )


class CRMOpportunityStage(str, enum.Enum):
    NEW = "nouveau"
    QUALIFIED = "qualifie"
    MEASURE_TO_SCHEDULE = "metre_a_planifier"
    MEASURE_IN_PROGRESS = "metre_en_cours"
    PROPOSAL_TO_PREPARE = "proposition_a_preparer"
    PROPOSAL_TO_VALIDATE = "proposition_a_valider"
    PROPOSAL_SENT = "proposition_envoyee"
    NEGOTIATION = "negociation"
    WON = "gagne"
    LOST = "perdu"


class CRMNeedType(str, enum.Enum):
    SUPPLY_AND_INSTALL = "fourniture_pose"
    SUPPLY_ONLY = "fourniture_seule"
    AFTER_SALES = "sav"
    OTHER = "autre"


class CRMActivityType(str, enum.Enum):
    CALL = "appel"
    EMAIL = "email"
    MEETING = "rendez_vous"
    NOTE = "note"
    TASK = "tache"


class CRMActivityStatus(str, enum.Enum):
    TODO = "a_faire"
    COMPLETED = "termine"
    CANCELLED = "annule"


class CRMOpportunity(Base):
    __tablename__ = "crm_opportunities"

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, nullable=False, index=True)
    client_id = Column(
        Integer,
        ForeignKey("clients.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    site_address_id = Column(
        Integer,
        ForeignKey("client_site_addresses.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    owner_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    sale_order_id = Column(
        Integer,
        ForeignKey("sale_orders.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    title = Column(String, nullable=False)
    origin = Column(String, nullable=True, index=True)
    need_type = Column(
        String,
        default=CRMNeedType.OTHER.value,
        nullable=False,
        index=True,
    )
    stage = Column(
        String,
        default=CRMOpportunityStage.NEW.value,
        nullable=False,
        index=True,
    )
    estimated_amount = Column(Numeric(14, 2), nullable=True)
    probability = Column(Integer, default=10, nullable=False)
    next_milestone = Column(String, nullable=True)
    next_milestone_at = Column(DateTime, nullable=True, index=True)
    expected_close_date = Column(DateTime, nullable=True)
    loss_reason = Column(Text, nullable=True)
    stage_entered_at = Column(DateTime, default=utcnow, nullable=False, index=True)
    won_at = Column(DateTime, nullable=True)
    lost_at = Column(DateTime, nullable=True)
    created_by = Column(String, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    client = relationship("Client", back_populates="opportunities")
    site = relationship("ClientSiteAddress", back_populates="opportunities")
    owner = relationship("User")
    sale_order = relationship("SaleOrder")
    measure_missions = relationship(
        "MeasureMission",
        back_populates="opportunity",
        passive_deletes=True,
    )
    activities = relationship(
        "CRMActivity",
        back_populates="opportunity",
        passive_deletes=True,
    )
    reminder_plans = relationship(
        "CRMReminderPlan",
        back_populates="opportunity",
        passive_deletes=True,
    )
    stage_history = relationship(
        "CRMOpportunityStageHistory",
        back_populates="opportunity",
        cascade="all, delete-orphan",
        passive_deletes=True,
        order_by="CRMOpportunityStageHistory.changed_at",
    )

    @property
    def client_name(self):
        return self.client.name if self.client else None

    @property
    def site_reference(self):
        return self.site.reference if self.site else None

    @property
    def owner_name(self):
        if not self.owner:
            return None
        full_name = " ".join(
            part for part in [self.owner.first_name, self.owner.last_name] if part
        )
        return full_name or self.owner.username


class CRMOpportunityStageHistory(Base):
    __tablename__ = "crm_opportunity_stage_history"

    id = Column(Integer, primary_key=True, index=True)
    opportunity_id = Column(
        Integer,
        ForeignKey("crm_opportunities.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    from_stage = Column(String, nullable=True, index=True)
    to_stage = Column(String, nullable=False, index=True)
    changed_by = Column(String, nullable=False)
    changed_at = Column(DateTime, default=utcnow, nullable=False, index=True)

    opportunity = relationship("CRMOpportunity", back_populates="stage_history")


class CRMActivity(Base):
    __tablename__ = "crm_activities"

    id = Column(Integer, primary_key=True, index=True)
    client_id = Column(
        Integer,
        ForeignKey("clients.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    opportunity_id = Column(
        Integer,
        ForeignKey("crm_opportunities.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    assigned_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    activity_type = Column(String, nullable=False, index=True)
    subject = Column(String, nullable=False)
    note = Column(Text, nullable=True)
    due_at = Column(DateTime, nullable=True, index=True)
    status = Column(
        String,
        default=CRMActivityStatus.TODO.value,
        nullable=False,
        index=True,
    )
    author = Column(String, nullable=False)
    completed_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    client = relationship("Client", back_populates="crm_activities")
    opportunity = relationship("CRMOpportunity", back_populates="activities")
    assigned_user = relationship("User")

    @property
    def client_name(self):
        return self.client.name if self.client else None

    @property
    def opportunity_reference(self):
        return self.opportunity.reference if self.opportunity else None


class CRMReminderTemplate(Base):
    __tablename__ = "crm_reminder_templates"

    id = Column(Integer, primary_key=True, index=True)
    code = Column(String, unique=True, nullable=False, index=True)
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    subject_template = Column(String, nullable=False)
    body_template = Column(Text, nullable=False)
    is_active = Column(Boolean, default=True, nullable=False, index=True)
    created_by = Column(String, default="Système", nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    deliveries = relationship("CRMReminderDelivery", back_populates="template")
    rules = relationship("CRMReminderRule", back_populates="template")


class CRMReminderRule(Base):
    __tablename__ = "crm_reminder_rules"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    stage = Column(String, unique=True, nullable=False, index=True)
    delay_days = Column(Integer, default=2, nullable=False)
    template_id = Column(
        Integer,
        ForeignKey("crm_reminder_templates.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    assignment_strategy = Column(
        String,
        default="OPPORTUNITY_OWNER",
        nullable=False,
        index=True,
    )
    fixed_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    is_active = Column(Boolean, default=True, nullable=False, index=True)
    created_by = Column(String, default="Système", nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    template = relationship("CRMReminderTemplate", back_populates="rules")
    fixed_user = relationship("User")
    plans = relationship(
        "CRMReminderPlan",
        back_populates="rule",
        passive_deletes=True,
    )

    @property
    def template_name(self):
        return self.template.name if self.template else None

    @property
    def fixed_user_name(self):
        if not self.fixed_user:
            return None
        full_name = " ".join(
            part
            for part in [self.fixed_user.first_name, self.fixed_user.last_name]
            if part
        )
        return full_name or self.fixed_user.username


class CRMReminderPlan(Base):
    __tablename__ = "crm_reminder_plans"

    id = Column(Integer, primary_key=True, index=True)
    plan_key = Column(String, unique=True, nullable=False, index=True)
    rule_id = Column(
        Integer,
        ForeignKey("crm_reminder_rules.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    opportunity_id = Column(
        Integer,
        ForeignKey("crm_opportunities.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    client_id = Column(
        Integer,
        ForeignKey("clients.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    assigned_user_id = Column(
        Integer,
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    sent_delivery_id = Column(
        Integer,
        ForeignKey("crm_reminder_deliveries.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    stage_snapshot = Column(String, nullable=False, index=True)
    due_at = Column(DateTime, nullable=False, index=True)
    status = Column(String, default="PENDING", nullable=False, index=True)
    cancelled_reason = Column(Text, nullable=True)
    created_by = Column(String, default="Système", nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    rule = relationship("CRMReminderRule", back_populates="plans")
    opportunity = relationship("CRMOpportunity", back_populates="reminder_plans")
    client = relationship("Client")
    assigned_user = relationship("User")
    sent_delivery = relationship("CRMReminderDelivery")

    @property
    def client_name(self):
        return self.client.name if self.client else None

    @property
    def client_email(self):
        return self.client.email if self.client else None

    @property
    def opportunity_reference(self):
        return self.opportunity.reference if self.opportunity else None

    @property
    def opportunity_title(self):
        return self.opportunity.title if self.opportunity else None

    @property
    def assigned_user_name(self):
        if not self.assigned_user:
            return None
        full_name = " ".join(
            part
            for part in [self.assigned_user.first_name, self.assigned_user.last_name]
            if part
        )
        return full_name or self.assigned_user.username

    @property
    def template_id(self):
        return self.rule.template_id if self.rule else None

    @property
    def rule_name(self):
        return self.rule.name if self.rule else None


class CRMReminderDelivery(Base):
    __tablename__ = "crm_reminder_deliveries"

    id = Column(Integer, primary_key=True, index=True)
    reminder_key = Column(String, nullable=True, index=True)
    client_id = Column(
        Integer,
        ForeignKey("clients.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    opportunity_id = Column(
        Integer,
        ForeignKey("crm_opportunities.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    template_id = Column(
        Integer,
        ForeignKey("crm_reminder_templates.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    activity_id = Column(
        Integer,
        ForeignKey("crm_activities.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    recipient = Column(String, nullable=False)
    subject = Column(String, nullable=False)
    message = Column(Text, nullable=False)
    status = Column(String, default="PREPARED", nullable=False, index=True)
    error_message = Column(Text, nullable=True)
    sent_at = Column(DateTime, nullable=True)
    created_by = Column(String, default="Système", nullable=False)
    created_at = Column(DateTime, default=utcnow, nullable=False)

    client = relationship("Client")
    opportunity = relationship("CRMOpportunity")
    template = relationship("CRMReminderTemplate", back_populates="deliveries")
    activity = relationship("CRMActivity")

    @property
    def client_name(self):
        return self.client.name if self.client else None

    @property
    def opportunity_reference(self):
        return self.opportunity.reference if self.opportunity else None

    @property
    def template_name(self):
        return self.template.name if self.template else None


class MeasureMission(Base):
    __tablename__ = "measure_missions"

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, nullable=False, index=True)
    client_id = Column(Integer, ForeignKey("clients.id"), nullable=False, index=True)
    site_address_id = Column(Integer, ForeignKey("client_site_addresses.id"), nullable=True, index=True)
    opportunity_id = Column(
        Integer,
        ForeignKey("crm_opportunities.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    sale_order_id = Column(Integer, ForeignKey("sale_orders.id"), nullable=True, index=True)
    assigned_user_id = Column(Integer, ForeignKey("users.id"), nullable=True, index=True)
    status = Column(String, default=MeasureMissionStatus.DRAFT.value, nullable=False, index=True)
    source_type = Column(String, default="SITE_VISIT", nullable=False, index=True)
    project_scope = Column(String, default="SUPPLY_AND_INSTALL", nullable=False)
    verification_status = Column(String, default="UNVERIFIED", nullable=False, index=True)
    purpose = Column(String, nullable=True)
    scheduled_start = Column(DateTime, nullable=True)
    scheduled_end = Column(DateTime, nullable=True)
    notes = Column(Text, nullable=True)
    client_approved_at = Column(DateTime, nullable=True)
    client_approved_by = Column(String, nullable=True)
    site_verified_at = Column(DateTime, nullable=True)
    site_verified_by = Column(String, nullable=True)
    created_by = Column(String, nullable=True)
    created_at = Column(DateTime, default=utcnow)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow)

    client = relationship("Client", back_populates="measure_missions")
    site = relationship("ClientSiteAddress", back_populates="measure_missions")
    opportunity = relationship("CRMOpportunity", back_populates="measure_missions")
    sale_order = relationship("SaleOrder")
    assigned_user = relationship("User")
    dossiers = relationship(
        "MMG",
        back_populates="measure_mission",
        foreign_keys="MMG.measure_mission_id",
    )
    openings = relationship(
        "MeasureOpening",
        back_populates="mission",
        cascade="all, delete-orphan",
        order_by="MeasureOpening.sequence",
    )
    source_documents = relationship(
        "MeasureMissionDocument",
        back_populates="mission",
        cascade="all, delete-orphan",
        order_by="MeasureMissionDocument.uploaded_at",
    )
    technical_dossier = relationship(
        "TechnicalDossier",
        back_populates="mission",
        cascade="all, delete-orphan",
        uselist=False,
    )


class MeasureOpening(Base):
    __tablename__ = "measure_openings"
    __table_args__ = (
        UniqueConstraint("mission_id", "sequence", name="uq_measure_openings_mission_sequence"),
    )

    id = Column(Integer, primary_key=True, index=True)
    mission_id = Column(Integer, ForeignKey("measure_missions.id", ondelete="CASCADE"), nullable=False, index=True)
    sequence = Column(Integer, nullable=False, default=1)
    label = Column(String, nullable=False)
    room = Column(String, nullable=True)
    product_type = Column(String, default="WINDOW")
    width_mm = Column(Float, nullable=True)
    height_mm = Column(Float, nullable=True)
    passage_height_mm = Column(Float, nullable=True)
    material = Column(String, default="ALU")
    opening_type = Column(String, nullable=True)
    opening_side = Column(String, nullable=True)
    sash_count = Column(Integer, default=1)
    installation_type = Column(String, nullable=True)
    status = Column(String, default="DRAFT", nullable=False, index=True)
    configuration = Column(JSON, nullable=True)
    notes = Column(Text, nullable=True)
    created_at = Column(DateTime, default=utcnow)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow)

    mission = relationship("MeasureMission", back_populates="openings")
    documents = relationship(
        "MeasureMissionDocument",
        back_populates="opening",
        passive_deletes=True,
        order_by="MeasureMissionDocument.uploaded_at",
    )


class MeasureMissionDocument(Base):
    __tablename__ = "measure_mission_documents"

    id = Column(Integer, primary_key=True, index=True)
    mission_id = Column(
        Integer,
        ForeignKey("measure_missions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    opening_id = Column(
        Integer,
        ForeignKey("measure_openings.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    original_filename = Column(String, nullable=False)
    stored_filename = Column(String, nullable=False)
    content_type = Column(String, nullable=True)
    file_path = Column(String, nullable=False)
    file_size = Column(Integer, default=0)
    document_type = Column(String, default="SOURCE_MEASURE")
    uploaded_by = Column(String, nullable=True)
    uploaded_at = Column(DateTime, default=utcnow)

    mission = relationship("MeasureMission", back_populates="source_documents")
    opening = relationship("MeasureOpening", back_populates="documents")


class TechnicalDossier(Base):
    __tablename__ = "technical_dossiers"

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, nullable=False, index=True)
    mission_id = Column(
        Integer,
        ForeignKey("measure_missions.id", ondelete="CASCADE"),
        unique=True,
        nullable=False,
        index=True,
    )
    quoting_status = Column(String, default="DRAFT", nullable=False, index=True)
    production_status = Column(String, default="LOCKED", nullable=False, index=True)
    external_source_system = Column(String, nullable=True, index=True)
    external_project_reference = Column(String, nullable=True, index=True)
    stock_status = Column(String, default="LOCKED", nullable=False, index=True)
    stock_review_note = Column(Text, nullable=True)
    stock_source_location_id = Column(Integer, ForeignKey("stock_locations.id"), nullable=True)
    stock_validated_at = Column(DateTime, nullable=True)
    stock_validated_by = Column(String, nullable=True)
    launch_status = Column(String, default="LOCKED", nullable=False, index=True)
    launch_review_note = Column(Text, nullable=True)
    launch_validated_at = Column(DateTime, nullable=True)
    launch_validated_by = Column(String, nullable=True)
    launched_at = Column(DateTime, nullable=True)
    launched_by = Column(String, nullable=True)
    quoting_review_note = Column(Text, nullable=True)
    production_review_note = Column(Text, nullable=True)
    quoting_submitted_at = Column(DateTime, nullable=True)
    quoting_submitted_by = Column(String, nullable=True)
    quoting_validated_at = Column(DateTime, nullable=True)
    quoting_validated_by = Column(String, nullable=True)
    production_submitted_at = Column(DateTime, nullable=True)
    production_submitted_by = Column(String, nullable=True)
    production_validated_at = Column(DateTime, nullable=True)
    production_validated_by = Column(String, nullable=True)
    created_by = Column(String, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow, nullable=False)

    mission = relationship("MeasureMission", back_populates="technical_dossier")
    versions = relationship(
        "TechnicalDossierVersion",
        back_populates="dossier",
        cascade="all, delete-orphan",
        order_by="TechnicalDossierVersion.version_number",
    )


class TechnicalDossierVersion(Base):
    __tablename__ = "technical_dossier_versions"
    __table_args__ = (
        UniqueConstraint(
            "dossier_id",
            "version_number",
            name="uq_technical_dossier_versions_number",
        ),
    )

    id = Column(Integer, primary_key=True, index=True)
    dossier_id = Column(
        Integer,
        ForeignKey("technical_dossiers.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    version_number = Column(Integer, nullable=False)
    document_type = Column(String, nullable=False, default="QUOTING", index=True)
    source_system = Column(String, nullable=False, index=True)
    source_reference = Column(String, nullable=True)
    original_filename = Column(String, nullable=False)
    stored_filename = Column(String, nullable=False)
    content_type = Column(String, nullable=True)
    file_path = Column(String, nullable=False)
    file_size = Column(Integer, default=0, nullable=False)
    checksum_sha256 = Column(String, nullable=False, index=True)
    opening_ids = Column(JSON, nullable=False, default=list)
    notes = Column(Text, nullable=True)
    analysis_status = Column(String, nullable=False, default="PENDING", index=True)
    detected_document_type = Column(String, nullable=True)
    detected_source_system = Column(String, nullable=True)
    detected_project_reference = Column(String, nullable=True, index=True)
    parsed_summary = Column(JSON, nullable=False, default=dict)
    parsed_records = Column(JSON, nullable=False, default=list)
    parsed_issues = Column(JSON, nullable=False, default=list)
    analyzed_at = Column(DateTime, nullable=True)
    stock_data_approved_at = Column(DateTime, nullable=True)
    stock_data_approved_by = Column(String, nullable=True)
    previous_version_id = Column(
        Integer,
        ForeignKey("technical_dossier_versions.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    comparison_summary = Column(JSON, nullable=False, default=dict)
    impact_status = Column(String, nullable=False, default="INITIAL", index=True)
    revision_after_launch = Column(Boolean, nullable=False, default=False)
    revision_status = Column(String, nullable=False, default="NOT_REQUIRED", index=True)
    revision_review_note = Column(Text, nullable=True)
    revision_reviewed_at = Column(DateTime, nullable=True)
    revision_reviewed_by = Column(String, nullable=True)
    created_by = Column(String, nullable=True)
    created_at = Column(DateTime, default=utcnow, nullable=False)

    dossier = relationship("TechnicalDossier", back_populates="versions")
    previous_version = relationship(
        "TechnicalDossierVersion",
        remote_side=[id],
        foreign_keys=[previous_version_id],
    )

# --- FOURNISSEURS (SUPPLIERS) ---
class Supplier(Base):
    __tablename__ = "suppliers"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, unique=True, index=True)
    contact_name = Column(String, nullable=True)
    email = Column(String, nullable=True)
    phone = Column(String, nullable=True)
    address = Column(String, nullable=True)
    country = Column(String, nullable=True)
    tax_id = Column(String, nullable=True)
    supplier_status = Column(String, default="ACTIVE")
    supplier_category = Column(String, nullable=True)
    default_currency = Column(String, default="EUR")
    incoterm = Column(String, nullable=True)
    delivery_terms = Column(String, nullable=True)
    website = Column(String, nullable=True)
    payment_terms = Column(String, nullable=True)
    lead_time_days = Column(Integer, nullable=True)
    minimum_order_amount = Column(Numeric(14, 2), nullable=True)
    free_shipping_threshold = Column(Numeric(14, 2), nullable=True)
    default_discount_percent = Column(Float, default=0.0)
    price_valid_until = Column(DateTime, nullable=True)
    preferred_families = Column(Text, nullable=True)
    preferred_contact_method = Column(String, nullable=True)
    notes = Column(Text, nullable=True)
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=utcnow)

# --- ACHATS (PURCHASES) ---
class PurchaseOrderStatus(str, enum.Enum):
    DRAFT = "DRAFT"
    SENT = "SENT"
    PARTIAL = "PARTIAL"
    RECEIVED = "RECEIVED"
    CANCELLED = "CANCELLED"

class PurchaseRequestStatus(str, enum.Enum):
    DRAFT = "DRAFT"
    PENDING_APPROVAL = "PENDING_APPROVAL"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    CONVERTED = "CONVERTED"
    CANCELLED = "CANCELLED"

class PurchaseRequest(Base):
    __tablename__ = "purchase_requests"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True)
    supplier = Column(String)
    expected_date = Column(DateTime, nullable=True)
    status = Column(SAEnum(PurchaseRequestStatus), default=PurchaseRequestStatus.PENDING_APPROVAL)
    total_amount = Column(Numeric(14, 2), default=0.0)
    global_discount_percent = Column(Float, default=0.0)
    sensitivity_reason = Column(String, nullable=True)
    notes = Column(Text, nullable=True)
    requested_by = Column(String, default="Système")
    approved_by = Column(String, nullable=True)
    approved_at = Column(DateTime, nullable=True)
    rejected_by = Column(String, nullable=True)
    rejected_at = Column(DateTime, nullable=True)
    rejection_reason = Column(Text, nullable=True)
    converted_by = Column(String, nullable=True)
    converted_at = Column(DateTime, nullable=True)
    purchase_order_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=True, index=True)
    created_at = Column(DateTime, default=utcnow)
    updated_at = Column(DateTime, default=utcnow, onupdate=utcnow)

    lines = relationship("PurchaseRequestLine", back_populates="request", cascade="all, delete-orphan")
    purchase_order = relationship("PurchaseOrder")

class PurchaseRequestLine(Base):
    __tablename__ = "purchase_request_lines"
    id = Column(Integer, primary_key=True, index=True)
    request_id = Column(Integer, ForeignKey("purchase_requests.id"))
    variant_id = Column(Integer, ForeignKey("product_variants.id"))
    quantity = Column(Float, default=1.0)
    unit_price = Column(Numeric(14, 2), default=0.0)
    discount_percent = Column(Float, default=0.0)
    need_priority = Column(String, nullable=True)
    need_reason = Column(Text, nullable=True)

    request = relationship("PurchaseRequest", back_populates="lines")
    variant = relationship("ProductVariant")

class PurchaseOrder(Base):
    __tablename__ = "purchase_orders"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True) # Ex: PO-2026-0001
    supplier = Column(String)
    order_date = Column(DateTime, default=utcnow)
    expected_date = Column(DateTime, nullable=True)
    status = Column(SAEnum(PurchaseOrderStatus), default=PurchaseOrderStatus.DRAFT)
    total_amount = Column(Numeric(14, 2), default=0.0)
    global_discount_percent = Column(Float, default=0.0)
    notes = Column(Text, nullable=True)
    author = Column(String, default="Système")
    
    lines = relationship("PurchaseOrderLine", back_populates="order", cascade="all, delete-orphan")
    supplier_invoices = relationship("SupplierInvoice", back_populates="purchase_order", cascade="all, delete-orphan")
    supplier_reminders = relationship("SupplierReminder", back_populates="purchase_order", cascade="all, delete-orphan")

class PurchaseOrderLine(Base):
    __tablename__ = "purchase_order_lines"
    id = Column(Integer, primary_key=True, index=True)
    order_id = Column(Integer, ForeignKey("purchase_orders.id"))
    variant_id = Column(Integer, ForeignKey("product_variants.id"))
    quantity = Column(Float, default=1.0)
    quantity_received = Column(Float, default=0.0)
    unit_price = Column(Numeric(14, 2), default=0.0)
    discount_percent = Column(Float, default=0.0)
    
    order = relationship("PurchaseOrder", back_populates="lines")
    variant = relationship("ProductVariant")

class SupplierInvoice(Base):
    __tablename__ = "supplier_invoices"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, index=True)
    supplier_reference = Column(String, nullable=True)
    purchase_order_id = Column(Integer, ForeignKey("purchase_orders.id"), index=True)
    supplier = Column(String)
    issue_date = Column(DateTime, default=utcnow)
    due_date = Column(DateTime, nullable=True)
    status = Column(String, default="TO_PAY", index=True) # TO_PAY, PARTIAL, PAID, CANCELLED
    subtotal = Column(Numeric(14, 2), default=0.0)
    discount_amount = Column(Numeric(14, 2), default=0.0)
    total_amount = Column(Numeric(14, 2), default=0.0)
    notes = Column(Text, nullable=True)
    author = Column(String, default="Système")

    purchase_order = relationship("PurchaseOrder", back_populates="supplier_invoices")
    lines = relationship("SupplierInvoiceLine", back_populates="invoice", cascade="all, delete-orphan")
    payments = relationship("SupplierPayment", back_populates="invoice", cascade="all, delete-orphan")

class SupplierInvoiceLine(Base):
    __tablename__ = "supplier_invoice_lines"
    id = Column(Integer, primary_key=True, index=True)
    invoice_id = Column(Integer, ForeignKey("supplier_invoices.id"))
    purchase_order_line_id = Column(Integer, ForeignKey("purchase_order_lines.id"), index=True)
    variant_id = Column(Integer, ForeignKey("product_variants.id"))
    description = Column(String)
    quantity = Column(Float, default=0.0)
    unit_price = Column(Numeric(14, 2), default=0.0)
    discount_percent = Column(Float, default=0.0)
    line_total = Column(Numeric(14, 2), default=0.0)

    invoice = relationship("SupplierInvoice", back_populates="lines")
    purchase_order_line = relationship("PurchaseOrderLine")
    variant = relationship("ProductVariant")

class SupplierPayment(Base):
    __tablename__ = "supplier_payments"
    id = Column(Integer, primary_key=True, index=True)
    supplier_invoice_id = Column(Integer, ForeignKey("supplier_invoices.id"), nullable=False, index=True)
    supplier = Column(String, index=True)
    amount = Column(Numeric(14, 2), default=0.0)
    method = Column(String, default="TRANSFER")
    reference = Column(String, nullable=True)
    notes = Column(Text, nullable=True)
    payment_date = Column(DateTime, default=utcnow)
    created_by = Column(String, default="Système")
    created_at = Column(DateTime, default=utcnow)

    invoice = relationship("SupplierInvoice", back_populates="payments")

class SupplierDispute(Base):
    __tablename__ = "supplier_disputes"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True)
    supplier = Column(String, index=True)
    purchase_order_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=True, index=True)
    supplier_invoice_id = Column(Integer, ForeignKey("supplier_invoices.id"), nullable=True, index=True)
    title = Column(String)
    description = Column(Text, nullable=True)
    category = Column(String, default="OTHER")  # DELAY, QUANTITY, QUALITY, PRICE, DOCUMENT, OTHER
    severity = Column(String, default="MEDIUM")  # LOW, MEDIUM, HIGH, BLOCKING
    status = Column(String, default="OPEN", index=True)  # OPEN, IN_PROGRESS, RESOLVED, CANCELLED
    expected_quantity = Column(Float, nullable=True)
    received_quantity = Column(Float, nullable=True)
    expected_unit_price = Column(Numeric(14, 2), nullable=True)
    invoiced_unit_price = Column(Numeric(14, 2), nullable=True)
    expected_action = Column(String, nullable=True)  # REDELIVER, CREDIT_NOTE, REPLACE, PRICE_CORRECTION, INFO
    due_date = Column(DateTime, nullable=True)
    blocks_receipt = Column(Boolean, default=False)
    blocks_payment = Column(Boolean, default=False)
    impact_summary = Column(Text, nullable=True)
    created_by = Column(String, default="Système")
    created_at = Column(DateTime, default=utcnow)
    closed_by = Column(String, nullable=True)
    closed_at = Column(DateTime, nullable=True)
    resolution_notes = Column(Text, nullable=True)

    purchase_order = relationship("PurchaseOrder")
    supplier_invoice = relationship("SupplierInvoice")
    attachments = relationship("SupplierDisputeAttachment", back_populates="dispute", cascade="all, delete-orphan")
    events = relationship("SupplierDisputeEvent", back_populates="dispute", cascade="all, delete-orphan")

class SupplierDisputeAttachment(Base):
    __tablename__ = "supplier_dispute_attachments"
    id = Column(Integer, primary_key=True, index=True)
    dispute_id = Column(Integer, ForeignKey("supplier_disputes.id"), nullable=False, index=True)
    original_filename = Column(String, nullable=False)
    stored_filename = Column(String, nullable=False)
    content_type = Column(String, nullable=True)
    file_path = Column(String, nullable=False)
    file_size = Column(Integer, default=0)
    uploaded_by = Column(String, default="Système")
    uploaded_at = Column(DateTime, default=utcnow)

    dispute = relationship("SupplierDispute", back_populates="attachments")

class SupplierDisputeEvent(Base):
    __tablename__ = "supplier_dispute_events"
    id = Column(Integer, primary_key=True, index=True)
    dispute_id = Column(Integer, ForeignKey("supplier_disputes.id"), nullable=False, index=True)
    event_type = Column(String, nullable=False, index=True)
    message = Column(Text, nullable=True)
    actor = Column(String, default="Système")
    created_at = Column(DateTime, default=utcnow)

    dispute = relationship("SupplierDispute", back_populates="events")

class SupplierReminder(Base):
    __tablename__ = "supplier_reminders"
    id = Column(Integer, primary_key=True, index=True)
    purchase_order_id = Column(Integer, ForeignKey("purchase_orders.id"), nullable=False, index=True)
    supplier = Column(String, index=True)
    channel = Column(String, default="email")
    recipient = Column(String, nullable=True)
    cc = Column(String, nullable=True)
    subject = Column(String, nullable=True)
    message = Column(Text, nullable=True)
    status = Column(String, default="PREPARED", index=True)  # PREPARED, SENT, SKIPPED, FAILED
    error_message = Column(Text, nullable=True)
    include_pdf = Column(Boolean, default=True)
    sent_at = Column(DateTime, nullable=True)
    created_by = Column(String, default="Système")
    created_at = Column(DateTime, default=utcnow)

    purchase_order = relationship("PurchaseOrder", back_populates="supplier_reminders")

# --- FACTURATION (FRANCE NF525) ---

class Invoice(Base):
    __tablename__ = "invoices"
    issuer_snapshot = Column(JSON(none_as_null=True), nullable=True)

    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True) # F-YYYY-XXXX
    sale_order_id = Column(Integer, ForeignKey("sale_orders.id"), nullable=True)
    client_name = Column(String)
    client_address = Column(String, nullable=True)
    client_siret = Column(String, nullable=True) # France Specific
    issue_date = Column(DateTime, default=utcnow)
    due_date = Column(DateTime)
    status = Column(String, default="DRAFT") # DRAFT, UNPAID, PARTIAL, PAID, AVOIR
    invoice_type = Column(String, default="FINAL", index=True) # DEPOSIT, FINAL, CREDIT_NOTE
    source_invoice_id = Column(Integer, ForeignKey("invoices.id"), nullable=True)
    delivery_note_id = Column(Integer, ForeignKey("delivery_notes.id"), nullable=True)
    return_move_id = Column(Integer, ForeignKey("stock_moves.id"), nullable=True)
    
    subtotal = Column(Numeric(14, 2), default=0.0)
    tax_rate = Column(Float, default=20.0) # French standard TVA
    tax_amount = Column(Numeric(14, 2), default=0.0)
    total = Column(Numeric(14, 2), default=0.0)
    
    qr_code_hash = Column(String, nullable=True) # Sceau anti-fraude HMAC-SHA256 (NF525)
    previous_seal = Column(String, nullable=True) # Sceau de la pièce précédente (chaînage NF525)
    
    lines = relationship("InvoiceLine", back_populates="invoice", cascade="all, delete-orphan")
    payments = relationship("Payment", back_populates="invoice", cascade="all, delete-orphan")
    sale_order = relationship("SaleOrder")
    source_invoice = relationship("Invoice", remote_side=[id], foreign_keys=[source_invoice_id])
    delivery_note = relationship("DeliveryNote")
    return_move = relationship("StockMove")

    @property
    def source_invoice_reference(self):
        return self.source_invoice.reference if self.source_invoice else None

class InvoiceLine(Base):
    __tablename__ = "invoice_lines"

    id = Column(Integer, primary_key=True, index=True)
    invoice_id = Column(Integer, ForeignKey("invoices.id"))
    description = Column(String)
    quantity = Column(Float, default=1.0)
    unit_price = Column(Numeric(14, 2))
    tax_rate = Column(Float, default=20.0)
    
    invoice = relationship("Invoice", back_populates="lines")

class Payment(Base):
    __tablename__ = "payments"

    id = Column(Integer, primary_key=True, index=True)
    invoice_id = Column(Integer, ForeignKey("invoices.id"))
    amount = Column(Numeric(14, 2))
    payment_date = Column(DateTime, default=utcnow)
    method = Column(String) # VIREMENT, CB, CHEQUE, ESPECES
    reference = Column(String, nullable=True) # Transaction ID
    
    invoice = relationship("Invoice", back_populates="payments")

# --- LOGISTIQUE & LIVRAISON ---
class DeliveryRoute(Base):
    start_minute = Column(Integer)
    end_minute = Column(Integer)
    fleet_vehicle_id = Column(Integer)
    driver_user_id = Column(Integer)
    revision = Column(Integer, nullable=False, default=0, server_default="0")
    __tablename__ = "delivery_routes"
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True) # ROUTE-YYYY-XXXX
    driver_name = Column(String)
    vehicle = Column(String)
    planned_date = Column(DateTime)
    status = Column(String, default="PLANNED") # PLANNED, IN_TRANSIT, COMPLETED
    
    notes = relationship("DeliveryNote", back_populates="route")

class DeliveryNote(Base):
    workshop_manifest = Column(JSON(none_as_null=True), nullable=True)
    __tablename__ = "delivery_notes"
    issuer_snapshot = Column(JSON(none_as_null=True), nullable=True)
    id = Column(Integer, primary_key=True, index=True)
    reference = Column(String, unique=True, index=True) # BL-YYYY-XXXX
    route_id = Column(Integer, ForeignKey("delivery_routes.id"), nullable=True)
    order_id = Column(Integer, ForeignKey("orders.id"), nullable=True)
    sale_order_id = Column(Integer, ForeignKey("sale_orders.id"), nullable=True)
    
    client_name = Column(String)
    delivery_address = Column(String, nullable=True)
    contact_phone = Column(String, nullable=True)
    
    status = Column(String, default="READY") # READY, ASSIGNED, IN_TRANSIT, DELIVERED, ISSUE
    signed_at = Column(DateTime, nullable=True)
    signature_path = Column(String, nullable=True) # Chemin relatif sous uploads/ de la signature client
    delivery_notes = Column(Text, nullable=True) # Changed from 'notes' to avoid name clash
    
    order = relationship("Order")
    sale_order = relationship("SaleOrder")
    route = relationship("DeliveryRoute", back_populates="notes")

class BusinessRule(Base):
    __tablename__ = "business_rules"
    id = Column(Integer, primary_key=True, index=True)
    category = Column(String, nullable=False) # PRODUCTION, PLANNING, COMMERCIAL, LOGISTIQUE
    rule_key = Column(String, unique=True, index=True, nullable=False)
    value = Column(String, nullable=False)
    value_type = Column(String, nullable=False) # number, string, boolean
    description = Column(String, nullable=True)

class DocumentSequence(Base):
    """Compteur transactionnel de numérotation des pièces commerciales (NF525).

    Une ligne par (doc_kind, année). L'incrément se fait par verrouillage de
    ligne (SELECT ... FOR UPDATE) dans la transaction courante — voir
    backend/services/document_sequences.py.
    """
    __tablename__ = "document_sequences"

    id = Column(Integer, primary_key=True, index=True)
    doc_kind = Column(String, nullable=False) # invoice, credit_note, quote, purchase_order, supplier_invoice, delivery_note, mmg
    year = Column(Integer, nullable=False)
    counter = Column(Integer, nullable=False, default=0)

    __table_args__ = (
        UniqueConstraint("doc_kind", "year", name="uq_document_sequences_kind_year"),
    )
