import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const q = process.argv[2]!;
const rows = await sql.unsafe(q);
console.table(rows);
await sql.end();
