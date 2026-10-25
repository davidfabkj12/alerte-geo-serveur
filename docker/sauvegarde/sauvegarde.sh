#!/bin/sh
# Sauvegarde quotidienne de la base (pg_dump compressé) dans le volume /sauvegardes,
# avec rotation : les sauvegardes de plus de RETENTION_JOURS jours sont supprimées.
#
# IMPORTANT : une sauvegarde qui reste sur le même serveur ne protège ni d'une
# panne de disque ni d'un vol de la machine. Copier régulièrement le volume
# ailleurs (autre serveur, stockage objet, disque externe) : voir le .env.example.
set -e

: "${PGPASSWORD:?PGPASSWORD manquant}"
RETENTION_JOURS=${RETENTION_JOURS:-14}
INTERVALLE_S=${INTERVALLE_S:-86400}

while true; do
  fichier="/sauvegardes/alerte_geo_$(date +%Y%m%d_%H%M%S).sql.gz"
  if pg_dump -h postgres -U postgres -d alerte_geo --no-owner | gzip > "$fichier.tmp"; then
    mv "$fichier.tmp" "$fichier"
    echo "Sauvegarde OK : $fichier ($(du -h "$fichier" | cut -f1))"
  else
    rm -f "$fichier.tmp"
    echo "ÉCHEC de la sauvegarde" >&2
  fi
  find /sauvegardes -name 'alerte_geo_*.sql.gz' -mtime +"$RETENTION_JOURS" -delete
  sleep "$INTERVALLE_S"
done
