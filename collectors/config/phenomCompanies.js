// collectors/config/phenomCompanies.js
//
// Career sites on Phenom (the platform behind Allegis Group's staffing
// brands). Each site answers the same search call its own page makes:
// POST {base}/widgets with ddoKey "refineSearch" and the site's refNum,
// which is printed in the page source as "refNum":"XXXX".
//
// robots.txt on each (checked 2026-12-15) allows /widgets and /job/ pages;
// it only disallows apply, chatbot and tracking paths.
//
// `categories` limits a big mixed board to its IT categories so the job pool
// doesn't fill with roles customers never match. Leave it out to take the
// whole board; every job still has to pass isDomainJob() on its title.
//
// Not listed: Aerotek (jobs.aerotek.com, refNum AEROUS) — ~7,800 jobs, all
// in industrial categories (manufacturing, construction, logistics), none IT.

const companies = [
  {
    company: "TEKsystems",
    base: "https://careers.teksystems.com/us/en",
    refNum: "TESYUS",
    // ~2,000 US jobs, nearly all IT (developers, analysts, network,
    // helpdesk, security, PMs). Whole board.
  },
  {
    company: "Actalent",
    base: "https://careers.actalentservices.com/us/en",
    refNum: "ALGRUS",
    categories: ["Systems & Software"], // ~430 of ~5,500 (rest: engineering, labs)
  },
  // Federal IT / government services contractors (added 2026-12-15;
  // robots.txt only disallows */jobcart).
  {
    company: "ICF",
    base: "https://careers.icf.com/us/en",
    refNum: "IIIIIIUS",
    categories: ["Information Technology", "Engineering", "User Experience"], // ~100 of ~330
  },
  {
    company: "Conduent",
    base: "https://careers.conduent.com/us/en",
    refNum: "COJCONUS",
    categories: ["Information Technology"], // ~130 of ~460 (rest: call centre, ops)
  },
  {
    company: "MITRE",
    base: "https://careers.mitre.org/us/en",
    refNum: "MITRUS",
    // ~365, mostly software/systems engineering. Whole board.
  },
  // Added 2026-12-15. `country` narrows a worldwide board to its US jobs, in
  // the site's own spelling.
  {
    company: "BAE Systems",
    base: "https://jobs.baesystems.com/global/en",
    refNum: "BAE1US",
    country: "United States", // ~2,080, about 40% IT titles
  },
  {
    company: "Cisco",
    base: "https://careers.cisco.com/global/en",
    refNum: "CISCISGLOBAL",
    country: "United States of America", // ~520, about half IT titles
  },
  {
    // Also on Workday (workdayCompanies.js), which only reaches ~60 of them.
    // Same company name on purpose: the website shows a job found on both once.
    company: "Hewlett Packard Enterprise",
    base: "https://careers.hpe.com/us/en",
    refNum: "HPE1US",
    country: "United States of America", // ~765, about 40% IT titles
  },
  {
    company: "Zelis",
    base: "https://careers.zelis.com/us/en",
    refNum: "ZOBZDHUS",
    country: "United States of America", // ~48, 18 IT
  },
  {
    company: "Blackbaud",
    base: "https://careers.blackbaud.com/us/en",
    refNum: "BLBBUS",
    country: "United States of America", // ~31, 9 IT
  },
];

export default companies;
