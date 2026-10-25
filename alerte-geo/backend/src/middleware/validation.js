const { validationResult } = require('express-validator')

/**
 * Renvoie 400 avec la liste des champs invalides si les règles express-validator
 * placées avant ce middleware ont échoué. Format : { success:false, message, errors }.
 */
function validate(req, res, next) {
  const errors = validationResult(req)
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      message: 'Données invalides',
      errors:  errors.array().map(e => ({ field: e.path, message: e.msg }))
    })
  }
  next()
}

module.exports = { validate }
