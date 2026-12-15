import { sql } from "../db.js";
import { HttpError, readBody, send } from "../lib/http.js";
import { requireUser } from "../auth.js";

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Checks the file really is the image type it claims (magic bytes).
export function sniffImage(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.toString("ascii", 0, 3) === "GIF") return "image/gif";
  return null;
}

export async function storePhoto(userId, buf) {
  const mime = sniffImage(buf);
  if (!mime) throw new HttpError(415, "unsupported_image", "err_unsupported_image");
  if (buf.length > MAX_PHOTO_BYTES) throw new HttpError(413, "too_large", "err_photo_too_large");
  const [row] = await sql`insert into photos (user_id, mime, data) values (${userId}, ${mime}, ${buf}) returning id`;
  return row.id;
}

export function registerPhotoRoutes(r) {
  r.post("/api/photos", async (ctx) => {
    const u = requireUser(ctx);
    const type = String(ctx.req.headers["content-type"] || "").split(";")[0];
    if (!PHOTO_TYPES.includes(type)) throw new HttpError(415, "unsupported_image", "err_unsupported_image");
    const buf = await readBody(ctx.req, MAX_PHOTO_BYTES);
    return { id: await storePhoto(u.id, buf) };
  });

  // Recipe videos, with byte ranges (Safari won't play a video without them).
  r.get("/api/videos/:id", async (ctx) => {
    const u = requireUser(ctx);
    if (!UUID.test(ctx.params.id)) throw new HttpError(404, "not_found", "err_not_found");
    const [v] = await sql`select mime, octet_length(data) as size from videos where id = ${ctx.params.id} and user_id = ${u.id}`;
    if (!v) throw new HttpError(404, "not_found", "err_not_found");
    const size = Number(v.size), m = /^bytes=(\d*)-(\d*)$/.exec(ctx.req.headers.range || "");
    let start = 0, end = size - 1;
    if (m) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), size - 1); }
      else if (m[2]) start = Math.max(0, size - Number(m[2]));
      if (start > end || start >= size) { ctx.res.writeHead(416, { "content-range": `bytes */${size}` }); ctx.res.end(); return; }
    }
    const [part] = await sql`select substring(data from ${start + 1} for ${end - start + 1}) as chunk from videos where id = ${ctx.params.id}`;
    ctx.res.writeHead(m ? 206 : 200, {
      "content-type": v.mime, "content-length": end - start + 1, "accept-ranges": "bytes",
      ...(m ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
      "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff",
    });
    ctx.res.end(part.chunk);
  });

  r.get("/api/photos/:id", async (ctx) => {
    const u = requireUser(ctx);
    if (!UUID.test(ctx.params.id)) throw new HttpError(404, "not_found", "err_photo_gone");
    const [p] = await sql`select mime, data from photos where id = ${ctx.params.id} and user_id = ${u.id}`;
    if (!p) throw new HttpError(404, "not_found", "err_photo_gone");
    send(ctx.res, 200, p.data, {
      "content-type": p.mime,
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    });
    return undefined; // already sent
  });
}
