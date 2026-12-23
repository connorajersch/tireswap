import { Link } from "react-router-dom";

const CONTACT =
  "mailto:business@tireswap.app?subject=Sponsoring%20a%20city%20on%20TireSwap";

/** The body of the For businesses page. Also rendered to HTML at build time. */
const BusinessInfo = () => (
  <section className="privacy business">
    <div className="privacy-inner">
      <h1>Sponsor your city</h1>
      <p>
        TireSwap tells drivers when to change their tires, using the weather stations
        around their town. One local business can sponsor each city and appear right next
        to its swap dates.
      </p>

      <div>
        <h2>What it looks like</h2>
        <p className="sponsor sponsor-example">
          <span>
            <span>Sponsored</span> <strong>Your Tire Shop</strong> Book your spring swap
          </span>
        </p>
      </div>

      <div>
        <h2>What you get</h2>
        <ul>
          <li>Your name, a short offer and a link to your site or booking page.</li>
          <li>A place on the first screen, without scrolling.</li>
          <li>No other sponsor in your city while yours is running.</li>
          <li>A report of how many times your spot was seen and clicked.</li>
        </ul>
      </div>

      <div>
        <h2>How we count views</h2>
        <p>
          A view counts when at least half of the spot has been on screen for one second,
          at most once each time someone opens the page. We count the spot in every city,
          sponsored or not, so you can ask for your city&apos;s numbers before you decide.
          Some visitors block analytics, so the real number is likely higher.
        </p>
      </div>

      <div>
        <h2>What a sponsorship doesn&apos;t change</h2>
        <p>
          The dates come from weather data only, and sponsors have no say in them.
          Sponsored spots are always labelled. We don&apos;t give sponsors anyone&apos;s
          email address or other personal information. See our{" "}
          <Link to="/privacy">privacy policy</Link>.
        </p>
      </div>

      <div>
        <h2>Ask about your city</h2>
        <p>
          Email <a href={CONTACT}>business@tireswap.app</a> with your business name and
          city. We&apos;ll reply with the price and your city&apos;s view count so far.
        </p>
        <a className="business-contact" href={CONTACT}>
          Email us
        </a>
      </div>
    </div>
  </section>
);

export default BusinessInfo;
