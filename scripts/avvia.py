"""Apre il sito sul PC e ne aggiorna i dati da solo finché la finestra resta aperta."""

import threading
import time
import webbrowser
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import aggiorna_dati

ROOT = Path(__file__).resolve().parent.parent
PORT = 8123
MAX_AGE = timedelta(hours=12)
CHECK_EVERY = 30 * 60  # secondi


class Handler(SimpleHTTPRequestHandler):
    # Su alcuni PC Windows il registro associa ai .js un tipo che i browser rifiutano.
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


def data_is_old():
    state = aggiorna_dati.read_json("stato.json") or {}
    checks = [state.get(section, {}).get("controllato") for section in ("data_center", "energia")]
    if not all(checks):
        return True
    oldest = min(datetime.fromisoformat(check.replace("Z", "+00:00")) for check in checks)
    return datetime.now(timezone.utc) - oldest > MAX_AGE


def keep_updated():
    while True:
        if data_is_old():
            print("Aggiorno i dati, ci vogliono un paio di minuti: intanto il sito funziona.")
            try:
                aggiorna_dati.update()
            except (Exception, SystemExit) as error:
                print(f"Aggiornamento non riuscito, riprovo più tardi: {error}")
        time.sleep(CHECK_EVERY)


def main():
    address = f"http://localhost:{PORT}"
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), partial(Handler, directory=ROOT))
    except OSError:
        print("Il sito è già aperto.")
        webbrowser.open(address)
        return
    threading.Thread(target=keep_updated, daemon=True).start()
    print(f"Atlante aperto su {address}\nChiudi questa finestra per fermarlo.")
    webbrowser.open(address)
    server.serve_forever()


if __name__ == "__main__":
    main()
