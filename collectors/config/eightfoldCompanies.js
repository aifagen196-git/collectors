// collectors/config/eightfoldCompanies.js
//
// Career sites on Eightfold, read by collectors/eightfold.js. `domain` is the
// value in the site's own sitemap link (robots.txt names it). Checked
// 2026-12-15: every robots.txt here allows /careers. Where a company is also
// on Workday, the name matches the stored one so the website shows a job
// found on both once.
//
// Counts are US IT titles that day.
const companies = [
  { company: "Northrop Grumman", host: "jobs.northropgrumman.com", domain: "ngc.com" }, // 1,514
  { company: "Microsoft", host: "apply.careers.microsoft.com", domain: "microsoft.com" }, // 797
  { company: "CACI", host: "searchcareers.caci.com", domain: "caci.com", mostlyUs: true }, // 809
  { company: "Qualcomm", host: "careers.qualcomm.com", domain: "qualcomm.com" }, // 431
  { company: "Micron", host: "careers.micron.com", domain: "micron.com" }, // 287
  { company: "MTSI", host: "talent.mtsi-va.com", domain: "mtsi-va.com", mostlyUs: true }, // 235
  { company: "Eaton", host: "eaton.eightfold.ai", domain: "eaton.com" }, // 199
  { company: "PayPal", host: "paypal.eightfold.ai", domain: "paypal.com" }, // 181
  { company: "Netflix", host: "explore.jobs.netflix.net", domain: "netflix.com" }, // 147
  { company: "Lam Research", host: "careers.lamresearch.com", domain: "lamresearch.com" }, // 147
  { company: "Morgan Stanley", host: "morganstanley.eightfold.ai", domain: "morganstanley.com" }, // 123
  { company: "Applied Materials", host: "careers.appliedmaterials.com", domain: "appliedmaterials.com" },
  { company: "Boston Scientific", host: "bostonscientific.eightfold.ai", domain: "bostonscientific.com" }, // 45
  { company: "Lumen", host: "careers.lumen.com", domain: "lumen.com" }, // 42
  { company: "Ericsson", host: "jobs.ericsson.com", domain: "ericsson.com" }, // 35
  { company: "John Deere", host: "careers.deere.com", domain: "johndeere.com" }, // 35
  { company: "Insight", host: "careers.insight.com", domain: "insight.com" }, // 13
  { company: "Dolby", host: "jobs.dolby.com", domain: "dolby.com" }, // 10
];

export default companies;
