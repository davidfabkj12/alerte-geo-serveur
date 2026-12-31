// Un téléphone qui sonne peut mettre la victime en danger. « autre » en fait partie :
// c'est aussi ce qu'envoie l'application quand la personne n'a pas eu le temps de choisir.
const TYPES_DISCRETS = ['securite', 'autre']

const estDiscret = type => TYPES_DISCRETS.includes(type)

module.exports = { TYPES_DISCRETS, estDiscret }
