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
    group: "allegis", // one CloudFront front door; it blocked fast reads
    // ~2,000 US jobs, nearly all IT (developers, analysts, network,
    // helpdesk, security, PMs). Whole board.
  },
  {
    company: "Actalent",
    base: "https://careers.actalentservices.com/us/en",
    refNum: "ALGRUS",
    group: "allegis", // one CloudFront front door; it blocked fast reads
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
  // Large employers with sizeable IT departments. Several are on Workday too,
  // under the same stored name, so the website shows a shared job once. Not
  // worth it: Humana (2 IT titles in 500), UPS, Lowe's (nearly all stores).
  {
    company: "State Street",
    base: "https://careers.statestreet.com/global/en",
    refNum: "STSTGLOBAL",
    country: "United States of America", // ~400, 160 IT
  },
  {
    company: "FIS",
    base: "https://careers.fisglobal.com/us/en",
    refNum: "FIGLUS",
    country: "United States of America", // ~230, 74 IT
  },
  {
    company: "Fiserv",
    base: "https://careers.fiserv.com/us/en",
    refNum: "FFFYJUS",
    country: "United States of America", // ~340, 120 IT
  },
  {
    company: "Danaher",
    base: "https://jobs.danaher.com/global/en",
    refNum: "DANAGLOBAL",
    country: "United States of America", // ~690, 130 IT
  },
  {
    company: "Cencora",
    base: "https://careers.cencora.com/us/en",
    refNum: "CHKCENUS",
    country: "United States of America", // ~410, 188 IT
  },
  {
    company: "OpenText",
    base: "https://careers.opentext.com/us/en",
    refNum: "OPJOPEUS",
    country: "USA", // ~50, 13 IT
  },
  {
    company: "GE Aerospace",
    base: "https://careers.geaerospace.com/global/en",
    refNum: "GAOGAYGLOBAL",
    country: "United States of America", // ~420, 84 IT
  },
  {
    company: "Eli Lilly",
    base: "https://careers.lilly.com/us/en",
    refNum: "LILLUS",
    country: "United States of America", // ~520, 89 IT
  },
  {
    company: "Truist",
    base: "https://careers.truist.com/us/en",
    refNum: "TBJTBFUS",
    country: "USA", // ~1,160, 100 IT
  },
  {
    company: "The Cigna Group",
    base: "https://jobs.thecignagroup.com/us/en",
    refNum: "CIGNUS",
    country: "United States of America", // ~290, 42 IT
  },
  {
    company: "U.S. Bank",
    base: "https://careers.usbank.com/global/en",
    refNum: "UBNAGLOBAL",
    country: "United States", // ~1,140, 70 IT
  },
  {
    company: "PNC",
    base: "https://careers.pnc.com/global/en",
    refNum: "PNC1GLOBAL",
    country: "United States of America", // ~2,100, 140 IT
  },
  {
    company: "Regions Bank",
    base: "https://careers.regions.com/us/en",
    refNum: "RFCOUS",
    country: "United States of America", // ~500, 51 IT
  },
  {
    company: "Toyota",
    base: "https://careers.toyota.com/us/en",
    refNum: "TOYOUS",
    country: "United States of America", // ~100, 45 IT
  },
  {
    company: "United Airlines",
    base: "https://careers.united.com/us/en",
    refNum: "UAIUADUS",
    country: "United States of America", // ~56, 38 IT
  },
  {
    company: "Thermo Fisher Scientific",
    base: "https://jobs.thermofisher.com/global/en",
    refNum: "TFSCGLOBAL",
    country: "United States of America", // ~1,140, 240 IT
  },
  {
    company: "Abbott",
    base: "https://www.jobs.abbott/us/en",
    refNum: "ABLAUS",
    country: "United States", // ~970, 175 IT
  },
  { company: "Arrow Electronics", base: "https://careers.arrow.com/us/en", refNum: "ARELUS", country: "United States of America" }, // 38 IT
  { company: "Chewy", base: "https://careers.chewy.com/us/en", refNum: "CHINUS", country: "United States of America" }, // 38 IT
  { company: "Corning", base: "https://careers.corning.com/us/en", refNum: "CUWCUPUS", country: "United States" }, // 105 IT
  { company: "DuPont", base: "https://careers.dupont.com/us/en", refNum: "DUPOUS", country: "United States of America" }, // 17 IT
  { company: "Freddie Mac", base: "https://careers.freddiemac.com/us/en", refNum: "FRMAUS", country: "United States of America" }, // 23 IT
  { company: "Honda", base: "https://careers.honda.com/us/en", refNum: "AHMAHMUS", country: "United States" }, // 52 IT
  { company: "HUB International", base: "https://careers.hubinternational.com/us/en", refNum: "HULHICUS", country: "United States of America" }, // 19 IT
  { company: "IDEXX", base: "https://careers.idexx.com/us/en", refNum: "IDEXUS", country: "United States of America" }, // 32 IT
  { company: "Mastercard", base: "https://careers.mastercard.com/us/en", refNum: "MASRUS", country: "United States of America" }, // 39 IT
  { company: "Pacific Life", base: "https://careers.pacificlife.com/us/en", refNum: "PLBPLAUS", country: "United States of America" }, // 20 IT
  { company: "Ecolab", base: "https://jobs.ecolab.com/us/en", refNum: "EIYEIEUS", country: "United States of America" }, // 52 IT
  { company: "Marsh McLennan", base: "https://careers.marsh.com/us/en", refNum: "MAMCGLOBAL", country: "United States of America" }, // 34 IT
];

export default companies;
