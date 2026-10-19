// Fetches a public web page or image for link import. Refuses private, loopback and
// link-local addresses (checked at connect time, so DNS tricks can't bypass it),
// follows a few redirects, decompresses, and caps the download size.
import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import zlib from "node:zlib";
import { config } from "../config.js";
import { HttpError } from "../lib/http.js";

const UA = "Mozilla/5.0 (compatible; PantryPlanner/1.0; +https://github.com/) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36";

export function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === "::" || s === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPrivateIp(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(s) || s.startsWith("64:ff9b:") || s.startsWith("2001:db8");
  }
  return true;
}

function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
    if (err) return callback(err);
    const ok = config.allowPrivateFetch ? addrs : addrs.filter((a) => !isPrivateIp(a.address));
    if (!ok.length) return callback(Object.assign(new Error("blocked address"), { code: "EBLOCKED" }));
    if (options && options.all) return callback(null, ok);
    callback(null, ok[0].address, ok[0].family);
  });
}

function once(url, { maxBytes, accept }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (!["http:", "https:"].includes(u.protocol)) return reject(new HttpError(400, "bad_url", "Only http and https links work."));
    if (u.port && !["80", "443", "8080"].includes(u.port) && !config.allowPrivateFetch) return reject(new HttpError(400, "bad_url", "That link uses an unusual port."));
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) && isPrivateIp(host) && !config.allowPrivateFetch) return reject(new HttpError(400, "bad_url", "That address can't be fetched."));
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, {
      method: "GET",
      lookup: safeLookup,
      headers: { "user-agent": UA, accept, "accept-encoding": "gzip, deflate, br", "accept-language": "en,it;q=0.8,ja;q=0.7" },
      timeout: 12000,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return resolve({ redirect: new URL(res.headers.location, u).href });
      }
      if (res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return reject(new HttpError(502, "fetch_failed", `The site answered with an error (${res.statusCode}).`));
      }
      const enc = String(res.headers["content-encoding"] || "").toLowerCase();
      const stream = enc === "gzip" ? res.pipe(zlib.createGunzip()) : enc === "br" ? res.pipe(zlib.createBrotliDecompress()) : enc === "deflate" ? res.pipe(zlib.createInflate()) : res;
      const chunks = [];
      let size = 0;
      stream.on("data", (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); reject(new HttpError(413, "too_large", "That page is too large to import.")); return; }
        chunks.push(c);
      });
      stream.on("end", () => resolve({ body: Buffer.concat(chunks), type: String(res.headers["content-type"] || ""), url: u.href }));
      stream.on("error", () => reject(new HttpError(502, "fetch_failed", "Couldn't read that page.")));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => {
      if (e instanceof HttpError) return reject(e);
      if (e.code === "EBLOCKED") return reject(new HttpError(400, "bad_url", "That address can't be fetched."));
      if (e.code === "ENOTFOUND") return reject(new HttpError(400, "fetch_failed", "That website couldn't be found. Check the link."));
      reject(new HttpError(502, "fetch_failed", "Couldn't open that link. The site may be down or blocking apps."));
    });
    req.end();
  });
}

export async function fetchUrl(url, { maxBytes = 4_000_000, accept = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" } = {}) {
  let current = url;
  for (let i = 0; i < 5; i++) {
    const r = await once(current, { maxBytes, accept });
    if (!r.redirect) return r;
    current = r.redirect;
  }
  throw new HttpError(502, "fetch_failed", "That link redirects too many times.");
}

export function decodeHtml(buf, contentType) {
  let charset = (/charset=([\w-]+)/i.exec(contentType) || [])[1];
  if (!charset) {
    const head = buf.subarray(0, 4096).toString("latin1");
    charset = (/<meta[^>]+charset=["']?([\w-]+)/i.exec(head) || [])[1];
  }
  try { return new TextDecoder(charset || "utf-8").decode(buf); } catch { return new TextDecoder("utf-8").decode(buf); }
}
