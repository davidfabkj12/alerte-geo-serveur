#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Abonné de mesure — tient lieu d'application secouriste pour les tests de
performance/resilience MQTT. Il s'abonne a un topic, mesure la latence de
chaque message recu (horodatage embarque par l'emetteur) et calcule, en fin
de course, le taux de delivrance et la distribution des latences.

Peut simuler une coupure reseau cote client (deconnexion volontaire pendant
N secondes) afin de valider la reprise apres interruption (hypothese H1).

Dependance : pip install paho-mqtt
"""
import argparse, json, time, statistics, signal, sys, csv

def now_ms():
    return time.time() * 1000.0

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=1883)
    ap.add_argument("--topic", default="test/alertes")
    ap.add_argument("--qos", type=int, default=1, choices=[0, 1, 2])
    ap.add_argument("--client-id", default="sub-mesure")
    ap.add_argument("--clean", dest="clean", action="store_true",
                    help="session propre (clean_session=True) : PAS de file d'attente hors-ligne")
    ap.add_argument("--persistent", dest="clean", action="store_false",
                    help="session persistante (clean_session=False) : le broker met en file QoS>=1 pendant la coupure")
    ap.set_defaults(clean=False)
    ap.add_argument("--expected", type=int, default=100, help="nb de messages attendus (pour le taux de delivrance)")
    ap.add_argument("--timeout", type=float, default=120.0, help="arret apres N s sans nouveau message")
    ap.add_argument("--outage-start", type=float, default=None, help="instant (s depuis le 1er message) du debut de coupure cliente")
    ap.add_argument("--outage-duration", type=float, default=10.0, help="duree de la coupure cliente (s)")
    ap.add_argument("--out", default="resultats_sub.csv")
    ap.add_argument("--tls", action="store_true", help="connexion TLS (broker en ligne, ex. HiveMQ:8883)")
    ap.add_argument("--user", default=None, help="identifiant MQTT (broker en ligne)")
    ap.add_argument("--password", default=None, help="mot de passe MQTT (broker en ligne)")
    args = ap.parse_args()

    import paho.mqtt.client as mqtt

    recus = {}          # seq -> latence_ms
    ordre = []          # (seq, latence_ms, offset_ms depuis le 1er message)
    t_premier = [None]
    t_dernier = [None]
    coupure_faite = [False]

    def on_connect(client, userdata, flags, rc, properties=None):
        client.subscribe(args.topic, qos=args.qos)
        print(f"[sub] connecte rc={rc}, abonne a '{args.topic}' QoS{args.qos} "
              f"(clean_session={args.clean})", flush=True)

    def on_message(client, userdata, msg):
        t = now_ms()
        try:
            charge = json.loads(msg.payload.decode())
            seq = int(charge["seq"]); ts = float(charge["ts_ms"])
        except Exception:
            return
        if t_premier[0] is None:
            t_premier[0] = t
        t_dernier[0] = t
        if seq not in recus:                 # on ignore les doublons QoS1
            lat = t - ts
            recus[seq] = lat
            ordre.append((seq, lat, t - t_premier[0]))

    cli = mqtt.Client(client_id=args.client_id, clean_session=args.clean)
    cli.on_connect = on_connect
    cli.on_message = on_message
    if args.tls: cli.tls_set()                         # CA systeme (HiveMQ = Let's Encrypt)
    if args.user: cli.username_pw_set(args.user, args.password)
    cli.connect(args.host, args.port, keepalive=15)
    cli.loop_start()

    debut = time.time()
    try:
        while True:
            time.sleep(0.2)
            # Declenche la coupure cliente programmee
            if (args.outage_start is not None and not coupure_faite[0]
                    and t_premier[0] is not None
                    and (now_ms() - t_premier[0]) / 1000.0 >= args.outage_start):
                coupure_faite[0] = True
                print(f"[sub] >>> COUPURE cliente {args.outage_duration}s", flush=True)
                cli.loop_stop(); cli.disconnect()
                time.sleep(args.outage_duration)
                cli.reconnect(); cli.loop_start()
                if args.clean:               # session propre : il faut se reabonner
                    cli.subscribe(args.topic, qos=args.qos)
                print("[sub] <<< RECONNECTE", flush=True)
            # Conditions d'arret
            if len(recus) >= args.expected:
                time.sleep(1.0); break
            ref = t_dernier[0]
            if ref is not None and (now_ms() - ref) / 1000.0 > args.timeout:
                print("[sub] timeout (plus de messages)", flush=True); break
            if time.time() - debut > args.timeout and t_premier[0] is None:
                print("[sub] timeout (aucun message recu)", flush=True); break
    except KeyboardInterrupt:
        pass
    finally:
        cli.loop_stop()
        try: cli.disconnect()
        except Exception: pass

    # ---- Statistiques ----
    recu = len(recus)
    taux = 100.0 * recu / args.expected if args.expected else 0.0
    lats = sorted(recus.values())
    def pct(p):
        if not lats: return float("nan")
        k = min(len(lats) - 1, int(round((p/100.0) * (len(lats) - 1))))
        return lats[k]
    print("\n===== RESULTATS ABONNE =====")
    print(f"Attendus           : {args.expected}")
    print(f"Recus (uniques)    : {recu}")
    print(f"Taux de delivrance : {taux:.2f} %")
    if lats:
        print(f"Latence moyenne    : {statistics.mean(lats):.1f} ms")
        print(f"Latence mediane    : {statistics.median(lats):.1f} ms")
        print(f"Latence p95        : {pct(95):.1f} ms")
        print(f"Latence max        : {max(lats):.1f} ms")
        sous_4s = 100.0 * sum(1 for l in lats if l < 4000) / len(lats)
        print(f"Part < 4 s         : {sous_4s:.2f} %  (parmi les recus)")
        sous_4s_glob = 100.0 * sum(1 for l in lats if l < 4000) / args.expected
        print(f"Delivres < 4 s     : {sous_4s_glob:.2f} %  (sur les attendus)")
    manquants = [s for s in range(args.expected) if s not in recus]
    if manquants:
        print(f"Seq manquants      : {manquants}")
    with open(args.out, "w", newline="") as f:
        w = csv.writer(f); w.writerow(["seq", "latence_ms", "offset_ms"])
        for row in sorted(ordre): w.writerow([row[0], f"{row[1]:.1f}", f"{row[2]:.1f}"])
    print(f"Detail ecrit dans  : {args.out}")

if __name__ == "__main__":
    main()