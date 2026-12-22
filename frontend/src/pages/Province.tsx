import { useEffect, useState } from "react";
import { Navigate, useParams } from "react-router-dom";
import { errorMessage } from "../api/errors";
import { loadIndex } from "../api/staticClient";
import ProvinceCities from "../components/ProvinceCities";
import {
  type ProvinceCities as ProvinceData,
  provinceCities,
  swapHeading,
} from "../lib/cityPages";

const Province = () => {
  const code = (useParams().province ?? "").toUpperCase();
  const [province, setProvince] = useState<ProvinceData | null | undefined>(undefined);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    let cancelled = false;
    loadIndex().then(
      (entries) => {
        if (!cancelled) {
          setProvince(provinceCities(entries, code));
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setProblem(errorMessage(error, "Failed to load the cities."));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [code]);

  useEffect(() => {
    if (province) {
      document.title = `${swapHeading(province.name)} | TireSwap`;
    }
  }, [province]);

  if (province === null) {
    return <Navigate to="/" replace />;
  }
  if (!province) {
    return (
      <section className="province">
        <p role={problem ? "alert" : "status"}>{problem || "Loading cities..."}</p>
      </section>
    );
  }
  return <ProvinceCities province={province} />;
};

export default Province;
