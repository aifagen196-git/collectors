// Real names for employers whose career system only gives a code, so job
// cards don't say "oracle-tenant-hcgn" or "capitalone". Keyed by what the
// collector stores as the company. The code also starts each job's stored id
// ("capitalone:R1007628"), so change the name here, never in the config list.
//
// Ashby, Lever and Greenhouse boards publish their name; companyEnrichment.js
// reads it from there.
const NAMES = {
  // Oracle
  oracle: "Oracle",
  wesco: "Wesco",
  kroger: "Kroger",
  dell: "Dell Technologies",
  honeywell: "Honeywell",
  "oracle-tenant-hcgn": "Citizens",
  "oracle-tenant-ejov": "GHD",
  // Workday
  adobe: "Adobe",
  boeing: "Boeing",
  capitalone: "Capital One",
  intel: "Intel",
  mastercard: "Mastercard",
  nvidia: "NVIDIA",
  pfizer: "Pfizer",
  roberthalf: "Robert Half",
  salesforce: "Salesforce",
  target: "Target",
  // Avature
  koch: "Koch",
  traderjoes: "Trader Joe's",
  avature: "Avature",
  deloitte: "Deloitte",
  // UKG
  "ukg-tenant-hol1002hphm": "Macmillan Publishers",
  "ukg-tenant-kwp1000kwp": "KW Property Management",
  "bridgetown-windows-and-doors": "Bridgetown Windows and Doors",
  fraser: "Fraser",
  // Others
  kforce: "Kforce",
  alkira: "Alkira",
  lemonedge: "LemonEdge",
  shipwell: "Shipwell",
  flyio: "Fly.io",
  beehiiv: "beehiiv",
  bitdeer: "Bitdeer",
  "zeno-power": "Zeno Power",
  vagaro: "Vagaro",
  "bradshaw-home": "Bradshaw Home",
  teamviewer: "TeamViewer",
  powerfleet: "Powerfleet",
  ml6: "ML6",
  oatly: "Oatly",
  keepit: "Keepit",
  gitguardian: "GitGuardian",
  spacelift: "Spacelift",
  iboss: "iboss",
  nutanix: "Nutanix",
  optimizely: "Optimizely",
  cascade: "Cascade Environmental",
  uplight: "Uplight",
  veson: "Veson Nautical",
  h2oai: "H2O.ai",
  bluevoyant: "BlueVoyant",
  company3: "Company 3",
  nro: "National Reconnaissance Office",
  sendoso: "Sendoso",
  fusionauth: "FusionAuth",
  hostaway: "Hostaway",
};

/** The name to show for a stored company value; unknown ones as they are. */
export function companyName(company) {
  const raw = String(company || "").trim();
  return Object.hasOwn(NAMES, raw) ? NAMES[raw] : raw;
}

export default companyName;
