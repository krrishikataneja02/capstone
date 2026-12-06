"""Building floor area, which scales the simulated energy use.

Revision ID: 003_floor_area
Revises: 002_twin_ref
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "003_floor_area"
down_revision: Union[str, None] = "002_twin_ref"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("buildings") as batch:
        batch.add_column(sa.Column("floor_area_m2", sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("buildings") as batch:
        batch.drop_column("floor_area_m2")
