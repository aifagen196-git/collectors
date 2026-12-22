// Many boards escape their text twice, which left "&mdash;" and "&nbsp;" in
// about 6,800 stored descriptions and some titles. Undone once, for every
// source, where jobs are saved. "&lt;" and "&gt;" stay as they are: what they
// stand for is not text.
const NAMED = {
  amp: "&", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ", thinsp: " ",
  mdash: "—", ndash: "–", hellip: "…", bull: "•", middot: "·", rarr: "→", larr: "←",
  rsquo: "’", lsquo: "‘", sbquo: "‚", rdquo: "”", ldquo: "“", bdquo: "„", laquo: "«", raquo: "»",
  trade: "™", reg: "®", copy: "©", deg: "°", times: "×", frac12: "½", plusmn: "±", sect: "§",
  euro: "€", pound: "£", cent: "¢", yen: "¥",
  eacute: "é", egrave: "è", ecirc: "ê", aacute: "á", agrave: "à", auml: "ä", ouml: "ö", uuml: "ü",
  oacute: "ó", iacute: "í", uacute: "ú", ntilde: "ñ", ccedil: "ç", szlig: "ß",
  shy: "", zwj: "", zwnj: "", zwsp: "",
};

function once(text) {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}\d{0,2}));/gi, (whole, dec, hex, name) => {
    if (name) return Object.hasOwn(NAMED, name) ? NAMED[name] : whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    if (code === 60 || code === 62) return whole; // < and >
    if (code === 160) return " ";
    if (code < 32 && code !== 10 && code !== 9) return "";
    return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/** Text with its HTML character codes undone; anything else as it is. */
export function plainText(value) {
  if (typeof value !== "string" || !value.includes("&")) return value;
  return once(once(value));
}

export default plainText;
