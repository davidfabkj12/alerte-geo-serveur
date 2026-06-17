#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Emetteur de mesure — tient lieu de backend qui diffuse les alertes. Publie N
messages horodates sur un topic, a cadence reglable et avec un QoS donne.
L'emetteur reste connecte pendant toute la duree (c'est l'abonne, qui simule le
secouriste, qui subit la coupure reseau).

Dependance : pip install paho-mqtt
"""
import argparse, json, time

def now_ms():
    return time.time() * 1000.0

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=1883)
    ap.add_argument("--topic", default="test/alertes")
    ap.add_argument("--qos", type=int, default=1, choices=[0, 1, 2])
    ap.add_argument("--client-id", default="pub-mesure")
    ap.add_argument("--count", type=int, default=100, help="nb de messages a publier")
    ap.add_argument("--interval", type=float, default=0.5, help="intervalle entre messages (s)")
    ap.add_argument("--size", type=int, default=0, help="octets de remplissage (charge utile mini = ~120 o)")
    ap.add_argument("--tls", action="store_true", help="connexion TLS (broker en ligne, ex. HiveMQ:8883)")
    ap.add_argument("--user", default=None, help="identifiant MQTT (broker en ligne)")
    ap.add_argument("--password", default=None, help="mot de passe MQTT (broker en ligne)")
    args = ap.parse_args()

    import paho.mqtt.client as mqtt
    cli = mqtt.Client(client_id=args.client_id, clean_session=True)
    if args.tls: cli.tls_set()
    if args.user: cli.username_pw_set(args.user, args.password)
    cli.connect(args.host, args.port, keepalive=15)
    cli.loop_start()
    time.sleep(0.5)  # laisse la connexion s'etablir

    bourrage = "x" * args.size if args.size > 0 else ""
    print(f"[pub] publication de {args.count} messages sur '{args.topic}' "
          f"QoS{args.qos}, intervalle {args.interval}s", flush=True)
    t0 = time.time()
    for i in range(args.count):
        charge = {"seq": i, "ts_ms": now_ms(),
                  "type_incident": "medical", "lat": -11.66, "lng": 27.48}
        if bourrage: charge["pad"] = bourrage
        info = cli.publish(args.topic, json.dumps(charge), qos=args.qos)
        if args.qos > 0:
            info.wait_for_publish(timeout=10)   # garantit l'envoi (PUBACK/PUBCOMP)
        time.sleep(args.interval)
    print(f"[pub] termine : {args.count} messages en {time.time()-t0:.1f}s", flush=True)
    time.sleep(1.0)
    cli.loop_stop(); cli.disconnect()

if __name__ == "__main__":
    main()