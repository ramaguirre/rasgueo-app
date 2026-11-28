// A small XML reader and writer: enough for MusicXML. Used instead of the browser's DOMParser
// so the same import code runs in Node tests.

(function (R) {
  "use strict";

  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function unesc(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
      if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
      return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase()];
    });
  }

  /** Parse XML text into {name, attrs, children, text} nodes. Returns the root element. */
  function parseXml(text) {
    const root = { name: "#doc", attrs: {}, children: [], text: "" };
    const stack = [root];
    const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>[]*(\[[\s\S]*?\])?\s*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
    let m;
    while ((m = re.exec(text))) {
      const top = stack[stack.length - 1];
      if (m[1] !== undefined) top.text += m[1];
      else if (m[3]) {
        if (stack.length > 1) stack.pop();
      } else if (m[4]) {
        const attrs = {};
        const ar = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
        let a;
        while ((a = ar.exec(m[5] || ""))) attrs[a[1]] = unesc(a[2] ?? a[3]);
        const node = { name: m[4], attrs, children: [], text: "" };
        top.children.push(node);
        if (!m[6]) stack.push(node);
      } else if (m[7] !== undefined) top.text += unesc(m[7]);
    }
    return root.children[0] || root;
  }

  /** Helpers on parsed nodes. */
  const q = {
    all: (n, name) => (n ? n.children.filter((c) => c.name === name) : []),
    one: (n, name) => (n ? n.children.find((c) => c.name === name) || null : null),
    text: (n, name, dflt = null) => {
      const c = q.one(n, name);
      return c ? c.text.trim() : dflt;
    },
    path: (n, ...names) => names.reduce((acc, nm) => q.one(acc, nm), n),
    deep: (n, name, out = []) => {
      if (!n) return out;
      for (const c of n.children) { if (c.name === name) out.push(c); q.deep(c, name, out); }
      return out;
    },
  };

  R.xml = { esc, parseXml, q };
})(globalThis.Rasgueo = globalThis.Rasgueo || {});
