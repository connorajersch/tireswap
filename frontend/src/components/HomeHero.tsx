import { Link } from "react-router-dom";
import { type SearchLocation, dataMode } from "../api/client";
import SearchBox from "./SearchBox";

const QUICK_PICKS = [
  { name: "Toronto", query: "Toronto, ON", path: "/on/toronto/" },
  { name: "Montréal", query: "Montréal, QC", path: "/qc/montreal/" },
  { name: "Vancouver", query: "Vancouver, BC", path: "/bc/vancouver/" },
  { name: "Calgary", query: "Calgary, AB", path: "/ab/calgary/" },
  { name: "Halifax", query: "Halifax, NS", path: "/ns/halifax/" },
];

type HomeHeroProps = {
  onPick: (location: SearchLocation) => void;
  onQuickPick: (query: string) => void;
  problem?: string;
};

/** The body of the homepage. Also rendered to HTML at build time, so keep it pure. */
const HomeHero = ({ onPick, onQuickPick, problem }: HomeHeroProps) => (
  <section className="hero landing">
    <h1>When do you swap your tires?</h1>
    <SearchBox variant="hero" onPick={onPick} />
    <div className="quick-picks">
      {QUICK_PICKS.map(({ name, query, path }) =>
        // Real links where the city pages exist, so crawlers can find them from here.
        dataMode === "static" ? (
          <Link key={name} to={path}>
            {name}
          </Link>
        ) : (
          <button key={name} type="button" onClick={() => onQuickPick(query)}>
            {name}
          </button>
        ),
      )}
    </div>
    {problem && (
      <p className="notice" role="alert">
        {problem}
      </p>
    )}
  </section>
);

export default HomeHero;
