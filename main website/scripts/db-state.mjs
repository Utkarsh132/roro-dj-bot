import 'dotenv/config';
import { Client } from 'pg';

const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const res = await client.query(
  "select table_name from information_schema.tables where table_schema='public' order by table_name",
);
console.log('tables:', res.rowCount);
console.log(res.rows.map((r) => r.table_name).join(', ') || '(none)');
await client.end();
