-- Extension PostGIS
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Types ENUM
CREATE TYPE role_enum           AS ENUM ('citoyen', 'secouriste', 'admin', 'organisation');
CREATE TYPE type_incident_enum  AS ENUM ('medical', 'securite', 'incendie', 'accident', 'autre');
CREATE TYPE statut_alerte_enum  AS ENUM ('en_attente', 'en_cours', 'en_route', 'sur_place', 'cloture', 'annulee');
CREATE TYPE statut_sec_enum     AS ENUM ('en_service', 'hors_service', 'en_intervention');
CREATE TYPE statut_invite_enum  AS ENUM ('invite', 'accepte', 'refuse', 'revoque');
CREATE TYPE type_notif_enum     AS ENUM ('alerte_nouvelle', 'prise_en_charge', 'cloture', 'invitation', 'position', 'verification');
-- Secouristes privés : typologie, circuit de certification et pièces justificatives
CREATE TYPE type_secouriste_enum     AS ENUM ('etatique', 'prive');
CREATE TYPE statut_verif_enum        AS ENUM ('en_attente', 'verifie', 'rejete');
CREATE TYPE type_document_enum       AS ENUM ('piece_identite', 'certificat_secourisme', 'licence', 'agrement', 'autre');
-- Audit d'attribution : statut d'une proposition d'alerte faite à un secouriste
CREATE TYPE statut_tentative_enum    AS ENUM ('proposee', 'acceptee', 'declinee', 'expiree');

-- Table utilisateurs
CREATE TABLE utilisateurs (
  id                UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  nom               VARCHAR(100) NOT NULL,
  prenom            VARCHAR(100) NOT NULL,
  telephone         VARCHAR(20)  NOT NULL UNIQUE,
  email             VARCHAR(255) NOT NULL UNIQUE,
  mot_de_passe_hash VARCHAR(255) NOT NULL,
  role              role_enum    NOT NULL DEFAULT 'citoyen',
  actif             BOOLEAN      NOT NULL DEFAULT TRUE,
  -- true si la suspension vient de l'admin (l'organisation ne peut alors pas réactiver)
  suspendu_par_admin BOOLEAN     NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Table citoyens
CREATE TABLE citoyens (
  id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  utilisateur_id   UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  adresse          TEXT,
  date_inscription TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(utilisateur_id)
);

-- Table secouristes
CREATE TABLE secouristes (
  id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  utilisateur_id       UUID        NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  statut               statut_sec_enum NOT NULL DEFAULT 'hors_service',
  position             GEOMETRY(Point, 4326),
  derniere_maj_pos     TIMESTAMPTZ,
  UNIQUE(utilisateur_id)
);

-- Table organisations (maisons mères : hôpitaux, casernes…). Le compte de connexion
-- vit dans utilisateurs (role='organisation') ; ce profil porte les attributs métier.
CREATE TABLE organisations (
  id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  utilisateur_id       UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  nom                  VARCHAR(200) NOT NULL,        -- raison sociale
  type                 type_secouriste_enum NOT NULL DEFAULT 'prive', -- etatique | prive
  domaines             type_incident_enum[] NOT NULL DEFAULT '{}',    -- domaines couverts
  adresse              TEXT,
  position             GEOMETRY(Point, 4326),
  statut_verification  statut_verif_enum NOT NULL DEFAULT 'en_attente',
  verifie_par          UUID REFERENCES utilisateurs(id) ON DELETE SET NULL,
  verifie_at           TIMESTAMPTZ,
  motif_rejet          TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(utilisateur_id)
);
CREATE INDEX idx_organisations_statut ON organisations (statut_verification);

-- Pièces justificatives de l'organisation (licence, agrément) pour la vérif admin
CREATE TABLE documents_organisation (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  organisation_id UUID NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  type_document   type_document_enum NOT NULL,
  nom_fichier     VARCHAR(255) NOT NULL,
  nom_original    VARCHAR(255),
  mime_type       VARCHAR(100),
  taille_octets   INTEGER,
  chemin          TEXT NOT NULL,
  uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_documents_organisation ON documents_organisation (organisation_id);

-- Rattachement des secouristes à leur organisation (maison mère). Obligatoire
-- (phase 3) : tout secouriste appartient à une organisation qui le crée et en répond.
ALTER TABLE secouristes
  ADD COLUMN organisation_id UUID NOT NULL REFERENCES organisations(id) ON DELETE CASCADE;
CREATE INDEX idx_secouristes_organisation ON secouristes (organisation_id);

-- Heures de service d'un secouriste, gérées par son organisation (créneaux
-- récurrents par jour de la semaine). Sert de référentiel pour l'audit ; ne
-- bascule pas automatiquement secouristes.statut (pas d'ordonnanceur de tâches
-- dans ce backend).
CREATE TABLE horaires_service (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  secouriste_id   UUID NOT NULL REFERENCES secouristes(id) ON DELETE CASCADE,
  jour_semaine    SMALLINT NOT NULL CHECK (jour_semaine BETWEEN 0 AND 6), -- 0=dimanche
  heure_debut     TIME NOT NULL,
  heure_fin       TIME NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_horaires_secouriste ON horaires_service (secouriste_id);

-- Table alertes
CREATE TABLE alertes (
  id                UUID         PRIMARY KEY DEFAULT uuid_generate_v4(),
  -- Vide quand le citoyen a supprimé son compte (migration 021).
  citoyen_id        UUID         REFERENCES citoyens(id),
  secouriste_id     UUID         REFERENCES secouristes(id),
  type_incident     type_incident_enum NOT NULL,
  statut            statut_alerte_enum NOT NULL DEFAULT 'en_attente',
  localisation      GEOMETRY(Point, 4326) NOT NULL,
  latitude          DOUBLE PRECISION NOT NULL,
  longitude         DOUBLE PRECISION NOT NULL,
  description       TEXT,
  created_at        TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  prise_en_charge_at TIMESTAMPTZ,
  cloture_at        TIMESTAMPTZ,
  -- Rapport d'intervention (optionnel, rédigé par le secouriste à la clôture) :
  -- compte-rendu libre et/ou PDF joint.
  rapport_texte     TEXT,
  rapport_fichier   VARCHAR(255),
  rapport_at        TIMESTAMPTZ,
  -- Posée quand l'alerte est rattachée à l'intervention d'une autre alerte
  -- (même type d'incident, même zone géographique : plusieurs citoyens
  -- signalent le même événement). Un seul secouriste sert tout le groupe.
  alerte_liee_id    UUID REFERENCES alertes(id),
  -- Aucun secouriste disponible dans le rayon : date de l'escalade (migration 011)
  escaladee_at      TIMESTAMPTZ,
  -- SOS envoyé hors ligne puis rejoué (migration 013) : clé tirée par l'app (une
  -- même alerte n'est jamais créée deux fois) et heure du SOS sur le téléphone.
  cle_client        UUID,
  declenchee_at     TIMESTAMPTZ,
  -- Précision (mètres) et heure de la position envoyée avec le SOS (migration 014) :
  -- NULL si l'application ne les transmet pas.
  precision_m       REAL CHECK (precision_m >= 0),
  position_at       TIMESTAMPTZ,
  -- Heure de l'annulation, SOS retiré de sa liste par le citoyen, poids du PDF (migration 021).
  annulee_at        TIMESTAMPTZ,
  masquee_at        TIMESTAMPTZ,
  rapport_octets    INTEGER,
  -- Organisation intervenue, écrite quand le compte de son secouriste est supprimé (migration 022).
  organisation_id   UUID         REFERENCES organisations(id)
);
CREATE INDEX idx_alertes_liee ON alertes (alerte_liee_id);

-- Audit d'attribution : chaque proposition faite à un secouriste pour une
-- alerte (acceptée, déclinée ou expirée), avec sa distance et sa position au
-- moment de la proposition. Permet à l'organisation de voir pourquoi un
-- secouriste a ou n'a pas pris en charge une alerte.
CREATE TABLE tentatives_attribution (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  alerte_id       UUID NOT NULL REFERENCES alertes(id) ON DELETE CASCADE,
  secouriste_id   UUID NOT NULL REFERENCES secouristes(id) ON DELETE CASCADE,
  statut          statut_tentative_enum NOT NULL DEFAULT 'proposee',
  distance_metres INTEGER,
  latitude        DOUBLE PRECISION,
  longitude       DOUBLE PRECISION,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at      TIMESTAMPTZ
);
CREATE INDEX idx_tentatives_alerte      ON tentatives_attribution (alerte_id);
CREATE INDEX idx_tentatives_secouriste  ON tentatives_attribution (secouriste_id);

-- Table proches
CREATE TABLE proches (
  id                     UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  citoyen_id             UUID NOT NULL REFERENCES citoyens(id) ON DELETE CASCADE,
  -- Vide pour une demande par numéro, jusqu'à l'accord de la personne (migration 020).
  proche_utilisateur_id  UUID REFERENCES utilisateurs(id) ON DELETE CASCADE,
  statut_invitation      statut_invite_enum NOT NULL DEFAULT 'invite',
  partage_position       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reponse_at             TIMESTAMPTZ,
  telephone              VARCHAR(20),
  surnom                 VARCHAR(40),
  sauf_agression         BOOLEAN NOT NULL DEFAULT FALSE,
  -- Refus retiré de la liste de l'émetteur : la ligne empêche une nouvelle demande.
  retire_at              TIMESTAMPTZ,
  essai_id               UUID,
  essai_at               TIMESTAMPTZ,
  essai_recu_at          TIMESTAMPTZ,
  UNIQUE(citoyen_id, proche_utilisateur_id),
  CONSTRAINT proches_destinataire_connu CHECK (
    proche_utilisateur_id IS NOT NULL OR (telephone IS NOT NULL AND statut_invitation <> 'accepte')
  )
);
CREATE UNIQUE INDEX idx_proches_telephone
  ON proches (citoyen_id, telephone) WHERE telephone IS NOT NULL;
CREATE INDEX idx_proches_invites
  ON proches (telephone) WHERE proche_utilisateur_id IS NULL;
CREATE INDEX idx_proches_utilisateur ON proches (proche_utilisateur_id);

-- Proches prévenus d'un SOS, et ce qu'ils ont répondu (migration 020).
CREATE TABLE alertes_proches (
  alerte_id      UUID NOT NULL REFERENCES alertes(id) ON DELETE CASCADE,
  utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  vu_at          TIMESTAMPTZ,
  reponse        TEXT CHECK (reponse IN ('viens', 'secours')),
  PRIMARY KEY (alerte_id, utilisateur_id),
  CHECK (reponse IS NULL OR vu_at IS NOT NULL)
);
CREATE INDEX idx_alertes_proches_utilisateur ON alertes_proches (utilisateur_id);

-- Table historique incidents
CREATE TABLE historique_incidents (
  id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  alerte_id            UUID NOT NULL REFERENCES alertes(id),
  localisation         GEOMETRY(Point, 4326) NOT NULL,
  type_incident        type_incident_enum NOT NULL,
  duree_intervention   INTERVAL,
  horodatage_cloture   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  rapport              TEXT
);

-- Table notifications
CREATE TABLE notifications (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  destinataire_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  alerte_id       UUID REFERENCES alertes(id) ON DELETE CASCADE,
  type_notif      type_notif_enum NOT NULL,
  contenu         TEXT NOT NULL,
  lu              BOOLEAN NOT NULL DEFAULT FALSE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Index spatiaux (GIST — essentiels pour Haversine)
CREATE INDEX idx_alertes_localisation
  ON alertes USING GIST (localisation);
CREATE INDEX idx_secouristes_position
  ON secouristes USING GIST (position);
CREATE INDEX idx_historique_localisation
  ON historique_incidents USING GIST (localisation);

-- Index temporels
CREATE INDEX idx_alertes_created_at
  ON alertes (created_at DESC);
CREATE INDEX idx_alertes_statut
  ON alertes (statut);
CREATE INDEX idx_notifs_destinataire
  ON notifications (destinataire_id, lu);

-- Clés étrangères filtrées en permanence + balayage des propositions ouvertes
-- (migration 010).
CREATE INDEX idx_alertes_citoyen    ON alertes (citoyen_id);
CREATE INDEX idx_alertes_secouriste ON alertes (secouriste_id);
CREATE INDEX idx_tentatives_ouvertes
  ON tentatives_attribution (created_at)
  WHERE statut = 'proposee';

-- Une seule alerte active par citoyen + recherche de proches par nom (migration 012).
CREATE UNIQUE INDEX idx_alertes_une_active_par_citoyen
  ON alertes (citoyen_id)
  WHERE statut NOT IN ('cloture', 'annulee');
CREATE UNIQUE INDEX idx_alertes_cle_client
  ON alertes (citoyen_id, cle_client)
  WHERE cle_client IS NOT NULL;
CREATE INDEX idx_utilisateurs_nom_trgm    ON utilisateurs USING GIN (nom gin_trgm_ops);
CREATE INDEX idx_utilisateurs_prenom_trgm ON utilisateurs USING GIN (prenom gin_trgm_ops);

-- Trigger updated_at
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_utilisateurs_updated_at
  BEFORE UPDATE ON utilisateurs
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- Disparitions, étape 1. Aucun envoi ni ville préconfigurée.
-- Retour manuel sur une installation vide dans retour/015_disparitions.sql.
CREATE TABLE IF NOT EXISTS villes (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  nom            VARCHAR(150) NOT NULL CHECK (btrim(nom) <> ''),
  numero_urgence VARCHAR(20) NOT NULL CHECK (btrim(numero_urgence) <> ''),
  centre         GEOMETRY(Point, 4326) NOT NULL,
  rayon_metres   INTEGER NOT NULL CHECK (rayon_metres > 0),
  CHECK (NOT ST_IsEmpty(centre) AND ST_X(centre) BETWEEN -180 AND 180
         AND ST_Y(centre) BETWEEN -90 AND 90)
);

-- Les installations existantes restent sans ville jusqu'au choix explicite du profil.
ALTER TABLE citoyens ADD COLUMN IF NOT EXISTS ville_id UUID REFERENCES villes(id);
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS ville_id UUID REFERENCES villes(id);
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS valide_disparitions BOOLEAN NOT NULL DEFAULT FALSE
  CHECK (NOT valide_disparitions OR (statut_verification = 'verifie' AND ville_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS idx_citoyens_ville ON citoyens (ville_id);
CREATE INDEX IF NOT EXISTS idx_organisations_ville ON organisations (ville_id);

CREATE TABLE IF NOT EXISTS disparitions (
  id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  -- Vide quand le déclarant a supprimé son compte (migration 021).
  declarant_id            UUID REFERENCES citoyens(id),
  ville_id                UUID NOT NULL REFERENCES villes(id),
  validateur_id           UUID REFERENCES utilisateurs(id),
  statut                  TEXT NOT NULL DEFAULT 'en_attente'
                          CHECK (statut IN ('en_attente', 'non_verifiee', 'validee',
                                           'refusee', 'retiree', 'cloturee', 'expiree')),
  prenom                  VARCHAR(100) NOT NULL CHECK (btrim(prenom) <> ''),
  age                     SMALLINT NOT NULL CHECK (age >= 0),
  mineur                  BOOLEAN NOT NULL,
  signalement             TEXT NOT NULL CHECK (btrim(signalement) <> ''),
  dernier_lieu            TEXT NOT NULL CHECK (btrim(dernier_lieu) <> ''),
  disparition_at          TIMESTAMPTZ NOT NULL,
  telephone_famille       VARCHAR(20),
  telephone_confirme      BOOLEAN NOT NULL DEFAULT FALSE,
  photo_fichier           VARCHAR(255),
  motif                   TEXT,
  -- Tirée par l'application : une fiche renvoyée n'est jamais créée deux fois (migration 019).
  cle_client              UUID,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  validation_at           TIMESTAMPTZ,
  diffusion_at            TIMESTAMPTZ,
  expiration_at           TIMESTAMPTZ,
  cloture_at              TIMESTAMPTZ,

  -- Une diffusion avant validation est réservée aux fiches de mineurs.
  CHECK (statut <> 'non_verifiee' OR mineur),
  CHECK (statut NOT IN ('en_attente', 'non_verifiee') OR validation_at IS NULL),
  CHECK (statut <> 'validee' OR (validateur_id IS NOT NULL AND validation_at IS NOT NULL
                                AND telephone_confirme)),
  CHECK (NOT telephone_confirme OR validation_at IS NOT NULL),
  CHECK (statut <> 'en_attente' OR diffusion_at IS NULL),
  CHECK (statut NOT IN ('non_verifiee', 'validee') OR diffusion_at IS NOT NULL),
  CHECK ((diffusion_at IS NULL) = (expiration_at IS NULL)),
  CHECK (expiration_at > diffusion_at),
  CHECK ((statut IN ('refusee', 'retiree', 'cloturee', 'expiree')) = (cloture_at IS NOT NULL)),
  -- Effacer les références sensibles dans la même opération que la clôture.
  CHECK (CASE WHEN cloture_at IS NULL THEN
            NULLIF(btrim(photo_fichier), '') IS NOT NULL AND NULLIF(btrim(telephone_famille), '') IS NOT NULL
         ELSE photo_fichier IS NULL AND telephone_famille IS NULL END)
);
CREATE INDEX IF NOT EXISTS idx_disparitions_ville_statut ON disparitions (ville_id, statut, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_disparitions_declarant ON disparitions (declarant_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_disparitions_cle_client
  ON disparitions (declarant_id, cle_client)
  WHERE cle_client IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_disparitions_validateur ON disparitions (validateur_id);
CREATE INDEX IF NOT EXISTS idx_disparitions_expiration ON disparitions (expiration_at) WHERE cloture_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_disparitions_cloture ON disparitions (cloture_at) WHERE cloture_at IS NOT NULL;

-- Dernier état à synchroniser par fiche et destinataire. Aucun contenu de fiche.
CREATE TABLE IF NOT EXISTS diffusion_disparitions (
  disparition_id UUID NOT NULL REFERENCES disparitions(id) ON DELETE CASCADE,
  ville_id UUID NOT NULL REFERENCES villes(id),
  canal TEXT NOT NULL CHECK (canal IN ('fcm','mqtt')),
  destinataire UUID NOT NULL,
  evenement TEXT NOT NULL CHECK (evenement IN ('nouvelle','retiree')),
  version UUID NOT NULL DEFAULT uuid_generate_v4(),
  prochain_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  essais INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (disparition_id, canal, destinataire)
);
CREATE INDEX IF NOT EXISTS idx_diffusion_prochain ON diffusion_disparitions(prochain_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_diffusion_version ON diffusion_disparitions(version);

CREATE OR REPLACE FUNCTION programmer_diffusion_disparition() RETURNS trigger AS $$
DECLARE
  action TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.statut = NEW.statut THEN RETURN NEW; END IF;
  IF NEW.statut IN ('non_verifiee','validee') THEN
    action := 'nouvelle';
  ELSIF NEW.cloture_at IS NOT NULL AND NEW.diffusion_at IS NOT NULL THEN
    action := 'retiree';
  ELSE
    RETURN NEW;
  END IF;

  -- Remplacer aussi les tentatives en attente, dans la transaction de la fiche.
  DELETE FROM diffusion_disparitions WHERE disparition_id=NEW.id;
  INSERT INTO diffusion_disparitions(disparition_id, ville_id, canal, destinataire, evenement)
  VALUES (NEW.id, NEW.ville_id, 'fcm', NEW.ville_id, action);

  INSERT INTO diffusion_disparitions(disparition_id, ville_id, canal, destinataire, evenement)
  SELECT NEW.id, NEW.ville_id, 'mqtt', s.utilisateur_id, action
    FROM secouristes s JOIN utilisateurs u ON u.id=s.utilisateur_id
    JOIN organisations o ON o.id=s.organisation_id
    JOIN utilisateurs parent ON parent.id=o.utilisateur_id
    JOIN villes v ON v.id=NEW.ville_id
    WHERE s.statut='en_service' AND u.actif AND parent.actif AND o.statut_verification='verifie'
      AND ST_DWithin(s.position::geography,v.centre::geography,v.rayon_metres);
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS diffusion_statut ON disparitions;
CREATE TRIGGER diffusion_statut AFTER INSERT OR UPDATE OF statut ON disparitions
FOR EACH ROW EXECUTE FUNCTION programmer_diffusion_disparition();

-- Téléphones à prévenir quand l'application est fermée. Le jeton est l'adresse
-- donnée par Firebase (Android) ou Apple (iPhone) ; il change avec le temps.
CREATE TABLE IF NOT EXISTS telephones (
  -- Clé primaire : un téléphone n'appartient qu'au dernier compte connecté.
  jeton          TEXT PRIMARY KEY CHECK (length(jeton) BETWEEN 32 AND 1024),
  utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  canal          TEXT NOT NULL CHECK (canal IN ('fcm', 'apns')),
  vu_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_telephones_utilisateur ON telephones (utilisateur_id);

-- Codes à six chiffres envoyés par e-mail : mot de passe oublié et vérification
-- de l'adresse. Un seul code valable par compte et par usage.
CREATE TABLE IF NOT EXISTS codes_email (
  utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  usage          TEXT NOT NULL CHECK (usage IN ('mot_de_passe', 'verification')),
  -- Empreinte du code, jamais le code. NULL : déjà utilisé.
  empreinte      TEXT,
  expire_at      TIMESTAMPTZ NOT NULL,
  essais         SMALLINT NOT NULL DEFAULT 0,
  envoye_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Envois comptés par période de 24 heures.
  envois         SMALLINT NOT NULL DEFAULT 1,
  periode_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (utilisateur_id, usage)
);

ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS email_verifie_at TIMESTAMPTZ;
-- Augmente à chaque changement de mot de passe : les sessions ouvertes avant sont refusées.
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS version_session INTEGER NOT NULL DEFAULT 0;

-- Un rapport envoyé ne se réécrit pas : chaque précision s'ajoute, avec sa date.
CREATE TABLE IF NOT EXISTS rapports_ajouts (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  alerte_id  UUID NOT NULL REFERENCES alertes(id) ON DELETE CASCADE,
  auteur_id  UUID REFERENCES utilisateurs(id) ON DELETE SET NULL,
  texte      TEXT,
  fichier    VARCHAR(255),
  octets     INTEGER,
  -- Tirée par l'application : un ajout renvoyé n'est jamais enregistré deux fois.
  cle_client UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (alerte_id, cle_client),
  CHECK (NULLIF(btrim(texte), '') IS NOT NULL OR fichier IS NOT NULL)
);
