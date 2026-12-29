# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb", "pyyaml"]
# ///
from __future__ import annotations

import hashlib
import json
import os
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

import duckdb
import yaml
from generate_demo_data import (
    AGE_BANDS,
    DEPARTMENT_PATHS,
    DEPARTMENTS,
    LEVELS,
    Q12_ITEMS,
    TENURE_BANDS,
    configured_anchor,
    main,
    publish_current,
    write_fact,
)


class DemoDataTest(unittest.TestCase):
    def generate(self, root: Path, anchor: str) -> dict[str, object]:
        with patch.dict(
            os.environ,
            {"PA_SEMANTIC_DATA_DIR": str(root), "PA_DEMO_AS_OF_MONTH": anchor},
            clear=False,
        ):
            main()
        return json.loads((root / "current" / "manifest.json").read_text())

    def test_generator_publishes_five_year_synthetic_contracts(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "semantic_data"
            first = self.generate(root, "2026-07")
            second = self.generate(root, "2026-07")

            self.assertTrue((root / "current").is_symlink())
            self.assertEqual(first, second)
            self.assertEqual(len(list((root / "versions").iterdir())), 1)
            self.assertEqual(first["schema_version"], 3)
            self.assertEqual(first["published_at"], "2026-07-01T00:00:00Z")
            self.assertEqual(first["watermarks"]["employee_snapshot"], "2026-07")
            self.assertEqual(first["watermarks"]["q12_survey"], "2026-03")
            for name, meta in first["files"].items():
                file = root / "current" / name
                self.assertEqual(meta["sha256"], hashlib.sha256(file.read_bytes()).hexdigest())
                self.assertEqual(
                    meta["rows"],
                    duckdb.sql(
                        "SELECT count(*) FROM read_parquet(?)", params=[str(file)]
                    ).fetchall()[0][0],
                )
            generation = json.loads((root / "current" / "generation.json").read_text())
            self.assertEqual(first["vintage"], generation["vintage"])
            self.assertEqual(first["watermarks"], generation["watermarks"])
            self.assertEqual(first["coverage_starts"], generation["coverage_starts"])
            self.assertEqual(first["coverage_starts"]["employee_snapshot"], "2021-08")
            self.assertEqual(first["coverage_starts"]["leave_events"], "2021-08")
            self.assertEqual(generation["semantic_package"], "pa_demo")
            self.assertEqual(generation["generator_version"], "demo_v4")
            self.assertRegex(generation["vintage"], r"^demo_v4_2026_07_[0-9a-f]{12}$")
            fingerprint_input = {
                key: generation[key]
                for key in (
                    "schema_version",
                    "generator_version",
                    "seed",
                    "as_of_month",
                    "files",
                    "watermarks",
                    "coverage_starts",
                )
            }
            self.assertEqual(
                generation["content_fingerprint"],
                hashlib.sha256(json.dumps(fingerprint_input, sort_keys=True).encode()).hexdigest(),
            )
            self.assertIs(generation["synthetic"], True)
            self.assertEqual(generation["as_of_month"], "2026-07")
            self.assertEqual(generation["history_from"], "2021-08")
            self.assertEqual(generation["validation"]["month_coverage"], 60)
            self.assertEqual(generation["validation"]["department_balance"], "passed")
            self.assertGreaterEqual(generation["validation"]["current_headcount"], 1800)
            self.assertGreaterEqual(generation["validation"]["q12_wave_count"], 9)
            self.assertLessEqual(generation["validation"]["q12_wave_count"], 11)
            self.assertGreater(generation["validation"]["q12_current_response_rate"], 0.58)
            self.assertEqual(generation["validation"]["q12_consistency"], "passed")
            self.assertEqual(
                set(generation["files"]),
                {
                    "department_headcount_plan_fact.parquet",
                    "employee_hire_event_fact.parquet",
                    "employee_leave_event_fact.parquet",
                    "employee_month_snapshot_fact.parquet",
                    "org_units.parquet",
                    "q12_survey_participation_fact.parquet",
                    "q12_survey_response_fact.parquet",
                },
            )
            with duckdb.connect() as connection:
                for file_name, metadata in generation["files"].items():
                    if file_name == "org_units.parquet":
                        continue
                    with self.subTest(file=file_name):
                        file = str(root / "current" / file_name)
                        paths = connection.execute(
                            """SELECT DISTINCT department_id, department_id_path
                               FROM read_parquet(?)""",
                            [file],
                        ).fetchall()
                        self.assertEqual(sorted(paths), sorted(DEPARTMENT_PATHS.items()))
                        last_month = connection.execute(
                            "SELECT max(period_month) FROM read_parquet(?)", [file]
                        ).fetchone()[0]
                        self.assertGreater(metadata["rows"], 0)
                        expected_end = (
                            date(2026, 3, 1)
                            if file_name.startswith("q12_survey_")
                            else date(2026, 7, 1)
                        )
                        self.assertEqual(last_month, expected_end)
                        self.assertEqual(metadata["period_to"], expected_end.isoformat())
                        self.assertEqual(metadata["available_through"], f"{expected_end:%Y-%m}")
                        self.assertRegex(metadata["sha256"], r"^[0-9a-f]{64}$")

                org_file = str(root / "current" / "org_units.parquet")
                org_rows = connection.execute(
                    """SELECT unit_id, name, parent_id, path, organization, tier_key, tier_label,
                              represents_org, required_source, sort_order, status, selectable
                       FROM read_parquet(?) ORDER BY sort_order, unit_id""",
                    [org_file],
                ).fetchall()
                self.assertEqual(len(org_rows), 3 + len(DEPARTMENTS) + 1)
                self.assertEqual(first["files"]["org_units.parquet"]["rows"], len(org_rows))
                by_id = {row[0]: row for row in org_rows}
                for code, expected_org, order in (
                    ("technology", "产品与技术事业部", 10),
                    ("customer_solutions", "客户解决方案事业部", 20),
                    ("corporate", "企业职能中心", 30),
                ):
                    row = by_id[code]
                    self.assertEqual(
                        row,
                        (
                            code,
                            expected_org,
                            None,
                            f"/{code}/",
                            expected_org,
                            "organization",
                            "事业部",
                            expected_org,
                            None,
                            order,
                            "active",
                            True,
                        ),
                    )
                for spec in DEPARTMENTS:
                    row = by_id[spec.code]
                    self.assertEqual(row[1], spec.department_name)
                    self.assertEqual(row[3], DEPARTMENT_PATHS[spec.code])
                    self.assertEqual(row[4], spec.organization_name)
                    self.assertEqual(row[5], "sub_department" if spec.parent else "department")
                    self.assertEqual(row[6], "子部门" if spec.parent else "部门")
                    self.assertIsNone(row[7])
                    self.assertIsNone(row[8])
                    self.assertEqual(row[10:], ("active", True))
                self.assertEqual(
                    by_id["legacy_support"],
                    (
                        "legacy_support",
                        "旧版客服组",
                        "customer_solutions",
                        "/customer_solutions/legacy_support/",
                        "客户解决方案事业部",
                        "department",
                        "部门",
                        None,
                        None,
                        900,
                        "archived",
                        False,
                    ),
                )

    def test_departments_nest_inside_their_own_organization(self) -> None:
        specs = {spec.code: spec for spec in DEPARTMENTS}
        roots: dict[str, set[str]] = {}
        for code, path in DEPARTMENT_PATHS.items():
            organization, *ancestors, own = path.strip("/").split("/")
            self.assertEqual(own, code)
            roots.setdefault(specs[code].organization_name, set()).add(organization)
            for ancestor in ancestors:
                self.assertEqual(
                    specs[ancestor].organization_name, specs[code].organization_name, path
                )
        self.assertEqual(len(set.union(*roots.values())), len(roots))
        self.assertEqual(DEPARTMENT_PATHS["data"], "/technology/engineering/data/")
        self.assertEqual({path.count("/") - 1 for path in DEPARTMENT_PATHS.values()}, {2, 3})

    def test_survey_facts_are_physically_anonymous(self) -> None:
        demo_dir = Path(__file__).resolve().parent
        catalog = yaml.safe_load((demo_dir / "catalog.yml").read_text(encoding="utf-8"))
        survey_facts = {
            "q12_survey_participation_fact.parquet": ("responded_flag",),
            "q12_survey_response_fact.parquet": tuple(f"{item.code}_score" for item in Q12_ITEMS),
        }
        self.assertEqual(
            set(survey_facts),
            {
                source["table_ref"]
                for source in catalog["sources"].values()
                if source["privacy_tier"] == "strict_anonymous"
            },
        )
        dimensions = (
            *("record_key", "year", "month", "period_month"),
            *("organization_name", "department_id", "department_id_path", "department_name"),
            *("tenure_band", "job_family_name", "job_level_band"),
            *("wave_id", "wave_name", "wave_month"),
        )
        with tempfile.TemporaryDirectory() as temporary, duckdb.connect() as connection:
            root = Path(temporary) / "semantic_data"
            self.generate(root, "2026-07")
            keys: list[set[str]] = []
            for file_name, answers in survey_facts.items():
                with self.subTest(file=file_name):
                    relation = connection.from_parquet(str(root / "current" / file_name))
                    self.assertEqual(tuple(relation.columns), dimensions + answers)
                    published = [row[0] for row in relation.project("record_key").fetchall()]
                    for key in published:
                        self.assertRegex(key, r"^[0-9a-f]{32}$")
                    waves = relation.project("wave_month, record_key").fetchall()
                    self.assertEqual(waves, sorted(waves))
                    keys.append(set(published))
            self.assertFalse(set.intersection(*keys))

    def test_empty_fact_keeps_its_declared_watermark(self) -> None:
        with tempfile.TemporaryDirectory() as temporary, duckdb.connect() as connection:
            for anchor in (date(2026, 7, 1), None):
                with self.subTest(anchor=anchor):
                    metadata = write_fact(
                        connection,
                        Path(temporary),
                        "events",
                        (("period_month", "DATE"),),
                        (),
                        available_through=anchor,
                    )
                    self.assertEqual(metadata["rows"], 0)
                    self.assertIsNone(metadata["period_from"])
                    self.assertIsNone(metadata["period_to"])
                    if anchor is None:
                        self.assertNotIn("available_through", metadata)
                    else:
                        self.assertEqual(metadata["available_through"], "2026-07")

    def test_workforce_lifecycle_and_monthly_balances_are_consistent(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "semantic_data"
            self.generate(root, "2026-07")
            current = root / "current"
            snapshot = str(current / "employee_month_snapshot_fact.parquet")
            hires = str(current / "employee_hire_event_fact.parquet")
            leaves = str(current / "employee_leave_event_fact.parquet")
            plans = str(current / "department_headcount_plan_fact.parquet")
            survey_participation = str(current / "q12_survey_participation_fact.parquet")
            survey_response = str(current / "q12_survey_response_fact.parquet")

            with duckdb.connect() as connection:
                dimensions = connection.execute(
                    """
                    SELECT count(DISTINCT legal_entity_name),
                           count(DISTINCT organization_name),
                           count(DISTINCT department_name),
                           count(DISTINCT work_location),
                           count(DISTINCT employment_type),
                           count(DISTINCT gender),
                           count(DISTINCT age_band),
                           count(DISTINCT job_family_name),
                           count(DISTINCT job_level_band),
                           count(DISTINCT period_month)
                    FROM read_parquet(?)
                    """,
                    [snapshot],
                ).fetchone()
                self.assertEqual(dimensions, (2, 3, 12, 4, 2, 3, 5, 12, 5, 60))

                invalid_ids = connection.execute(
                    "SELECT count(*) FROM read_parquet(?) WHERE employee_id NOT LIKE 'DEMO-%'",
                    [snapshot],
                ).fetchone()[0]
                self.assertEqual(invalid_ids, 0)

                plan_coverage = connection.execute(
                    """
                    SELECT count(*), count(DISTINCT department_name),
                           count(DISTINCT period_month)
                    FROM read_parquet(?)
                    """,
                    [plans],
                ).fetchone()
                self.assertEqual(plan_coverage, (720, 12, 60))

                plan_scenarios = connection.execute(
                    """
                    WITH actual AS (
                      SELECT period_month, department_name, count(*) AS active_headcount
                      FROM read_parquet(?) GROUP BY ALL
                    )
                    SELECT count(*) FILTER (WHERE active_headcount < planned_headcount),
                           count(*) FILTER (WHERE active_headcount > planned_headcount)
                    FROM actual JOIN read_parquet(?) USING (period_month, department_name)
                    """,
                    [snapshot, plans],
                ).fetchone()
                self.assertGreater(plan_scenarios[0], 0)
                self.assertGreater(plan_scenarios[1], 0)

                leave_scenarios = connection.execute(
                    """
                    SELECT count(DISTINCT leave_type), count(DISTINCT period_month)
                    FROM read_parquet(?)
                    """,
                    [leaves],
                ).fetchone()
                self.assertEqual(leave_scenarios, (3, 60))

                balance_errors = connection.execute(
                    """
                    WITH closing AS (
                      SELECT period_month, organization_name, department_name,
                             count(*) AS headcount
                      FROM read_parquet(?) GROUP BY ALL
                    ), movement AS (
                      SELECT period_month, organization_name, department_name,
                             sum(hires) AS hires, sum(separations) AS separations
                      FROM (
                        SELECT period_month, organization_name, department_name,
                               count(*) AS hires, 0 AS separations
                        FROM read_parquet(?) GROUP BY ALL
                        UNION ALL
                        SELECT period_month, organization_name, department_name,
                               0 AS hires, count(*) AS separations
                        FROM read_parquet(?) GROUP BY ALL
                      ) GROUP BY ALL
                    )
                    SELECT count(*)
                    FROM closing current
                    JOIN closing previous
                      ON previous.period_month = current.period_month - INTERVAL '1 month'
                     AND previous.organization_name = current.organization_name
                     AND previous.department_name = current.department_name
                    LEFT JOIN movement
                      ON movement.period_month = current.period_month
                     AND movement.organization_name = current.organization_name
                     AND movement.department_name = current.department_name
                    WHERE current.headcount <> previous.headcount
                          + coalesce(movement.hires, 0)
                          - coalesce(movement.separations, 0)
                    """,
                    [snapshot, hires, leaves],
                ).fetchone()[0]
                self.assertEqual(balance_errors, 0)

                invalid_ages = connection.execute(
                    """
                    WITH history AS (
                      SELECT employee_id, period_month, age, tenure_years,
                             lag(age) OVER employee_history AS previous_age,
                             lag(tenure_years) OVER employee_history AS previous_tenure
                      FROM read_parquet(?)
                      WINDOW employee_history AS (
                        PARTITION BY employee_id ORDER BY period_month
                      )
                    )
                    SELECT count(*) FROM history
                    WHERE previous_age IS NOT NULL
                      AND (age < previous_age OR age > previous_age + 1
                           OR tenure_years < previous_tenure)
                    """,
                    [snapshot],
                ).fetchone()[0]
                self.assertEqual(invalid_ages, 0)

                survey_coverage = connection.execute(
                    """
                    SELECT count(DISTINCT period_month), count(DISTINCT wave_id),
                           min(wave_month), max(wave_month)
                    FROM read_parquet(?)
                    """,
                    [survey_participation],
                ).fetchone()
                self.assertEqual(survey_coverage[0], survey_coverage[1])
                self.assertGreaterEqual(survey_coverage[1], 9)
                self.assertLessEqual(survey_coverage[1], 11)
                self.assertLessEqual(survey_coverage[2], date(2021, 8, 1))
                self.assertLessEqual(survey_coverage[3], date(2026, 7, 1))

                survey_balance = connection.execute(
                    """
                    WITH participation AS (
                      SELECT period_month, wave_id, count(*) AS invited,
                             sum(responded_flag) AS responded
                      FROM read_parquet(?) GROUP BY ALL
                    ), responses AS (
                      SELECT period_month, wave_id, count(*) AS responded
                      FROM read_parquet(?) GROUP BY ALL
                    )
                    SELECT count(*)
                    FROM participation FULL JOIN responses USING (period_month, wave_id)
                    WHERE participation.responded IS DISTINCT FROM responses.responded
                       OR participation.responded > participation.invited
                    """,
                    [survey_participation, survey_response],
                ).fetchone()[0]
                self.assertEqual(survey_balance, 0)

                invalid_item = " OR ".join(
                    f"coalesce({item.code}_score, 0) NOT BETWEEN 1 AND 5" for item in Q12_ITEMS
                )
                invalid_q12_scores = connection.execute(
                    f"SELECT count(*) FROM read_parquet(?) WHERE {invalid_item}",
                    [survey_response],
                ).fetchone()[0]
                self.assertEqual(invalid_q12_scores, 0)

                wave_cohort_errors = connection.execute(
                    """
                    WITH invited AS (
                      SELECT wave_month, count(*) AS invited
                      FROM read_parquet(?) GROUP BY ALL
                    ), active AS (
                      SELECT period_month AS wave_month, count(*) AS active
                      FROM read_parquet(?) GROUP BY ALL
                    )
                    SELECT count(*) FROM invited JOIN active USING (wave_month)
                    WHERE invited <> active
                    """,
                    [survey_participation, snapshot],
                ).fetchone()[0]
                self.assertEqual(wave_cohort_errors, 0)
                self.assertEqual(
                    tuple(item.code for item in Q12_ITEMS), tuple(f"q{i:02d}" for i in range(1, 13))
                )

    def test_new_anchor_preserves_overlapping_history(self) -> None:
        with (
            tempfile.TemporaryDirectory() as first_temporary,
            tempfile.TemporaryDirectory() as second_temporary,
        ):
            first_root = Path(first_temporary) / "semantic_data"
            second_root = Path(second_temporary) / "semantic_data"
            self.generate(first_root, "2026-07")
            self.generate(second_root, "2026-08")
            with duckdb.connect() as connection:
                for filename, month in (
                    ("employee_month_snapshot_fact.parquet", "2026-07-01"),
                    ("q12_survey_participation_fact.parquet", "2026-03-01"),
                    ("q12_survey_response_fact.parquet", "2026-03-01"),
                ):
                    first_fact = str(first_root / "current" / filename)
                    second_fact = str(second_root / "current" / filename)
                    differences = connection.execute(
                        """
                        SELECT count(*) FROM (
                          (SELECT * FROM read_parquet($1) WHERE period_month = CAST($3 AS DATE))
                          EXCEPT ALL
                          (SELECT * FROM read_parquet($2) WHERE period_month = CAST($3 AS DATE))
                        )
                        """,
                        [first_fact, second_fact, month],
                    ).fetchone()[0]
                    reverse_differences = connection.execute(
                        """
                        SELECT count(*) FROM (
                          (SELECT * FROM read_parquet($1) WHERE period_month = CAST($3 AS DATE))
                          EXCEPT ALL
                          (SELECT * FROM read_parquet($2) WHERE period_month = CAST($3 AS DATE))
                        )
                        """,
                        [second_fact, first_fact, month],
                    ).fetchone()[0]
                    self.assertEqual((differences, reverse_differences), (0, 0), filename)

    def test_anchor_defaults_to_last_complete_month_and_rejects_invalid_values(self) -> None:
        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(configured_anchor(date(2026, 8, 20)), date(2026, 7, 1))
        with patch.dict(os.environ, {"PA_DEMO_AS_OF_MONTH": "2026/07"}, clear=True):
            with self.assertRaisesRegex(ValueError, "YYYY-MM"):
                configured_anchor()

    def test_kernel_package_binds_every_published_fact(self) -> None:
        demo_dir = Path(__file__).resolve().parent

        def expand_sources(doc: dict) -> dict:
            sets = doc.get("column_sets") or {}
            out = {}
            for source_id, source in doc["sources"].items():
                cols = {}
                for set_name in source.get("use") or ():
                    cols.update(sets[set_name])
                cols.update(source.get("columns") or {})
                out[source_id] = {**source, "columns": cols}
            return out

        catalog = expand_sources(
            yaml.safe_load((demo_dir / "catalog.yml").read_text(encoding="utf-8"))
        )
        policy = expand_sources(
            yaml.safe_load((demo_dir / "policy.yml").read_text(encoding="utf-8"))
        )
        units = {
            unit["id"]: unit
            for unit in (
                yaml.safe_load(path.read_text(encoding="utf-8"))
                for path in sorted((demo_dir / "units").glob("*.yml"))
            )
        }

        self.assertEqual(set(policy), set(catalog))
        for source_id, source in catalog.items():
            with self.subTest(source=source_id):
                self.assertEqual(source["id"], source_id)
                self.assertLessEqual(set(policy[source_id]["columns"]), set(source["columns"]))
                self.assertIn(source["time_column"], source["columns"])
                if source.get("org_scope"):
                    self.assertIn("department_name", source["columns"])

        self.assertGreaterEqual(len(units), 12)
        for unit_id, unit in units.items():
            with self.subTest(unit=unit_id):
                self.assertEqual(unit["status"], "certified")
                self.assertTrue(
                    unit.get("assertions"), "certified units carry regression assertions"
                )
                if "steps" in unit:
                    for step in unit["steps"]:
                        if "source" in step:
                            self.assertIn(step["source"], catalog)
                        if step["op"] == "call":
                            self.assertIn(step["unit_id"], units)
                elif "aggregate" in unit:
                    self.assertIn(unit["aggregate"]["source"], catalog)
                else:
                    self.fail("unit must declare steps or aggregate")

    def test_published_facts_cover_demo_scenarios(self) -> None:
        demo_dir = Path(__file__).resolve().parent
        catalog = yaml.safe_load((demo_dir / "catalog.yml").read_text(encoding="utf-8"))
        table_refs = {source["table_ref"] for source in catalog["sources"].values()}
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary) / "semantic_data"
            manifest = self.generate(root, "2026-07")
            current = root / "current"
            snapshot = str(current / "employee_month_snapshot_fact.parquet")
            leaves = str(current / "employee_leave_event_fact.parquet")
            plans = str(current / "department_headcount_plan_fact.parquet")

            self.assertEqual(manifest["schema_version"], 3)
            self.assertEqual(set(manifest["watermarks"]), set(catalog["sources"]))
            self.assertLessEqual(table_refs, set(manifest["files"]))
            self.assertIn(catalog["org_directory"]["table_ref"], manifest["files"])

            with duckdb.connect() as connection:
                for file_name in manifest["files"]:
                    if file_name == "org_units.parquet":
                        continue
                    org_violations = connection.execute(
                        """
                        SELECT count(*) FROM (
                          SELECT department_name FROM read_parquet(?)
                          GROUP BY department_name
                          HAVING count(DISTINCT organization_name) <> 1
                        )
                        """,
                        [str(current / file_name)],
                    ).fetchone()[0]
                    self.assertEqual(org_violations, 0, file_name)
                    if file_name.startswith("employee_"):
                        job_violations = connection.execute(
                            """
                            SELECT count(*) FROM (
                              SELECT job_title FROM read_parquet(?)
                              GROUP BY job_title
                              HAVING count(DISTINCT job_family_name) <> 1
                            )
                            """,
                            [str(current / file_name)],
                        ).fetchone()[0]
                        self.assertEqual(job_violations, 0, file_name)

                job_hierarchy_counts = connection.execute(
                    """
                    SELECT count(DISTINCT job_family_name), count(DISTINCT job_title)
                    FROM read_parquet(?)
                    """,
                    [snapshot],
                ).fetchone()
                self.assertEqual(job_hierarchy_counts, (12, 60))

                for column, expected in (
                    ("age_band", AGE_BANDS),
                    ("tenure_band", TENURE_BANDS),
                    ("job_level_band", LEVELS),
                ):
                    observed = {
                        row[0]
                        for row in connection.execute(
                            f'SELECT DISTINCT "{column}" FROM read_parquet(?)', [snapshot]
                        ).fetchall()
                    }
                    self.assertEqual(observed, set(expected), column)

                column_types = dict(
                    connection.execute(
                        "SELECT column_name, column_type FROM (DESCRIBE SELECT * FROM read_parquet(?))",
                        [snapshot],
                    ).fetchall()
                )
                self.assertEqual(column_types["age"], "INTEGER")
                self.assertEqual(column_types["tenure_years"], "DOUBLE")

                numeric_ranges = connection.execute(
                    """
                    SELECT min(age), max(age), min(tenure_years), max(tenure_years),
                           count(*) FILTER (WHERE age BETWEEN 25 AND 34 AND age_band <> '25-34岁'),
                           count(*) FILTER (WHERE tenure_years >= 5 AND tenure_band <> '5年及以上')
                    FROM read_parquet(?)
                    """,
                    [snapshot],
                ).fetchone()
                self.assertLess(numeric_ranges[0], 25)
                self.assertGreaterEqual(numeric_ranges[1], 55)
                self.assertGreaterEqual(numeric_ranges[2], 0)
                self.assertGreaterEqual(numeric_ranges[3], 5)
                self.assertEqual((numeric_ranges[4], numeric_ranges[5]), (0, 0))

                plan_availability = connection.execute(
                    """
                    SELECT count(*) FILTER (WHERE planned_headcount <= 0 OR planned_headcount IS NULL),
                           count(*)
                    FROM read_parquet(?)
                    """,
                    [plans],
                ).fetchone()
                self.assertEqual(plan_availability, (0, 720))

                zero_active_rolling_slices = connection.execute(
                    """
                    WITH latest AS (SELECT max(period_month) AS month FROM read_parquet(?)),
                    active AS (
                      SELECT department_name, employment_type, age_band, job_level_band,
                             count(*) AS active_headcount
                      FROM read_parquet(?), latest
                      WHERE period_month = latest.month
                      GROUP BY ALL
                    ),
                    rolling_leaves AS (
                      SELECT department_name, employment_type, age_band, job_level_band,
                             count(*) AS leaves
                      FROM read_parquet(?), latest
                      WHERE period_month > latest.month - INTERVAL '12 month'
                        AND period_month <= latest.month
                      GROUP BY ALL
                    )
                    SELECT count(*)
                    FROM rolling_leaves
                    LEFT JOIN active USING (department_name, employment_type, age_band, job_level_band)
                    WHERE rolling_leaves.leaves > 0
                      AND coalesce(active.active_headcount, 0) = 0
                    """,
                    [snapshot, snapshot, leaves],
                ).fetchone()[0]
                self.assertGreater(zero_active_rolling_slices, 0)

    def test_current_must_remain_an_atomic_symlink(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "current").mkdir()
            version = root / "versions" / "demo_v4_2026_07"
            version.mkdir(parents=True)
            with self.assertRaisesRegex(RuntimeError, "必须是软链接"):
                publish_current(root, version)


if __name__ == "__main__":
    unittest.main()
