/**
 * Création du premier administrateur (src/config/creer-admin.js).
 *
 * D'autres suites créent des administrateurs dans la base de test : chaque cas tourne dans
 * une transaction où les administrateurs existants sont provisoirement rétrogradés, puis
 * annulée à la fin. La base reste donc inchangée.
 */
const bcrypt = require('bcryptjs')
const { db } = require('../../src/config/database')
const { creerAdmin } = require('../../src/config/creer-admin')

class Annulation extends Error {}

async function sansAdmin(cas) {
  await db.tx(async t => {
    await t.none(`UPDATE utilisateurs SET role = 'citoyen' WHERE role = 'admin'`)
    await cas(t)
    throw new Annulation()
  }).catch(err => { if (!(err instanceof Annulation)) throw err })
}

const donnees = (autres = {}) => ({
  email: 'Premier.Admin@Exemple.CD', telephone: '+243970009901',
  password: 'motdepasse-solide', prenom: 'Administrateur', nom: 'Principal', ...autres
})

describe('Premier administrateur', () => {

  test('crée le compte admin, mot de passe haché, adresse normalisée comme au login', async () => {
    await sansAdmin(async t => {
      const { id } = await creerAdmin(donnees(), t)
      const u = await t.one('SELECT email, role, actif, mot_de_passe_hash FROM utilisateurs WHERE id = $1', [id])
      expect(u.role).toBe('admin')
      expect(u.actif).toBe(true)
      expect(u.email).toBe('premier.admin@exemple.cd')
      expect(u.mot_de_passe_hash).not.toContain('motdepasse-solide')
      expect(await bcrypt.compare('motdepasse-solide', u.mot_de_passe_hash)).toBe(true)
    })
  })

  test('refuse dès qu\'un administrateur existe', async () => {
    await sansAdmin(async t => {
      await creerAdmin(donnees(), t)
      await expect(creerAdmin(donnees({ email: 'second@exemple.cd', telephone: '+243970009902' }), t))
        .rejects.toThrow('Un administrateur existe déjà')
      const n = await t.one(`SELECT COUNT(*)::int AS n FROM utilisateurs WHERE role = 'admin'`)
      expect(n.n).toBe(1)
    })
  })

  test('refuse une adresse ou un numéro déjà pris par un autre compte', async () => {
    await sansAdmin(async t => {
      await t.none(
        `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
         VALUES ('Cit', 'Pris', '+243970009903', 'pris@exemple.cd', 'x', 'citoyen')`)
      await expect(creerAdmin(donnees({ email: 'pris@exemple.cd' }), t)).rejects.toThrow('déjà utilisé')
      await expect(creerAdmin(donnees({ telephone: '+243970009903' }), t)).rejects.toThrow('déjà utilisé')
    })
  })

  test('refuse des données invalides sans rien créer', async () => {
    await sansAdmin(async t => {
      await expect(creerAdmin(donnees({ password: 'court' }), t)).rejects.toThrow('8 caractères')
      await expect(creerAdmin(donnees({ email: 'pas-une-adresse' }), t)).rejects.toThrow('Adresse email invalide')
      await expect(creerAdmin(donnees({ telephone: '12' }), t)).rejects.toThrow('Numéro de téléphone invalide')
      const n = await t.one(`SELECT COUNT(*)::int AS n FROM utilisateurs WHERE role = 'admin'`)
      expect(n.n).toBe(0)
    })
  })
})
