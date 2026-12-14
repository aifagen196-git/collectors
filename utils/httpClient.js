import axios from "axios";

// Scrapers of public web pages (LinkedIn, Jobright) still present a browser
// identity; those sites serve nothing to anything else.
const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  Connection: "keep-alive",
};

// Official public job-board APIs (Greenhouse, Ashby, Lever, SmartRecruiters,
// ZipRecruiter) are meant for programs, so we say plainly that we are one.
export const BOT_USER_AGENT = "Mozilla/5.0 (compatible; JobCollectorBot/1.0)";

const API_HEADERS = {
  "User-Agent": BOT_USER_AGENT,
  Accept: "application/json, text/plain, */*",
};

function withLogging(client) {
  client.interceptors.request.use((config) => {
    config.metadata = { startTime: Date.now() };
    console.log(`🌐 ${config.method.toUpperCase()} ${config.url}`);
    return config;
  });

  client.interceptors.response.use(
    (response) => {
      const time = Date.now() - response.config.metadata.startTime;
      console.log(`✅ ${response.status} (${time} ms)`);
      return response;
    },
    (error) => {
      if (error.config?.metadata) {
        const time = Date.now() - error.config.metadata.startTime;
        console.log(`❌ ${error.response?.status || "NETWORK"} (${time} ms)`);
      }
      return Promise.reject(error);
    },
  );

  return client;
}

const httpClient = withLogging(
  axios.create({ timeout: 30000, headers: BROWSER_HEADERS, maxRedirects: 5 }),
);

export const apiClient = withLogging(
  axios.create({ timeout: 30000, headers: API_HEADERS, maxRedirects: 5 }),
);

export default httpClient;
