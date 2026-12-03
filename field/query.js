
// The field SQL uses numbered PostgreSQL placeholders.
// Pass their values separately through Knex.
module.exports = async function query(db, sql, values = []) {
    const bindings = [];

    const statement = sql.replace(/\$(\d+)/g, (_, index) => {
        bindings.push(values[Number(index) - 1]);
        return '?';
    });

    return db.raw(statement, bindings);
}
