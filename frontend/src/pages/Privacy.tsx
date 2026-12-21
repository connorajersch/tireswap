import { useEffect } from "react";

const Privacy = () => {
  useEffect(() => {
    document.title = "Privacy | TireSwap";
  }, []);

  return (
    <section className="privacy">
      <div className="privacy-inner">
        <h1>Privacy Policy</h1>
        <p className="privacy-updated">Last updated: December 21, 2026</p>

        <p>
          TireSwap is a free tool that recommends when to switch between summer and winter
          tires using Environment and Climate Change Canada data. It is operated by Connor
          Ajersch in Ontario, Canada. Contact:{" "}
          <a href="mailto:privacy@tireswap.app">privacy@tireswap.app</a>.
        </p>

        <div>
          <h2>What we collect</h2>
          <p>
            We use Umami Cloud to count pageviews and actions such as opening the reminder
            panel or downloading calendar dates. The events we send contain an event name,
            a city identifier (for example, c-6167865), province, and the action type. We
            do not send your postal code, precise location, search query, email address,
            or account details.
          </p>
          <p>
            Umami does not set cookies. To count visits, it creates a temporary, rotating
            session identifier from a hash of the website ID, IP address, browser user
            agent, and a daily salt. TireSwap can see session-level records in the Umami
            dashboard, but they are not linked to a name, email address, or account.
            TireSwap does not store your IP address or user agent.
          </p>
          <p>
            Our host, GitHub, may keep standard server logs, including IP addresses, for
            security and abuse prevention under{" "}
            <a
              href="https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub&apos;s Privacy Statement
            </a>
            . Cloudflare provides DNS for tireswap.app.
          </p>
        </div>

        <div>
          <h2>What we do not collect</h2>
          <ul>
            <li>No accounts, names, email addresses, or phone numbers.</li>
            <li>No cookies or local storage for analytics.</li>
            <li>No full postal codes or precise coordinates are sent to analytics.</li>
            <li>No cross-site tracking.</li>
          </ul>
        </div>

        <div>
          <h2>How we use information</h2>
          <p>
            We use aggregate counts to understand which cities and pages are used, improve
            TireSwap, and report usage to sponsors. Sponsor reports contain only totals,
            such as results views, reminder opens, and calendar exports. We do not sell
            personal information or share it with sponsors. Sponsor websites have their
            own privacy policies.
          </p>
        </div>

        <div>
          <h2>Service providers and transfers</h2>
          <p>
            Umami Cloud provides analytics and processes data in the United States as our
            service provider under{" "}
            <a href="https://umami.is/dpa" target="_blank" rel="noopener noreferrer">
              Umami&apos;s Data Processing Agreement
            </a>
            . GitHub provides hosting. Cloudflare provides DNS. These providers may
            process data outside Canada.
          </p>
        </div>

        <div>
          <h2>Your choices and rights</h2>
          <p>
            We honor Do Not Track browser signals. You can also block cloud.umami.is with
            a browser privacy tool; TireSwap will still work. Under Canada&apos;s{" "}
            <a
              href="https://laws-lois.justice.gc.ca/eng/acts/P-8.6/"
              target="_blank"
              rel="noopener noreferrer"
            >
              PIPEDA
            </a>{" "}
            and{" "}
            <a
              href="https://www.quebec.ca/gouvernement/ministere/cybersecurite-numerique/loi-25"
              target="_blank"
              rel="noopener noreferrer"
            >
              Quebec&apos;s Law 25
            </a>
            , you may have rights to access, correct, or delete personal information,
            withdraw consent, or ask questions. Because we do not collect contact details
            or account information, we may not be able to identify you in aggregate
            analytics data. Quebec residents may also contact the{" "}
            <a
              href="https://www.cai.gouv.qc.ca/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Commission d&apos;accès à l&apos;information du Québec
            </a>
            .
          </p>
          <p>
            Contact <a href="mailto:privacy@tireswap.app">privacy@tireswap.app</a> with
            any request or question.
          </p>
        </div>

        <div>
          <h2>Changes</h2>
          <p>
            We will update this policy before adding email reminders, accounts, sponsor
            click tracking, or other features that collect new information. The
            &ldquo;last updated&rdquo; date will change when we do.
          </p>
        </div>

        <div>
          <h2>Contact</h2>
          <p>
            Connor Ajersch, Ontario, Canada:{" "}
            <a href="mailto:privacy@tireswap.app">privacy@tireswap.app</a>.
          </p>
        </div>
      </div>
    </section>
  );
};

export default Privacy;
