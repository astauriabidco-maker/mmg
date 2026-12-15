"""Give the existing active Pliage crew access to the Coupe post."""

from alembic import op

revision = "u9d3a7b5f246"
down_revision = "t8c2f6d4e135"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        INSERT INTO user_stations (user_id, station_id)
        SELECT crew.id, cutting.id
        FROM user_stations AS membership
        JOIN users AS crew ON crew.id = membership.user_id
        JOIN stations AS folding ON folding.id = membership.station_id
            AND folding.code = 'AUTRES_PLIAGE' AND folding.material = 'AUTRES'
        JOIN stations AS cutting ON cutting.code = 'PLIAGE_COUPE' AND cutting.material = 'AUTRES'
        WHERE crew.is_active IS TRUE AND crew.invitation_status = 'ACTIVE'
            AND (
                (crew.role = 'OPERATOR' AND crew.access_mode IN ('PIN', 'HYBRID')
                    AND crew.pin_hash IS NOT NULL AND crew.pin_hash <> '')
                OR (crew.role = 'WORKSHOP_PVC_PLIAGE_LEAD' AND crew.workshop_operator_pin_hash IS NOT NULL
                    AND crew.workshop_operator_pin_hash <> '')
            )
        ON CONFLICT (user_id, station_id) DO NOTHING
    """)


def downgrade():
    # Keep memberships confirmed by the workshop and any changes made since rollout.
    pass
