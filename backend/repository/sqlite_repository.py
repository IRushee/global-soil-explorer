"""SQLite concrete implementation of the SoilObservationRepository."""

import queue
import re
import sqlite3
import threading
from collections import defaultdict
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from backend.contracts.repository import SoilObservationRepository
from backend.domain import (
    ChemicalProperties,
    Coordinate,
    DatasetMetadata,
    EnvironmentalContext,
    HydraulicProperties,
    HydrologicContext,
    LandLimitations,
    LayerMeasurements,
    PhysicalProperties,
    PropertyType,
    SoilClassification,
    SoilLayer,
    SoilObservation,
    SoilProfile,
    SoilProperty,
    SoilTexture,
    Unit,
)

IDENTIFIER_PATTERN = re.compile(r"^[A-Za-z0-9_]+$")

_LAYER_COLUMNS: tuple[str, ...] = (
    "SEQUENCE",
    "SHARE",
    "WRB4",
    "WRB2",
    "FAO90",
    "WRB_PHASES",
    "NSC",
    "DRAINAGE",
    "SWR",
    "IL",
    "ROOT_DEPTH",
    "ROOTS",
    "PHASE1",
    "PHASE2",
    "ADD_PROP",
    "TOPDEP",
    "BOTDEP",
    "TEXTURE_USDA",
    "TEXTURE_SOTER",
    "SAND",
    "SILT",
    "CLAY",
    "COARSE",
    "BULK",
    "REF_BULK",
    "PH_WATER",
    "ORG_CARBON",
    "TOTAL_N",
    "CN_RATIO",
    "CEC_SOIL",
    "CEC_CLAY",
    "CEC_EFF",
    "TEB",
    "BSAT",
    "ALUM_SAT",
    "ESP",
    "TCARBON_EQ",
    "GYPSUM",
    "ELEC_COND",
    "AWC",
)


def _validate_sql_identifier(name: str) -> str:
    """Ensure dynamic SQL identifier contains only alphanumeric and underscore chars."""
    if not IDENTIFIER_PATTERN.match(name):
        raise ValueError(f"Invalid SQL identifier name: {name}")
    return name


def _clean_numeric(val: Any) -> float | None:
    """Standardize missing/sentinel database values to None for floats."""
    if val is None:
        return None
    t = type(val)
    if t is float:
        return None if val < 0.0 else val
    if t is int:
        return None if val < 0 else float(val)
    if val in ("", "-9", "-9.0"):
        return None
    try:
        f_val = float(val)
        return None if f_val < 0.0 else f_val
    except (ValueError, TypeError):
        return None


def _clean_int(val: Any) -> int | None:
    """Standardize missing/sentinel database values to None for integers."""
    if val is None:
        return None
    t = type(val)
    if t is int:
        return None if val < 0 else val
    if t is float:
        i_val = int(val)
        return None if i_val < 0 else i_val
    if val in ("", "-9"):
        return None
    try:
        i_val = int(val)
        return None if i_val < 0 else i_val
    except (ValueError, TypeError):
        return None


def _clean_str(val: Any) -> str | None:
    """Clean string values and handle hyphen sentinels."""
    if val is None:
        return None
    s_val = val.strip() if type(val) is str else str(val).strip()
    if s_val in ("", "-9", "-"):
        return None
    return s_val


_ZONAL_CHUNK_SIZE = 900
_ZONAL_BATCH_SMU_LIMIT = 2700
_ZONAL_COL_MAP: dict[str, str] = {
    "ph": "PH_WATER",
    "ph_water": "PH_WATER",
    "organic_carbon": "ORG_CARBON",
    "org_carbon": "ORG_CARBON",
    "sand": "SAND",
    "silt": "SILT",
    "clay": "CLAY",
    "coarse_fragments": "COARSE",
    "coarse": "COARSE",
    "bulk_density": "BULK",
    "bulk": "BULK",
    "ref_bulk_density": "REF_BULK",
    "total_nitrogen": "TOTAL_N",
    "cn_ratio": "CN_RATIO",
    "cec_soil": "CEC_SOIL",
    "cec_clay": "CEC_CLAY",
    "effective_cec": "CEC_EFF",
    "teb": "TEB",
    "base_saturation": "BSAT",
    "aluminum_saturation": "ALUM_SAT",
    "esp": "ESP",
    "calcium_carbonate": "TCARBON_EQ",
    "gypsum": "GYPSUM",
    "electrical_conductivity": "ELEC_COND",
    "available_water_capacity": "AWC",
    "awc": "AWC",
}

_EMPTY_TEXTURE = SoilTexture()
_EMPTY_PHYSICAL = PhysicalProperties()
_EMPTY_CHEMICAL = ChemicalProperties()
_EMPTY_HYDRAULIC = HydraulicProperties()
_SUBSOIL_MIN_TOP_DEPTH_CM = 20.0


def _is_empty_horizon(layer: SoilLayer) -> bool:
    """Return True if a horizon has neither texture nor any measurements."""
    if layer.texture is not None and layer.texture != _EMPTY_TEXTURE:
        return False
    meas = layer.measurements
    if meas is None:
        return True
    return (
        meas.physical == _EMPTY_PHYSICAL
        and meas.chemical == _EMPTY_CHEMICAL
        and meas.hydraulic == _EMPTY_HYDRAULIC
    )


class SQLiteSoilObservationRepository(SoilObservationRepository[int]):
    """Retrieves fully constructed domain objects from the SQLite database."""

    def __init__(self, db_path: Path | str, cache_size: int = 8192) -> None:
        """Initialize the repository and pre-load lookup dictionaries.

        Args:
            db_path: Path to the SQLite database file.
            cache_size: Maximum number of SMU templates cached in memory.
        """
        self._db_path = Path(db_path)
        if not self._db_path.exists():
            raise FileNotFoundError(f"Database not found: {self._db_path}")

        self._pool: queue.LifoQueue[sqlite3.Connection] = queue.LifoQueue(maxsize=32)
        self._connections: list[sqlite3.Connection] = []
        self._conn_lock = threading.Lock()
        self._cache_lock = threading.Lock()
        self._cache_size = max(1, cache_size)
        self._obs_cache: dict[int, SoilObservation] = {}

        # Pre-load classification and limitation lookups over a single connection
        init_conn = self._open_readonly_connection()
        try:
            self._wrb4_lookup = self._load_lookup("D_WRB4", conn=init_conn)
            self._wrb2_lookup = self._load_lookup("D_WRB2", conn=init_conn)
            self._fao90_lookup = self._load_lookup("D_FAO90", conn=init_conn)
            self._koppen_lookup = self._load_lookup("D_KOPPEN", conn=init_conn)
            self._drainage_lookup = self._load_lookup("D_DRAINAGE", conn=init_conn)
            self._root_depth_lookup = self._load_lookup("D_ROOT_DEPTH", conn=init_conn)
            self._roots_lookup = self._load_lookup("D_ROOTS", conn=init_conn)
            self._phase_lookup = self._load_lookup("D_PHASE", conn=init_conn)
            self._add_prop_lookup = self._load_lookup("D_ADD_PROP", conn=init_conn)
            self._usda_texture_lookup = self._load_lookup(
                "D_TEXTURE_USDA", conn=init_conn
            )
            self._soter_texture_lookup = self._load_lookup(
                "D_TEXTURE_SOTER", conn=init_conn
            )
            self._swr_lookup = self._load_lookup("D_SWR", conn=init_conn)
            self._il_lookup = self._load_lookup("D_IL", conn=init_conn)
            self._coverage_lookup = self._load_lookup("D_COVERAGE", conn=init_conn)
            self._wrb_phases_lookup = self._load_lookup(
                "D_WRB_PHASES", conn=init_conn
            )
            self._library_lookup = self._load_library_lookup(conn=init_conn)
            self._available_layer_cols, self._layers_select_sql = (
                self._build_layers_select_sql(init_conn)
            )
        finally:
            init_conn.close()

        self._prop_mappings = [
            (PropertyType.PH_WATER, "PH_WATER", Unit.PH),
            (PropertyType.SAND, "SAND", Unit.PERCENT),
            (PropertyType.SILT, "SILT", Unit.PERCENT),
            (PropertyType.CLAY, "CLAY", Unit.PERCENT),
            (PropertyType.COARSE_FRAGMENTS, "COARSE", Unit.PERCENT),
            (PropertyType.BULK_DENSITY, "BULK", Unit.GRAM_PER_CUBIC_CENTIMETER),
            (PropertyType.ORGANIC_CARBON, "ORG_CARBON", Unit.PERCENT),
            (
                PropertyType.CATION_EXCHANGE_CAPACITY,
                "CEC_SOIL",
                Unit.CENTIMOL_CHARGE_PER_KG,
            ),
            (PropertyType.AVAILABLE_WATER_CAPACITY, "AWC", Unit.MILLIMETER),
        ]

    @staticmethod
    def _build_layers_select_sql(conn: sqlite3.Connection) -> tuple[set[str], str]:
        """Return available HWSD2_LAYERS column names and fixed SELECT query."""
        cursor = conn.cursor()
        cursor.execute('PRAGMA table_info("HWSD2_LAYERS")')
        available = {str(col[1]).upper() for col in cursor.fetchall()}
        select_exprs = [
            f'"{col}"' if col in available else "NULL" for col in _LAYER_COLUMNS
        ]
        sql = (
            f'SELECT {", ".join(select_exprs)} FROM "HWSD2_LAYERS" '
            'WHERE "HWSD2_SMU_ID" = ? ORDER BY "SEQUENCE" ASC, "TOPDEP" ASC'
        )
        return available, sql

    def _open_readonly_connection(self) -> sqlite3.Connection:
        """Open a tuned read-only SQLite connection."""
        uri = f"{self._db_path.resolve().as_uri()}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, check_same_thread=False)
        conn.execute("PRAGMA temp_store = MEMORY;")
        conn.execute("PRAGMA cache_size = -2000;")
        conn.execute("PRAGMA mmap_size = 0;")
        return conn

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        """Borrow a pooled read-only SQLite connection."""
        pooled = True
        try:
            conn = self._pool.get_nowait()
        except queue.Empty:
            conn = self._open_readonly_connection()
            with self._conn_lock:
                self._connections.append(conn)
        try:
            yield conn
        finally:
            try:
                self._pool.put_nowait(conn)
            except queue.Full:
                pooled = False
            if not pooled:
                with self._conn_lock:
                    if conn in self._connections:
                        self._connections.remove(conn)
                try:
                    conn.close()
                except Exception:
                    pass

    def close(self) -> None:
        """Close all pooled SQLite connections and clear the cache."""
        while True:
            try:
                self._pool.get_nowait()
            except queue.Empty:
                break
        with self._conn_lock:
            for conn in self._connections:
                try:
                    conn.close()
                except Exception:
                    pass
            self._connections.clear()
        with self._cache_lock:
            self._obs_cache.clear()

    def _load_lookup(
        self, table_name: str, conn: sqlite3.Connection | None = None
    ) -> dict[str, str]:
        """Load an SQLite lookup table into a symbol/code-to-value map."""
        mapping: dict[str, str] = {}
        clean_table_name = _validate_sql_identifier(table_name)
        owns_conn = conn is None
        active_conn = conn if conn is not None else self._open_readonly_connection()
        cursor = active_conn.cursor()
        try:
            cursor.execute(f'PRAGMA table_info("{clean_table_name}")')
            cols = [c[1].lower() for c in cursor.fetchall()]

            cursor.execute(f'SELECT * FROM "{clean_table_name}"')
            rows = cursor.fetchall()
            for r in rows:
                row_dict = dict(zip(cols, r))
                code = row_dict.get("code") or row_dict.get("symbol")
                val = row_dict.get("value")
                if code is not None and val is not None:
                    mapping[str(code).strip().upper()] = str(val).strip()
        except Exception:
            pass
        finally:
            if owns_conn:
                active_conn.close()
        return mapping

    def _load_library_lookup(
        self, conn: sqlite3.Connection | None = None
    ) -> dict[int, str]:
        """Load AezLibrary values from WRB_Library reference table."""
        mapping: dict[int, str] = {}
        owns_conn = conn is None
        active_conn = conn if conn is not None else self._open_readonly_connection()
        cursor = active_conn.cursor()
        try:
            cursor.execute("SELECT ID_AezLibrary, AezLibrary FROM WRB_Library")
            for r in cursor.fetchall():
                if r[0] is not None and r[1] is not None:
                    mapping[int(r[0])] = str(r[1]).strip()
        except Exception:
            pass
        finally:
            if owns_conn:
                active_conn.close()
        return mapping

    def _build_classification(self, row_dict: dict[str, Any]) -> SoilClassification:
        """Resolve database classification codes to SoilClassification."""
        return self._build_classification_from_values(
            row_dict.get("wrb4"),
            row_dict.get("wrb2"),
            row_dict.get("fao90"),
            row_dict.get("wrb_phases"),
            row_dict.get("nsc"),
        )

    def _resolve_classification_tuple(
        self,
        wrb4_code: str | None,
        wrb2_code: str | None,
        fao90_code: str | None,
    ) -> tuple[str, str, str]:
        """Resolve taxonomy standard, symbol, and class name from cleaned codes."""
        std = None
        code = None
        name = None

        if wrb4_code:
            std = "WRB 2022"
            code = wrb4_code
            name = self._wrb4_lookup.get(code.upper())
        elif wrb2_code:
            std = "WRB 2nd Edition"
            code = wrb2_code
            name = self._wrb2_lookup.get(code.upper())
        elif fao90_code:
            std = "FAO 1990"
            code = fao90_code
            name = self._fao90_lookup.get(code.upper())

        if not std or not code:
            std = "Unknown"
            code = "UN"
            name = "Unclassified"

        if not name and wrb2_code:
            name = self._wrb2_lookup.get(wrb2_code.upper())
        if not name and fao90_code:
            name = self._fao90_lookup.get(fao90_code.upper())

        if not name:
            name = f"Unresolved classification {code}"

        return std, code, name

    def _build_classification_from_values(
        self,
        wrb4_raw: Any,
        wrb2_raw: Any,
        fao90_raw: Any,
        wrb_phase_raw: Any,
        nsc_raw: Any,
    ) -> SoilClassification:
        """Resolve raw classification column values to SoilClassification."""
        wrb4_code = _clean_str(wrb4_raw)
        wrb2_code = _clean_str(wrb2_raw)
        fao90_code = _clean_str(fao90_raw)
        wrb_phase_code = _clean_str(wrb_phase_raw)
        national_classification = _clean_str(nsc_raw)

        std, code, name = self._resolve_classification_tuple(
            wrb4_code, wrb2_code, fao90_code
        )

        wrb4_name = self._wrb4_lookup.get(wrb4_code.upper()) if wrb4_code else None
        wrb2_name = self._wrb2_lookup.get(wrb2_code.upper()) if wrb2_code else None
        fao90_name = self._fao90_lookup.get(fao90_code.upper()) if fao90_code else None
        wrb_phase_name = (
            self._wrb_phases_lookup.get(wrb_phase_code.upper())
            if wrb_phase_code
            else None
        )
        dominant_group_code = (
            wrb4_code[:2] if wrb4_code else (wrb2_code[:2] if wrb2_code else None)
        )

        return SoilClassification(
            taxonomy_standard=std,
            class_symbol=code,
            class_name=name,
            wrb4_code=wrb4_code,
            wrb4_name=wrb4_name,
            wrb2_code=wrb2_code,
            wrb2_name=wrb2_name,
            fao90_code=fao90_code,
            fao90_name=fao90_name,
            wrb_phase_code=wrb_phase_code,
            wrb_phase_name=wrb_phase_name,
            dominant_group_code=dominant_group_code,
            national_classification=national_classification,
        )

    @staticmethod
    def _build_layer_properties(  # noqa: PLR0913
        ph: float | None,
        sand: float | None,
        silt: float | None,
        clay: float | None,
        coarse: float | None,
        bulk: float | None,
        oc: float | None,
        cec: float | None,
        awc: float | None,
    ) -> tuple[SoilProperty, ...]:
        """Build backward-compatible SoilProperty tuple from cleaned measurements."""
        props: list[SoilProperty] = []
        if ph is not None:
            props.append(SoilProperty(PropertyType.PH_WATER, ph, Unit.PH))
        if sand is not None:
            props.append(SoilProperty(PropertyType.SAND, sand, Unit.PERCENT))
        if silt is not None:
            props.append(SoilProperty(PropertyType.SILT, silt, Unit.PERCENT))
        if clay is not None:
            props.append(SoilProperty(PropertyType.CLAY, clay, Unit.PERCENT))
        if coarse is not None:
            props.append(
                SoilProperty(PropertyType.COARSE_FRAGMENTS, coarse, Unit.PERCENT)
            )
        if bulk is not None:
            props.append(
                SoilProperty(
                    PropertyType.BULK_DENSITY, bulk, Unit.GRAM_PER_CUBIC_CENTIMETER
                )
            )
        if oc is not None:
            props.append(SoilProperty(PropertyType.ORGANIC_CARBON, oc, Unit.PERCENT))
        if cec is not None:
            props.append(
                SoilProperty(
                    PropertyType.CATION_EXCHANGE_CAPACITY,
                    cec,
                    Unit.CENTIMOL_CHARGE_PER_KG,
                )
            )
        if awc is not None:
            props.append(
                SoilProperty(
                    PropertyType.AVAILABLE_WATER_CAPACITY, awc, Unit.MILLIMETER
                )
            )
        return tuple(props)

    def _build_layer_from_row(self, r: tuple[Any, ...]) -> SoilLayer | None:
        """Construct a SoilLayer from a fixed-order HWSD2_LAYERS tuple."""
        top_dep = r[15]
        bot_dep = r[16]
        if top_dep is None or bot_dep is None:
            return None

        texture = SoilTexture(
            usda_texture=_clean_int(r[17]),
            soter_texture=_clean_str(r[18]),
        )

        sand = _clean_numeric(r[19])
        silt = _clean_numeric(r[20])
        clay = _clean_numeric(r[21])
        coarse = _clean_numeric(r[22])
        bulk = _clean_numeric(r[23])
        phys = PhysicalProperties(
            sand=sand,
            silt=silt,
            clay=clay,
            coarse_fragments=coarse,
            bulk_density=bulk,
            ref_bulk_density=_clean_numeric(r[24]),
        )

        ph = _clean_numeric(r[25])
        oc = _clean_numeric(r[26])
        cec = _clean_numeric(r[29])
        chem = ChemicalProperties(
            ph=ph,
            organic_carbon=oc,
            total_nitrogen=_clean_numeric(r[27]),
            cn_ratio=_clean_numeric(r[28]),
            cec_soil=cec,
            cec_clay=_clean_numeric(r[30]),
            effective_cec=_clean_numeric(r[31]),
            teb=_clean_numeric(r[32]),
            base_saturation=_clean_numeric(r[33]),
            aluminum_saturation=_clean_numeric(r[34]),
            esp=_clean_numeric(r[35]),
            calcium_carbonate=_clean_numeric(r[36]),
            gypsum=_clean_numeric(r[37]),
            electrical_conductivity=_clean_numeric(r[38]),
        )

        awc = _clean_numeric(r[39])
        measure = LayerMeasurements(
            physical=phys,
            chemical=chem,
            hydraulic=HydraulicProperties(available_water_capacity=awc),
        )

        return SoilLayer(
            top_depth_cm=float(top_dep),
            bottom_depth_cm=float(bot_dep),
            properties=self._build_layer_properties(
                ph, sand, silt, clay, coarse, bulk, oc, cec, awc
            ),
            texture=texture,
            measurements=measure,
        )

    def _query_observation_template(self, key: int) -> SoilObservation:
        """Fetch and construct an immutable SoilObservation template for an SMU key."""
        with self._connection() as conn:
            cursor = conn.cursor()

            # Query SMU level climate and coverage
            cursor.execute(
                'SELECT "KOPPEN", "COVERAGE", "WRB2_CODE" FROM "HWSD2_SMU" '
                'WHERE "HWSD2_SMU_ID" = ?',
                (key,),
            )
            smu_row = cursor.fetchone()
            if smu_row:
                koppen_code = _clean_str(smu_row[0])
                coverage_code = _clean_int(smu_row[1])
                wrb2_library_code = _clean_int(smu_row[2])
            else:
                cursor.execute(
                    'SELECT "COVERAGE" FROM "HWSD2_LAYERS" '
                    'WHERE "HWSD2_SMU_ID" = ? LIMIT 1',
                    (key,),
                )
                layers_exist = cursor.fetchone()
                if not layers_exist:
                    raise KeyError(f"Observation key {key} not found.")
                koppen_code = None
                coverage_code = _clean_int(layers_exist[0])
                wrb2_library_code = None

            cursor.execute(self._layers_select_sql, (key,))
            rows = cursor.fetchall()
        if not rows:
            raise KeyError(f"Observation key {key} not found.")

        # Rows are pre-sorted by SEQUENCE ASC, TOPDEP ASC
        seq_rows: dict[int, list[tuple[Any, ...]]] = defaultdict(list)
        for r in rows:
            seq = r[0]
            if seq is not None:
                seq_rows[seq].append(r)

        profiles: list[SoilProfile] = []
        for seq in sorted(seq_rows):
            layers_data = seq_rows[seq]
            first_row = layers_data[0]

            share_val = first_row[1]
            share = float(share_val) if share_val is not None else 100.0
            classification = self._build_classification_from_values(
                first_row[2],
                first_row[3],
                first_row[4],
                first_row[5],
                first_row[6],
            )

            hydro = HydrologicContext(
                drainage=_clean_str(first_row[7]),
                water_regime=_clean_int(first_row[8]),
                impermeable_layer=_clean_int(first_row[9]),
            )

            limits = LandLimitations(
                root_depth=_clean_int(first_row[10]),
                root_obstacles=_clean_int(first_row[11]),
                phase1=_clean_int(first_row[12]),
                phase2=_clean_int(first_row[13]),
                additional_property=_clean_int(first_row[14]),
            )

            layers: list[SoilLayer] = []
            for r in layers_data:
                layer = self._build_layer_from_row(r)
                if layer is not None:
                    layers.append(layer)

            if not layers:
                continue

            if len(layers) > 1 and any(
                layers[i].top_depth_cm > layers[i + 1].top_depth_cm
                for i in range(len(layers) - 1)
            ):
                layers.sort(key=lambda layer: layer.top_depth_cm)

            while (
                len(layers) > 1
                and layers[-1].top_depth_cm >= _SUBSOIL_MIN_TOP_DEPTH_CM
                and _is_empty_horizon(layers[-1])
            ):
                layers.pop()

            profiles.append(
                SoilProfile(
                    layers=tuple(layers),
                    classification=classification,
                    composition_share=share,
                    hydrologic_context=hydro,
                    land_limitations=limits,
                    sequence_index=seq,
                )
            )

        env_ctx = (
            EnvironmentalContext(koppen_climate=koppen_code) if koppen_code else None
        )

        lib_name = (
            (
                self._library_lookup.get(wrb2_library_code)
                if wrb2_library_code is not None
                else None
            )
            or self._library_lookup.get(1)
            or "HWSD"
        )
        cov_name = (
            self._coverage_lookup.get(str(coverage_code).upper())
            if coverage_code is not None
            else None
        )
        metadata = DatasetMetadata(
            coverage=coverage_code,
            library=lib_name,
            source=cov_name or "HWSD v2.0 Database",
            dataset_version="v2.0",
            reference_identifiers=(("HWSD2_SMU_ID", str(key)),),
        )

        return SoilObservation(
            coordinate=Coordinate(0.0, 0.0),
            profiles=tuple(profiles),
            environmental_context=env_ctx,
            metadata=metadata,
        )

    def _fetch_zonal_layer_rows(
        self,
        smu_filter: set[int],
        select_sql: str,
        target_bounds: tuple[float, float] | None,
    ) -> dict[int, dict[int, list[tuple[Any, ...]]]]:
        """Query HWSD2_LAYERS rows filtered to target SMUs and horizon bounds."""
        depth_clause = ""
        depth_params: tuple[Any, ...] = ()
        if target_bounds == (0.0, 20.0):
            depth_clause = '("TOPDEP" = ? AND "BOTDEP" = ?)'
            depth_params = (0.0, 20.0)
        elif target_bounds is not None:
            depth_clause = '(("TOPDEP" = ? AND "BOTDEP" = ?) OR "TOPDEP" = 0.0)'
            depth_params = (target_bounds[0], target_bounds[1])

        seq_data: dict[int, dict[int, list[tuple[Any, ...]]]] = defaultdict(
            lambda: defaultdict(list)
        )

        def _consume(rows_iter: Any) -> None:
            for row in rows_iter:
                smu_id, seq = row[0], row[1]
                if (
                    smu_id not in smu_filter
                    or seq is None
                    or row[6] is None
                    or row[7] is None
                ):
                    continue
                seq_data[smu_id][seq].append(row)

        with self._connection() as conn:
            cursor = conn.cursor()
            if len(smu_filter) <= _ZONAL_BATCH_SMU_LIMIT:
                id_list = list(smu_filter)
                for offset in range(0, len(id_list), _ZONAL_CHUNK_SIZE):
                    chunk = id_list[offset : offset + _ZONAL_CHUNK_SIZE]
                    placeholders = ",".join("?" for _ in chunk)
                    where_sql = f'"HWSD2_SMU_ID" IN ({placeholders})'
                    if depth_clause:
                        where_sql = f"{where_sql} AND {depth_clause}"
                    cursor.execute(
                        f'SELECT {select_sql} FROM "HWSD2_LAYERS" WHERE {where_sql}',
                        (*chunk, *depth_params),
                    )
                    _consume(cursor)
            else:
                where_sql = f" WHERE {depth_clause}" if depth_clause else ""
                cursor.execute(
                    f'SELECT {select_sql} FROM "HWSD2_LAYERS"{where_sql}',
                    depth_params,
                )
                _consume(cursor)

        return seq_data

    @staticmethod
    def _extract_zonal_row_value(
        row: tuple[Any, ...], is_awc: bool
    ) -> float | None:
        """Extract clean numeric zonal value from a row, skipping non-soil AWC=0."""
        val = _clean_numeric(row[8])
        if val is None:
            return None
        if is_awc and val == 0.0 and not any(
            _clean_numeric(v) is not None for v in row[9:]
        ):
            return None
        return val

    def _summarize_zonal_sequence(
        self,
        layers_rows: list[tuple[Any, ...]],
        target_bounds: tuple[float, float] | None,
        is_awc: bool,
    ) -> tuple[tuple[str, float], list[tuple[float, float]]]:
        """Extract (class_name, share) and horizon values for one SMU sequence."""
        first = (
            min(layers_rows, key=lambda r: _clean_numeric(r[6]) or 0.0)
            if len(layers_rows) > 1
            else layers_rows[0]
        )
        share = float(first[2]) if first[2] is not None else 100.0
        _, _, class_name = self._resolve_classification_tuple(
            _clean_str(first[3]),
            _clean_str(first[4]),
            _clean_str(first[5]),
        )

        profile_vals: list[tuple[float, float]] = []
        for row in layers_rows:
            if target_bounds is not None and (
                _clean_numeric(row[6]) != target_bounds[0]
                or _clean_numeric(row[7]) != target_bounds[1]
            ):
                continue
            val = self._extract_zonal_row_value(row, is_awc)
            if val is not None:
                profile_vals.append((val, share))

        if (
            is_awc
            and not profile_vals
            and target_bounds not in (None, (0.0, 20.0))
        ):
            for row in layers_rows:
                if _clean_numeric(row[6]) != 0.0:
                    continue
                val = self._extract_zonal_row_value(row, is_awc)
                if val is not None:
                    profile_vals.append((val, share))

        return (class_name, share), profile_vals

    def summarize_zonal_property(
        self,
        smu_ids: set[int] | list[int],
        property_name: str,
        target_bounds: tuple[float, float] | None,
    ) -> dict[int, tuple[list[tuple[str, float]], list[tuple[float, float]]]] | None:
        """Batch-summarize class shares and horizon values without domain hydration."""
        sql_col = _ZONAL_COL_MAP.get(property_name.lower())
        if sql_col is None or not smu_ids or sql_col not in self._available_layer_cols:
            return None

        is_awc = sql_col == "AWC"
        core_cols = [
            c
            for c in ("PH_WATER", "ORG_CARBON", "SAND", "CLAY", "BULK")
            if is_awc and c in self._available_layer_cols
        ]
        base_cols = (
            '"HWSD2_SMU_ID", "SEQUENCE", "SHARE", "WRB4", "WRB2", "FAO90", '
            f'"TOPDEP", "BOTDEP", "{sql_col}"'
        )
        select_sql = (
            f'{base_cols}, {", ".join(f"{chr(34)}{c}{chr(34)}" for c in core_cols)}'
            if core_cols
            else base_cols
        )

        seq_data = self._fetch_zonal_layer_rows(set(smu_ids), select_sql, target_bounds)
        summaries: dict[
            int, tuple[list[tuple[str, float]], list[tuple[float, float]]]
        ] = {}
        for smu_id, seq_map in seq_data.items():
            class_shares: list[tuple[str, float]] = []
            weighted_vals: list[tuple[float, float]] = []
            for seq in sorted(seq_map):
                cls_share, prof_vals = self._summarize_zonal_sequence(
                    seq_map[seq], target_bounds, is_awc
                )
                class_shares.append(cls_share)
                weighted_vals.extend(prof_vals)
            summaries[smu_id] = (class_shares, weighted_vals)
        return summaries

    def get_by_key(
        self, key: int, coordinate: Coordinate | None = None
    ) -> SoilObservation:
        """Retrieve a fully constructed SoilObservation using a spatial key.

        Args:
            key: The dataset-specific spatial key (HWSD2_SMU_ID).
            coordinate: The validated Coordinate to associate (defaults to (0,0)).

        Returns:
            A fully constructed and validated SoilObservation object.
        """
        cached = self._obs_cache.get(key)
        if cached is None:
            fresh = self._query_observation_template(key)
            with self._cache_lock:
                cached = self._obs_cache.get(key)
                if cached is None:
                    while len(self._obs_cache) >= self._cache_size:
                        self._obs_cache.pop(next(iter(self._obs_cache)))
                    self._obs_cache[key] = fresh
                    cached = fresh

        if coordinate is None or coordinate == cached.coordinate:
            return cached

        return SoilObservation(
            coordinate=coordinate,
            profiles=cached.profiles,
            environmental_context=cached.environmental_context,
            metadata=cached.metadata,
        )
