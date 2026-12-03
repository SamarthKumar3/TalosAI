"""Persist agent runs that are waiting for a person to respond."""

from alembic import op
from sqlalchemy import JSON, Column, inspect

revision = "0015_human_input"
down_revision = "0014_conversation_repository"
branch_labels = None
depends_on = None


def upgrade() -> None:
    columns = {column["name"] for column in inspect(op.get_bind()).get_columns("agent_runs")}
    if "human_input" not in columns:
        op.add_column("agent_runs", Column("human_input", JSON, nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("agent_runs") as batch:
        batch.drop_column("human_input")
