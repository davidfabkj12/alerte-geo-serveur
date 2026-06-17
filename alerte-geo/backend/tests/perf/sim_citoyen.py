#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SIMULATEUR CITOYEN — pour tester l'application SECOURISTE sans lancer l'app
citoyen. Il joue le rôle du citoyen face au vrai backend + broker :

  1. se connecte (citoyen@alerte.cd / password123) ;
  2. s'abonne à notifications/citoyen/{id} (pour observer le round-trip) ;
  3. émet une alerte géolocalisée « médicale » via POST /api/alertes ;
  4. le backend dispatche l'alerte -> l'app SECOURISTE la reçoit en temps réel.

On peut alors, dans l'app secouriste : voir l'alerte, la prendre en charge,
faire évoluer le statut. Le simulateur affiche les notifications de statut
renvoyées au citoyen, ce qui confirme la boucle complète.

  Pré-requis : pip install --user paho-mqtt
  Usage      : python3 sim_citoyen.py [--api http://127.0.0.1:3005]
                                      [--broker 127.0.0.1] [--port 1883]
                                      [--type medical] [--repeat N] [--interval S]
"""
import argparse, json, time, urllib.request, urllib.error

EMAIL, MDP = "citoyen@alerte.cd", "password123"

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
    ap.add_argument("--type", default="medical",
                    help="medical|securite|incendie|accident|autre (le dispatch exige une org couvrant ce domaine)")
    ap.add_argument("--repeat", type=int, default=1, help="nombre d'alertes a emettre")
    ap.add_argument("--interval", type=float, default=20.0, help="intervalle entre 2 alertes (s)")
    ap.add_argument("--tls", action="store_true", help="TLS (broker en ligne, ex. HiveMQ:8883)")
    ap.add_argument("--user", default=None); ap.add_argument("--password", default=None)
    args = ap.parse_args()
    import paho.mqtt.client as mqtt

    rep = http(args.api, "POST", "auth/login", body={"email": EMAIL, "password": MDP})
    if not rep or not rep.get("success"):
        print("Echec connexion citoyen. Backend lance ? bon --api ?"); return
    token = rep["data"]["token"]; uid = rep["data"]["user"]["id"]
    print(f"[sim-cit] connecte, utilisateur_id={uid}")

    def on_connect(c, u, f, rc, properties=None):
        c.subscribe(f"notifications/citoyen/{uid}", qos=1)
        print(f"[sim-cit] abonne a notifications/citoyen/{uid}")

    def on_message(c, u, msg):
        try: charge = json.loads(msg.payload.decode())
        except Exception: return
        sec = charge.get("secouriste") or {}
        print(f"[sim-cit] <<< NOTIF statut={charge.get('statut')} "
              f"secouriste={sec.get('nom','?')} {sec.get('prenom','')}".strip())

    cli = mqtt.Client(client_id=f"sim-citoyen-{uid}", clean_session=True)
    cli.on_connect = on_connect; cli.on_message = on_message
    if args.tls: cli.tls_set()
    if args.user: cli.username_pw_set(args.user, args.password)
    cli.connect(args.broker, args.port, keepalive=15); cli.loop_start()
    time.sleep(1)

    # Coordonnees Lubumbashi (centre approximatif)
    lat, lng = -11.661, 27.479
    try:
        for i in range(args.repeat):
            corps = {"type_incident": args.type, "latitude": lat, "longitude": lng,
                     "description": f"Test simulateur citoyen #{i+1}"}
            rep = http(args.api, "POST", "alertes", token, corps)
            if rep and rep.get("success"):
                d = rep["data"]; al = d.get("alerte", d)
                sec = d.get("secouriste")
                print(f"[sim-cit] >>> ALERTE EMISE id={al.get('id')} statut={al.get('statut')} "
                      f"-> dispatch secouriste={sec}")
                print("[sim-cit]     (regarde l'app SECOURISTE : la notification doit arriver)")
            else:
                print("[sim-cit] alerte refusee (deja une alerte active ? domaine non couvert ?)")
            if i < args.repeat - 1: time.sleep(args.interval)
        print("[sim-cit] termine. On reste a l'ecoute des notifications (Ctrl-C pour quitter).")
        while True: time.sleep(1)
    except KeyboardInterrupt:
        print("\n[sim-cit] arret.")
    finally:
        cli.loop_stop(); cli.disconnect()

if __name__ == "__main__":
    main()