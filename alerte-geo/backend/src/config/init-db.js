const { db, pgp } = require('./database')
const bcrypt = require('bcryptjs')
const fs = require('fs')
const path = require('path')

// Mot de passe commun aux comptes de démonstration (surchargeable)
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'password123'

async function initDatabase() {
  // Jeu de démonstration (comptes connus, mot de passe commun) : interdit en
  // production, sauf demande explicite.
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    console.error('init-db refusé en production (comptes de démo). ALLOW_DEMO_SEED=true pour forcer.')
    process.exit(1)
  }
  try {
    console.log('Initialisation de la base de données...')
    const schema = fs.readFileSync(
      path.join(__dirname, 'schema.sql'),
      'utf8'
    )
    // Le schéma peut déjà exister (ex : appliqué par le conteneur Docker).
    // On tolère les objets déjà présents pour rester idempotent.
    try {
      await db.none(schema)
      console.log('Schéma créé avec succès')
    } catch (err) {
      if (/already exists/i.test(err.message)) {
        console.log('Schéma déjà présent — étape ignorée')
      } else {
        throw err
      }
    }

    // Vrai hash bcrypt — sinon les comptes de démo ne peuvent pas se connecter
    const hash = await bcrypt.hash(DEMO_PASSWORD, 10)

    // Création utilisateurs + profils spécialisés dans une transaction
    await db.tx(async t => {
      // L'organisation est créée AVANT le secouriste car secouristes.organisation_id
      // est NOT NULL (le secouriste de démo est rattaché à l'hôpital de démo).
      const comptes = [
        { nom: 'Administrateur', prenom: 'Demo', tel: '+243970000001', email: 'admin@alerte.cd',      role: 'admin' },
        { nom: 'David',  prenom: 'Citoyen', tel: '+243970000002', email: 'citoyen@alerte.cd',    role: 'citoyen' },
        { nom: 'Hôpital Général de Lubumbashi', prenom: 'Organisation', tel: '+243970000004', email: 'hopital@alerte.cd', role: 'organisation' },
        { nom: 'Secouriste', prenom: 'Demo',  tel: '+243970000003', email: 'secouriste@alerte.cd', role: 'secouriste' },
      ]

      let demoOrgId = null

      for (const c of comptes) {
        const u = await t.oneOrNone(
          `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (email) DO NOTHING
           RETURNING id, role`,
          [c.nom, c.prenom, c.tel, c.email, hash, c.role]
        )
        if (!u) continue // déjà présent

        if (u.role === 'citoyen') {
          await t.none('INSERT INTO citoyens (utilisateur_id) VALUES ($1)', [u.id])
        } else if (u.role === 'organisation') {
          // Organisation de démo : hôpital étatique (médical + accident), déjà vérifiée.
          const org = await t.one(
            `INSERT INTO organisations
               (utilisateur_id, nom, type, domaines, adresse, position,
                statut_verification, verifie_at)
             VALUES ($1, 'Hôpital Général de Lubumbashi', 'etatique',
                ARRAY['medical','accident']::type_incident_enum[], 'Lubumbashi',
                ST_SetSRID(ST_MakePoint(27.4794, -11.6647), 4326),
                'verifie', NOW())
             RETURNING id`,
            [u.id]
          )
          demoOrgId = org.id
        } else if (u.role === 'secouriste') {
          // Secouriste de démo : rattaché à l'hôpital de démo, en service (Lubumbashi).
          await t.none(
            `INSERT INTO secouristes
               (utilisateur_id, organisation_id, statut, position, derniere_maj_pos)
             VALUES ($1, $2, 'en_service',
                ST_SetSRID(ST_MakePoint(27.4794, -11.6647), 4326), NOW())`,
            [u.id, demoOrgId]
          )
        }
      }
    })

    console.log(`Données de démonstration insérées (mot de passe : "${DEMO_PASSWORD}")`)
  } catch (err) {
    console.error('Erreur init BDD:', err.message)
    process.exitCode = 1
  } finally {
    pgp.end()
  }
}

initDatabase()
