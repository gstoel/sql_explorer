from pathlib import Path

import pytest

from sql_analysis.schema_loader import load_schema_json

SCHEMA = load_schema_json(Path(__file__).parent.parent / "schema.json")

WHERE_GROUP_SQL = """
SELECT constructorId, COUNT(*) AS num_results, SUM(points) AS total_points
FROM results WHERE raceId = 1053 GROUP BY constructorId
"""

JOIN4_SQL = """
SELECT ra.year, ra.name AS race_name, d.forename, d.surname, c.name AS constructor_name, r.position, r.points
FROM results r
JOIN races ra ON ra.raceId = r.raceId
JOIN drivers d ON d.driverId = r.driverId
JOIN constructors c ON c.constructorId = r.constructorId
WHERE ra.year = 2023
ORDER BY ra.round, r.position
"""

STAR_SQL = "SELECT * FROM drivers WHERE nationality = 'British'"

CTE_SQL = """
WITH constructor_points AS (
    SELECT ra.year, r.constructorId, SUM(r.points) AS total_points
    FROM results r JOIN races ra ON ra.raceId = r.raceId
    GROUP BY ra.year, r.constructorId
)
SELECT cp.year, c.name AS constructor_name, cp.total_points
FROM constructor_points cp
JOIN constructors c ON c.constructorId = cp.constructorId
ORDER BY cp.year, cp.total_points DESC
"""


@pytest.fixture
def schema():
    return SCHEMA
