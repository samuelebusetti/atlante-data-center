"""Aggiorna i dati del sito dalle fonti pubbliche.

Uso:  py scripts/aggiorna_dati.py [--riepilogo novita.md]

- Se una fonte non risponde, restano validi i dati precedenti di quella parte.
- I data center nuovi vengono posizionati da soli e finiscono tra le novità.
- Il confronto usa sempre gli ultimi 12 mesi completi.

Serve solo la libreria standard di Python (3.10 o successivo).
"""

import argparse
import csv
import hashlib
import io
import json
import re
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent.parent / "data"

EPOCH_URL = "https://epoch.ai/data/data_centers/data_centers.zip"
EMBER_URL = (
    "https://files.ember-energy.org/public-downloads/generation/outputs/"
    "release_generation_monthly_global.csv"
)
PRICE_URL = "https://api.energy-charts.info/price"
WEATHER_URL = "https://archive-api.open-meteo.com/v1/archive"
GEOCODER_URL = "https://nominatim.openstreetmap.org/search"

# Solo zone i cui prezzi hanno licenza CC BY 4.0: SE3 (Stoccolma) non è ripubblicabile.
CITIES = [
    {"id": "milano", "nome": "Milano", "paese": "Italy", "zona_prezzo": "IT-North", "lat": 45.46, "lon": 9.19},
    {"id": "francoforte", "nome": "Francoforte", "paese": "Germany", "zona_prezzo": "DE-LU", "lat": 50.11, "lon": 8.68},
    {"id": "malmo", "nome": "Malmö", "paese": "Sweden", "zona_prezzo": "SE4", "lat": 55.60, "lon": 13.00},
]

NEWS_DAYS = 180          # quanto restano visibili le novità
WEATHER_DELAY_DAYS = 8   # le temperature storiche arrivano con qualche giorno di ritardo
PRICE_PAUSE = 31         # Energy-Charts accetta circa due richieste al minuto
DOWNLOAD_ATTEMPTS = 3
RETRY_PAUSE = 35         # secondi, più della pausa chiesta da Energy-Charts
# Regole di Nominatim (https://operations.osmfoundation.org/policies/nominatim/):
# gli script periodici possono fare al massimo 4 richieste al minuto e devono conservare i risultati.
GEOCODER_PAUSE = 16
MAX_NEW_SITES = 8        # gli altri vengono posizionati al controllo successivo

SCHEMA = """
CREATE TABLE data_center (
    nome TEXT PRIMARY KEY,
    proprietario TEXT,
    proprietario_certezza TEXT,
    utilizzatori TEXT,
    paese TEXT NOT NULL,
    mw_it_attuali REAL NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL,
    precisione TEXT NOT NULL,
    aggiunto TEXT NOT NULL
);
CREATE TABLE crescita (
    data_center TEXT NOT NULL REFERENCES data_center (nome),
    data TEXT NOT NULL,
    mw_it REAL NOT NULL,
    PRIMARY KEY (data_center, data)
);
CREATE TABLE citta (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    paese TEXT NOT NULL,
    zona_prezzo TEXT NOT NULL,
    lat REAL NOT NULL,
    lon REAL NOT NULL
);
CREATE TABLE misura_oraria (
    citta TEXT NOT NULL REFERENCES citta (id),
    ora_utc TEXT NOT NULL,
    prezzo_eur_mwh REAL NOT NULL,
    temperatura_c REAL NOT NULL,
    PRIMARY KEY (citta, ora_utc)
);
CREATE TABLE co2_mensile (
    citta TEXT NOT NULL REFERENCES citta (id),
    mese TEXT NOT NULL,
    g_co2e_kwh REAL NOT NULL,
    PRIMARY KEY (citta, mese)
);
"""


# --- Lettura e scrittura -----------------------------------------------------

def download(url, params=None):
    if params:
        url = f"{url}?{urllib.parse.urlencode(params)}"
    request = urllib.request.Request(url, headers={"User-Agent": "atlante-data-center/0.2 (+https://github.com/samuelebusetti/atlante-data-center)"})
    for attempt in range(DOWNLOAD_ATTEMPTS):
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                return response.read()
        except OSError as error:  # comprende rete assente, tempo scaduto ed errori HTTP
            permanent = isinstance(error, urllib.error.HTTPError) and error.code != 429 and error.code < 500
            if permanent or attempt == DOWNLOAD_ATTEMPTS - 1:
                raise
            time.sleep(RETRY_PAUSE)


def read_json(name):
    path = DATA_DIR / name
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def replace_file(temporary, target):
    """Sostituzione in un colpo solo; su Windows riprova se il file è in lettura."""
    for attempt in range(10):
        try:
            temporary.replace(target)
            return
        except PermissionError:
            if attempt == 9:
                raise
            time.sleep(0.3)


def write_json(name, content):
    text = json.dumps(content, ensure_ascii=False, separators=(",", ":"))
    temporary = DATA_DIR / f"{name}.tmp"
    temporary.write_text(text, encoding="utf-8")
    replace_file(temporary, DATA_DIR / name)
    return text


# --- Ora locale dell'Europa centrale -----------------------------------------

def is_summer_time(moment):
    """Regola europea: dall'ultima domenica di marzo all'ultima di ottobre, alle 01:00 UTC."""
    def last_sunday(month):
        day = datetime(moment.year, month, 31, 1, tzinfo=timezone.utc)
        return day - timedelta(days=(day.weekday() + 1) % 7)
    return last_sunday(3) <= moment < last_sunday(10)


def local_midnight(day):
    """Istante UTC in cui comincia il giorno a Milano, Francoforte e Malmö."""
    winter = datetime(day.year, day.month, day.day, tzinfo=timezone.utc) - timedelta(hours=1)
    return winter - timedelta(hours=1) if is_summer_time(winter) else winter


# --- Data center -------------------------------------------------------------

def split_confidence(value):
    """'Oracle #confident' -> ('Oracle', 'confident')."""
    name, _, confidence = value.partition("#")
    return name.strip(), confidence.strip()


def read_coordinates():
    path = DATA_DIR / "coordinate.csv"
    if not path.exists():
        return {}
    with open(path, encoding="utf-8", newline="") as handle:
        return {
            row["nome"]: {
                "lat": float(row["lat"]),
                "lon": float(row["lon"]),
                "precisione": row["precisione"],
                "aggiunto": row.get("aggiunto") or "",
            }
            for row in csv.DictReader(handle)
        }


def write_coordinates(coordinates):
    temporary = DATA_DIR / "coordinate.csv.tmp"
    with open(temporary, "w", encoding="utf-8", newline="") as handle:
        writer = csv.writer(handle, lineterminator="\n")
        writer.writerow(["nome", "lat", "lon", "precisione", "aggiunto"])
        for name, point in coordinates.items():
            writer.writerow([name, point["lat"], point["lon"], point["precisione"], point["aggiunto"]])
    replace_file(temporary, DATA_DIR / "coordinate.csv")


def geocode(**params):
    time.sleep(GEOCODER_PAUSE)
    found = json.loads(download(GEOCODER_URL, {
        "format": "jsonv2", "limit": 1, "addressdetails": 1, "accept-language": "en", **params,
    }))
    return found[0] if found else None


def locate(address, country):
    """Posizione di un sito nuovo: prima l'indirizzo, poi la località, infine il solo paese."""
    nation = geocode(country=country)
    if nation is None:
        return None
    address = " ".join(address.split())
    town = address.partition(",")[2].strip()
    attempts = [(address, "indirizzo"), (town, "località"), (re.sub(r"\b\d{5}\b", "", town).strip(" ,"), "località")]
    hit, precision = nation, "paese"
    for query, level in attempts:
        found = geocode(q=query, countrycodes=nation["address"]["country_code"]) if query else None
        # Un indirizzo che combacia solo con lo Stato non aggiunge nulla.
        if found and found.get("place_rank", 30) >= 12:
            hit, precision = found, level
            break
    return {"lat": round(float(hit["lat"]), 4), "lon": round(float(hit["lon"]), 4), "precisione": precision}


def renamed_from(point, vanished, coordinates):
    """Nome precedente di un sito, se uno scomparso si trovava nello stesso punto."""
    for name in vanished:
        old = coordinates.get(name)
        if (
            old and point["precisione"] == "indirizzo"
            and abs(old["lat"] - point["lat"]) < 0.02 and abs(old["lon"] - point["lon"]) < 0.02
        ):
            return name
    return None


def fetch_centers(previous, today):
    archive = zipfile.ZipFile(io.BytesIO(download(EPOCH_URL)))

    def read_table(name):
        return list(csv.DictReader(io.StringIO(archive.read(name).decode("utf-8-sig"))))

    rows = read_table("data_centers.csv")
    known = {site["nome"] for site in previous["siti"]} if previous else set()
    if len(rows) < len(known) / 2:
        raise RuntimeError(f"l'elenco è passato da {len(known)} a {len(rows)} siti: sembra incompleto")

    coordinates = read_coordinates()
    vanished = known - {row["Name"] for row in rows}
    located = 0
    for row in rows:
        name = row["Name"]
        if name in coordinates:
            continue
        if located == MAX_NEW_SITES:
            print(f"  '{name}': lo aggiungo al prossimo controllo")
            continue
        located += 1
        point = locate(row["Address"], row["Country"])
        if point is None:
            print(f"  '{name}': posizione non trovata, aggiungila in data/coordinate.csv")
            continue
        old_name = renamed_from(point, vanished, coordinates)
        point["aggiunto"] = coordinates[old_name]["aggiunto"] if old_name else (today.isoformat() if known else "")
        coordinates[name] = point
        print(f"  '{name}': " + (f"prima si chiamava '{old_name}'" if old_name else f"nuovo ({point['precisione']})"))
    write_coordinates(coordinates)

    growth = {}
    for row in read_table("data_center_timelines.csv"):
        if row["IT power (MW)"]:
            growth.setdefault(row["Data center"], {})[row["Date"]] = round(float(row["IT power (MW)"]), 1)

    sites = []
    for row in rows:
        point = coordinates.get(row["Name"])
        if point is None:
            continue
        owner, confidence = split_confidence(row["Owner"])
        sites.append({
            "nome": row["Name"],
            "proprietario": owner,
            "proprietario_certezza": confidence,
            "utilizzatori": ", ".join(
                split_confidence(user)[0] for user in row["Users"].split(",") if user.strip()
            ),
            "paese": row["Country"],
            "mw_it_attuali": round(float(row["Current power (MW)"] or 0), 1),
            **point,
            "crescita": [list(item) for item in sorted(growth.get(row["Name"], {}).items())],
        })
    sites.sort(key=lambda site: (-site["mw_it_attuali"], site["nome"]))
    print(f"  {len(sites)} data center")
    return {"siti": sites}


def build_news(sites, today):
    """Siti aggiunti alla mappa e aumenti di potenza recenti, dal più nuovo."""
    first, last = (today - timedelta(days=NEWS_DAYS)).isoformat(), today.isoformat()
    news = []

    def add(kind, site, day, before, after):
        if first <= day <= last:
            news.append({
                # Senza la data: se la fonte la corregge, la novità non viene notificata due volte.
                "id": f"{kind}|{site['nome']}|{round(after)}",
                "tipo": kind, "sito": site["nome"], "data": day, "da": before, "a": after,
            })

    for site in sites:
        if site["aggiunto"]:
            add("nuovo", site, site["aggiunto"], 0, site["mw_it_attuali"])
        previous = 0
        for day, power in site["crescita"]:
            if round(power) > round(previous):
                add("potenza" if previous else "acceso", site, day, previous, power)
            previous = power
    return sorted(news, key=lambda item: (item["data"], item["sito"]), reverse=True)


# --- Prezzi, temperature e CO2 -----------------------------------------------

def month_range(last_month, count=12):
    """Gli ultimi mesi fino a last_month ('2026-11'), in ordine."""
    index = int(last_month[:4]) * 12 + int(last_month[5:]) - 1
    return [f"{item // 12}-{item % 12 + 1:02d}" for item in range(index - count + 1, index + 1)]


def month_end(month):
    year, number = int(month[:4]), int(month[5:])
    return date(year + number // 12, number % 12 + 1, 1) - timedelta(days=1)


def fetch_carbon(today):
    """Intensità di CO2 degli ultimi 12 mesi disponibili per tutti e tre i paesi."""
    values = {city["paese"]: {} for city in CITIES}
    for row in csv.DictReader(io.StringIO(download(EMBER_URL).decode("utf-8-sig"))):
        if row["Area"] in values and row["Electricity source"] == "Total generation":
            if row["Emissions intensity (gCO2e/kWh)"]:
                values[row["Area"]][row["Date"][:7]] = float(row["Emissions intensity (gCO2e/kWh)"])
    shared = set.intersection(*(set(months) for months in values.values()))
    usable = [month for month in shared if month_end(month) + timedelta(days=WEATHER_DELAY_DAYS) <= today]
    if not usable:
        raise RuntimeError("CO2: nessun mese disponibile per tutti i paesi")
    months = month_range(max(usable))
    if not set(months) <= shared:
        raise RuntimeError("CO2: manca qualche mese negli ultimi 12")
    return months, {country: [data[month] for month in months] for country, data in values.items()}


def fetch_prices(zone, start, today):
    """Prezzi del giorno prima, {istante: €/MWh}, fino a domani se già pubblicati."""
    payload = json.loads(download(PRICE_URL, {"bzn": zone, "start": start, "end": today + timedelta(days=1)}))
    if "CC BY 4.0" not in payload["license_info"]:
        raise RuntimeError(f"i prezzi della zona {zone} non sono ripubblicabili: {payload['license_info']}")
    return {
        timestamp: price
        for timestamp, price in zip(payload["unix_seconds"], payload["price"])
        if price is not None
    }


def fetch_temperatures(city, start, end):
    payload = json.loads(download(WEATHER_URL, {
        "latitude": city["lat"],
        "longitude": city["lon"],
        "start_date": start - timedelta(days=1),
        "end_date": end,
        "hourly": "temperature_2m",
        "timeformat": "unixtime",
        "timezone": "UTC",
    }))["hourly"]
    return {
        timestamp // 3600: value
        for timestamp, value in zip(payload["time"], payload["temperature_2m"])
        if value is not None
    }


def fetch_energy(today):
    months, carbon = fetch_carbon(today)
    start, end = date.fromisoformat(f"{months[0]}-01"), month_end(months[-1])
    hours = range(
        int(local_midnight(start).timestamp()) // 3600,
        int(local_midnight(end + timedelta(days=1)).timestamp()) // 3600,
    )
    first_recent = int(local_midnight(today).timestamp())
    cities, recent = [], {}
    for index, city in enumerate(CITIES):
        if index:
            time.sleep(PRICE_PAUSE)
        prices = fetch_prices(city["zona_prezzo"], start, today)
        temperatures = fetch_temperatures(city, start, end)
        by_hour = {}
        for timestamp, price in prices.items():
            by_hour.setdefault(timestamp // 3600, []).append(price)
        missing = [hour for hour in hours if hour not in by_hour or hour not in temperatures]
        if missing:
            raise RuntimeError(f"{city['nome']}: mancano {len(missing)} ore su {len(hours)}")
        cities.append({
            **city,
            "prezzo": [round(sum(by_hour[hour]) / len(by_hour[hour]), 2) for hour in hours],
            "temperatura": [temperatures[hour] for hour in hours],
            "co2": carbon[city["paese"]],
        })
        recent[city["id"]] = [[stamp, price] for stamp, price in sorted(prices.items()) if stamp >= first_recent]
        print(f"  {city['nome']}: {len(hours)} ore, {len(recent[city['id']])} prezzi da oggi")
    year = {"inizio": start.isoformat(), "fine": end.isoformat(), "mesi": months, "citta": cities}
    return year, recent


# --- Database e stato --------------------------------------------------------

def build_database(centers, energy):
    """Ricrea il database SQLite dagli stessi dati letti dal sito."""
    target = DATA_DIR / "atlante.sqlite"
    temporary = DATA_DIR / "atlante.sqlite.tmp"
    temporary.unlink(missing_ok=True)
    db = sqlite3.connect(temporary)
    db.executescript(SCHEMA)
    for site in centers["siti"]:
        columns = [value for key, value in site.items() if key != "crescita"]
        db.execute(
            f"INSERT INTO data_center ({', '.join(key for key in site if key != 'crescita')}) "
            f"VALUES ({', '.join('?' * len(columns))})", columns,
        )
        db.executemany("INSERT INTO crescita VALUES (?, ?, ?)", ((site["nome"], *item) for item in site["crescita"]))
    first_hour = local_midnight(date.fromisoformat(energy["inizio"]))
    for city in energy["citta"]:
        db.execute(
            "INSERT INTO citta VALUES (:id, :nome, :paese, :zona_prezzo, :lat, :lon)",
            {key: city[key] for key in ("id", "nome", "paese", "zona_prezzo", "lat", "lon")},
        )
        db.executemany("INSERT INTO misura_oraria VALUES (?, ?, ?, ?)", (
            (city["id"], (first_hour + timedelta(hours=index)).strftime("%Y-%m-%dT%H:00Z"), price, temperature)
            for index, (price, temperature) in enumerate(zip(city["prezzo"], city["temperatura"]))
        ))
        db.executemany("INSERT INTO co2_mensile VALUES (?, ?, ?)", (
            (city["id"], month, value) for month, value in zip(energy["mesi"], city["co2"])
        ))
    db.commit()
    db.close()
    try:
        replace_file(temporary, target)
    except PermissionError:
        print("  atlante.sqlite è aperto in un altro programma: lo aggiorno la prossima volta")


def describe(item):
    if item["tipo"] == "nuovo":
        text = "aggiunto alla mappa"
        return text + (f", {item['a']:.0f} MW attivi" if item["a"] else ", in costruzione")
    if item["tipo"] == "acceso":
        return f"entrato in funzione con {item['a']:.0f} MW"
    return f"da {item['da']:.0f} a {item['a']:.0f} MW"


def update(summary_path=None):
    """Aggiorna tutto. Restituisce True se tutte le fonti hanno risposto."""
    now = datetime.now(timezone.utc)
    today = (now + timedelta(hours=2 if is_summer_time(now) else 1)).date()
    stamp = now.strftime("%Y-%m-%dT%H:%M:%SZ")
    state = read_json("stato.json") or {}
    centers, energy, recent = read_json("data-center.json"), read_json("citta.json"), read_json("prezzi-recenti.json")
    old_news = read_json("novita.json")

    def attempt(section, title, action):
        print(title)
        try:
            result = action()
        except Exception as error:  # una fonte ferma non deve bloccare le altre
            print(f"  ERRORE, tengo i dati precedenti: {error}")
            state[section] = {**state.get(section, {}), "errore": str(error)[:300]}
            return None
        state[section] = {"controllato": stamp, "errore": None}
        return result

    centers = attempt("data_center", "Data center (Epoch AI)", lambda: fetch_centers(centers, today)) or centers
    energy, recent = attempt(
        "energia", "Prezzi, temperature e CO2 (Energy-Charts, Open-Meteo, Ember)", lambda: fetch_energy(today),
    ) or (energy, recent)
    if centers is None or energy is None:
        raise SystemExit("Non ci sono dati precedenti da usare: riprova più tardi.")

    news = build_news(centers["siti"], today)
    texts = [
        write_json("data-center.json", centers),
        write_json("citta.json", energy),
        write_json("prezzi-recenti.json", recent),
        write_json("novita.json", news),
    ]
    # La versione cambia solo se cambia il contenuto: il sito la controlla per avvisare chi lo sta guardando.
    state["versione"] = hashlib.sha256("".join(texts).encode()).hexdigest()[:12]
    write_json("stato.json", state)
    build_database(centers, energy)

    seen = {item["id"] for item in old_news} if old_news is not None else {item["id"] for item in news}
    fresh = [item for item in news if item["id"] not in seen]
    print(f"Novità dall'ultimo controllo: {len(fresh)}")
    lines = [f"- **{item['sito']}**: {describe(item)} ({item['data']})" for item in fresh]
    print("\n".join(lines))
    if summary_path and fresh:
        Path(summary_path).write_text("\n".join(lines) + "\n", encoding="utf-8")
    return not any(state[section]["errore"] for section in ("data_center", "energia"))


def main():
    sys.stdout.reconfigure(errors="replace")
    parser = argparse.ArgumentParser(description="Aggiorna i dati del sito.")
    parser.add_argument("--riepilogo", help="file Markdown in cui scrivere le novità, se ce ne sono")
    complete = update(parser.parse_args().riepilogo)
    raise SystemExit(0 if complete else 2)


if __name__ == "__main__":
    main()
