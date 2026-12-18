import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { type SearchLocation, searchLocations } from "../api/client";
import { errorMessage } from "../api/errors";
import SearchBox from "../components/SearchBox";
import { placeFromLocation, resultsPath } from "../lib/place";
import { TYPICAL_SEASON } from "../lib/wheel";
import { useShell } from "../lib/wheelContext";

const QUICK_PICKS = [
  { name: "Toronto", query: "Toronto, ON" },
  { name: "Montréal", query: "Montréal, QC" },
  { name: "Vancouver", query: "Vancouver, BC" },
  { name: "Calgary", query: "Calgary, AB" },
  { name: "Halifax", query: "Halifax, NS" },
];

const Home = () => {
  const navigate = useNavigate();
  const { wheel } = useShell();
  const [problem, setProblem] = useState("");

  useEffect(() => {
    document.title = "TireSwap";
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
      <p className="lede">
        Two dates for your town, worked out from the weather stations around it.
      </p>
      <SearchBox variant="hero" onPick={open} />
      <div className="quick-picks">
        {QUICK_PICKS.map(({ name, query }) => (
          <button key={name} type="button" onClick={() => void openQuickPick(query)}>
            {name}
          </button>
        ))}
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
