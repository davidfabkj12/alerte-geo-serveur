module.exports = async function() {
  const pgp = require('pg-promise')()
  pgp.end()
  console.log('\n✅ Pool PostgreSQL fermé\n')
}