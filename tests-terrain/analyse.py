#!/usr/bin/env python3
"""Apparie les émissions (citoyen) et réceptions (secouriste), corrige l'écart
d'horloge et sort les statistiques au format du tableau 6.2 du mémoire.

Usage : python3 analyse.py mesures/emissions.csv mesures/receptions.csv <offset_ms>
  offset_ms = (offset SECOURISTE) - (offset CITOYEN), donné par offset.sh
  (moyenne des mesures avant/après la série).
"""
import re, sys, statistics

if len(sys.argv) != 4:
    print(__doc__); sys.exit(1)

def extraire(chemin, motif):
    ts = []
    for ligne in open(chemin):
        m = re.search(motif, ligne)
        if m:
            ts.append(int(m.group(1)))
    return ts

emissions  = extraire(sys.argv[1], r"emission ts=(\d+)")
receptions = extraire(sys.argv[2], r"reception id=\S+ ts=(\d+)")
offset_ms  = float(sys.argv[3])

print(f"émissions : {len(emissions)}   réceptions : {len(receptions)}")
n = min(len(emissions), len(receptions))
if len(emissions) != len(receptions):
    print("ATTENTION : effectifs différents — vérifier les journaux "
          "(essai raté, réception manquée ?). Appariement sur les "
          f"{n} premiers de chaque côté, à contrôler à la main.")

# Une alerte à la fois : l'appariement se fait par ordre chronologique.
delais = []
for e, r in zip(sorted(emissions)[:n], sorted(receptions)[:n]):
    delais.append((r - offset_ms) - e)

if not delais:
    print("Aucun délai calculable."); sys.exit(1)

delivrance = 100.0 * len(delais) / max(len(emissions), 1)
print(f"\nn = {len(delais)}")
print(f"Délivrance : {delivrance:.0f} %")
print(f"Moyenne    : {statistics.mean(delais):.1f} ms")
print(f"Médiane    : {statistics.median(delais):.1f} ms")
if len(delais) > 1:
    print(f"Écart-type : {statistics.stdev(delais):.1f} ms")
print(f"Min–max    : {min(delais):.1f} – {max(delais):.1f} ms")
print("\nLigne tableau 6.2 : "
      f"& {len(delais)} & {delivrance:.0f}~\\% & {statistics.mean(delais):.1f}~ms "
      f"& {statistics.median(delais):.1f}~ms & "
      f"{statistics.stdev(delais):.1f}~ms & "
      f"{min(delais):.1f}--{max(delais):.1f}~ms \\\\")
