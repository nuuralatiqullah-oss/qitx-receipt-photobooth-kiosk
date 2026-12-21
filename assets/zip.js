/* ============================================================
   ZIP
   A store-only (method 0) zip writer, so a whole day of photos
   downloads as one file.

   No compression on purpose. JPEG and GIF are already compressed;
   deflating them again costs seconds of a tablet's CPU per photo and
   saves a percent or two. Storing is instant and the archive opens
   in every unzipper there is.

   Memory is the real constraint — a long reception can be several
   hundred megabytes, and a tablet with 4 GB of RAM will not hold
   that as one array. So each file's bytes are handed to a Blob as
   soon as they arrive and only the handle is kept: the browser is
   free to spill those to disk, and nothing but one photo is in RAM
   at a time.

   No zip64. The central directory uses 32-bit offsets, which puts a
   hard ceiling at 4 GB; add() refuses past that rather than writing
   an archive that looks fine and unpacks to garbage.
   ============================================================ */
(function () {
  "use strict";

  const LIMIT = 0xFFFFFFFF;          // where 32-bit offsets run out

  const CRC = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  /* MS-DOS packed date and time, which is what the format stores. */
  function dosDate(d) {
    const y = Math.max(1980, d.getFullYear());
    return ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  }
  function dosTime(d) {
    return (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  }

  function Zip() {
    this.parts = [];     // Blob | Uint8Array, in file order
    this.entries = [];
    this.offset = 0;
  }

  /**
   * @param {string} name  path inside the archive
   * @param {ArrayBuffer|Uint8Array} data
   * @param {Date} [when]
   */
  Zip.prototype.add = function (name, data, when) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const nameBytes = new TextEncoder().encode(name);
    const date = when instanceof Date && !isNaN(when) ? when : new Date();

    if (this.offset + bytes.length + 30 + nameBytes.length > LIMIT) {
      throw new Error("too big for a zip without zip64");
    }

    const crc = crc32(bytes);
    const head = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(head.buffer);
    dv.setUint32(0, 0x04034B50, true);     // local file header
    dv.setUint16(4, 20, true);             // version needed
    dv.setUint16(6, 0x0800, true);         // UTF-8 names
    dv.setUint16(8, 0, true);              // stored
    dv.setUint16(10, dosTime(date), true);
    dv.setUint16(12, dosDate(date), true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, bytes.length, true);  // compressed == uncompressed
    dv.setUint32(22, bytes.length, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);             // no extra field
    head.set(nameBytes, 30);

    this.entries.push({
      nameBytes: nameBytes, crc: crc, size: bytes.length,
      offset: this.offset, time: dosTime(date), date: dosDate(date)
    });

    this.parts.push(head);
    /* Straight into a Blob: from here the bytes are the browser's
       problem, not the heap's. */
    this.parts.push(new Blob([bytes]));
    this.offset += head.length + bytes.length;
  };

  Zip.prototype.count = function () { return this.entries.length; };

  Zip.prototype.finish = function (mime) {
    const dirStart = this.offset;
    const dir = [];

    this.entries.forEach(function (e) {
      const rec = new Uint8Array(46 + e.nameBytes.length);
      const dv = new DataView(rec.buffer);
      dv.setUint32(0, 0x02014B50, true);   // central directory header
      dv.setUint16(4, 20, true);           // version made by
      dv.setUint16(6, 20, true);           // version needed
      dv.setUint16(8, 0x0800, true);
      dv.setUint16(10, 0, true);
      dv.setUint16(12, e.time, true);
      dv.setUint16(14, e.date, true);
      dv.setUint32(16, e.crc, true);
      dv.setUint32(20, e.size, true);
      dv.setUint32(24, e.size, true);
      dv.setUint16(28, e.nameBytes.length, true);
      dv.setUint16(30, 0, true);           // extra
      dv.setUint16(32, 0, true);           // comment
      dv.setUint16(34, 0, true);           // disk number
      dv.setUint16(36, 0, true);           // internal attrs
      dv.setUint32(38, 0, true);           // external attrs
      dv.setUint32(42, e.offset, true);
      rec.set(e.nameBytes, 46);
      dir.push(rec);
    });

    const dirSize = dir.reduce((n, r) => n + r.length, 0);
    const end = new Uint8Array(22);
    const dv = new DataView(end.buffer);
    dv.setUint32(0, 0x06054B50, true);     // end of central directory
    dv.setUint16(4, 0, true);
    dv.setUint16(6, 0, true);
    dv.setUint16(8, this.entries.length, true);
    dv.setUint16(10, this.entries.length, true);
    dv.setUint32(12, dirSize, true);
    dv.setUint32(16, dirStart, true);
    dv.setUint16(20, 0, true);             // no archive comment

    return new Blob(this.parts.concat(dir, [end]), { type: mime || "application/zip" });
  };

  window.Zip = Zip;
})();
