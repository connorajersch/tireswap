import { forwardRef } from "react";
import { Link } from "react-router-dom";
import { type OptimalDatesResponse, dataMode } from "../api/client";
import { type CityLink, provinceName, provincePath } from "../lib/cityPages";
import { ruleForProvince } from "../lib/rules";

type WhyTheseDatesProps = {
  city: string;
  province: string | null;
  data: OptimalDatesResponse;
  /** Other city pages to link to; empty away from the city pages. */
  nearby: CityLink[];
};

/** Kilometres per tread block, so the longest bar stays around 20 blocks. */
const blockSize = (longest: number): number =>
  [1, 2, 5, 10, 20, 50].find((size) => longest <= size * 20) ?? 100;

/** Width of one drawn block plus its gap, as in .tread-bar in index.css. */
const BLOCK_PX = 17;

const WhyTheseDates = forwardRef<HTMLElement, WhyTheseDatesProps>(
  ({ city, province, data, nearby }, ref) => {
    const { list, distance_km: distance, returned } = data.stations;
    const { summer, winter, data_years: years, outliers } = data.quality;
    const usable = Math.min(summer.stations_with_data, winter.stations_with_data);
    const block = blockSize(distance.max ?? 0);
    const rule = ruleForProvince(province);
    const byYear = data.years ?? [];
    const dates = [data.switch_to_summer, data.switch_to_winter].filter(Boolean);

    return (
      <section className="why" ref={ref}>
        <div className="why-inner">
          <div>
            <h2>
              {dates.length > 0 ? `Why ${dates.join(" and ")}?` : "Where this comes from"}
            </h2>
            <ol className="steps">
              <li>
                <h3>1. Find the closest stations</h3>
                <p>
                  {distance.min === null || distance.max === null
                    ? `We found no weather stations near ${city}.`
                    : `For ${city} they sit ${Math.round(distance.min)} to ${Math.round(distance.max)} km away`}
                  {distance.min !== null &&
                    (years.avg_span_years === null
                      ? "."
                      : `, with ${years.avg_span_years.toFixed(1)} years of records on average.`)}
                  {usable < returned &&
                    ` ${usable} of the ${returned} had enough data to use.`}
                </p>
              </li>
              <li>
                <h3>2. Watch for 7&nbsp;degrees</h3>
                <p>
                  Winter tires grip better below 7&nbsp;degrees Celsius. For each of the
                  last six years, we find when the weekly average crosses that line in
                  spring and in fall.
                </p>
              </li>
              <li>
                <h3>3. Average the years</h3>
                <p>
                  Closer stations count for more. A year more than three weeks off normal
                  is left out, so one freak cold snap can&apos;t move your date.
                </p>
              </li>
            </ol>
          </div>

          <div className="why-columns">
            <div className="stations">
              <h3>The stations</h3>
              <p className="hint">One tread block is {block} km.</p>
              <ul>
                {list.map((station) => (
                  <li key={station.id}>
                    <span>{station.name}</span>
                    <span>{station.distance_km.toFixed(1)} km</span>
                    <span
                      className="tread-bar"
                      aria-hidden="true"
                      style={{
                        width: Math.round((station.distance_km / block) * BLOCK_PX),
                      }}
                    />
                  </li>
                ))}
              </ul>
            </div>

            <div className="notes">
              {byYear.length > 0 && (
                <div>
                  <h3>Year by year</h3>
                  <table className="years">
                    <thead>
                      <tr>
                        <th scope="col">Year</th>
                        <th scope="col">Spring swap</th>
                        <th scope="col">Fall swap</th>
                      </tr>
                    </thead>
                    <tbody>
                      {byYear.map((year) => (
                        <tr key={year.year}>
                          <th scope="row">{year.year}</th>
                          <td>{year.switch_to_summer ?? "No date"}</td>
                          <td>{year.switch_to_winter ?? "No date"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div>
                <h3>Odd years</h3>
                {outliers.length === 0 ? (
                  <p>None for {city}. No year was far enough off to leave out.</p>
                ) : (
                  <>
                    <p>Left out of the average. They&apos;re the flags on your tire.</p>
                    <dl>
                      {outliers.map((outlier) => (
                        <div key={`${outlier.season}-${outlier.year}`}>
                          <dt>{outlier.year}</dt>
                          <dd>
                            {outlier.season === "summer" ? "Spring" : "Fall"} swap on{" "}
                            {outlier.date}, {outlier.stations_affected > 1 && "up to "}
                            {Math.abs(outlier.deviation_days)} days{" "}
                            {outlier.deviation_days < 0 ? "early" : "late"} at{" "}
                            {outlier.stations_affected} of {returned} stations.
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </>
                )}
              </div>
              {rule && (
                <div>
                  <h3>{rule.title}</h3>
                  <p>{rule.text}</p>
                  <a href={rule.url} target="_blank" rel="noopener noreferrer">
                    {rule.linkLabel}
                  </a>
                </div>
              )}
            </div>
          </div>

          {nearby.length > 0 && (
            <nav className="nearby" aria-label="Nearby cities">
              <h3>Nearby cities</h3>
              <ul className="city-links">
                {nearby.map(({ name, path }) => (
                  <li key={path}>
                    <Link to={path}>{name}</Link>
                  </li>
                ))}
                {province && (
                  <li>
                    <Link to={provincePath(province)}>
                      All of {provinceName(province)}
                    </Link>
                  </li>
                )}
              </ul>
            </nav>
          )}

          {dataMode === "static" && (
            <div className="explore-banner">
              <p>Watch the freeze cross the country.</p>
              <Link to="/explore">Explore Canada</Link>
            </div>
          )}

          <footer>
            Weather data from Environment and Climate Change Canada. Place names from{" "}
            <a href="https://www.geonames.org/">GeoNames</a>, CC BY 4.0.{" "}
            <a href="https://github.com/connorajersch/tireswap">Source on GitHub</a>.
          </footer>
        </div>
      </section>
    );
  },
);
WhyTheseDates.displayName = "WhyTheseDates";

export default WhyTheseDates;
