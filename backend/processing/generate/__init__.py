"""Generation stage of the offline preprocessing pipeline."""

import logging
import sqlite3
from pathlib import Path

from backend.processing.shared.context import PreprocessingContext
from backend.spatial.compressed_raster import build_bilz_from_raster

logger = logging.getLogger(__name__)
SUPPORTED_NBITS_FOR_BILZ = 16


def ensure_sqlite_indexes(db_path: Path) -> None:
    """Create query-optimizing indexes on the generated SQLite database."""
    if not db_path.exists():
        return
    ro_uri = f"{db_path.resolve().as_uri()}?mode=ro"
    ro_conn = sqlite3.connect(ro_uri, uri=True)
    try:
        existing_indexes = {
            row[0]
            for row in ro_conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index'"
            ).fetchall()
        }
        if {
            "idx_hwsd2_layers_smu_seq_top",
            "idx_hwsd2_layers_seq_layer",
        }.issubset(existing_indexes):
            return
    finally:
        ro_conn.close()

    conn = sqlite3.connect(str(db_path))
    try:
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        if "HWSD2_LAYERS" in tables:
            conn.execute(
                'CREATE INDEX IF NOT EXISTS "idx_hwsd2_layers_smu_seq_top" '
                'ON "HWSD2_LAYERS" ("HWSD2_SMU_ID", "SEQUENCE", "TOPDEP")'
            )
            conn.execute(
                'CREATE INDEX IF NOT EXISTS "idx_hwsd2_layers_seq_layer" '
                'ON "HWSD2_LAYERS" ("SEQUENCE", "LAYER")'
            )
            conn.commit()
    finally:
        conn.close()


def generate_runtime_assets(context: PreprocessingContext) -> None:
    """Generate final query-optimized runtime files (.bilz grid and SQLite indexes).

    Args:
        context: The PreprocessingContext instance.
    """
    logger.info(
        "Generating runtime query assets for %s (v%s) in %s",
        context.config.dataset_name,
        context.config.dataset_version,
        context.config.output_dir,
    )
    context.config.output_dir.mkdir(parents=True, exist_ok=True)

    bil_str = context.discovered_paths.get("bil")
    hdr_str = context.discovered_paths.get("hdr")
    if bil_str and hdr_str:
        bil_path = Path(bil_str)
        hdr_path = Path(hdr_str)
        bilz_path = context.config.output_dir / f"{context.config.dataset_name}.bilz"
        if bil_path.exists() and hdr_path.exists() and not bilz_path.exists():
            nbits = int(context.metadata.get("nbits", SUPPORTED_NBITS_FOR_BILZ))
            if nbits == SUPPORTED_NBITS_FOR_BILZ:
                build_bilz_from_raster(bil_path, hdr_path, bilz_path)

    db_path = context.config.output_dir / f"{context.config.dataset_name}.db"
    if not db_path.exists():
        db_path = context.config.output_dir / "hwsd.db"
    ensure_sqlite_indexes(db_path)
    logger.info("Runtime asset generation completed.")
