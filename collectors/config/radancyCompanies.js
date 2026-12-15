// collectors/config/radancyCompanies.js
//
// Career sites on Radancy (TalentBrew), read by collectors/radancy.js. Added
// from each site's own sitemap and robots.txt on 2026-12-15. Where a company
// is also on Workday, the name matches the stored one so the website shows a
// job found on both once.
// Left out: Walgreens and CommonSpirit, whose title matches are nearly all
// stockroom and supply jobs.
const companies = [
  { company: "Citi", host: "jobs.citi.com" },
  { company: "Boeing", host: "jobs.boeing.com" },
  { company: "UnitedHealth Group", host: "careers.unitedhealthgroup.com" },
  { company: "Intuit", host: "jobs.intuit.com" },
  { company: "McKesson", host: "careers.mckesson.com" },
  { company: "NetApp", host: "careers.netapp.com" },
  { company: "Kaiser Permanente", host: "www.kaiserpermanentejobs.org" },
  { company: "Moody's", host: "careers.moodys.com" },
  { company: "Comcast", host: "jobs.comcast.com" },
  { company: "Charles Schwab", host: "www.schwabjobs.com" },
  { company: "Spectrum", host: "jobs.spectrum.com" },
  { company: "Chevron", host: "careers.chevron.com" },
  { company: "Mayo Clinic", host: "jobs.mayoclinic.org" },
  { company: "Molina Healthcare", host: "careers.molinahealthcare.com" },
  { company: "Amgen", host: "careers.amgen.com" },
  { company: "BlackRock", host: "careers.blackrock.com" },
  { company: "Halliburton", host: "careers.halliburton.com" },
  { company: "Health Care Service Corporation", host: "careers.hcsc.com" },
  { company: "Jack Henry", host: "careers.jackhenry.com" },
  { company: "MassMutual", host: "careers.massmutual.com" },
  { company: "Quest Diagnostics", host: "careers.questdiagnostics.com" },
  { company: "Synopsys", host: "careers.synopsys.com" },
  { company: "Baxter", host: "jobs.baxter.com" },
  { company: "BD", host: "jobs.bd.com" },
  { company: "Carrier", host: "jobs.carrier.com" },
  { company: "Citizens Bank", host: "jobs.citizensbank.com" },
  { company: "Jabil", host: "jobs.jabil.com" },
  { company: "Mattel", host: "jobs.mattel.com" },
  { company: "PG&E", host: "jobs.pge.com" },
];

export default companies;
