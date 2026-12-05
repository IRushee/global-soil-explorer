"""Lookup table verification script auditing code coverage and orphans via SQL GROUP BY."""

import sqlite3
import sys
from pathlib import Path
from typing import Any

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "output" / "hwsd.db"


def analyze_lookup(
    cursor: sqlite3.Cursor,
    lookup_table: str,
    code_col: str,
    core_cols: list[tuple[str, str]],
) -> dict[str, Any]:
    """Audit lookup coverage using SQLite C-side GROUP BY instead of full Python row scans."""
    total_entries = cursor.execute(f"SELECT COUNT(*) FROM {lookup_table}").fetchone()[0]
    lookup_rows = cursor.execute(
        f"SELECT {code_col}, COUNT(*) FROM {lookup_table} "
        f"WHERE {code_col} IS NOT NULL GROUP BY {code_col}"
    ).fetchall()
    lookup_codes = {row[0] for row in lookup_rows}
    distinct_codes = len(lookup_codes)
    duplicates = sum(1 for _, cnt in lookup_rows if cnt > 1)
    is_int_code = bool(lookup_codes) and isinstance(next(iter(lookup_codes)), int)

    used_codes_set: set[Any] = set()
    null_count = 0
    orphan_set: set[Any] = set()

    for c_table, c_col in core_cols:
        # Aggregate distinct codes in SQLite C so Python inspects ~dozens of groups, not millions of rows
        for val, cnt in cursor.execute(
            f"SELECT {c_col}, COUNT(*) FROM {c_table} GROUP BY {c_col}"
        ):
            if val is None or val in ("", -9, "-9"):
                null_count += cnt
                continue
            norm = val
            if is_int_code:
                try:
                    norm = int(val)
                except (TypeError, ValueError):
                    pass
            elif isinstance(val, str):
                norm = val.strip()

            if norm in lookup_codes:
                used_codes_set.add(norm)
            else:
                orphan_set.add(norm)

    return {
        "table": lookup_table,
        "rows": total_entries,
        "distinct": distinct_codes,
        "used": len(used_codes_set),
        "unused": len(lookup_codes - used_codes_set),
        "duplicates": duplicates,
        "nulls": null_count,
        "orphans": len(orphan_set),
    }


def main() -> None:
    if not DB_PATH.exists():
        print(f"Error: Database missing at {DB_PATH}")
        sys.exit(1)

    configs = [
        ("D_KOPPEN", "CODE", [("HWSD2_SMU", "KOPPEN")]),
        (
            "D_DRAINAGE",
            "CODE",
            [("HWSD2_LAYERS", "DRAINAGE"), ("HWSD2_SMU", "DRAINAGE")],
        ),
        (
            "D_ROOT_DEPTH",
            "CODE",
            [("HWSD2_LAYERS", "ROOT_DEPTH"), ("HWSD2_SMU", "ROOT_DEPTH")],
        ),
        ("D_ROOTS", "CODE", [("HWSD2_LAYERS", "ROOTS"), ("HWSD2_SMU", "ROOTS")]),
        (
            "D_PHASE",
            "CODE",
            [
                ("HWSD2_LAYERS", "PHASE1"),
                ("HWSD2_LAYERS", "PHASE2"),
                ("HWSD2_SMU", "PHASE1"),
                ("HWSD2_SMU", "PHASE2"),
            ],
        ),
        (
            "D_ADD_PROP",
            "CODE",
            [("HWSD2_LAYERS", "ADD_PROP"), ("HWSD2_SMU", "ADD_PROP")],
        ),
        (
            "D_TEXTURE_USDA",
            "CODE",
            [("HWSD2_LAYERS", "TEXTURE_USDA"), ("HWSD2_SMU", "TEXTURE_USDA")],
        ),
        ("D_TEXTURE_SOTER", "CODE", [("HWSD2_LAYERS", "TEXTURE_SOTER")]),
        ("D_SWR", "CODE", [("HWSD2_LAYERS", "SWR")]),
        ("D_IL", "CODE", [("HWSD2_LAYERS", "IL"), ("HWSD2_SMU", "IL")]),
    ]

    print(
        "| Lookup | Rows | Distinct Codes | Used | Unused | Duplicates | NULL | Orphans | Validation |"
    )
    print("| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |")

    with sqlite3.connect(str(DB_PATH)) as conn:
        cursor = conn.cursor()
        for table, code_col, core_cols in configs:
            res = analyze_lookup(cursor, table, code_col, core_cols)
            status = "PASS" if res["orphans"] == 0 else "FAIL"
            print(
                f"| {res['table']} | {res['rows']} | {res['distinct']} | {res['used']} | "
                f"{res['unused']} | {res['duplicates']} | {res['nulls']} | {res['orphans']} | {status} |"
            )


if __name__ == "__main__":
    main()
