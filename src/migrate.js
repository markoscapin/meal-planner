import { migrate, sql } from "./db.js";

await migrate();
await sql.end();
console.log("[db] migrations up to date");
