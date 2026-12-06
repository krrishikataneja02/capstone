"""Link buildings to the upes-twin 3D footprints.

Revision ID: 002_twin_ref
Revises: 001_initial
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "002_twin_ref"
down_revision: Union[str, None] = "001_initial"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # batch mode so SQLite (which can't ALTER constraints) gets a table rebuild
    with op.batch_alter_table("buildings") as batch:
        batch.add_column(sa.Column("twin_ref", sa.String(64), nullable=True))
        batch.create_unique_constraint("uq_building_twin_ref", ["twin_ref"])


def downgrade() -> None:
    with op.batch_alter_table("buildings") as batch:
        batch.drop_constraint("uq_building_twin_ref", type_="unique")
        batch.drop_column("twin_ref")
