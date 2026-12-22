import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { type SearchLocation, searchLocations } from "../api/client";
import { errorMessage } from "../api/errors";
import HomeHero from "../components/HomeHero";
import { HOME_TITLE } from "../lib/cityPages";
import { placeFromLocation, resultsPath } from "../lib/place";
import { TYPICAL_SEASON } from "../lib/wheel";
import { useShell } from "../lib/wheelContext";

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
    <HomeHero
      onPick={open}
      onQuickPick={(query) => void openQuickPick(query)}
      problem={problem}
    />
  );
};

export default Home;
