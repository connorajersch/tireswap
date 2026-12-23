import { useEffect } from "react";

const Privacy = () => {
  useEffect(() => {
    document.title = "Privacy | TireSwap";
  }, []);

  return (
    <section className="privacy">
      <div className="privacy-inner">
        <h1>Privacy Policy</h1>
        <p className="privacy-updated">Last updated: December 23, 2026</p>

        <p>
          TireSwap is a free tool that recommends when to switch between summer and winter
          tires using Environment and Climate Change Canada data.
        </p>

        <div>
          <h2>What we collect</h2>
          <p>
            We use Umami Cloud to count pageviews and actions such as opening the reminder
            panel, downloading calendar dates, signing up for email reminders, or seeing
            or clicking the sponsor spot on a city&apos;s results. The events we send
            contain an event name, a city name or identifier (for example, c-6167865),
            province, the name of the city&apos;s sponsor if it has one, whether the
            search was by city or postal code, and details about the action, such as the
            calendar export method, which reminder seasons you selected, or the signup
            response state. Pageviews include the page address, which names the city on
            city pages (for example, /on/windsor/). We do not send your postal code,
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
            Our host, Cloudflare, may keep standard server logs, including IP addresses,
            for security and abuse prevention under{" "}
            <a
              href="https://www.cloudflare.com/privacypolicy/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Cloudflare&apos;s Privacy Policy
            </a>
            . Page addresses name your town, not the postal code you typed. In a few
            remote areas without a listed town, they include its first three characters.
            Results links made before December 22, 2026 may also include a postal code.
            Cloudflare&apos;s server logs may record these addresses. Old links to
            connorajersch.github.io go through GitHub, which may log them too.
          </p>
          <p>
            Cloudflare also provides DNS and email routing for tireswap.app and runs the
            Worker at api.tireswap.app that handles email reminder signups. When you
            submit the signup form, the Worker receives your email address, city,
            province, the spring and/or fall swap dates you choose, whether you opted in
            to news and offers, your consent confirmation, the signup source, the hidden
            anti-spam field, and a Cloudflare Turnstile verification token that Cloudflare
            checks for automated abuse. It also reads your IP address from the
            CF-Connecting-IP request header. The Worker validates these fields, uses your
            IP address to rate-limit repeated signups, and forwards your email address,
            city, province, reminder dates, news and offers choice, and signup source to
            EmailOctopus. If you use the update link from one of our emails, the Worker
            receives the signed update token, your new city, province, and reminder dates,
            checks that the token matches your email address, and forwards those fields to
            EmailOctopus. The Worker does not store signup or update data in a database.
            It keeps IP addresses only in memory, for a rate-limit window of about one
            minute. Cloudflare may keep standard request logs, which can include your IP
            address, browser user agent, and request time, for security and abuse
            prevention under{" "}
            <a
              href="https://www.cloudflare.com/privacypolicy/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Cloudflare&apos;s Privacy Policy
            </a>
            .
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
          <h2>Email reminders</h2>
          <p>
            Email reminders are optional. If you sign up, we collect your email address,
            city, province, the spring and/or fall swap dates you choose, whether you also
            opted in to occasional news and offers, the source of your signup, and records
            of your consent, including signup and confirmation times. The Cloudflare
            Worker also receives your IP address and the hidden anti-spam field as
            described above, but does not forward them to EmailOctopus.
          </p>
          <p>
            We use this information to send the reminders you requested, confirm your
            subscription, manage your preferences, and prevent abuse. Our email provider
            may also log your IP address, browser details, and timestamps for security and
            deliverability. We do not collect your postal code, precise location, or
            search query for the email list.
          </p>
          <p>
            We keep your reminder information while you are subscribed. If you
            unsubscribe, we mark your contact record as unsubscribed and stop sending you
            reminder emails. We keep your contact record, including your email address,
            city, province, reminder dates, news and offers choice, and signup source,
            marked as unsubscribed, to honor your unsubscribe request, unless you ask us
            to delete it or a longer period is required by law. If you ask us to delete
            your information, we remove your contact record.
          </p>
        </div>

        <div>
          <h2>What we do not collect</h2>
          <ul>
            <li>No accounts, names, or phone numbers.</li>
            <li>
              No email addresses from website visitors unless you sign up for email
              reminders or contact us.
            </li>
            <li>No cookies or local storage for analytics.</li>
            <li>No postal codes or coordinates are sent to analytics.</li>
            <li>No cross-site tracking.</li>
          </ul>
        </div>

        <div>
          <h2>How we use information</h2>
          <p>
            We use aggregate counts to see which cities and pages are used and to improve
            TireSwap. We use reminder information to send the emails you asked for and
            manage your subscription. If a business sponsors or asks about sponsoring a
            city, we share that city&apos;s total counts with it, such as how many times
            the sponsor spot was seen and clicked. We never share records of individual
            visits. If you opted in separately, we may also use your email to send
            occasional TireSwap news and offers. We do not sell or rent personal
            information.
          </p>
          <p>
            Sponsor links open the sponsor&apos;s own website, where its privacy policy
            applies.
          </p>
        </div>

        <div>
          <h2>Email consent and unsubscribe</h2>
          <p>
            We rely on your express consent to send reminder emails. We confirm your
            address by email before adding you to the reminder list. Once you confirm, we
            send one email with your city and how to change it. That email and every
            reminder include an unsubscribe link and a link to update your city and
            reminder dates. You can withdraw consent at any time by using that link or
            contacting us. If you opt in to news and offers, you can withdraw that consent
            separately by contacting us; the unsubscribe link in any reminder email also
            stops all messages, including news and offers. When you unsubscribe, we mark
            your contact record as unsubscribed and stop sending you reminder emails. The
            update link only changes your reminder fields and will not reactivate an
            unsubscribed contact. Submitting the public signup form with an address that
            is already on the list does not change that subscriber&apos;s city, dates, or
            consent status, and the form will not resubscribe an unsubscribed address; to
            receive reminders again, contact{" "}
            <a href="mailto:privacy@tireswap.app">privacy@tireswap.app</a>.
          </p>
          <p>If you do not confirm your address, you will not receive reminders.</p>
        </div>

        <div>
          <h2>Service providers and transfers</h2>
          <p>
            Umami Cloud provides analytics and processes data in the United States as our
            service provider under{" "}
            <a href="https://umami.is/dpa" target="_blank" rel="noopener noreferrer">
              Umami&apos;s Data Processing Agreement
            </a>
            .{" "}
            <a
              href="https://emailoctopus.com/legal/privacy"
              target="_blank"
              rel="noopener noreferrer"
            >
              EmailOctopus
            </a>{" "}
            (Three Hearts Digital Ltd., UK) provides email delivery and stores contact
            lists with Amazon Web Services in the European Union, primarily Ireland;
            emails are sent from the EU. EmailOctopus acts as our processor under its data
            processing terms. Cloudflare provides hosting, DNS and email routing, and runs
            the Worker that receives email reminder signups. These providers may process
            data outside Canada.
          </p>
        </div>

        <div>
          <h2>Your choices and rights</h2>
          <p>
            We honor Do Not Track browser signals. You can also block cloud.umami.is with
            a browser privacy tool; TireSwap will still work. You can unsubscribe from
            reminder emails at any time using the link in each reminder email or by
            contacting us. Under Canada&apos;s{" "}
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
            withdraw consent, or ask questions. We can identify your reminder subscription
            by email; aggregate analytics data is not linked to your email or account, so
            we may not be able to identify you there. Quebec residents may also contact
            the{" "}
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
          <p>
            Mailing address: TireSwap, 6-2160 Highway 7, Suite 627, Vaughan, ON L4K 1W6,
            Canada.
          </p>
        </div>
      </div>
    </section>
  );
};

export default Privacy;
