#!/usr/bin/env python3
"""Build the 2026/2027 BG:VOZ timetable bundle from the official Srbija Voz PDF.

Requires PyMuPDF (``python -m pip install pymupdf``). The script reads the local
official PDF snapshot, validates its structure, footer rules and stop times, and
writes ``src/bgvoz-2026-2027-timetable.json``. It performs no network requests.

Official source:
https://www.srbvoz.rs/wp-content/redvoznje/rv_bg_voza_za_2025.pdf
(season 2026/2027, valid 13.12.2026–11.12.2027).
"""
from __future__ import annotations

import argparse
import json
import re
from collections import defaultdict
from datetime import date
from pathlib import Path
from typing import Any

import pymupdf

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PDF = ROOT / "data/raw/rv_bg_voza_za_2025.pdf"
DEFAULT_OUTPUT = ROOT / "src/bgvoz-2026-2027-timetable.json"
SOURCE_URL = "https://www.srbvoz.rs/wp-content/redvoznje/rv_bg_voza_za_2025.pdf"
BUNDLE_VERSION = "2026/2027 BG:VOZ · official PDF timetable"
OFFICIAL_NOTE = "Ne saob. sub, ned i 1, 2 i 7 jan, 15 i 16 feb, 30 apr, 1, 2, 3 i 4 maj, 11 nov 2027"

EXPECTED_TABLES = 4
EXPECTED_COLUMNS = 103  # includes train 8340 duplicated in tables 2 and 4
EXPECTED_RUNS = 102
EXPECTED_RESTRICTED_RUNS = 25
EXPECTED_TIMED_STOPS = 1279

ALL_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6]  # JavaScript getDay(): Sunday=0, Saturday=6
WEEKDAYS_ONLY = [1, 2, 3, 4, 5]
PINK_FILL = (0.95, 0.86, 0.86)
PINK_TOLERANCE = 0.025

STATION_BY_LABEL = {
    "Батајница": "batajnica",
    "Камендин стајалиште": "kamendin",
    "Земунско поље": "zemunpolje",
    "Алтина стајалиште": "altina",
    "Земун": "zemun",
    "Тошин бунар стај.": "tosinbunar",
    "Тошин Бунар": "tosinbunar",
    "Нови Београд": "novibeograd",
    "Београд Центар": "beograd",
    "Карађорђев парк": "karadjordjevpark",
    "Вуков споменик": "vukovspomenik",
    "Панчевачки мост": "pancevackimost",
    "Крњача мост": "krnjacamost",
    "Крњача укр.": "krnjaca",
    "Крњача укрсница": "krnjaca",
    "Себеш стај.": "sebes",
    "Овча": "ovca",
    "Лазаревац": "lazarevac",
    "Вреоци": "vreoci",
    "Степојевац": "stepojevac",
    "Лесковац Колубарски": "leskovackolubarski",
    "Велики Борак": "velikiborak",
    "Барајево Центар": "barajevocentar",
    "Барајево укрсница": "barajevo",
    "Бела река": "belareka",
    "Ресник": "resnik",
    "Кијево стај.": "kijevo",
    "Кнежевац": "knezevac",
    "Раковица": "rakovica",
}

HOLIDAY_MONTHS = {
    "јануар": 1,
    "фебруар": 2,
    "март": 3,
    "април": 4,
    "мај": 5,
    "јун": 6,
    "јул": 7,
    "август": 8,
    "септембар": 9,
    "октобар": 10,
    "новембар": 11,
    "децембар": 12,
}
HOLIDAY_SEGMENT = re.compile(
    r"^\s*(?P<days>\d[\d\s.,и]*?)\s+(?P<month>"
    + "|".join(HOLIDAY_MONTHS)
    + r")\s+(?P<year>\d{4})\.г\.\s*$"
)
VALIDITY_PATTERN = re.compile(
    r"Важи од\s+(\d{1,2})\.(\d{1,2})\.(\d{4})\.\s+до\s+(\d{1,2})\.(\d{1,2})\.(\d{4})\."
)
SEASON_PATTERN = re.compile(r"РЕД ВОЖЊЕ\s+(\d{4}/\d{4})")


def parse_time(raw: str) -> tuple[int, str]:
    """Normalize one PDF time token, including source typos such as ``6.40`` or ``1013``."""
    text = raw.strip()
    digits = re.sub(r"\D", "", text)
    if len(digits) not in (3, 4):
        raise ValueError(f"Unrecognized timetable time token: {raw!r}")
    hours = int(digits[:-2])
    minutes = int(digits[-2:])
    if not (0 <= hours <= 23 and 0 <= minutes < 60):
        raise ValueError(f"Out-of-range timetable time token: {raw!r}")
    return hours * 60 + minutes, f"{hours}:{minutes:02d}"


def normalized_label(label: str) -> str:
    return re.sub(r"\s+", " ", label).strip()


def cluster_words(page: pymupdf.Page) -> list[dict[str, Any]]:
    words: list[dict[str, Any]] = []
    for x0, y0, x1, y1, text, *_ in page.get_text("words"):
        words.append({
            "x0": x0,
            "x1": x1,
            "yc": (y0 + y1) / 2,
            "xc": (x0 + x1) / 2,
            "text": text,
        })
    words.sort(key=lambda word: (word["yc"], word["x0"]))
    rows: list[dict[str, Any]] = []
    for word in words:
        target = None
        for row in reversed(rows[-4:]):
            if abs(row["yc"] - word["yc"]) <= 4.5:
                target = row
                break
        if target is None:
            rows.append({"yc": word["yc"], "words": [word]})
        else:
            target["words"].append(word)
            ys = [item["yc"] for item in target["words"]]
            target["yc"] = (min(ys) + max(ys)) / 2
    for row in rows:
        row["words"].sort(key=lambda word: word["x0"])
    return rows


def is_pink(color: tuple[float, ...] | None) -> bool:
    return bool(color and len(color) >= 3 and all(abs(color[index] - PINK_FILL[index]) <= PINK_TOLERANCE for index in range(3)))


def detect_pink_columns(page: pymupdf.Page, columns: list[dict[str, Any]], pitch: float, body_top: float, body_bottom: float) -> set[int]:
    restricted: set[int] = set()
    for drawing in page.get_drawings():
        rect = drawing.get("rect")
        if rect is None or not is_pink(drawing.get("fill")):
            continue
        if rect.width < 5 or rect.height < 5:
            continue
        if rect.y1 < body_top - 20 or rect.y0 > body_bottom + 20:
            continue
        center_x = (rect.x0 + rect.x1) / 2
        index = min(range(len(columns)), key=lambda item: abs(columns[item]["xc"] - center_x))
        if abs(columns[index]["xc"] - center_x) <= pitch * 0.55:
            restricted.add(index)
    return restricted


def parse_page_tables(page: pymupdf.Page, page_number: int) -> list[dict[str, Any]]:
    rows = cluster_words(page)
    headers: list[tuple[int, dict[str, Any], list[dict[str, Any]]]] = []
    for row_index, row in enumerate(rows):
        numbers = [
            word
            for word in row["words"]
            if word["x0"] > 160 and re.fullmatch(r"[78]\d{3}", word["text"])
        ]
        if len(numbers) >= 20:
            headers.append((row_index, row, numbers))

    tables: list[dict[str, Any]] = []
    for header_index, (row_index, header_row, number_words) in enumerate(headers):
        next_header_index = headers[header_index + 1][0] if header_index + 1 < len(headers) else len(rows)
        anchors = sorted(number_words, key=lambda word: word["x0"])
        columns = [
            {
                "number": int(word["text"]),
                "x0": word["x0"],
                "xc": word["xc"],
            }
            for word in anchors
        ]
        pitch = (anchors[-1]["x0"] - anchors[0]["x0"]) / (len(anchors) - 1)

        station_rows: list[dict[str, Any]] = []
        for row in rows[row_index + 1:next_header_index]:
            left = [word for word in row["words"] if word["x0"] < 160]
            label = normalized_label(" ".join(word["text"] for word in left))
            right = [word for word in row["words"] if word["x0"] >= 160]
            if label not in STATION_BY_LABEL:
                if label and right and any(
                    re.fullmatch(r"\d{1,2}[:.]\d{2}", word["text"])
                    or set(word["text"]) <= {"│", "|"}
                    for word in right
                ):
                    raise ValueError(f"Unmapped station row label on page {page_number}: {label!r}")
                continue

            cell_words: dict[int, list[dict[str, Any]]] = defaultdict(list)
            for word in right:
                column_index = min(range(len(columns)), key=lambda item: abs(columns[item]["x0"] - word["x0"]))
                if abs(columns[column_index]["x0"] - word["x0"]) > pitch * 0.55:
                    raise ValueError(
                        f"Cell outside timetable columns on page {page_number} row {label!r}: {word['text']!r}"
                    )
                cell_words[column_index].append(word)

            cells: dict[int, str] = {}
            for column_index, words in cell_words.items():
                ordered = sorted(words, key=lambda word: word["x0"])
                text = "".join(word["text"] for word in ordered).strip()
                if not text:
                    continue
                if all(character in "│|" for character in text):
                    cells[column_index] = "│"
                elif re.search(r"\d", text):
                    cells[column_index] = text
                else:
                    raise ValueError(
                        f"Unexpected non-time cell on page {page_number} row {label!r}: {text!r}"
                    )
            station_rows.append({
                "y": row["yc"],
                "label": label,
                "stationId": STATION_BY_LABEL[label],
                "cells": cells,
            })

        if not station_rows:
            raise ValueError(f"No station rows found under header on page {page_number}")
        body_top = min(row["y"] for row in station_rows)
        body_bottom = max(row["y"] for row in station_rows)
        restricted_columns = detect_pink_columns(page, columns, pitch, body_top, body_bottom)

        runs: list[dict[str, Any]] = []
        for column_index, column in enumerate(columns):
            segments: list[tuple[str, str]] = []
            for row in station_rows:
                value = row["cells"].get(column_index)
                if value is None or value == "│":
                    continue
                segments.append((row["stationId"], value))

            stops: list[dict[str, Any]] = []
            cursor = 0
            while cursor < len(segments):
                station_id, value = segments[cursor]
                if cursor + 1 < len(segments) and segments[cursor + 1][0] == station_id:
                    if cursor + 2 < len(segments) and segments[cursor + 2][0] == station_id:
                        raise ValueError(
                            f"More than two rows for station {station_id} on train {column['number']}"
                        )
                    next_value = segments[cursor + 1][1]
                    arrival, _ = parse_time(value)
                    departure, _ = parse_time(next_value)
                    if departure < arrival:
                        raise ValueError(
                            f"Train {column['number']} at {station_id} departs before arrival: {value!r}, {next_value!r}"
                        )
                    stop: dict[str, Any] = {"stationId": station_id, "time": arrival}
                    if departure != arrival:
                        stop["departureTime"] = departure
                    stops.append(stop)
                    cursor += 2
                    continue
                time_value, _ = parse_time(value)
                stops.append({"stationId": station_id, "time": time_value})
                cursor += 1

            if len(stops) < 2:
                raise ValueError(f"Train {column['number']} has fewer than two timed stops")
            runs.append({
                "number": column["number"],
                "stops": stops,
                "restricted": column_index in restricted_columns,
            })

        tables.append({
            "page": page_number,
            "headerY": round(header_row["yc"], 1),
            "columns": len(columns),
            "restricted": [columns[index]["number"] for index in sorted(restricted_columns)],
            "runs": runs,
        })
    return tables


def parse_validity(document_text: str) -> tuple[str, str, str]:
    season_match = SEASON_PATTERN.search(document_text)
    if not season_match:
        raise ValueError("PDF season label 'РЕД ВОЖЊЕ YYYY/YYYY' not found")
    validity_match = VALIDITY_PATTERN.search(document_text)
    if not validity_match:
        raise ValueError("PDF validity line 'Важи од ... до ...' not found")
    first_day, first_month, first_year, last_day, last_month, last_year = map(int, validity_match.groups())
    valid_from = date(first_year, first_month, first_day).isoformat()
    valid_to = date(last_year, last_month, last_day).isoformat()
    if valid_from > valid_to:
        raise ValueError(f"PDF validity range is reversed: {valid_from}–{valid_to}")
    return valid_from, valid_to, season_match.group(1)


def parse_holiday_dates(document_text: str) -> list[str]:
    holiday_sets: list[tuple[str, ...]] = []
    for line in document_text.splitlines():
        if "јануар" not in line or ";" not in line or ".г." not in line:
            continue
        dates: list[str] = []
        for segment in line.split(";"):
            match = HOLIDAY_SEGMENT.match(segment)
            if not match:
                raise ValueError(f"Unrecognized official holiday segment: {segment!r}")
            month = HOLIDAY_MONTHS[match.group("month")]
            year = int(match.group("year"))
            days = [int(value) for value in re.findall(r"\d+", match.group("days"))]
            if not days:
                raise ValueError(f"No days in official holiday segment: {segment!r}")
            dates.extend(date(year, month, day).isoformat() for day in days)
        holiday_sets.append(tuple(sorted(set(dates))))
    if not holiday_sets:
        raise ValueError("Official holiday list not found in PDF footer")
    if len(set(holiday_sets)) != 1:
        raise ValueError(f"Conflicting official holiday lists in PDF footer: {sorted(set(holiday_sets))}")
    return list(holiday_sets[0])


def validate_stops(train_number: int, stops: list[dict[str, Any]]) -> None:
    previous_time = -1
    for index, stop in enumerate(stops):
        current_time = stop["time"]
        if current_time < previous_time:
            raise ValueError(f"Train {train_number} has decreasing stop times at {stop['stationId']}")
        departure = stop.get("departureTime", current_time)
        if departure < current_time:
            raise ValueError(f"Train {train_number} departs before arrival at {stop['stationId']}")
        if index + 1 < len(stops) and departure > stops[index + 1]["time"]:
            raise ValueError(
                f"Train {train_number} departs {stop['stationId']} after arriving at {stops[index + 1]['stationId']}"
            )
        previous_time = current_time


def parse_pdf_updated_at(metadata: dict[str, Any]) -> str:
    raw = str(metadata.get("modDate") or metadata.get("creationDate") or "")
    match = re.match(r"^D:(\d{4})(\d{2})(\d{2})", raw)
    if not match:
        raise ValueError("Official PDF metadata has no usable modification or creation date")
    return date(int(match.group(1)), int(match.group(2)), int(match.group(3))).isoformat()


def extract_timetable(pdf_path: Path | str = DEFAULT_PDF) -> dict[str, Any]:
    document = pymupdf.open(Path(pdf_path))
    updated_at = parse_pdf_updated_at(document.metadata or {})
    tables: list[dict[str, Any]] = []
    for page_number, page in enumerate(document, 1):
        tables.extend(parse_page_tables(page, page_number))
    document_text = "\n".join(page.get_text() for page in document)
    document.close()

    valid_from, valid_to, season = parse_validity(document_text)
    holiday_dates = parse_holiday_dates(document_text)
    if any(day < valid_from or day > valid_to for day in holiday_dates):
        raise ValueError(f"Official holiday list falls outside {valid_from}–{valid_to}: {holiday_dates}")

    if len(tables) != EXPECTED_TABLES:
        raise ValueError(f"Expected {EXPECTED_TABLES} PDF timetable tables, found {len(tables)}")
    column_count = sum(table["columns"] for table in tables)
    if column_count != EXPECTED_COLUMNS:
        raise ValueError(f"Expected {EXPECTED_COLUMNS} PDF timetable columns, found {column_count}")

    runs_by_number: dict[int, dict[str, Any]] = {}
    for table in tables:
        for run in table["runs"]:
            number = run["number"]
            validate_stops(number, run["stops"])
            existing = runs_by_number.get(number)
            if existing is None:
                runs_by_number[number] = {
                    "number": number,
                    "stops": run["stops"],
                    "restricted": run["restricted"],
                    "tables": [table["page"]],
                }
                continue
            if existing["restricted"] != run["restricted"]:
                raise ValueError(f"Duplicate train {number} has conflicting shading/note status across PDF tables")
            existing["tables"].append(table["page"])
            if len(run["stops"]) > len(existing["stops"]):
                # Train 8340 is listed twice; table 2 contains its complete Ovča–Zemun run,
                # while the duplicate table-4 column omits Beograd Centar and Tošin Bunar.
                existing["stops"] = run["stops"]
            elif len(run["stops"]) == len(existing["stops"]) and run["stops"] != existing["stops"]:
                raise ValueError(f"Duplicate train {number} has conflicting sequences in PDF tables")

    if len(runs_by_number) != EXPECTED_RUNS:
        raise ValueError(f"Expected {EXPECTED_RUNS} unique PDF trains, found {len(runs_by_number)}")
    restricted_count = sum(1 for run in runs_by_number.values() if run["restricted"])
    if restricted_count != EXPECTED_RESTRICTED_RUNS:
        raise ValueError(
            f"Expected {EXPECTED_RESTRICTED_RUNS} pink-shaded restricted trains, found {restricted_count}"
        )
    timed_stops = sum(len(run["stops"]) for run in runs_by_number.values())
    if timed_stops != EXPECTED_TIMED_STOPS:
        raise ValueError(f"Expected {EXPECTED_TIMED_STOPS} timed stops, found {timed_stops}")

    return {
        "season": season,
        "validFrom": valid_from,
        "validTo": valid_to,
        "updatedAt": updated_at,
        "holidayDates": holiday_dates,
        "tables": tables,
        "runs": [runs_by_number[number] for number in sorted(runs_by_number)],
    }


def build_timetable(extracted: dict[str, Any]) -> dict[str, Any]:
    runs: list[dict[str, Any]] = []
    for run in extracted["runs"]:
        stops = [
            {
                "stationId": stop["stationId"],
                "time": stop["time"],
                **({"departureTime": stop["departureTime"]} if "departureTime" in stop else {}),
            }
            for stop in run["stops"]
        ]
        validate_stops(run["number"], stops)
        start_id = stops[0]["stationId"]
        end_id = stops[-1]["stationId"]
        item: dict[str, Any] = {
            "number": run["number"],
            "group": f"{start_id}-{end_id}",
            "stops": stops,
            "weekdays": WEEKDAYS_ONLY if run["restricted"] else ALL_WEEKDAYS,
        }
        if run["restricted"]:
            item["noServiceDates"] = list(extracted["holidayDates"])
            item["officialNote"] = OFFICIAL_NOTE
        runs.append(item)

    return {
        "version": BUNDLE_VERSION,
        "validFrom": extracted["validFrom"],
        "validTo": extracted["validTo"],
        "updatedAt": extracted["updatedAt"],
        "sourceUrl": SOURCE_URL,
        "noServiceDates": [],
        "runs": runs,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, default=DEFAULT_PDF)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    extracted = extract_timetable(args.pdf)
    bundle = build_timetable(extracted)
    args.output.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    restricted = [run["number"] for run in bundle["runs"] if "officialNote" in run]
    daily = len(bundle["runs"]) - len(restricted)
    print(
        f"Wrote {len(bundle['runs'])} official BG:VOZ {extracted['season']} runs "
        f"({daily} daily, {len(restricted)} weekday/holiday restricted, "
        f"{sum(len(run['stops']) for run in bundle['runs'])} timed stops) to {args.output}"
    )
    print(f"Validity: {bundle['validFrom']}–{bundle['validTo']}; holidays: {', '.join(extracted['holidayDates'])}")
    print(f"Restricted runs: {restricted}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
