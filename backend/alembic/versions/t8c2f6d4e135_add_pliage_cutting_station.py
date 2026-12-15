"""Configure the Coupe station of the Pliage workshop."""

from alembic import op

revision = "t8c2f6d4e135"
down_revision = "s7b1e5c9d243"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        INSERT INTO stations (code, display_name, material, order_index)
        VALUES ('PLIAGE_COUPE', 'Coupe', 'AUTRES', 5)
        ON CONFLICT (code) DO NOTHING
    """)


def downgrade():
    # Keep configured posts and assignments when rolling back application code.
    pass
