"""Montage vertical de la démonstration Lushisure, avec des captures fictives."""
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

# Capture, décalage vertical, titre et deux lignes de légende.
plans = [
    ("c-accueil", 284, "Un malaise dans la rue ?", "Dans Lushisure, choisissez Médical", "et maintenez SOS trois secondes."),
    ("c-sos", 530, "Qui a reçu le SOS ?", "Le serveur a reçu la demande.", "La prise en charge reste à confirmer."),
    ("s-proposition", 70, "À proximité", "Un secouriste disponible reçoit", "la proposition et peut l’accepter."),
    ("c-prise", 530, "Le secouriste accepte", "Le citoyen voit la confirmation", "et peut appeler le secouriste."),
    ("c-surplace", 530, "Sur place", "Le secouriste signale son arrivée.", "Le statut change sur votre écran."),
    ("c-liste", 50, "Une disparition ?", "À Lubumbashi, les habitants peuvent", "consulter les signalements de leur ville."),
    ("c-detail-validee", 186, "Une fiche validée", "La photo, les vêtements et le dernier", "lieu connu aident à reconnaître Noa."),
    ("c-accueil", 284, "Et dans votre ville ?", "Partagez cette démo de Lushisure", "avec une association de secours locale."),
]


def titre(texte, y, taille, couleur="white"):
    return (f"drawtext=font=Lato Bold:text='{texte}':fontsize={taille}:"
            f"fontcolor={couleur}:x=(w-tw)/2:y={y}")


def montage(sos, disparitions, sortie, sequence=plans):
    with TemporaryDirectory() as dossier:
        fichiers = []
        for i, (nom, haut, accroche, ligne1, ligne2) in enumerate(sequence):
            source = (disparitions if nom in ("c-liste", "c-detail-validee") else sos) / (nom + ".png")
            clip = Path(dossier) / f"{i}.mp4"
            cadrage = f"scale=540:1200,crop=540:540:0:{haut}"
            if nom in ("org-suivi", "admin-tableau"):
                gauche = 373 if nom == "org-suivi" else 250
                cadrage = f"scale=1366:820,crop=620:620:{gauche}:{haut}"
            filtres = [
                cadrage, "scale=612:612",
                "pad=720:1280:54:290:0x092436", "setsar=1",
                titre("Lushisure", 76, 40, "0x62efc3"),
                titre(accroche, 175, 49),
                titre(ligne1, 966, 33), titre(ligne2, 1016, 33),
                titre("DÉMONSTRATION   /   DONNÉES FICTIVES", 1130, 21, "0xa3c5d7"),
                f"drawbox=x=54:y=1190:w={612*(i+1)//len(sequence)}:h=5:c=0x62efc3:t=fill",
                "fade=in:d=0.2", "fade=out:st=4.75:d=0.25",
            ]
            subprocess.run(["ffmpeg", "-loglevel", "error", "-loop", "1", "-i", source,
                            "-vf", ",".join(filtres), "-t", "5", "-threads", "3",
                            "-c:v", "libx264", "-preset", "veryfast", "-crf", "17",
                            "-pix_fmt", "yuv420p", clip], check=True)
            fichiers.append(f"file '{clip.name}'\n")
        liste = Path(dossier) / "plans.txt"
        liste.write_text("".join(fichiers))
        subprocess.run(["ffmpeg", "-loglevel", "error", "-n", "-f", "concat",
                        "-i", liste, "-c", "copy", "-movflags", "+faststart", sortie], check=True)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("Usage : python3 verticale.py dossier_sos dossier_disparitions sortie.mp4")
    montage(*map(Path, sys.argv[1:]))
