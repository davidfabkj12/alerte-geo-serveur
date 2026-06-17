#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SIMULATEUR SECOURISTE — pour tester l'application CITOYEN sans lancer l'app
secouriste. Il joue le rôle du secouriste face au vrai backend + broker :

  1. se connecte (secouriste@alerte.cd / password123) ;
  2. se met « en service » et publie une position près de l'incident ;
  3. s'abonne à notifications/secouriste/{id} et attend une alerte ;
  4. dès qu'une alerte arrive (le citoyen l'a émise depuis l'app), il la prend
     en charge, se déplace vers le citoyen (positions successives), passe en
     route / sur place, puis clôture.

Côté app citoyen, on voit ainsi : prise en charge en temps réel, marqueur du
secouriste qui bouge sur la carte, bouton Appeler, puis clôture. RIEN à lancer
d'autre que l'app citoyen.

  Pré-requis : pip install --user paho-mqtt
  Usage      : python3 sim_secouriste.py [--api http://127.0.0.1:3005]
                                         [--broker 127.0.0.1] [--port 1883]
  ⚠️ Dans l'app citoyen, choisir le type d'incident « médical » (domaine de
     l'organisation de démo). --api doit correspondre à BACKEND_PORT.
"""
import argparse, json, time, urllib.request, urllib.error

EMAIL, MDP = "secouriste@alerte.cd", "password123"

def http(api, method, path, token=None, body=None):
    url = f"{api}/api/{path}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token: req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        print(f"[HTTP {e.code}] {method} {path} -> {e.read().decode()[:200]}")
        return None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default="http://127.0.0.1:3005")
    ap.add_argument("--broker", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=1883)
    ap.add_argument("--tls", action="store_true", help="TLS (broker en ligne, ex. HiveMQ:8883)")
    ap.add_argument("--user", default=None); ap.add_argument("--password", default=None)
    args = ap.parse_args()
    import paho.mqtt.client as mqtt

    # 1. Connexion
    rep = http(args.api, "POST", "auth/login", body={"email": EMAIL, "password": MDP})
    if not rep or not rep.get("success"):
        print("Echec connexion secouriste. Backend lance ? bon --api ?"); return
    token = rep["data"]["token"]; uid = rep["data"]["user"]["id"]
    print(f"[sim-sec] connecte, utilisateur_id={uid}")

    # 2. En service + position de depart (Lubumbashi)
    sec_lat, sec_lng = -11.670, 27.490
    http(args.api, "PATCH", "secouristes/statut", token, {"statut": "en_service"})
    http(args.api, "PATCH", "secouristes/position", token,
         {"latitude": sec_lat, "longitude": sec_lng})
    print(f"[sim-sec] en service, position ({sec_lat}, {sec_lng})")

    etat = {"alerte": None}

    def on_connect(c, u, f, rc, properties=None):
        c.subscribe(f"notifications/secouriste/{uid}", qos=1)
        print(f"[sim-sec] abonne a notifications/secouriste/{uid} — en attente d'une alerte…")

    def on_message(c, u, msg):
        try: charge = json.loads(msg.payload.decode())
        except Exception: return
        aid = charge.get("alerte_id") or charge.get("id")
        if aid and etat["alerte"] is None:
            etat["alerte"] = {"id": aid,
                              "lat": float(charge.get("lat", sec_lat)),
                              "lng": float(charge.get("lng", sec_lng))}
            print(f"[sim-sec] >>> ALERTE RECUE id={aid} type={charge.get('type_incident')} "
                  f"({charge.get('lat')},{charge.get('lng')})")

    cli = mqtt.Client(client_id=f"sim-secouriste-{uid}", clean_session=True)
    cli.on_connect = on_connect; cli.on_message = on_message
    if args.tls: cli.tls_set()
    if args.user: cli.username_pw_set(args.user, args.password)
    cli.connect(args.broker, args.port, keepalive=15); cli.loop_start()

    try:
        while True:
            time.sleep(1)
            a = etat["alerte"]
            if a is None: continue
            aid = a["id"]
            # 3. Cycle d'intervention realiste
            print("[sim-sec] prise en charge (en_cours)…")
            http(args.api, "PATCH", f"alertes/{aid}/statut", token, {"statut": "en_cours"}); time.sleep(2)
            print("[sim-sec] en route + deplacement vers le citoyen…")
            http(args.api, "PATCH", f"alertes/{aid}/statut", token, {"statut": "en_route"})
            for k in range(1, 6):  # 5 pas d'interpolation vers l'incident
                lat = sec_lat + (a["lat"] - sec_lat) * k / 5
                lng = sec_lng + (a["lng"] - sec_lng) * k / 5
                http(args.api, "PATCH", "secouristes/position", token,
                     {"latitude": round(lat, 6), "longitude": round(lng, 6)})
                print(f"[sim-sec]   position -> ({lat:.5f}, {lng:.5f})"); time.sleep(2)
            print("[sim-sec] sur place…")
            http(args.api, "PATCH", f"alertes/{aid}/statut", token, {"statut": "sur_place"}); time.sleep(3)
            print("[sim-sec] cloture.")
            http(args.api, "PATCH", f"alertes/{aid}/statut", token, {"statut": "cloture"})
            etat["alerte"] = None
            print("[sim-sec] pret pour une nouvelle alerte (Ctrl-C pour quitter).")
    except KeyboardInterrupt:
        print("\n[sim-sec] arret.")
    finally:
        cli.loop_stop(); cli.disconnect()

if __name__ == "__main__":
    main()