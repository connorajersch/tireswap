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
          tires using Environment and Climate Change Canada data.
        </p>

        <div>
          <h2>What we collect</h2>
          <p>
            We use Umami Cloud to count pageviews and actions such as opening the reminder
            panel or downloading calendar dates. The events we send contain an event name,
            a city identifier (for example, c-6167865), province, whether the search was
            by city or postal code, and the action type. We do not send your postal code,
            precise location, search query, email address, or account details.
          </p>
          <p>
            Search runs in your browser against a bundled location list, so your search
            text never reaches our analytics.
          </p>
          <p>
            Umami does not set cookies. To count visits, it creates a temporary, rotating
            session identifier from a hash of the website ID, IP address, browser user
            agent, and a daily salt. TireSwap can see session-level records in the Umami
            dashboard, but they are not linked to a name, email address, or account.
            TireSwap does not store your IP address or user agent. Umami Cloud keeps
            analytics data for six months on our current plan.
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
            . Cloudflare provides DNS for tireswap.app. Results links include the postal
            code you searched, so GitHub&apos;s server logs may record it. Keep that in
            mind when sharing a results link.
          </p>
          <p>
            If you use Add to Google Calendar,{" "}
            <a
              href="https://policies.google.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
            >
              Google&apos;s privacy policy
            </a>{" "}
            applies. The .ics download is created in your browser.
          </p>
        </div>

        <div>
          <h2>What we do not collect</h2>
          <ul>
            <li>No accounts, names, email addresses, or phone numbers.</li>
            <li>No cookies or local storage for analytics.</li>
            <li>No postal codes or coordinates are sent to analytics.</li>
            <li>No cross-site tracking.</li>
          </ul>
        </div>

        <div>
          <h2>How we use information</h2>
          <p>
            We use aggregate counts to see which cities and pages are used and to improve
            TireSwap. We do not sell personal information.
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
            . Use the contact details below for any request or question.
          </p>
        </div>

        <div>
          <h2>Changes</h2>
          <p>
            If we change how TireSwap handles information, we&apos;ll update this page and
            the &ldquo;Last updated&rdquo; date before the change takes effect.
          </p>
        </div>

        <div>
          <h2>Contact</h2>
          <p>
            Privacy contact:{" "}
            <a href="mailto:privacy@tireswap.app">privacy@tireswap.app</a>. TireSwap is
            based in Ontario, Canada.
          </p>
        </div>
      </div>
    </section>
  );
};

export default Privacy;
