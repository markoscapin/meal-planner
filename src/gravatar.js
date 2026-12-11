// Gravatar: the picture linked to an email address on gravatar.com. The server fetches it (by the SHA-256 of the
// email, as Gravatar asks) and stores it as one of the user's photos, so browsers never contact Gravatar. Checked
// again once a week; GRAVATAR=off turns it off for the whole server.
import crypto from "node:crypto";
import { sql } from "./db.js";
import { config } from "./config.js";
import { sniffImage } from "./routes/photos.js";

const RECHECK_MS = 7 * 24 * 3600 * 1000;
const running = new Set();

export async function refreshGravatar(u, { force = false } = {}) {
  if (!config.gravatar || !u.gravatar || running.has(u.id)) return;
  if (!force && u.gravatar_checked_at && Date.now() - new Date(u.gravatar_checked_at).getTime() < RECHECK_MS) return;
  running.add(u.id);
  try {
    await sql`update users set gravatar_checked_at = now() where id = ${u.id}`;
    const hash = crypto.createHash("sha256").update(String(u.email).trim().toLowerCase()).digest("hex");
    const res = await fetch(`https://gravatar.com/avatar/${hash}?s=256&d=404`, { signal: AbortSignal.timeout(6000), redirect: "follow" });
    let id = null;
    if (res.ok) {
      const buf = Buffer.from(await res.arrayBuffer());
      const mime = sniffImage(buf);
      if (mime && buf.length < 1024 * 1024) [{ id }] = await sql`insert into photos (user_id, mime, data) values (${u.id}, ${mime}, ${buf}) returning id`;
    } else if (res.status !== 404) return; // Gravatar trouble: keep what we have
    const [old] = await sql`select gravatar_photo_id from users where id = ${u.id}`;
    await sql`update users set gravatar_photo_id = ${id} where id = ${u.id}`;
    if (old && old.gravatar_photo_id && old.gravatar_photo_id !== id) await sql`delete from photos where id = ${old.gravatar_photo_id} and user_id = ${u.id}`;
  } catch (e) {
    /* offline or slow: try again next week */
  } finally {
    running.delete(u.id);
  }
}
