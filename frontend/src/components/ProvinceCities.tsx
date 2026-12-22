import { Link } from "react-router-dom";
import { type ProvinceCities as Province, swapHeading } from "../lib/cityPages";
import { formatDay } from "../lib/dates";
import { ruleForProvince } from "../lib/rules";

/** The body of a province page. Also rendered to HTML at build time, so keep it pure. */
const ProvinceCities = ({ province }: { province: Province }) => {
  const rule = ruleForProvince(province.code);
  return (
    <section className="province">
      <div className="province-inner">
        <h1>{swapHeading(province.name)}</h1>
        <table>
          <thead>
            <tr>
              <th scope="col">City</th>
              <th scope="col">
                <span className="swatch swatch-summer" aria-hidden="true" />
                Summers on
              </th>
              <th scope="col">
                <span className="swatch swatch-winter" aria-hidden="true" />
                Winters on
              </th>
            </tr>
          </thead>
          <tbody>
            {province.cities.map((city) => (
              <tr key={city.path}>
                <th scope="row">
                  <Link to={city.path}>{city.name}</Link>
                </th>
                <td>{formatDay(city.summerDay)}</td>
                <td>{formatDay(city.winterDay)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rule && (
          <div>
            <h2>{rule.title}</h2>
            <p>{rule.text}</p>
            <a href={rule.url} target="_blank" rel="noopener noreferrer">
              {rule.linkLabel}
            </a>
          </div>
        )}
        <nav aria-label="Provinces and territories">
          <h2>Other provinces and territories</h2>
          <ul className="city-links">
            {province.provinces
              .filter((other) => other.name !== province.name)
              .map((other) => (
                <li key={other.path}>
                  <Link to={other.path}>{other.name}</Link>
                </li>
              ))}
          </ul>
        </nav>
      </div>
    </section>
  );
};

export default ProvinceCities;
