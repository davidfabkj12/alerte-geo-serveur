#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Genere les figures du chapitre 6 a partir des CSV de mesure reels."""
import csv
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

RES = "resultats"
OUT = "figures_out"
import os
os.makedirs(OUT, exist_ok=True)


def lire(path):
    seq, lat = [], []
    with open(path) as f:
        r = csv.DictReader(f)
        for row in r:
            seq.append(int(row["seq"]))
            lat.append(float(row["latence_ms"]))
    return seq, lat


# ---- Figure A : latence par message sous coupure de 10 s (S3 persistant) ----
seq, lat = lire(f"{RES}/S3_qos1_persist_r1.csv")
fig, ax = plt.subplots(figsize=(6.3, 3.5))
ax.scatter(seq, lat, s=18, color="#1f4e79", zorder=3)
ax.set_yscale("log")
ax.axhline(4000, color="#c0392b", linestyle="--", linewidth=1)
ax.text(1, 4600, "seuil 4 s", color="#c0392b", fontsize=8, va="bottom")
# Les messages emis pendant la coupure = ceux livres au-dela de 4 s
retardes = [s for s, l in zip(seq, lat) if l > 4000]
if retardes:
    ax.axvspan(min(retardes) - 0.5, max(retardes) + 0.5,
               color="#f0c000", alpha=0.18, zorder=1)
    centre = (min(retardes) + max(retardes)) / 2
    ax.annotate(
        "messages emis\npendant la coupure",
        xy=(centre, 9000), xytext=(centre, 40000),
        ha="center", va="top", fontsize=8, color="#7a5c00",
        arrowprops=dict(arrowstyle="-", color="#7a5c00", linewidth=0.8),
    )
ax.set_xlabel("Numero du message (ordre d'emission)")
ax.set_ylabel("Latence de livraison (ms, echelle log)")
ax.set_ylim(0.8, 70000)
ax.grid(True, which="both", axis="y", linestyle=":", alpha=0.4)
fig.tight_layout()
fig.savefig(f"{OUT}/resultat_latence_coupure.pdf")
print("Figure A ecrite : resultat_latence_coupure.pdf "
      f"({len(retardes)} messages > 4 s sur {len(seq)})")

# ---- Figure B : taux de delivrance par configuration (scenario S3) ----
labels = ["QoS 1\nsession persistante", "QoS 1\nsession propre", "QoS 0\npersistante"]
valeurs = [100, 81, 81]
couleurs = ["#1f7a4d", "#b0b0b0", "#b0b0b0"]
fig, ax = plt.subplots(figsize=(6.3, 3.5))
barres = ax.bar(labels, valeurs, color=couleurs, width=0.6, zorder=3)
ax.axhline(95, color="#c0392b", linestyle="--", linewidth=1)
ax.text(2.45, 95.6, "seuil 95 %", color="#c0392b", fontsize=8, ha="right", va="bottom")
for b, v in zip(barres, valeurs):
    ax.text(b.get_x() + b.get_width() / 2, v + 1, f"{v} %",
            ha="center", va="bottom", fontsize=9, fontweight="bold")
ax.set_ylabel("Taux de delivrance (%)")
ax.set_ylim(0, 110)
ax.grid(True, axis="y", linestyle=":", alpha=0.4)
fig.tight_layout()
fig.savefig(f"{OUT}/resultat_delivrance_config.pdf")
print("Figure B ecrite : resultat_delivrance_config.pdf")
