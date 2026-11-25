"""Extraction stage of the offline preprocessing pipeline."""

import logging
import zipfile
from pathlib import Path

from backend.processing.shared.config import PreprocessingConfig
from backend.spatial.compressed_raster import build_bilz_from_raster

logger = logging.getLogger(__name__)


def extract_archive(config: PreprocessingConfig) -> None:
    """Stream-convert compressed dataset archives without inflating huge .bil files.

    If `raw_data_dir` contains a compressed archive (`.zip` or `.bil.gz`) and no
    uncompressed `.bil` exists, small metadata files (`.hdr`, `.prj`, `.mdb`) are
    extracted to `output_dir / 'extracted'` while the large `.bil` payload is
    streamed row-by-row directly into a compact `.bilz` file in `output_dir`.
    """
    logger.info(
        "Checking for compressed %s (v%s) archives in %s",
        config.dataset_name,
        config.dataset_version,
        config.raw_data_dir,
    )
    if not config.raw_data_dir.is_dir():
        return

    existing_bil = next(config.raw_data_dir.rglob("*.bil"), None)
    if existing_bil is not None:
        logger.info("Uncompressed BIL found at %s; skipping extraction.", existing_bil)
        return

    zip_files = sorted(config.raw_data_dir.glob("*.zip"))
    gz_files = sorted(config.raw_data_dir.glob("*.bil.gz"))

    config.output_dir.mkdir(parents=True, exist_ok=True)
    bilz_out = config.output_dir / f"{config.dataset_name}.bilz"

    if zip_files:
        zip_path = zip_files[0]
        hdr_path = next(config.raw_data_dir.glob("*.hdr"), None)
        extracted_dir = config.output_dir / "extracted"
        with zipfile.ZipFile(zip_path, "r") as zf:
            for member in zf.infolist():
                if member.is_dir():
                    continue
                ext = Path(member.filename).suffix.lower()
                # Extract only lightweight files; never inflate the 1.87 GB .bil
                if ext in {".hdr", ".prj", ".mdb", ".stx"}:
                    extracted_dir.mkdir(parents=True, exist_ok=True)
                    dest = extracted_dir / Path(member.filename).name
                    if not dest.exists():
                        with zf.open(member, "r") as src, open(dest, "wb") as dst:
                            dst.write(src.read())
                    if ext == ".hdr" and hdr_path is None:
                        hdr_path = dest

        if hdr_path is not None and not bilz_out.exists():
            logger.info("Streaming .bil from %s into %s", zip_path, bilz_out)
            build_bilz_from_raster(zip_path, hdr_path, bilz_out)
    elif gz_files:
        hdr_path = next(config.raw_data_dir.glob("*.hdr"), None)
        if hdr_path is not None and not bilz_out.exists():
            logger.info("Streaming .bil from %s into %s", gz_files[0], bilz_out)
            build_bilz_from_raster(gz_files[0], hdr_path, bilz_out)
    else:
        logger.info("No compressed raster archive found; nothing to extract.")
