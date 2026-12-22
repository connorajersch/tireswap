import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { type SearchLocation, dataMode, searchLocations } from "../api/client";
import { errorMessage } from "../api/errors";
import SearchBox from "../components/SearchBox";
import { HOME_TITLE } from "../lib/cityPages";
import { placeFromLocation, resultsPath } from "../lib/place";
import { TYPICAL_SEASON } from "../lib/wheel";
import { useShell } from "../lib/wheelContext";

const QUICK_PICKS = [
  { name: "Toronto", query: "Toronto, ON", path: "/on/toronto/" },
  { name: "Montréal", query: "Montréal, QC", path: "/qc/montreal/" },
  { name: "Vancouver", query: "Vancouver, BC", path: "/bc/vancouver/" },
  { name: "Calgary", query: "Calgary, AB", path: "/ab/calgary/" },
  { name: "Halifax", query: "Halifax, NS", path: "/ns/halifax/" },
];

const Home = () => {
  const navigate = useNavigate();
  const { wheel } = useShell();
  const [problem, setProblem] = useState("");

  useEffect(() => {
    document.title = HOME_TITLE;
    wheel.setSubject({ season: TYPICAL_SEASON, named: false, flags: [], sidewall: "" });
  }, [wheel]);

  const open = (location: SearchLocation) =>
    navigate(resultsPath(placeFromLocation(location)));

  const openQuickPick = async (query: string) => {
    setProblem("");
    try {
      const [first] = (await searchLocations(query)).results;
      if (first) {
        open(first);
      }
    } catch (error) {
      setProblem(errorMessage(error, "Something went wrong while searching."));
    }
  };

  return (
    <section className="hero landing">
      <h1>When do you swap your tires?</h1>
      <SearchBox variant="hero" onPick={open} />
      <div className="quick-picks">
        {QUICK_PICKS.map(({ name, query, path }) =>
          // Real links where the city pages exist, so crawlers can find them from here.
          dataMode === "static" ? (
            <Link key={name} to={path}>
              {name}
            </Link>
          ) : (
            <button key={name} type="button" onClick={() => void openQuickPick(query)}>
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
};

export default Home;
