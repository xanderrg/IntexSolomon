// Builds the shared Knex connection from deployment configuration. Local preview can run without a database.

require('dotenv').config({ quiet: true });
const knex = require('knex');
const fs = require('fs');
const path = require('path');
const { monitorFieldDatabase } = require('./databaseLogger');

const connectionString = process.env.DATABASE_URL;

let db = null;

if (connectionString) {
    const url = new URL(connectionString);

    // Remove URL SSL parameters so they don't override
    // the explicit certificate configuration.
    url.searchParams.delete('sslmode');
    url.searchParams.delete('sslrootcert');
    url.searchParams.delete('sslcert');
    url.searchParams.delete('sslkey');

    const ca = fs.readFileSync(
        path.join(
            __dirname,
            'certificates',
            'ap-southeast-2-bundle.pem'
        ),
        'utf8'
    );

    db = knex({
        client: 'pg',
        connection: {
            connectionString: url.toString(),
            connectionTimeoutMillis: 8000,
            ssl: {
                ca,
                rejectUnauthorized: true
            }
        },
        pool: {
            min: 0,
            max: 10,
            acquireTimeoutMillis: 10000
        }
    });
    monitorFieldDatabase(db);
}

module.exports = db;
