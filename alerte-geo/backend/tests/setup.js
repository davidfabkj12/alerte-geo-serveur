const path = require('path')
require('dotenv').config({
  path: path.resolve(__dirname, '../.env')
})

// Valeurs de fallback si .env incomplet
process.env.JWT_SECRET     = process.env.JWT_SECRET     || 'secret_test_fallback_32_chars_min'
process.env.JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '1h'
process.env.NODE_ENV       = 'test'