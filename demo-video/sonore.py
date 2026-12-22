"""Version narrée avec deux vues des portails et accompagnement original."""
import subprocess
import sys
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

from verticale import montage, plans

portails = [
    ("org-suivi", 104, "Portail des organisations", "Chaque organisation gère les horaires", "et suit les missions de son équipe."),
    ("admin-tableau", 0, "Portail d’administration", "Le tableau de bord montre le nombre", "d’alertes et leur évolution."),
]

voix = [
    "Un malaise dans la rue ? Maintenez le bouton S O S trois secondes.",
    "Le serveur a reçu votre demande. Vous attendez une réponse.",
    "À proximité, un secouriste peut accepter la mission.",
    "Dès qu’il accepte, vous pouvez l’appeler.",
    "Son arrivée sur place s’affiche sur votre écran.",
    "Chaque organisation gère les horaires et suit les missions de son équipe.",
    "Les administrateurs suivent l’évolution des alertes.",
    "À Lubumbashi, les habitants peuvent aussi signaler une disparition.",
    "Sur cette fiche, on retrouve la photo et le dernier lieu connu de Noa.",
    "Et dans votre ville ? Partagez Louchi sûr avec une association de secours.",
]


def narration(modele, dossier):
    for i, texte in enumerate(voix):
        fichier = dossier / f"{i}.wav"
        subprocess.run(["piper", "-m", modele, "--length_scale", "0.95",
                        "--sentence_silence", "0.08", "-f", fichier],
                       input=texte + "\n", text=True, check=True)
        with wave.open(str(fichier)) as wav:
            duree = wav.getnframes() / wav.getframerate()
            print(i, round(duree, 2), flush=True)
            if duree > 4.65:
                raise ValueError(f"Narration trop longue au plan {i + 1}")


def bande_son(dossier):
    # Deux mesures par plan à 96 battements par minute.
    frequence = 44100
    longueur = 5 * frequence
    musique = np.zeros(longueur * len(voix))
    paroles = np.zeros_like(musique)
    accords = [(50, 57, 64, 66), (45, 52, 61, 64),
               (47, 54, 62, 66), (43, 50, 59, 62)]
    for i in range(len(voix)):
        debut = i * longueur
        with wave.open(str(dossier / f"{i}.wav")) as wav:
            if wav.getnchannels() != 1 or wav.getsampwidth() != 2:
                raise ValueError("Voix PCM mono 16 bits requise")
            brut = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
            positions = np.arange(0, len(brut), wav.getframerate() / frequence)
            signal = np.interp(positions, np.arange(len(brut)), brut)
            depart = debut + frequence // 4
            paroles[depart:depart + len(signal)] = signal / np.max(np.abs(signal))

        accord = accords[i % 4] if i < len(voix) - 1 else accords[0]
        for temps, indice in [(0, 0), (0, 2), (1.5, 1), (3, 3), (4, 0),
                              (5, 2), (6.5, 3 if i % 2 else 1)]:
            position = debut + int(temps * longueur / 8)
            extrait = musique[position:position + 2 * frequence]
            t = np.arange(len(extrait)) / frequence
            phase = 2 * np.pi * 440 * 2 ** ((accord[indice] - 69) / 12) * t
            enveloppe = (1 - np.exp(-60 * t)) * np.exp(-3 * t)
            extrait += enveloppe * (np.sin(phase) + 0.22 * np.sin(2 * phase))
    musique[-2 * frequence:] *= np.linspace(1, 0, 2 * frequence)
    mix = 0.77 * paroles + 0.045 * musique
    with wave.open(str(dossier / "mix.wav"), "wb") as wav:
        wav.setparams((1, 2, frequence, 0, "NONE", "NONE"))
        wav.writeframes((np.clip(mix, -1, 1) * 32767).astype("<i2").tobytes())


def produire(sos, disparitions, modele, sortie):
    sequence = plans[:5] + portails + plans[5:]
    if len(sequence) != len(voix):
        raise ValueError("Il faut une phrase par plan")
    with TemporaryDirectory() as temp:
        dossier = Path(temp)
        narration(modele, dossier)
        bande_son(dossier)
        montage(sos, disparitions, dossier / "film.mp4", sequence)
        subprocess.run(["ffmpeg", "-n", "-loglevel", "error", "-i", dossier / "film.mp4",
                        "-i", dossier / "mix.wav", "-c:v", "copy", "-af",
                        "loudnorm=I=-16:TP=-2:LRA=9", "-ar", "44100", "-c:a", "aac",
                        "-b:a", "160k", "-movflags", "+faststart", sortie], check=True)


if __name__ == "__main__":
    if len(sys.argv) != 5:
        sys.exit("Usage : python3 sonore.py dossier_sos dossier_disparitions modele.onnx sortie.mp4")
    produire(*map(Path, sys.argv[1:]))
