const { rateLimit, ipKeyGenerator } = require('express-rate-limit')

/**
 * Limitation de débit des routes sensibles (force brute, spam de comptes).
 *
 * Contexte RDC : les opérateurs mobiles partagent souvent une même IP publique
 * entre de nombreux abonnés (NAT opérateur). On évite donc de limiter le login
 * par IP seule : la clé combine IP + email visé, pour qu'un attaquant ne puisse
 * pas bloquer tout un quartier, ni tester des mots de passe en boucle sur un compte.
 *
 * Derrière un reverse proxy (Nginx, Caddy), penser à `app.set('trust proxy', 1)`
 * pour que req.ip soit l'IP réelle du client et non celle du proxy.
 *
 * Désactivé en test : les suites jest enchaînent des dizaines de connexions.
 */
const enTest = () => process.env.NODE_ENV === 'test'

function limiteur({ windowMs, limit, message, keyGenerator }) {
  return rateLimit({
    windowMs,
    limit,
    keyGenerator,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: enTest,
    message: { success: false, message }
  })
}

// Connexion : 10 essais / 15 min par couple (IP, email).
const limiteLogin = limiteur({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Trop de tentatives de connexion. Réessayez dans quelques minutes.',
  keyGenerator: (req) =>
    `${ipKeyGenerator(req.ip)}|${String(req.body?.email || '').toLowerCase()}`
})

// Inscriptions publiques (citoyen, organisation) : 30 / heure par IP.
const limiteInscription = limiteur({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  message: 'Trop d\'inscriptions depuis ce réseau. Réessayez plus tard.'
})

// Création d'alerte : 10 / 15 min par compte (à placer APRÈS authenticate).
// Large pour ne jamais gêner un vrai SOS (une seule alerte active à la fois),
// mais bloque un script qui en créerait en boucle.
const limiteAlerte = limiteur({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Trop d\'alertes envoyées en peu de temps. Si c\'est une urgence, appelez les secours.',
  keyGenerator: (req) => `user:${req.user.id}`
})

// Demande et saisie d'un code sans connexion : par couple (IP, email), comme la
// connexion. La limite d'envois par compte est dans codeEmailService.
const limiteCode = limiteur({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Trop de demandes. Réessayez dans quelques minutes.',
  keyGenerator: (req) =>
    `${ipKeyGenerator(req.ip)}|${String(req.body?.email || '').toLowerCase()}`
})

// Large, car un quartier peut partager une même IP : freine l'envoi de codes à une
// longue liste d'adresses.
const limiteCodeReseau = limiteur({
  windowMs: 60 * 60 * 1000,
  limit: 100,
  message: 'Trop de demandes depuis ce réseau. Réessayez plus tard.'
})

// Demandes à des proches : par compte, pour ne pas solliciter une longue liste de numéros.
const limiteDemandeProche = limiteur({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  message: 'Trop de demandes envoyées. Réessayez plus tard.',
  keyGenerator: (req) => `user:${req.user.id}`
})

// Mot de passe redemandé et changement de numéro : par compte, pour ne pas essayer des mots
// de passe sur un téléphone ouvert, ni chercher quels numéros sont inscrits.
const limiteCompte = limiteur({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  message: 'Trop de tentatives. Réessayez dans quelques minutes.',
  keyGenerator: (req) => `user:${req.user.id}`
})

module.exports = { limiteCompte, limiteCode, limiteCodeReseau, limiteLogin, limiteInscription, limiteAlerte, limiteDemandeProche }
