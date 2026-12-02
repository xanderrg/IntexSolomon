const knex = require('knex');

const connection = process.env.DATABASE_URL;

module.exports = connection ? knex({ client: 'pg', connection }) : null;
