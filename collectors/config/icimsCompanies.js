// collectors/config/icimsCompanies.js
//
// iCIMS-hosted career sites the collector scrapes via the public
// `https://{host}/api/jobs` JSON endpoint.
//
// Entries are career-site HOSTS, not company slugs. iCIMS' current platform
// lets each customer front the site on their own domain (careers.acme.com)
// or on an icims.com subdomain, and there is no pattern linking the two to a
// company name — so each host has to be discovered and verified rather than
// derived. Verify additions with `npm run verify:icims <host>` first.
//
// IMPORTANT: this is the current career-site platform only. Classic iCIMS
// boards (careers-{company}.icims.com/jobs/search) 404 on /api/jobs — they
// are server-rendered HTML and would need a separate scraper, so do not add
// one here expecting it to work; verifyIcimsBoards.js will reject it.
//
// Verified live 2026-08-05.
//
// iCIMS took all its products offline on 2026-12-17 after somebody got into
// its network, so every site here stopped answering that day. On 2026-12-28 it
// said customers come back in waves over several days, starting no earlier than
// the first days of January 2027 (statuspage.icims.com). Garmin, Aon and DISH
// send visitors to another address meanwhile. Don't remove boards for that:
// they are read again as soon as iCIMS is back. S&P Global is in
// workdayCompanies.js, where its jobs come from.

const companies = [
  { company: "Foot Locker", host: "careers.footlocker.com" },
  { company: "PepsiCo", host: "careers.pepsico.com" },
  { company: "iCIMS HR Jobs", host: "hrjobs.icims.com" },
  { company: "iCIMS", host: "careers.icims.com" },
  { company: "Noblis", host: "careers.noblis.org" }, // 169 jobs, 81 IT (2026-12-15)
  { company: "Viasat", host: "careers.viasat.com" }, // 271, 124 US IT
  { company: "DISH Network", host: "jobs.dish.com" }, // 771, 524 US IT
  { company: "AMD", host: "careers.amd.com" }, // 1,219, 297 US IT
  { company: "Garmin", host: "careers.garmin.com" }, // 420, 239 US IT
  { company: "Exelon", host: "careers.exeloncorp.com" }, // 113, 42 US IT
  { company: "Keysight", host: "careers.keysight.com" }, // 787, 131 US IT
  { company: "Aon", host: "jobs.aon.com" }, // 1,002, 19 US IT
  { company: "State Farm", host: "jobs.statefarm.com" }, // 235, 17 US IT
];

export default companies;
