-- Organisation intervenue, écrite quand le compte de son secouriste est supprimé. Tant
-- qu'il existe, elle se lit à travers lui. Pas de ON DELETE : comme pour secouriste_id,
-- effacer une organisation dont il reste des interventions doit échouer, pas perdre la trace.
ALTER TABLE alertes ADD COLUMN IF NOT EXISTS organisation_id UUID REFERENCES organisations(id);
