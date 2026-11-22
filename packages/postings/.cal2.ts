import postgres from "postgres";
import { locationScope } from "./src/index.ts";
const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
const rows = await sql`select id, source, title, location_text "locationText", description from postings`;
const re = /(open to|hiring (in|from|across)|candidates (in|from)|based in|located in|residing in|reside in|live in|anywhere in|including|such as)[^.;\n]{0,80}\b(brazil|brasil|latam|latin america|south america)\b/;
for (const r of rows as any[]) {
  const l = locationScope(r.locationText);
  const m = (r.title + "\n" + r.description).toLowerCase().match(re);
  if (m && l !== "brazil-ok") console.log(l, "|", r.locationText?.slice(0,30), "|", m[0]);
}
await sql.end();
