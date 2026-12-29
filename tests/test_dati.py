"""Controlli sui dati e sulla logica di aggiornamento.  Uso:  py -m unittest discover tests"""

import json
import sqlite3
import sys
import unittest
from contextlib import closing
from datetime import date, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
sys.path.insert(0, str(ROOT / "scripts"))

import aggiorna_dati as pipeline  # noqa: E402


def read(name):
    return json.loads((DATA / name).read_text(encoding="utf-8"))


class DataTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.centers = read("data-center.json")["siti"]
        cls.year = read("citta.json")
        cls.news = read("novita.json")

    def test_each_city_has_a_complete_year(self):
        start, end = (date.fromisoformat(self.year[key]) for key in ("inizio", "fine"))
        hours = ((end - start).days + 1) * 24
        self.assertIn(hours, (8760, 8784))
        self.assertEqual(len(self.year["mesi"]), 12)
        for city in self.year["citta"]:
            self.assertEqual(len(city["prezzo"]), hours, city["nome"])
            self.assertEqual(len(city["temperatura"]), hours, city["nome"])
            self.assertEqual(len(city["co2"]), 12, city["nome"])

    def test_values_are_plausible(self):
        for city in self.year["citta"]:
            self.assertTrue(all(-40 < value < 50 for value in city["temperatura"]), city["nome"])
            self.assertTrue(all(-1000 < value < 5000 for value in city["prezzo"]), city["nome"])
            self.assertTrue(all(0 < value < 1200 for value in city["co2"]), city["nome"])

    def test_sites_have_position_and_sorted_history(self):
        for site in self.centers:
            self.assertTrue(-90 <= site["lat"] <= 90 and -180 <= site["lon"] <= 180, site["nome"])
            dates = [day for day, _ in site["crescita"]]
            self.assertEqual(dates, sorted(dates), site["nome"])

    def test_news_refer_to_sites_on_the_map(self):
        names = {site["nome"] for site in self.centers}
        self.assertTrue(all(item["sito"] in names for item in self.news))
        self.assertEqual(len({item["id"] for item in self.news}), len(self.news))

    @unittest.skipUnless((DATA / "atlante.sqlite").exists(), "il database si crea con aggiorna_dati.py")
    def test_database_and_export_match(self):
        with closing(sqlite3.connect(DATA / "atlante.sqlite")) as db:
            count, power = db.execute("SELECT COUNT(*), SUM(mw_it_attuali) FROM data_center").fetchone()
        self.assertEqual(count, len(self.centers))
        self.assertAlmostEqual(power, sum(site["mw_it_attuali"] for site in self.centers), places=3)


class LogicTest(unittest.TestCase):
    def test_local_midnight_follows_summer_time(self):
        cases = {
            date(2026, 1, 15): "2026-01-14T23:00", date(2026, 7, 15): "2026-07-14T22:00",
            date(2026, 3, 29): "2026-03-28T23:00", date(2026, 3, 30): "2026-03-29T22:00",
            date(2026, 10, 25): "2026-10-24T22:00", date(2026, 10, 26): "2026-10-25T23:00",
        }
        for day, expected in cases.items():
            self.assertEqual(pipeline.local_midnight(day).strftime("%Y-%m-%dT%H:%M"), expected)

    def test_months_cross_the_year(self):
        months = pipeline.month_range("2027-02")
        self.assertEqual((months[0], months[-1], len(months)), ("2026-03", "2027-02", 12))
        self.assertEqual(pipeline.month_end("2028-02"), date(2028, 2, 29))
        self.assertEqual(pipeline.month_end("2026-12"), date(2026, 12, 31))

    def test_news_report_additions_and_growth_but_not_forecasts(self):
        today = date(2027, 1, 10)
        site = {
            "nome": "Prova", "aggiunto": "2027-01-09", "mw_it_attuali": 80,
            "crescita": [["2020-01-01", 10], ["2026-12-01", 80], [(today + timedelta(days=5)).isoformat(), 200]],
        }
        news = pipeline.build_news([site], today)
        self.assertEqual([(item["tipo"], item["a"]) for item in news], [("nuovo", 80), ("potenza", 80)])


if __name__ == "__main__":
    unittest.main()
