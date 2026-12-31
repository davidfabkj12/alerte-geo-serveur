-- Migration idempotente : proches invités par numéro et prévenus pendant un SOS.
--
-- telephone : numéro demandé, sous sa forme internationale. Le compte n'est relié
-- qu'au moment de l'accord, pour ne jamais révéler si un numéro est inscrit.
-- retire_at : refus retiré de la liste de l'émetteur. La ligne reste, sinon la même
-- personne pourrait être sollicitée de nouveau sans fin.
-- sauf_agression : ce proche n'est pas prévenu si le SOS peut être une agression.

ALTER TABLE proches ALTER COLUMN proche_utilisateur_id DROP NOT NULL;
ALTER TABLE proches ADD COLUMN IF NOT EXISTS telephone      VARCHAR(20);
ALTER TABLE proches ADD COLUMN IF NOT EXISTS surnom         VARCHAR(40);
ALTER TABLE proches ADD COLUMN IF NOT EXISTS sauf_agression BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE proches ADD COLUMN IF NOT EXISTS retire_at      TIMESTAMPTZ;
ALTER TABLE proches ADD COLUMN IF NOT EXISTS essai_id       UUID;
ALTER TABLE proches ADD COLUMN IF NOT EXISTS essai_at       TIMESTAMPTZ;
ALTER TABLE proches ADD COLUMN IF NOT EXISTS essai_recu_at  TIMESTAMPTZ;

ALTER TABLE proches DROP CONSTRAINT IF EXISTS proches_destinataire_connu;
ALTER TABLE proches ADD CONSTRAINT proches_destinataire_connu CHECK (
  proche_utilisateur_id IS NOT NULL OR (telephone IS NOT NULL AND statut_invitation <> 'accepte')
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_proches_telephone
  ON proches (citoyen_id, telephone) WHERE telephone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_proches_invites
  ON proches (telephone) WHERE proche_utilisateur_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_proches_utilisateur ON proches (proche_utilisateur_id);

-- Proches prévenus d'un SOS, et ce qu'ils ont répondu.
CREATE TABLE IF NOT EXISTS alertes_proches (
  alerte_id      UUID NOT NULL REFERENCES alertes(id) ON DELETE CASCADE,
  utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  vu_at          TIMESTAMPTZ,
  reponse        TEXT CHECK (reponse IN ('viens', 'secours')),
  PRIMARY KEY (alerte_id, utilisateur_id),
  CHECK (reponse IS NULL OR vu_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_alertes_proches_utilisateur ON alertes_proches (utilisateur_id);
