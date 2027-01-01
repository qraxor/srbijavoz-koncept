"""Tests for extracting the 2026/2027 BG:VOZ timetable from the official PDF."""
from __future__ import annotations

import unittest
from pathlib import Path

from scripts.extract_official_bgvoz_2027_pdf import (
    ALL_WEEKDAYS,
    BUNDLE_VERSION,
    DEFAULT_PDF,
    OFFICIAL_NOTE,
    SOURCE_URL,
    WEEKDAYS_ONLY,
    build_timetable,
    extract_timetable,
    parse_holiday_dates,
    parse_pdf_updated_at,
    parse_time,
    parse_validity,
)

RESTRICTED_NUMBERS = [
    8000, 8003, 8004, 8007, 8008, 8011, 8012, 8015,
    8020, 8027, 8028, 8031, 8032, 8035, 8042, 8043, 8048,
    8205, 8307, 8314, 8321, 8328, 8331, 8332, 8339,
]
HOLIDAY_DATES = [
    "2027-01-01", "2027-01-02", "2027-01-07",
    "2027-02-15", "2027-02-16", "2027-04-30",
    "2027-05-01", "2027-05-02", "2027-05-03", "2027-05-04",
    "2027-11-11",
]


class PdfTimeParsingTests(unittest.TestCase):
    def test_parses_normal_and_source_malformed_time_tokens(self) -> None:
        cases = {
            "5:39": (339, "5:39"),
            "6:05": (365, "6:05"),
            "11.11": (671, "11:11"),
            "1013": (613, "10:13"),
            "10.29": (629, "10:29"),
            "21.42": (1302, "21:42"),
            "16.42": (1002, "16:42"),
            "6.15": (375, "6:15"),
            "6.40": (400, "6:40"),
            "17.16": (1036, "17:16"),
            "1936": (1176, "19:36"),
            "21.54": (1314, "21:54"),
            "11.52": (712, "11:52"),
            "21.57": (1317, "21:57"),
            "6.11": (371, "6:11"),
        }
        for raw, expected in cases.items():
            with self.subTest(raw=raw):
                self.assertEqual(parse_time(raw), expected)

    def test_rejects_unrecognized_or_out_of_range_time_tokens(self) -> None:
        for raw in ("", "12:60", "24:00", "12345", "abc"):
            with self.subTest(raw=raw):
                with self.assertRaises(ValueError):
                    parse_time(raw)


class PdfFooterParsingTests(unittest.TestCase):
    def test_extracts_season_validity_and_repeated_holiday_list(self) -> None:
        extracted = extract_timetable(DEFAULT_PDF)
        self.assertEqual(extracted["season"], "2026/2027")
        self.assertEqual(extracted["validFrom"], "2026-12-13")
        self.assertEqual(extracted["validTo"], "2027-12-11")
        self.assertEqual(extracted["holidayDates"], HOLIDAY_DATES)

    def test_rejects_conflicting_holiday_lists(self) -> None:
        text = (
            "1. и 2. јануар 2027.г.;\n"
            "1., 2. и 7. јануар 2027.г.;\n"
        )
        with self.assertRaises(ValueError):
            parse_holiday_dates(text)

    def test_rejects_unrecognized_holiday_segment(self) -> None:
        with self.assertRaises(ValueError):
            parse_holiday_dates("1. и 2. јануар 2027.г.; нешто\n")

    def test_rejects_missing_or_reversed_validity(self) -> None:
        with self.assertRaises(ValueError):
            parse_validity("РЕД ВОЖЊЕ 2026/2027 без датума")
        with self.assertRaises(ValueError):
            parse_validity(
                "РЕД ВОЖЊЕ 2026/2027\nВажи од 11.12.2027. до 13.12.2026. године"
            )

    def test_reads_official_pdf_update_date_from_metadata(self) -> None:
        self.assertEqual(parse_pdf_updated_at({"modDate": "D:20261211122038+01'00'"}), "2026-12-11")
        self.assertEqual(parse_pdf_updated_at({"creationDate": "D:20261211121838+01'00'"}), "2026-12-11")
        with self.assertRaises(ValueError):
            parse_pdf_updated_at({})


class OfficialPdfTimetableTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.extracted = extract_timetable(DEFAULT_PDF)
        cls.bundle = build_timetable(cls.extracted)
        cls.runs = {run["number"]: run for run in cls.bundle["runs"]}

    def test_bundle_metadata_describes_the_official_pdf(self) -> None:
        self.assertEqual(self.bundle["version"], BUNDLE_VERSION)
        self.assertNotIn("provisional", self.bundle["version"].lower())
        self.assertEqual(self.bundle["validFrom"], "2026-12-13")
        self.assertEqual(self.bundle["validTo"], "2027-12-11")
        self.assertEqual(self.bundle["updatedAt"], "2026-12-11")
        self.assertEqual(self.bundle["sourceUrl"], SOURCE_URL)
        self.assertEqual(self.bundle["noServiceDates"], [])
        self.assertEqual(len(self.bundle["runs"]), 102)
        self.assertEqual([run["number"] for run in self.bundle["runs"]], sorted(self.runs))
        self.assertTrue(all("officialTrainId" not in run for run in self.bundle["runs"]))

    def test_pdf_has_four_tables_with_documented_column_counts(self) -> None:
        self.assertEqual(
            [(table["page"], table["columns"]) for table in self.extracted["tables"]],
            [(1, 26), (1, 26), (2, 25), (2, 26)],
        )
        self.assertEqual(sum(len(run["stops"]) for run in self.bundle["runs"]), 1279)

    def test_shaded_columns_define_exactly_25_restricted_runs(self) -> None:
        restricted = [
            run["number"]
            for run in self.bundle["runs"]
            if "officialNote" in run
        ]
        self.assertEqual(restricted, RESTRICTED_NUMBERS)
        self.assertEqual(len(restricted), 25)
        for number in restricted:
            run = self.runs[number]
            self.assertEqual(run["weekdays"], WEEKDAYS_ONLY)
            self.assertEqual(run["noServiceDates"], HOLIDAY_DATES)
            self.assertEqual(run["officialNote"], OFFICIAL_NOTE)

    def test_unshaded_8036_is_an_all_days_run_in_the_pdf(self) -> None:
        for number, run in self.runs.items():
            if number in RESTRICTED_NUMBERS:
                continue
            self.assertEqual(run["weekdays"], ALL_WEEKDAYS, number)
            self.assertNotIn("noServiceDates", run, number)
            self.assertNotIn("officialNote", run, number)
        self.assertEqual(self.runs[8036]["weekdays"], ALL_WEEKDAYS)
        self.assertEqual(self.runs[8036]["stops"][0], {"stationId": "ovca", "time": 1032})
        self.assertEqual(self.runs[8036]["stops"][-1], {"stationId": "batajnica", "time": 1078})

    def test_single_row_cells_do_not_invent_departure_times(self) -> None:
        self.assertEqual(self.runs[8001]["stops"][4], {"stationId": "zemun", "time": 352})
        self.assertEqual(self.runs[8036]["stops"][2], {"stationId": "krnjaca", "time": 1039})
        self.assertEqual(
            sum(1 for run in self.bundle["runs"] for stop in run["stops"] if "departureTime" in stop),
            59,
        )

    def test_duplicate_rows_become_arrival_departure_pairs_or_one_equal_time(self) -> None:
        stop_8001_beograd = next(stop for stop in self.runs[8001]["stops"] if stop["stationId"] == "beograd")
        self.assertEqual(stop_8001_beograd, {"stationId": "beograd", "time": 365, "departureTime": 366})
        stop_7100_resnik = next(stop for stop in self.runs[7100]["stops"] if stop["stationId"] == "resnik")
        self.assertEqual(stop_7100_resnik, {"stationId": "resnik", "time": 384, "departureTime": 386})
        for number, station_id, expected in (
            (7102, "resnik", 400),
            (8034, "beograd", 1025),
            (8042, "beograd", 1176),
        ):
            with self.subTest(number=number):
                stop = next(stop for stop in self.runs[number]["stops"] if stop["stationId"] == station_id)
                self.assertEqual(stop, {"stationId": station_id, "time": expected})

    def test_duplicate_8340_uses_the_complete_table_2_sequence(self) -> None:
        stops = self.runs[8340]["stops"]
        self.assertEqual(
            [stop["stationId"] for stop in stops],
            [
                "ovca", "sebes", "krnjaca", "krnjacamost", "pancevackimost",
                "vukovspomenik", "karadjordjevpark", "beograd", "tosinbunar", "zemun",
            ],
        )
        self.assertEqual(self.runs[8340]["group"], "ovca-zemun")
        self.assertEqual(stops[-3:], [
            {"stationId": "beograd", "time": 1368, "departureTime": 1369},
            {"stationId": "tosinbunar", "time": 1378},
            {"stationId": "zemun", "time": 1380},
        ])

    def test_all_stop_times_are_ordered_within_each_run(self) -> None:
        for run in self.bundle["runs"]:
            stops = run["stops"]
            self.assertGreaterEqual(len(stops), 2)
            for index, stop in enumerate(stops):
                if "departureTime" in stop:
                    self.assertGreater(stop["departureTime"], stop["time"])
                    departure = stop["departureTime"]
                else:
                    departure = stop["time"]
                if index + 1 < len(stops):
                    self.assertLessEqual(departure, stops[index + 1]["time"])
        previous_times = [stop["time"] for stop in self.bundle["runs"][0]["stops"]]
        self.assertEqual(previous_times, sorted(previous_times))

    def test_script_defaults_point_to_bundled_pdf(self) -> None:
        self.assertTrue(Path(DEFAULT_PDF).is_file())


if __name__ == "__main__":
    unittest.main()
