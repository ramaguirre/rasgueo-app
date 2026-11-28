// A small zip reader for compressed MusicXML (.mxl). The browser (and Node) inflate the data
// themselves with DecompressionStream("deflate-raw"); this file only walks the zip directory.

(function (R) {
  "use strict";

  const u16 = (d, o) => d[o] | (d[o + 1] << 8);
  const u32 = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;

  async function inflate(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  /** Read a zip archive (ArrayBuffer or Uint8Array) into a Map of file name -> Uint8Array. */
  async function unzip(buf) {
    const d = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    // the "end of central directory" record is in the last 64 KB (after an optional comment)
    let eocd = -1;
    for (let i = d.length - 22; i >= Math.max(0, d.length - 65557); i--) {
      if (u32(d, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("No es un archivo zip (.mxl) válido.");
    const count = u16(d, eocd + 10);
    let p = u32(d, eocd + 16);
    const files = new Map();
    const dec = new TextDecoder();
    for (let k = 0; k < count; k++) {
      if (u32(d, p) !== 0x02014b50) throw new Error("Zip dañado.");
      const method = u16(d, p + 10);
      const size = u32(d, p + 20);
      const nameLen = u16(d, p + 28);
      const extraLen = u16(d, p + 30);
      const commentLen = u16(d, p + 32);
      const local = u32(d, p + 42);
      const name = dec.decode(d.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith("/")) continue;
      const start = local + 30 + u16(d, local + 26) + u16(d, local + 28);
      const raw = d.subarray(start, start + size);
      if (method === 0) files.set(name, raw.slice());
      else if (method === 8) files.set(name, await inflate(raw));
      else throw new Error(`Compresión zip no soportada (método ${method}).`);
    }
    return files;
  }

  /** The MusicXML text inside an .mxl file (the root file named in META-INF/container.xml). */
  async function mxlToXml(buf) {
    const files = await unzip(buf);
    const dec = new TextDecoder();
    let path = null;
    const container = files.get("META-INF/container.xml");
    if (container) {
      const m = /<rootfile[^>]*full-path="([^"]+)"/.exec(dec.decode(container));
      if (m) path = m[1];
    }
    if (!path || !files.has(path)) {
      path = [...files.keys()].find((n) => !n.startsWith("META-INF/") && /\.(xml|musicxml)$/i.test(n));
    }
    if (!path) throw new Error("El .mxl no contiene una partitura MusicXML.");
    return dec.decode(files.get(path));
  }

  R.zip = { unzip, mxlToXml };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
